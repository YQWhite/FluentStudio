import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { startServer } from '../server/index.mjs';
import { demoFrame } from '../server/demo.mjs';
import { gsiFromMatch } from '../shared/gsi-fields.mjs';

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fluent-effects-preview-'));
const hud = await startServer({ port: 0, dataDir });
const base = 'http://127.0.0.1:' + hud.port;
const token = fs.readFileSync(path.join(dataDir, 'gsi-token'), 'utf8').trim();
const html = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fluent Studio · HUD 动效预览</title>
<style>
:root{color-scheme:dark;font:14px system-ui,"Microsoft YaHei",sans-serif;background:#101519;color:#e8efef}
body{margin:0}main{max-width:1536px;margin:auto;padding:18px 24px}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px}
h1{font-size:22px;margin:0 0 4px}p{color:#a9b6bc;margin:0}nav{display:flex;gap:8px;flex-wrap:wrap}
button{background:#222d31;color:#e8efef;border:1px solid #475456;border-radius:6px;padding:9px 12px;font:inherit;cursor:pointer}
button[aria-pressed=true]{color:#141a12;background:#c3e78e;border-color:#c3e78e}
iframe{display:block;border:1px solid #384348;border-radius:8px;width:100%;aspect-ratio:16/9;background:#1b2022}
footer{margin-top:10px;color:#a9b6bc;font-size:12px}
</style>
<main><header><div><h1>HUD 动效预览</h1><p id="phase" aria-live="polite">等待画面…</p></div>
<nav aria-label="预览演示"><button data-mode="effects" aria-pressed="true">重播侧栏烟火</button><button data-mode="overtime" aria-pressed="false">重播加时交接</button><button data-mode="stop" aria-pressed="false">停止循环</button></nav>
</header><iframe src="${base}/preview" title="比赛 HUD"></iframe>
<footer>左右侧栏同时演示 · 展开和收回各约 0.85 秒 · 加时演示依次播放提示、回合胜利和下一回合</footer></main>
<script>
const phase = document.querySelector('#phase');
const buttons = [...document.querySelectorAll('button[data-mode]')];
async function run(mode) {
  const response = await fetch('/demo/' + mode, { method: 'POST' });
  if (response.ok) buttons.forEach(button => button.setAttribute('aria-pressed', String(button.dataset.mode === mode)));
}
buttons.forEach(button => button.addEventListener('click', () => run(button.dataset.mode)));
setInterval(async () => { try { phase.textContent = (await (await fetch('/state')).json()).label; } catch {} }, 250);
</script></html>`;

let mode = 'effects', started = performance.now(), phaseLabel = '', tick = 0, pending = false;
const provider = { appid: 730, name: 'Fluent demo', steamid: '76561198000000999' };
// 场景进度按经过时间计算。上一帧 GSI 请求未结束时跳过本次触发，避免并发发送时旧帧晚到。
async function frame() {
  if (pending) return;
  pending = true;
  try {
    const ms = performance.now() - started;
    const smoke = mode === 'effects' && ms % 7200 >= 1250 && ms % 7200 < 5600;
    const ot = mode === 'overtime';
    const cycle = ms % 11800;
    const over = ot && cycle >= 4200 && cycle < 7550;
    const freeze = ot && cycle >= 7550;
    phaseLabel = mode === 'stop' ? '循环已停止' : ot
      ? over ? '回合胜利 · 加时提示淡出' : freeze ? '下一回合 · 加时提示淡入' : '加时进行中'
      : smoke ? '侧栏烟火 · 展开与停留' : ms % 7200 < 1250 ? '侧栏烟火 · 即将展开' : '侧栏烟火 · 收回';
    const demo = demoFrame(++tick);
    const data = gsiFromMatch(demo);
    data.map.phase = 'live';
    data.map.round = ot ? freeze ? 26 : 25 : 18;
    data.map.team_ct = { name: 'Team Falcons', score: ot ? 12 : 11 };
    data.map.team_t = { name: 'G2 Esports', score: ot ? over || freeze ? 14 : 13 : 7 };
    data.round = { phase: over ? 'over' : freeze ? 'freezetime' : 'live', ...(over ? { win_team: 'T' } : {}) };
    data.phase_countdowns = { phase: data.round.phase, phase_ends_in: freeze ? 7 - (cycle - 7550) / 1000 : over ? 0 : 92 - (ot ? cycle : ms % 7200) / 1000 };
    for (const [id, player] of Object.entries(data.allplayers)) {
      const index = Number(id.split('-').at(-1)) % 5;
      player.state.smoked = smoke && index === 1 ? 220 : 0;
      player.state.burning = smoke && index === 2 ? 170 : 0;
      if (index === 2) player.state.health = 78;
    }
    await fetch(base + '/gsi', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...data, provider, auth: { token } }) });
  } finally { pending = false; }
}

const server = http.createServer((req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  if (req.method === 'GET' && pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html);
  } else if (req.method === 'GET' && pathname === '/state') {
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ label: phaseLabel }));
  } else if (req.method === 'POST' && ['/demo/effects','/demo/overtime','/demo/stop'].includes(pathname)) {
    mode = pathname.split('/').at(-1);
    started = performance.now();
    res.writeHead(204).end();
  } else res.writeHead(404).end();
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(Number(process.argv[2] || 0), '127.0.0.1', resolve);
});
const timer = setInterval(() => void frame().catch(error => console.error(error.message)), 100);
await frame();
console.log('http://127.0.0.1:' + server.address().port + '/');
async function close() {
  clearInterval(timer);
  server.close();
  await hud.close();
  await fsp.rm(dataDir, { recursive: true, force: true });
}
process.once('SIGINT', () => void close());
process.once('SIGTERM', () => void close());
