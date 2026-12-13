import { Worker } from 'node:worker_threads';

export function mixInWorker(clips, start, end) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(MIX_SOURCE, { eval: true, workerData: { clips, start, end } });
    const timeout = setTimeout(() => { void worker.terminate(); reject(new Error('音轨合成超时，请缩短范围后重试')); }, 15000);
    worker.once('message', result => { clearTimeout(timeout); result.error ? reject(new Error(result.error)) : resolve(result); });
    worker.once('error', error => { clearTimeout(timeout); reject(error); });
    worker.once('exit', code => { clearTimeout(timeout); if (code) reject(new Error('音轨合成未完成')); });
  });
}

// Self-contained source survives the production CJS/bytecode bundle unchanged.
const MIX_SOURCE = `
const {parentPort,workerData}=require('node:worker_threads'),fs=require('node:fs');
try {
 const {clips,start,end}=workerData, rate=48000, length=Math.ceil((end-start)*rate/1000), mix=new Float32Array(length);
 for(const clip of clips){
  const bytes=fs.readFileSync(clip.file);
  if(bytes.length<44||bytes.toString('ascii',0,4)!=='RIFF'||bytes.toString('ascii',8,12)!=='WAVE'||bytes.readUInt16LE(20)!==1||bytes.readUInt16LE(22)!==1||bytes.readUInt32LE(24)!==rate||bytes.readUInt16LE(34)!==16)throw Error('录音格式不可读取');
  let cursor=12,pcm;
  while(cursor+8<=bytes.length){const size=bytes.readUInt32LE(cursor+4);if(bytes.toString('ascii',cursor,cursor+4)==='data'){pcm=bytes.subarray(cursor+8,Math.min(bytes.length,cursor+8+size));break;}cursor+=8+size+size%2;}
  if(!pcm)throw Error('录音缺少音频数据');
  const offset=Math.round((clip.start-start)*rate/1000),from=Math.max(0,-offset),until=Math.min(pcm.length/2,length-offset);
  for(let i=from;i<until;i++)mix[offset+i]+=pcm.readInt16LE(i*2)/32768;
 }
 let peak=0;for(const sample of mix)peak=Math.max(peak,Math.abs(sample));
 const gain=peak>.96?.96/peak:1,pcm=Buffer.alloc(length*2),peaks=[];
 for(let i=0;i<length;i++)pcm.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(mix[i]*gain*32767))),i*2);
 for(let i=0;i<length;i+=4800){let level=0;for(let j=i;j<Math.min(length,i+4800);j++)level=Math.max(level,Math.abs(mix[j]*gain));peaks.push(Math.round(level*1000)/1000);}
 const head=Buffer.alloc(44);head.write('RIFF');head.writeUInt32LE(pcm.length+36,4);head.write('WAVEfmt ',8);head.writeUInt32LE(16,16);head.writeUInt16LE(1,20);head.writeUInt16LE(1,22);head.writeUInt32LE(rate,24);head.writeUInt32LE(rate*2,28);head.writeUInt16LE(2,32);head.writeUInt16LE(16,34);head.write('data',36);head.writeUInt32LE(pcm.length,40);
 parentPort.postMessage({audio:Buffer.concat([head,pcm]),peaks,duration:(end-start)/1000});
}catch(error){parentPort.postMessage({error:error.message});}
`;
