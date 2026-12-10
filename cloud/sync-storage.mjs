import crypto from 'node:crypto';
import { S3Client, PutObjectCommand, HeadObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

export function syncStorage(options = {}) {
  const endpoint = options.endpoint || process.env.FLUENT_S3_ENDPOINT || 'https://cn-nb2.rains3.com';
  const bucket = options.bucket || process.env.FLUENT_S3_BUCKET || 'fluentstudio';
  const region = options.region || process.env.FLUENT_S3_REGION || 'cn-nb2';
  const accessKeyId = options.accessKeyId || process.env.FLUENT_S3_ACCESS_KEY_ID;
  const secretAccessKey = options.secretAccessKey || process.env.FLUENT_S3_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) return { configured: false, close() {} };
  if (new URL(endpoint).protocol !== 'https:') throw new Error('Sync storage requires HTTPS');
  const client = new S3Client({ endpoint, region, forcePathStyle: true, credentials: { accessKeyId, secretAccessKey }, requestChecksumCalculation: 'WHEN_REQUIRED', responseChecksumValidation: 'WHEN_REQUIRED', maxAttempts: 2 });
  return {
    configured: true,
    // 客户端直传时须携带返回的长度和校验头，提交阶段据此核对对象内容。
    async presignedUpload(key, { size, sha256, expiresIn = 900 }) {
      const checksum = Buffer.from(sha256, 'hex').toString('base64');
      const headers = { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size), 'x-amz-meta-sha256': sha256, 'x-amz-checksum-sha256': checksum };
      const url = await getSignedUrl(client, new PutObjectCommand({ Bucket: bucket, Key: key, ContentType: headers['Content-Type'], ContentLength: size, ChecksumSHA256: checksum, Metadata: { sha256 } }), { expiresIn, unhoistableHeaders: new Set(['x-amz-checksum-sha256', 'x-amz-meta-sha256']) });
      return { url, headers };
    },
    async head(key) {
      const value = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key, ChecksumMode: 'ENABLED' }));
      return { size: value.ContentLength, sha256: value.Metadata?.sha256, checksumSHA256: value.ChecksumSHA256 };
    },
    async writeManifest(key, bytes, signal) {
      if (!Buffer.isBuffer(bytes) || bytes.length > 1024 * 1024) throw new Error('Sync manifest exceeds limit');
      await client.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: bytes, ContentLength: bytes.length, ContentType: 'application/json', CacheControl: 'private, no-store', ChecksumSHA256: crypto.createHash('sha256').update(bytes).digest('base64') }), { abortSignal: signal });
    },
    async readManifest(key, signal) {
      const object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: signal });
      if (object.ContentLength > 1024 * 1024) { object.Body.destroy?.(); throw new Error('Sync manifest exceeds limit'); }
      const chunks = []; let bytes = 0;
      for await (const chunk of object.Body) {
        bytes += chunk.length;
        if (bytes > 1024 * 1024) { object.Body.destroy?.(); throw new Error('Sync manifest exceeds limit'); }
        chunks.push(chunk);
      }
      // Only the small metadata document is read. Asset bytes never pass through this API.
      return Buffer.concat(chunks);
    },
    async presignedDownload(key, { filename, expiresIn = 300 }) {
      return getSignedUrl(client, new GetObjectCommand({ Bucket: bucket, Key: key, ResponseContentType: 'application/octet-stream', ResponseContentDisposition: `attachment; filename="${filename}"` }), { expiresIn });
    },
    async deleteDiagnostics(key) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }), { abortSignal: AbortSignal.timeout(10000) });
    },
    close() { client.destroy(); },
  };
}
