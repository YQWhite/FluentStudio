import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { syncStorage } from '../sync-storage.mjs';

test('S3 sync upload signature binds checksum, content length and private tenant path without sending an object through API',async()=>{
  const storage=syncStorage({accessKeyId:'fixture-access-key',secretAccessKey:'fixture-secret-not-a-real-credential'});
  try{
    const bytes=Buffer.from('checksum fixture'),sha256=crypto.createHash('sha256').update(bytes).digest('hex'),key='users/6b93b763-a842-418d-b846-af3ab87e0fde/config-sync/v1/assets/'+sha256+'/settings.json';
    const upload=await storage.presignedUpload(key,{size:bytes.length,sha256});const url=new URL(upload.url);
    assert.equal(url.protocol,'https:');assert.equal(url.hostname,'cn-nb2.rains3.com');assert.equal(url.pathname,'/fluentstudio/'+key);assert.equal(url.searchParams.get('X-Amz-Expires'),'900');
    const signed=url.searchParams.get('X-Amz-SignedHeaders').split(';');for(const header of ['content-length','x-amz-checksum-sha256','x-amz-meta-sha256'])assert.ok(signed.includes(header),header);
    assert.equal(upload.headers['x-amz-checksum-sha256'],crypto.createHash('sha256').update(bytes).digest('base64'));assert.equal(upload.headers['x-amz-meta-sha256'],sha256);assert.equal(upload.headers['Content-Length'],String(bytes.length));
    assert.doesNotMatch(upload.url,/fixture-secret-not-a-real-credential/);
    const download=new URL(await storage.presignedDownload(key,{filename:'settings.json'}));assert.equal(download.pathname,url.pathname);assert.equal(download.searchParams.get('X-Amz-Expires'),'300');assert.equal(download.searchParams.get('response-content-type'),'application/octet-stream');
  }finally{storage.close();}
});
