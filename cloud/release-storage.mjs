import fs from 'node:fs';
import crypto from 'node:crypto';
import { S3Client, GetObjectCommand, HeadObjectCommand, PutObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { Upload } from '@aws-sdk/lib-storage';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export function releaseObjectKey({ channel, platform, arch }, version, sha256, extension, from) {
  const base = `releases/${channel}/${platform}/${arch}/${version}`;
  const directory = from ? `${base}/delta/${from}` : base;
  return `${directory}/${sha256}.${extension}`;
}

export function releaseStorage(options = {}) {
  const endpoint = options.endpoint || process.env.FLUENT_S3_ENDPOINT || 'https://cn-nb2.rains3.com';
  const bucket = options.bucket || process.env.FLUENT_S3_BUCKET || 'fluentstudio';
  const region = options.region || process.env.FLUENT_S3_REGION || 'cn-nb2';
  const accessKeyId = options.accessKeyId || process.env.FLUENT_S3_ACCESS_KEY_ID;
  const secretAccessKey = options.secretAccessKey || process.env.FLUENT_S3_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) return { configured: false, close() {} };
  if (new URL(endpoint).protocol !== 'https:') throw new Error('Release storage requires HTTPS');
  const client = new S3Client({
    endpoint, region, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey },
    requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', maxAttempts: 3,
  });
  return {
    configured: true,
    async probe() {
      const key = `_fluentstudio_checks/${crypto.randomUUID()}.bin`;
      const body = Buffer.from('Fluent Studio private release storage check\n');
      let uploaded = false;
      try {
        await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body, ContentType: 'application/octet-stream' })); uploaded = true;
        const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
        const readback = Buffer.from(await result.Body.transformToByteArray());
        if (!readback.equals(body)) throw new Error('S3_CHECK_CONTENT_MISMATCH');
      } finally {
        if (uploaded) await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      }
      return { ok: true, uploaded: true, verified: true, deleted: true };
    },
    async putFile({ key, filename, size, sha256, contentType = 'application/zip' }) {
      const upload = new Upload({ client, queueSize: 2, partSize: 8 * 1024 * 1024, leavePartsOnError: false, params: {
        Bucket: bucket, Key: key, Body: fs.createReadStream(filename), ContentLength: size,
        ContentType: contentType, Metadata: { sha256 }, CacheControl: 'private, no-store',
      } });
      await upload.done();
    },
    // 发布前流式回读对象并重算摘要，校验实际字节内容和长度。
    async verify(key, expected) {
      const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      let bytes = 0; const hash = crypto.createHash('sha256');
      for await (const chunk of object.Body) {
        bytes += chunk.length; if (bytes > expected.size) throw new Error('S3 object exceeds release size'); hash.update(chunk);
      }
      if (bytes !== expected.size || hash.digest('hex') !== expected.sha256) throw new Error('S3 release verification failed');
    },
    async head(key) {
      const result = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
      return { size: result.ContentLength, sha256: result.Metadata?.sha256 };
    },
    async open(key, { range, signal } = {}) {
      const result = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key, ...(range ? { Range: range } : {}) }), { abortSignal: signal });
      return { body: result.Body, size: result.ContentLength };
    },
    // 签名与 HTTP 方法绑定，视频探测用 HEAD，下载或播放用 GET。
    async presignedGet(key, { filename, contentType, expiresIn = 300, disposition = 'attachment', method = 'GET' }) {
      if(!['GET','HEAD'].includes(method)||!['attachment','inline'].includes(disposition)||typeof filename!=='string'||/["\\/\r\n]/.test(filename))throw new Error('Invalid storage response disposition');
      const command=method==='HEAD'?new HeadObjectCommand({Bucket:bucket,Key:key}):new GetObjectCommand({ Bucket: bucket, Key: key, ResponseContentDisposition: `${disposition}; filename="${filename}"`, ResponseContentType: contentType });
      return getSignedUrl(client,command,{expiresIn});
    },
    close() { client.destroy(); },
  };
}
