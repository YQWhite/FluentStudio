const fs = require('node:fs');
const http = require('node:http');
const { randomBytes } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');

// OBS opens this loopback page as a browser source. One media element keeps the
// playback clock, decoder, and audio stream running across camera cuts.
const playerPage = `<!doctype html><meta charset="utf-8"><style>
html,body,video{width:100%;height:100%;margin:0;overflow:hidden;background:#000}
video{display:block;object-fit:contain}
</style><video preload="auto" playsinline></video><script>
const video=document.querySelector('video');
let revision='',state='loading';
const base=location.pathname;
video.addEventListener('loadeddata',()=>{if(state==='loading')state='ready'});
video.addEventListener('ended',()=>state='ended');
video.addEventListener('error',()=>state='error');
async function sync(){
  try{
    const response=await fetch(base+'/clock',{method:'POST',body:JSON.stringify({revision,state,positionMs:video.currentTime*1000,durationMs:video.duration*1000})});
    if(!response.ok)return;
    const command=await response.json();
    if(revision!==command.revision){
      revision=command.revision;
      state='loading';
      if(revision)video.src=base+'/clip/'+revision;
      else{video.removeAttribute('src');video.load()}
    }
    if(!revision||state==='error'||state==='ended'||state==='loading')return;
    video.playbackRate=command.rate;
    if(command.playing&&video.paused){
      try{await video.play();state='playing'}catch{state='error'}
    }else if(!command.playing&&!video.paused){video.pause();state='ready'}
  }catch{}finally{setTimeout(sync,80)}
}
void sync();
</script>`;

function rangeFor(header, size) {
  const match = /^bytes=(\d+)-(\d*)$/.exec(header || '');
  if (!header) return { start: 0, end: size - 1 };
  if (!match) return null;
  const start = Number(match[1]), end = Math.min(size - 1, match[2] ? Number(match[2]) : size - 1);
  return start <= end ? { start, end } : null;
}

function createReplayPlayer(onEnded, onError, onClock) {
  const secret = '/' + randomBytes(24).toString('hex');
  let current, server, listen;
  function reply(res, type, body) {
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(body);
  }
  // 只用当前媒体版本的时钟回报推进播放，避免切换后旧片段的结束事件误停新片段。
  function handle(req, res) {
    if (req.method === 'GET' && req.url === secret) return reply(res, 'text/html; charset=utf-8', playerPage);
    if (req.method === 'POST' && req.url === secret + '/clock') {
      let body = '';
      req.on('error', () => {});
      req.on('data', bytes => { body += bytes; if (body.length > 1024) req.destroy(); });
      req.on('end', () => {
        let sample;
        try { sample = JSON.parse(body); } catch { res.writeHead(400).end(); return; }
        const active = current;
        if (active && sample?.revision === active.revision) {
          if (Number.isFinite(sample.positionMs)) active.positionMs = sample.positionMs;
          if (Number.isFinite(sample.durationMs) && sample.durationMs > 0) active.durationMs = sample.durationMs;
          if (['ready', 'playing'].includes(sample.state)) active.ready = true;
          if (active.playing && ['ended', 'error'].includes(sample.state) && !active.finished) {
            active.finished = true;
            if (sample.state === 'ended') onEnded();
            else onError(new Error('OBS 无法播放回放视频'));
          } else if (sample.state === 'error') active.error = true;
          else if (active.playing && sample.state === 'playing') onClock(active.positionMs, active.durationMs, active.rate);
        }
        reply(res, 'application/json', JSON.stringify({ revision: current?.revision || '', rate: current?.rate || 1, playing: current?.playing || false }));
      });
      return;
    }
    const active = current;
    if ((req.method === 'GET' || req.method === 'HEAD') && active && req.url === secret + '/clip/' + active.revision) {
      const range = rangeFor(req.headers.range, active.bytes);
      if (!range) { res.writeHead(416, { 'Content-Range': 'bytes */' + active.bytes }).end(); return; }
      res.writeHead(req.headers.range ? 206 : 200, {
        'Content-Type': active.file.endsWith('.webm') ? 'video/webm' : 'video/mp4', 'Accept-Ranges': 'bytes',
        ...(req.headers.range && { 'Content-Range': `bytes ${range.start}-${range.end}/${active.bytes}` }),
        'Content-Length': range.end - range.start + 1, 'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') { res.end(); return; }
      const stream = fs.createReadStream(active.file, range);
      stream.once('error', () => res.destroy());
      res.once('close', () => stream.destroy());
      stream.pipe(res);
      return;
    }
    res.writeHead(404).end();
  }
  return {
    async url() {
      if (!listen) {
        server = http.createServer(handle);
        listen = new Promise((resolve, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}${secret}`));
        });
      }
      return listen;
    },
    // 让 OBS 浏览器源先解码首帧并回报就绪，正式切场后再开始播放。
    async prepare(file, durationMs, signal) {
      const { size: bytes } = await fs.promises.stat(file);
      const active = { file, bytes, durationMs, positionMs: 0, revision: randomBytes(16).toString('hex'), playing: false, rate: 1 };
      current = active;
      const deadline = Date.now() + 5000;
      while (!active.ready) {
        if (active.error || Date.now() >= deadline) throw new Error('OBS 无法加载回放视频');
        await sleep(60, undefined, { signal });
      }
      return active.durationMs;
    },
    play() { if (current?.ready) current.playing = true; },
    speed(rate) { if (current) current.rate = rate; return rate; },
    reset() { current = undefined; },
    close() { current = undefined; server?.close(); server?.closeAllConnections(); },
  };
}

module.exports = { createReplayPlayer };
