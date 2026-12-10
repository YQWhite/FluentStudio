import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function argument(name, fallback) {
  const at = args.indexOf(name);
  if (at < 0) return fallback;
  if (!args[at + 1] || args[at + 1].startsWith('--')) throw new Error('Missing value: ' + name);
  return args[at + 1];
}
if (args.includes('--help')) {
  console.log('node scripts/verify-promo-v2.mjs --input <final.mp4> --manifest <sources.json> [--transitions 4,11,18,29,36,41] [--out-dir <directory>]');
  console.log('Manifest must list the actual original visual sources in assetSources/sourceAssets/builtinAssets. Other inputs may be captured PNG/WebM files and original music. No video or source files are modified.');
  process.exit(0);
}
const inputArgument = argument('--input', args.find(value => !value.startsWith('--')));
if (!inputArgument) throw new Error('Provide --input <final.mp4>; use --help for the source manifest contract.');
const input = path.resolve(inputArgument), manifestPath = argument('--manifest');
if (!manifestPath) throw new Error('Provide --manifest <sources.json> to verify that visual assets come from the built-in library.');
if (!fs.statSync(input).isFile()) throw new Error('Input is not a regular video file.');
const transitions = argument('--transitions', '4,11,18,29,36,41').split(',').map(Number);
if (!transitions.length || transitions.some(value => !Number.isFinite(value) || value < 0.5 || value > 44.5)) throw new Error('Transition times must fall between 0.5 and 44.5 seconds.');
const outputRoot = path.resolve(argument('--out-dir', path.resolve(root, '..', '宣传片', '验收-v2')));
const runDir = path.join(outputRoot, new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(3).toString('hex'));
fs.mkdirSync(runDir, { recursive: true });
const fullDir = path.join(runDir, 'full-frames'), thumbsDir = path.join(runDir, 'full-thumbs');
const cornerDir = path.join(runDir, 'right-bottom'), bottomDir = path.join(runDir, 'bottom-strip');
for (const directory of [fullDir, thumbsDir, cornerDir, bottomDir]) fs.mkdirSync(directory);

// 探测结果和原始像素均走 stdout。超出输出上限时终止子进程，限制验收的内存开销。
function run(program, commandArgs, { binary = false, maximum = 12 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, commandArgs, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks = [], errors = []; let total = 0, stderrSize = 0, exceeded = false;
    child.stdout.on('data', chunk => { total += chunk.length; if (total <= maximum) chunks.push(chunk); else { exceeded = true; child.kill(); } });
    child.stderr.on('data', chunk => { if (stderrSize < 2 * 1024 * 1024) errors.push(chunk); stderrSize += chunk.length; });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      const stdout = Buffer.concat(chunks), stderr = Buffer.concat(errors).toString('utf8');
      if (exceeded) reject(new Error(program + ' output exceeded its verification limit.'));
      else if (code !== 0) reject(new Error(`${program} exited ${code} (${signal || 'no signal'}): ${stderr}`));
      else resolve({ stdout: binary ? stdout : stdout.toString('utf8'), stderr });
    });
  });
}
async function hashFile(filename) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}
function ensure(condition, message) { if (!condition) throw new Error(message); }
const numericRate = value => { const [a, b = '1'] = String(value).split('/'); return Number(a) / Number(b); };

// 兼容三种原始素材字段名，同时扫描整个清单，避免其他输入引用旧演示素材或网络素材。
function assetManifest() {
  const absoluteManifest = path.resolve(manifestPath), document = JSON.parse(fs.readFileSync(absoluteManifest, 'utf8'));
  const references = [];
  function collect(value, key = '') {
    if (Array.isArray(value)) for (const child of value) collect(child, key);
    else if (value && typeof value === 'object') for (const [field, child] of Object.entries(value)) collect(child, field);
    else if (typeof value === 'string' && (/path|file|source|url|asset|input/i.test(key) || /\.(png|jpe?g|webp|svg|webm|mp4|wav|mp3|ogg|m4a)$/i.test(value))) references.push(value);
  }
  collect(document);
  for (const reference of references) {
    ensure(!/(?:^|[\\/])演示素材(?:[\\/]|$)|(?:^|[\\/])(?:avatar-\d+|portrait-rook|azure|vertex)\.svg(?:$|[?#])/i.test(reference), 'Manifest references a legacy generated demo asset: ' + reference);
    ensure(!/^(https?:)?\/\//i.test(reference), 'Manifest references a network asset: ' + reference);
  }
  const originals = document.assetSources || document.sourceAssets || document.builtinAssets;
  ensure(Array.isArray(originals) && originals.length > 0, 'Manifest must include nonempty assetSources/sourceAssets/builtinAssets with the original built-in visual files.');
  const publicRoot = fs.realpathSync(path.join(root, 'public'));
  const sources = originals.map(entry => typeof entry === 'string' ? entry : entry?.source || entry?.path || entry?.file);
  return { path: absoluteManifest, document, references, publicRoot, sources };
}
// 以解析链接后的实际路径判定素材是否属于内置库。本检查只验证清单声明的原始文件，画面仍需人工复核。
async function verifySources(manifest) {
  const verified = [];
  for (const source of manifest.sources) {
    ensure(typeof source === 'string' && source.length > 0, 'An original visual source is missing its path.');
    const filename = source.startsWith('/assets/') ? path.join(manifest.publicRoot, source.slice(1)) : path.isAbsolute(source) ? source : path.resolve(path.dirname(manifest.path), source);
    const actual = fs.realpathSync(filename);
    ensure(actual.toLowerCase().startsWith(manifest.publicRoot.toLowerCase() + path.sep), 'Original visual asset is outside the built-in public library: ' + source);
    ensure(fs.statSync(actual).isFile(), 'Original asset is not a file: ' + source);
    ensure(!/^(avatar-\d+|portrait-rook|azure|vertex)\.svg$/i.test(path.basename(actual)), 'Legacy generated SVG is not a built-in asset.');
    verified.push({ path: actual, bytes: fs.statSync(actual).size, sha256: await hashFile(actual) });
  }
  return { manifest: manifest.path, checkedOriginals: verified, referencedInputs: manifest.references, scope: 'Checks declared source files and rejects legacy demo/network assets. Encoded image content still requires the exported visual review.' };
}

const fontFile = path.join(process.env.SystemRoot || 'C:\\Windows', 'Fonts', 'segoeui.ttf');
ensure(fs.existsSync(fontFile), 'Segoe UI is required to label verification contact sheets.');
const escapedFont = fontFile.replaceAll('\\', '/').replaceAll(':', '\\:');
function labelled(filter, label, width, height) {
  return `${filter},pad=${width}:${height + 28}:0:28:color=0x111820,drawtext=fontfile='${escapedFont}':text='${label}':x=10:y=6:fontsize=16:fontcolor=white`;
}
async function png(inputFile, outputFile, filter) {
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-i', inputFile, '-frames:v', '1', ...(filter ? ['-vf', filter] : []), '-threads', '1', outputFile]);
}
async function tile(directory, count, columns, filename) {
  await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-framerate', '1', '-i', path.join(directory, '%03d.png'), '-vf', `tile=${columns}x${Math.ceil(count / columns)}:nb_frames=${count}:margin=8:padding=6:color=0x0b1017`, '-frames:v', '1', '-threads', '1', filename]);
}
// 按连续 RGB24 像素统计全帧和四角亮度，为人工检查转场残影提供参考。
function luminance(bytes, width, height) {
  const mean = (x, y, w, h) => { let sum = 0, count = 0; for (let row = y; row < y + h; row++) for (let column = x; column < x + w; column++) { const offset = (row * width + column) * 3; sum += .2126 * bytes[offset] + .7152 * bytes[offset + 1] + .0722 * bytes[offset + 2]; count++; } return Math.round(sum / count * 100) / 100; };
  const w = Math.floor(width / 8), h = Math.floor(height / 8);
  return { full: mean(0, 0, width, height), topLeft: mean(0, 0, w, h), topRight: mean(width - w, 0, w, h), bottomLeft: mean(0, height - h, w, h), bottomRight: mean(width - w, height - h, w, h) };
}

try {
  const probe = JSON.parse((await run('ffprobe', ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', input])).stdout);
  fs.writeFileSync(path.join(runDir, 'ffprobe.json'), JSON.stringify(probe, null, 2) + '\n');
  const video = probe.streams.find(stream => stream.codec_type === 'video'), audio = probe.streams.find(stream => stream.codec_type === 'audio');
  ensure(video && audio, 'Final video must include both video and audio streams.');
  ensure(video.width === 1920 && video.height === 1080, 'Expected a 1920x1080 full frame.');
  ensure(video.codec_name === 'h264' && video.pix_fmt === 'yuv420p', 'Expected H.264 video with yuv420p pixels.');
  ensure(Math.abs(numericRate(video.avg_frame_rate) - 30) < .001 && Math.abs(numericRate(video.r_frame_rate) - 30) < .001, 'Expected 30 fps.');
  ensure(Math.abs(Number(video.duration || probe.format.duration) - 45) <= .06 && Math.abs(Number(probe.format.duration) - 45) <= .15, 'Expected a 45-second film.');
  ensure(audio.codec_name === 'aac' && Number(audio.sample_rate) === 48000 && audio.channels === 2, 'Expected AAC 48kHz stereo audio.');
  const sources = await verifySources(assetManifest());
  const decode = await run('ffmpeg', ['-hide_banner', '-v', 'error', '-xerror', '-threads', '1', '-i', input, '-map', '0:v:0', '-map', '0:a:0', '-progress', 'pipe:1', '-nostats', '-f', 'null', '-']);
  fs.writeFileSync(path.join(runDir, 'full-decode.log'), decode.stdout + '\n' + decode.stderr);
  const decodedFrames = [...decode.stdout.matchAll(/^frame=(\d+)$/gm)].map(match => Number(match[1])).at(-1);
  ensure(decodedFrames === 1350, 'Full decode did not produce exactly 1350 video frames: ' + decodedFrames);
  ensure(!decode.stderr.trim(), 'Full decode emitted an error: ' + decode.stderr);
  const frames = [];
  for (const transition of transitions) for (const [phase, offset] of [['before', -.3], ['middle', 0], ['after', .3]]) {
    const time = Math.round((transition + offset) * 1000) / 1000, index = String(frames.length).padStart(3, '0');
    const filename = path.join(fullDir, index + '.png'), label = `${time.toFixed(3)}s ${phase}`;
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-ss', String(time), '-i', input, '-frames:v', '1', '-threads', '1', filename]);
    await png(filename, path.join(thumbsDir, index + '.png'), labelled('scale=480:270', label, 480, 270));
    await png(filename, path.join(cornerDir, index + '.png'), labelled('crop=480:270:1440:810', label, 480, 270));
    const pixels = await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-threads', '1', '-i', filename, '-vf', 'scale=240:135', '-frames:v', '1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'], { binary: true });
    frames.push({ transition, phase, time, file: filename, luminance: luminance(pixels.stdout, 240, 135) });
  }
  const fullContact = path.join(runDir, 'transitions-full-frame.png'), cornerContact = path.join(runDir, 'transitions-right-bottom.png');
  await tile(thumbsDir, frames.length, 3, fullContact); await tile(cornerDir, frames.length, 3, cornerContact);
  const bottomTimes = [2, 7.5, 14.5, 23.5, 32.5, 38.5, 43];
  for (let at = 0; at < bottomTimes.length; at++) {
    const time = bottomTimes[at], filename = path.join(bottomDir, String(at).padStart(3, '0') + '.png');
    await run('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-threads', '1', '-ss', String(time), '-i', input, '-vf', labelled('crop=1920:80:0:1000', `${time.toFixed(3)}s bottom 80px`, 1920, 80), '-frames:v', '1', '-threads', '1', filename]);
  }
  const bottomContact = path.join(runDir, 'bottom-progress-bar-review.png'); await tile(bottomDir, bottomTimes.length, 1, bottomContact);
  const report = { ok: true, input, bytes: fs.statSync(input).size, sha256: await hashFile(input), video: { width: video.width, height: video.height, fps: 30, codec: video.codec_name, pixelFormat: video.pix_fmt, duration: Number(video.duration || probe.format.duration), decodedFrames }, audio: { codec: audio.codec_name, sampleRate: Number(audio.sample_rate), channels: audio.channels }, sources, frames,
    visualReview: { status: 'pending-owner-review', fullFrameTransitions: fullContact, rightBottomTransitions: cornerContact, noBottomProgressBar: bottomContact, required: ['Inspect every before/middle/after transition for uncovered corners or old-frame residue.', 'Inspect the bottom strip sheet for any horizontal progress track or growing lime bar.', 'Verify built-in player portraits in the full frames; provenance is based on the supplied source manifest.'] } };
  fs.writeFileSync(path.join(runDir, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  fs.writeFileSync(path.join(outputRoot, 'latest-verification.json'), JSON.stringify({ report: path.join(runDir, 'report.json'), input, sha256: report.sha256, visualReview: report.visualReview }, null, 2) + '\n');
  const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;');
  fs.writeFileSync(path.join(runDir, 'review.html'), `<!doctype html><meta charset="utf-8"><title>Fluent Studio promo v2 review</title><style>body{background:#10151c;color:#eef3ef;font:16px Segoe UI,sans-serif;margin:24px}img{display:block;max-width:100%;height:auto;margin:12px 0 32px}h2{font-size:20px}a{color:#dfff00}</style><h1>Promo v2 visual review</h1><p>Technical validation passed. Transition completeness and absence of a bottom progress bar require visual sign-off.</p><h2>Entire frame, before / middle / after</h2><img src="transitions-full-frame.png"><h2>Right-bottom corner, full resolution</h2><img src="transitions-right-bottom.png"><h2>Bottom strips, no progress bar</h2><img src="bottom-progress-bar-review.png"><h2>Original full frames</h2>${frames.map(frame => `<p><a href="full-frames/${path.basename(frame.file)}">${escape(frame.time.toFixed(3))}s ${escape(frame.phase)}</a></p>`).join('')}`);
  console.log(JSON.stringify({ ok: true, input, decodedFrames, sha256: report.sha256, originalsChecked: sources.checkedOriginals.length, report: path.join(runDir, 'report.json'), fullContact, cornerContact, bottomContact, visualReview: 'pending-owner-review' }));
} catch (error) {
  fs.writeFileSync(path.join(runDir, 'failure.json'), JSON.stringify({ input, error: error.stack || String(error) }, null, 2) + '\n');
  throw error;
}
