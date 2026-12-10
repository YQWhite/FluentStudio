import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
// 编译进程成功退出并确认产物带 MZ 标识后，返回供客户端打包时嵌入的 Base64。
export async function buildUpdateLauncher({directory=path.join(root,'.local')}={}) {
  fs.mkdirSync(directory,{recursive:true});
  const filename=path.join(directory,'update-launcher.exe');
  const compiler=path.join(process.env.WINDIR || 'C:\\Windows','Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  await new Promise((resolve,reject)=>{
    const child=spawn(compiler,['/nologo','/target:winexe','/platform:anycpu','/optimize+','/utf8output','/out:'+filename,path.join(root,'installer/UpdateLauncher.cs')],{windowsHide:true,stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',data=>output+=data);child.stderr.on('data',data=>output+=data);child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(new Error('Native update launcher compilation failed: '+output)));
  });
  const bytes=fs.readFileSync(filename);if(bytes.subarray(0,2).toString()!=='MZ')throw new Error('Native update launcher is not a PE executable');
  return {filename,base64:bytes.toString('base64'),bytes:bytes.length};
}
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const result=await buildUpdateLauncher();console.log(JSON.stringify({filename:result.filename,bytes:result.bytes}));
}
