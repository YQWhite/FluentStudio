import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';

const ffmpeg = process.env.FLUENT_REPLAY_TEST_FFMPEG || 'ffmpeg';
const ffprobe = process.env.FLUENT_REPLAY_TEST_FFPROBE || 'ffprobe';
const execFile = promisify(childProcess.execFile);
const require = createRequire(import.meta.url);
const replayModule = require.resolve('../electron/replay-encode.cjs');
const available = [ffmpeg, ffprobe].every(binary =>
  childProcess.spawnSync(binary, ['-version'], { stdio: 'ignore', windowsHide: true }).status === 0);

test('fast replay emits a single 720p30 timeline with synchronized audio and bounded size', {
  skip: !available && 'FFmpeg and FFprobe must be on PATH', timeout: 30000,
}, async t => {
  const { encodeReplay } = await import('../electron/replay-encode.cjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-fast-replay-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const input = path.join(dir, 'source.mkv'), output = path.join(dir, 'fast.mp4');
  await ff(['-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=60:d=2',
    '-f', 'lavfi', '-i', 'sine=frequency=500:r=48000:d=2', '-c:v', 'mpeg4', '-q:v', '5', '-c:a', 'pcm_s16le', input]);
  const durations = await encodeReplay({ ffmpeg, ffprobe, fast: true, output,
    segments: [{ file: input, tailMs: 700, endOffsetMs: 900 }, { file: input, tailMs: 900 }] });
  assert.deepEqual(durations, [700, 900]);
  const { streams } = await inspect(output, ['-show_streams']);
  assert.deepEqual(streams.map(stream => stream.codec_name), ['h264', 'aac']);
  assert.equal(streams[0].width, 1280);
  assert.equal(streams[0].height, 720);
  assert.equal(streams[0].avg_frame_rate, '30/1');
  assert.equal(Number(streams[0].nb_frames), 48);
  assert.equal(Number(streams[1].duration_ts), 76800);
  assert.ok((await fs.stat(output)).size < (await fs.stat(input)).size / 2);
});

async function ff(args) {
  const { stdout } = await execFile(ffmpeg, ['-v', 'error', '-nostdin', ...args], {
    windowsHide: true, encoding: 'buffer', maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

async function inspect(file, args) {
  const { stdout } = await execFile(ffprobe, ['-v', 'error', ...args, '-of', 'json', file], { windowsHide: true });
  return JSON.parse(stdout);
}

test('replay joins mixed inputs with frame-accurate tails and continuous audio', {
  skip: !available && 'FFmpeg and FFprobe must be on PATH', timeout: 30000,
}, async t => {
  const { encodeReplay } = await import('../electron/replay-encode.cjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent 回放-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const withAudio = path.join(dir, 'a & b.mkv');
  const otherAudio = path.join(dir, "other's audio.flv");
  const silent = path.join(dir, 'silent.mp4');
  const audioEndsEarly = path.join(dir, 'short audio.mkv');
  const output = path.join(dir, 'result.mp4');

  await Promise.all([
    ff(['-f', 'lavfi', '-i', 'color=yellow:s=160x90:r=30:d=1.5',
      '-f', 'lavfi', '-i', 'color=red:s=160x90:r=30:d=1',
      '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono:d=2.5',
      '-f', 'lavfi', '-i', 'sine=frequency=440:r=44100:d=2.72',
      '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0[v]', '-map', '[v]', '-map', '2:a', '-map', '3:a',
      '-disposition:a:0', '0', '-disposition:a:1', 'default', '-c:v', 'mpeg4', '-g', '90', '-c:a', 'pcm_s16le', withAudio]),
    ff(['-f', 'lavfi', '-i', 'color=lime:s=320x180:r=60:d=0.75',
      '-f', 'lavfi', '-i', 'sine=frequency=1000:r=48000:d=1', '-c:v', 'flv', '-c:a', 'aac', otherAudio]),
    ff(['-f', 'lavfi', '-i', 'color=blue:s=160x90:r=30:d=0.5', '-c:v', 'mpeg4', silent]),
    ff(['-f', 'lavfi', '-i', 'color=yellow:s=160x90:r=30:d=1.5',
      '-f', 'lavfi', '-i', 'sine=frequency=700:r=48000:d=0.25', '-c:v', 'mpeg4', '-c:a', 'aac', audioEndsEarly]),
  ]);
  const segments = [
    { file: withAudio, tailMs: 617 }, { file: otherAudio, tailMs: 250 },
    { file: silent, tailMs: 900 }, { file: audioEndsEarly, tailMs: 200 },
  ];
  const durations = await encodeReplay({ ffmpeg, ffprobe, segments, output });
  assert.deepEqual(durations, [617, 250, 500, 200]);

  const { stdout } = await execFile(ffprobe, ['-v', 'error', '-show_streams', '-of', 'json', output], { windowsHide: true });
  const { streams } = JSON.parse(stdout);
  assert.deepEqual(streams.map(stream => stream.codec_name), ['h264', 'aac']);
  assert.equal(Number(streams[0].nb_frames), 94);
  assert.equal(Number(streams[1].duration_ts), 94 * 800);

  const frames = await ff(['-i', output, '-an', '-vf', 'crop=2:2', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
  assert.equal(frames.length, 94 * 12);
  for (let index = 0; index < 94; index++) {
    const [red, green, blue] = frames.subarray(index * 12, index * 12 + 3);
    const color = [red, green, blue].map(channel => channel > 210 ? '1' : channel < 35 ? '0' : '?').join('');
    const expected = index < 37 ? '100' : index < 52 ? '010' : index < 82 ? '001' : '110';
    assert.equal(color, expected, `Unexpected frame ${index}: ${red},${green},${blue}`);
  }

  const samples = await ff(['-i', output, '-vn', '-ac', '1', '-f', 's16le', '-']);
  function rms(start, count) {
    let squares = 0;
    for (let i = start; i < start + count; i++) squares += samples.readInt16LE(2 * i) ** 2;
    return Math.sqrt(squares / count);
  }
  for (let offset = 0; offset + 240 <= 52 * 800; offset += 240) {
    assert.ok(rms(offset, 240) > 500, `Audio dropout at sample ${offset}`);
  }
  assert.ok(rms(53 * 800, 41 * 800) < 10, 'the two tails without audio should be silent');
  assert.equal((await fs.readdir(dir)).length, 5);
});

test('replay falls back to software H.264 and preserves the completed output on abort', {
  skip: !available && 'FFmpeg and FFprobe must be on PATH', timeout: 30000,
}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-replay-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'source.mkv');
  const output = path.join(dir, 'replay.mp4');
  await ff(['-f', 'lavfi', '-i', 'color=red:s=160x90:r=30:d=1', '-c:v', 'mpeg4', file]);
  const spawn = childProcess.spawn;
  const { stdout: encoders } = await execFile(ffmpeg, ['-hide_banner', '-encoders'], { windowsHide: true });
  const softwareEncoder = /\blibx264\b/.test(encoders) ? 'libx264' : 'libopenh264';
  let software = false;
  const abort = new AbortController();
  let abortEncode = false;
  t.mock.method(childProcess, 'spawn', (binary, args, options) => {
    const videoEncoder = args.indexOf('-c:v');
    if (videoEncoder === -1) return spawn(binary, args, options);
    if (args[videoEncoder + 1] === softwareEncoder) {
      software = true;
      const child = spawn(binary, args, options);
      if (abortEncode) queueMicrotask(() => abort.abort());
      return child;
    }
    const unavailable = [...args];
    unavailable[videoEncoder + 1] = 'unavailable_test_encoder';
    return spawn(binary, unavailable, options);
  });
  delete require.cache[replayModule];
  const { encodeReplay } = require(replayModule);
  t.after(() => { delete require.cache[replayModule]; });

  const options = { ffmpeg, ffprobe, segments: [{ file, tailMs: 255 }], output, signal: abort.signal };
  assert.deepEqual(await encodeReplay(options), [267]);
  assert.ok(software);
  const completed = await fs.readFile(output);
  abortEncode = true;
  await assert.rejects(encodeReplay(options), { name: 'AbortError' });
  assert.deepEqual(await fs.readFile(output), completed);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['replay.mp4', 'source.mkv']);
});

test('replay cuts multiple POVs out of one buffer without crossing the requested end', {
  skip: !available && 'FFmpeg and FFprobe must be on PATH', timeout: 30000,
}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'fluent-slices-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'buffer.mkv');
  const output = path.join(dir, 'slices.mp4');
  await ff(['-f', 'lavfi', '-i', 'color=red:s=160x90:r=30:d=1',
    '-f', 'lavfi', '-i', 'color=blue:s=160x90:r=30:d=1',
    '-f', 'lavfi', '-i', 'color=lime:s=160x90:r=30:d=1',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=1',
    '-f', 'lavfi', '-i', 'sine=frequency=1100:r=48000:d=1',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=mono:d=1',
    '-filter_complex', '[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a][4:a][5:a]concat=n=3:v=0:a=1[a]',
    '-map', '[v]', '-map', '[a]', '-c:v', 'mpeg4', '-g', '90', '-c:a', 'pcm_s16le', file]);

  const spawn = childProcess.spawn;
  let sourceProbes = 0;
  t.mock.method(childProcess, 'spawn', (binary, args, options) => {
    if (binary === ffprobe && args.at(-1) === file) sourceProbes++;
    return spawn(binary, args, options);
  });
  delete require.cache[replayModule];
  const { encodeReplay } = require(replayModule);
  t.after(() => { delete require.cache[replayModule]; });
  const segments = [
    { file, tailMs: 255, endOffsetMs: 2010 },
    { file, tailMs: 255, endOffsetMs: 1010 },
  ];
  assert.deepEqual(await encodeReplay({ ffmpeg, ffprobe, segments, output }), [267, 266]);
  assert.equal(sourceProbes, 1);
  const frames = await ff(['-i', output, '-an', '-vf', 'crop=2:2', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-']);
  assert.equal(frames.length, 16 * 12);
  for (let index = 0; index < 16; index++) {
    const offset = index * 12;
    assert.ok(frames[offset + (index < 8 ? 0 : 2)] > 210, `Unexpected POV at frame ${index}`);
  }
  const samples = await ff(['-i', output, '-vn', '-ac', '1', '-af', 'atrim=end_sample=25600', '-f', 's16le', '-']);
  assert.equal(samples.length, 25600 * 2);
  function rms(start, end) {
    let squares = 0;
    for (let i = start; i < end; i++) squares += samples.readInt16LE(2 * i) ** 2;
    return Math.sqrt(squares / (end - start));
  }
  // Allow AAC pre-echo immediately before the cut, while ruling out a slice of the blue tone.
  assert.ok(rms(12160, 12800) < 100, 'Next POV audio leaked into the red slice');
  assert.ok(rms(12900, 24000) > 500, 'The blue slice lost its audio');
  await assert.rejects(encodeReplay({
    ffmpeg, ffprobe, output, segments: [{ file, tailMs: 100, endOffsetMs: 3000 }],
  }), /ends before any video/);
});

test('prepared replay join copies video packets at the original fps and joins AAC without gaps', {
  skip: !available && 'FFmpeg and FFprobe must be on PATH', timeout: 30000,
}, async t => {
  const { encodeReplay, joinReplay } = await import('../electron/replay-encode.cjs');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "fluent 回放 & ' POV-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const fps = 59, sampleRate = 48000;
  const segments = [];
  for (const [index, frequency] of [440, 910].entries()) {
    const raw = path.join(dir, `raw-${index}.mkv`);
    const file = path.join(dir, `prepared-${index}.mp4`);
    await ff(['-f', 'lavfi', '-i', `testsrc2=s=160x90:r=${fps}:d=1`,
      '-f', 'lavfi', '-i', `sine=frequency=${frequency}:r=${sampleRate}:d=1`,
      '-c:v', 'mpeg4', '-c:a', 'pcm_s16le', raw]);
    const [durationMs] = await encodeReplay({
      ffmpeg, ffprobe, segments: [{ file: raw, tailMs: index ? 355 : 170 }], output: file,
    });
    segments.push({ file, durationMs });
  }
  const output = path.join(dir, 'stitched.mp4');
  const args = { ffmpeg, ffprobe, segments: [segments[1], segments[0], segments[0]], output };
  assert.deepEqual(segments.map(segment => segment.durationMs), [169, 356]);
  assert.deepEqual(await joinReplay(args), [356, 169, 170]);

  const packets = async file => (await inspect(file, ['-select_streams', 'v:0', '-show_packets',
    '-show_entries', 'packet=pts,dts,duration,data_hash', '-show_data_hash', 'sha256'])).packets;
  const frameHashes = async file => (await ff(['-xerror', '-i', file, '-map', '0:v:0', '-f', 'framemd5', '-']))
    .toString().split('\n').filter(line => /^\d/.test(line)).map(line => line.split(',').at(-1).trim());
  const [first, second, joined] = await Promise.all([packets(segments[1].file), packets(segments[0].file), packets(output)]);
  const expected = [...first, ...second, ...second];
  assert.deepEqual(joined, expected.map(({ data_hash }, index) =>
    ({ pts: index * 1000, dts: index * 1000, duration: 1000, data_hash })));
  const [firstFrames, secondFrames, joinedFrames] = await Promise.all([
    frameHashes(segments[1].file), frameHashes(segments[0].file), frameHashes(output),
  ]);
  assert.deepEqual(joinedFrames, [...firstFrames, ...secondFrames, ...secondFrames]);

  const { streams } = await inspect(output, ['-show_streams']);
  assert.equal(streams[0].avg_frame_rate, '59/1');
  assert.equal(streams[0].r_frame_rate, '59/1');
  const boundary = frame => Math.round(frame * sampleRate / fps);
  const totalSamples = boundary(expected.length);
  assert.equal(Number(streams[1].duration_ts), totalSamples);
  const pcm = async (file, count) => {
    const bytes = await ff(['-i', file, '-vn', '-ac', '1', '-af', `atrim=end_sample=${count}`, '-f', 's16le', '-']);
    return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2);
  };
  const [firstAudio, secondAudio, joinedAudio] = await Promise.all([
    pcm(segments[1].file, boundary(first.length)), pcm(segments[0].file, boundary(second.length)),
    pcm(output, totalSamples),
  ]);
  assert.equal(joinedAudio.length, totalSamples);
  // Check phase and amplitude close to each cut so a duplicated AAC packet or missing samples fail.
  let startFrame = 0;
  for (const [frames, reference] of [[first, firstAudio], [second, secondAudio], [second, secondAudio]]) {
    const start = boundary(startFrame);
    startFrame += frames.length;
    const count = Math.min(reference.length, boundary(startFrame) - start);
    for (const window of [64, 1024, count - 320]) {
      let signal = 0, error = 0;
      for (let i = window; i < window + 256; i++) {
        signal += reference[i] ** 2;
        error += (joinedAudio[start + i] - reference[i]) ** 2;
      }
      assert.ok(error / signal < 0.03, `Audio differs near sample ${start + window}`);
    }
  }

  const completed = await fs.readFile(output);
  await assert.rejects(joinReplay({ ...args, segments: [{ ...segments[0], durationMs: 100 }] }), /duration does not match/);
  const missingAudio = path.join(dir, 'missing-audio.mp4');
  await ff(['-i', segments[0].file, '-c:v', 'copy', '-an', missingAudio]);
  await assert.rejects(joinReplay({ ...args, segments: [{ ...segments[0], file: missingAudio }] }),
    { message: 'Incompatible prepared replay clip: missing-audio.mp4' });
  const incompatible = path.join(dir, 'incompatible.mp4');
  const otherRate = path.join(dir, 'other-rate.mkv');
  await ff(['-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=30:d=0.5', '-c:v', 'mpeg4', otherRate]);
  const [durationMs] = await encodeReplay({
    ffmpeg, ffprobe, segments: [{ file: otherRate, tailMs: 200 }], output: incompatible,
  });
  await assert.rejects(joinReplay({ ...args, segments: [segments[0], { file: incompatible, durationMs }] }),
    /Incompatible video for replay stream copy/);
  await assert.rejects(joinReplay({ ...args, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(await fs.readFile(output), completed);
  assert.ok(!(await fs.readdir(dir)).some(file => file.startsWith('.replay-')));
  assert.deepEqual(await joinReplay({ ...args, segments: [segments[0]] }), [169]);
  assert.deepEqual(await fs.readFile(output), await fs.readFile(segments[0].file));
});
