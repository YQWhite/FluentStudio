const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');

const sampleRate = 48000;
const fastEncoders = new Map();

function run(binary, args, signal, capture = false) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, {
      signal, windowsHide: true, stdio: ['ignore', capture ? 'pipe' : 'ignore', 'pipe'],
    });
    let stdout = '', stderr = '', processError;
    child.stdout?.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.once('error', error => { processError = error; });
    // Wait for close so Windows has released the files before retrying or cleaning up.
    child.once('close', (code, killedBy) => {
      if (processError) reject(processError);
      else if (code === 0) resolve(stdout);
      else reject(new Error(`${path.basename(binary)} exited with ${code ?? killedBy}: ${stderr.trim()}`));
    });
  });
}

function ratio(value) {
  const [numerator, denominator = 1] = String(value).split('/').map(Number);
  const result = numerator / denominator;
  return Number.isFinite(result) && result > 0 ? result : 0;
}

async function probe(binary, file, args, signal) {
  return JSON.parse(await run(binary, ['-v', 'error', ...args, '-of', 'json', file], signal, true));
}

function streamEnd(stream, start) {
  const length = Number(stream.duration_ts) * ratio(stream.time_base) || Number(stream.duration);
  if (length > 0) return start + length;
  // Matroska stores the track's end timestamp in DURATION rather than stream.duration.
  const parts = stream.tags?.DURATION?.match(/^(\d+):(\d+):(\d+(?:\.\d+)?)$/);
  if (parts) return Number(parts[1]) * 3600 + Number(parts[2]) * 60 + Number(parts[3]);
  return NaN;
}

async function inspectClip(ffprobe, file, signal) {
  const { streams, format } = await probe(ffprobe, file, ['-show_streams', '-show_format'], signal);
  const video = streams.find(stream => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  if (!video?.width || !video?.height) throw new Error(`Replay clip has no video: ${file}`);
  const audio = streams.filter(stream => stream.codec_type === 'audio');
  // OBS records game audio on every enabled track. Use its primary mix once.
  const primaryAudio = audio.find(stream => stream.disposition?.default) ?? audio[0];
  const rate = ratio(video.avg_frame_rate) || ratio(video.r_frame_rate) || 30;
  const origin = Number(format.start_time) || 0;
  let start = Number(video.start_time ?? origin);
  if (!Number.isFinite(start)) start = origin;
  let end = streamEnd(video, start);
  let seekable = true;
  if (!(end > start)) {
    // Containers such as FLV can report a duration for the entire file, including audio.
    // Files without a track duration can also lack a reliable index for input seeking.
    seekable = false;
    const { packets = [] } = await probe(ffprobe, file, [
      '-select_streams', String(video.index), '-show_packets', '-show_entries', 'packet=pts_time,dts_time,duration_time',
    ], signal);
    let first = Infinity, last = -Infinity;
    for (const packet of packets) {
      const pts = Number(packet.pts_time ?? packet.dts_time);
      if (!Number.isFinite(pts)) continue;
      first = Math.min(first, pts);
      last = Math.max(last, pts + (Number(packet.duration_time) || 1 / rate));
    }
    if (Number.isFinite(last)) {
      start = first;
      end = last;
    } else {
      end = start + packets.length / rate;
    }
  }
  if (!(end > start)) throw new Error(`Replay clip has no video duration: ${file}`);

  const rotation = video.side_data_list?.find(side => Number.isFinite(side.rotation))?.rotation ?? 0;
  const sideways = Math.abs(rotation) % 180 === 90;
  return {
    file, origin, start, end, seekable, rate, video: video.index, audio: primaryAudio?.index,
    audioEnd: primaryAudio && streamEnd(primaryAudio, Number(primaryAudio.start_time ?? origin)),
    width: sideways ? video.height : video.width, height: sideways ? video.width : video.height,
  };
}

function buildTimeline(clips, fps, width, height) {
  const inputs = [], filters = [], durations = [];
  let totalFrames = 0;
  for (const [index, clip] of clips.entries()) {
    const end = clip.end - clip.endOffsetMs / 1000;
    const available = end - clip.start;
    if (!(available > 0)) throw new RangeError(`Replay slice ends before any video: ${clip.file}`);
    const tail = Math.min(available, clip.tailMs / 1000);
    const frames = Math.max(1, Math.round(tail * fps));
    const cut = Math.max(clip.start, end - (clip.endOffsetMs ? tail : frames / fps)) - clip.origin;
    // Seek near the cut, then let the filter retain the frame already on screen at the cut.
    const seek = clip.seekable ? Math.max(0, cut - Math.max(0.5, 2 / clip.rate)) : 0;
    const offset = cut - seek;
    const limit = end - clip.origin - seek;
    // Cut on the source timeline before fps can sample frames from the next POV.
    const videoTrim = clip.endOffsetMs ? `settb=AVTB,trim=end=${limit.toFixed(6)},` : '';
    const before = totalFrames;
    totalFrames += frames;
    // Round cumulative boundaries so neither the audio clock nor the returned markers drift.
    const samples = Math.round(totalFrames * sampleRate / fps) - Math.round(before * sampleRate / fps);
    durations.push(Math.round(totalFrames * 1000 / fps) - Math.round(before * 1000 / fps));

    inputs.push('-threads', '2', ...(seek ? ['-ss', seek.toFixed(6)] : []), '-i', clip.file);
    filters.push(
      `[${index}:${clip.video}]${videoTrim}setpts=PTS-(${offset.toFixed(6)})/TB,` +
      `fps=${fps}:start_time=0:round=up:eof_action=pass,` +
      `tpad=stop_mode=clone:stop=${frames},trim=end_frame=${frames},` +
      `scale=w='max(2,round(min(${width},${height}*dar)/2)*2)':` +
      `h='max(2,round(min(${height},${width}/dar)/2)*2)':flags=fast_bilinear,` +
      `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v${index}]`,
    );
    if (clip.audio === undefined || clip.audioEnd <= cut + clip.origin) {
      filters.push(`anullsrc=r=${sampleRate}:cl=stereo,atrim=end_sample=${samples}[a${index}]`);
    } else {
      const skip = Math.round(Math.max(0, offset) * sampleRate);
      const audioTrim = clip.endOffsetMs ? `atrim=end=${limit.toFixed(6)},` : '';
      const sampleTrim = clip.endOffsetMs ? `atrim=end_sample=${Math.round(limit * sampleRate)},` : '';
      filters.push(
        `[${index}:${clip.audio}]${audioTrim}aresample=${sampleRate}:ochl=stereo:async=1:first_pts=0,` +
        sampleTrim +
        `apad=whole_len=${skip + samples},atrim=start_sample=${skip}:end_sample=${skip + samples},` +
        `asetpts=PTS-STARTPTS[a${index}]`,
      );
    }
  }
  const videoLabels = clips.map((_, index) => `[v${index}]`).join('');
  const audioLabels = clips.map((_, index) => `[a${index}]`).join('');
  // Rebuild timestamps from the frame and sample counts to keep every cut continuous.
  filters.push(
    `${videoLabels}concat=n=${clips.length}:v=1:a=0[joinedVideo]`,
    `${audioLabels}concat=n=${clips.length}:v=0:a=1[joinedAudio]`,
    `[joinedVideo]settb=1/${fps},setpts=N[video]`,
    '[joinedAudio]asetpts=N/SR/TB[audio]',
  );
  return { inputs, filter: filters.join(';\n'), durations, totalFrames };
}

function encoders(width, height, fps, fast) {
  const bitrate = String(Math.max(1000000, Math.round(width * height * fps * 0.12)));
  const hardware = process.platform === 'win32' ? [
    ['-c:v', 'h264_nvenc', '-preset', 'p2', '-b:v', bitrate],
    ['-c:v', 'h264_qsv', '-preset', 'veryfast', '-b:v', bitrate, '-pix_fmt', 'nv12'],
    ['-c:v', 'h264_amf', '-quality', 'speed', '-b:v', bitrate],
    ['-c:v', 'h264_mf', '-hw_encoding', '1', '-b:v', bitrate],
  ] : [];
  const software = [
    ['-c:v', 'libx264', '-preset', fast ? 'ultrafast' : 'veryfast', '-crf', fast ? '25' : '20', '-threads:v', '6'],
    ['-c:v', 'libopenh264', '-b:v', bitrate],
  ];
  if (process.platform === 'win32') software.push(['-c:v', 'h264_mf', '-b:v', bitrate]);
  return [...hardware, ...software];
}

// 同一录制文件可提供多个剪辑区间，只探测一次。优先尝试硬编，输出须通过帧数和音频时长校验。
async function encodeReplay({ ffmpeg, ffprobe, segments, output, signal, fast = false }) {
  signal?.throwIfAborted();
  if (!Array.isArray(segments) || !segments.length) throw new TypeError('Replay needs at least one clip');
  for (const segment of segments) {
    if (!segment?.file || !Number.isFinite(segment.tailMs) || segment.tailMs <= 0) {
      throw new TypeError('Each replay clip needs a file and positive tailMs');
    }
    if (segment.endOffsetMs !== undefined && (!Number.isFinite(segment.endOffsetMs) || segment.endOffsetMs < 0)) {
      throw new TypeError('Replay endOffsetMs must be a nonnegative number');
    }
  }
  const sources = new Map();
  const clips = await Promise.all(segments.map(async ({ file, tailMs, endOffsetMs = 0 }) => {
    const localFile = path.resolve(file);
    if (!sources.has(localFile)) sources.set(localFile, inspectClip(ffprobe, localFile, signal));
    return { ...await sources.get(localFile), tailMs, endOffsetMs };
  }));
  const fps = fast ? 30 : Math.min(60, Math.max(1, Math.round(Math.max(...clips.map(clip => clip.rate)))));
  const width = fast ? 1280 : Math.max(2, clips[0].width & ~1);
  const height = fast ? 720 : Math.max(2, clips[0].height & ~1);
  const { inputs, filter, durations, totalFrames } = buildTimeline(clips, fps, width, height);

  const destination = path.resolve(output);
  signal?.throwIfAborted();
  const temporary = await fs.mkdtemp(path.join(path.dirname(destination), '.replay-'));
  try {
    const graph = path.join(temporary, 'concat.txt');
    const encoded = path.join(temporary, 'replay.mp4');
    await fs.writeFile(graph, filter, { signal });
    const failures = [];
    const choices = encoders(width, height, fps, fast);
    const preferred = fast && fastEncoders.get(ffmpeg);
    if (preferred) choices.sort((a,b) => Number(b[1] === preferred) - Number(a[1] === preferred));
    for (const encoder of choices) {
      try {
        await run(ffmpeg, [
          '-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror', '-y', '-filter_complex_threads', '2',
          ...inputs, '-filter_complex_script', graph, '-map', '[video]', '-map', '[audio]',
          '-map_metadata', '-1', '-map_chapters', '-1', '-r:v', String(fps),
          '-fps_mode:v', 'cfr', '-pix_fmt', 'yuv420p',
          ...encoder, '-bf', '0', '-g', String(fps * (fast ? 1 : 2)), '-c:a', 'aac', '-b:a', fast ? '128k' : '192k',
          '-video_track_timescale', String(fps * 1000), '-movie_timescale', String(fps * sampleRate),
          '-movflags', '+faststart', '-f', 'mp4', encoded,
        ], signal);
        const { streams } = await probe(ffprobe, encoded, ['-show_streams'], signal);
        const video = streams.find(stream => stream.codec_type === 'video');
        const audio = streams.find(stream => stream.codec_type === 'audio');
        if (video?.codec_name !== 'h264' || Number(video.nb_frames) !== totalFrames ||
            Number(video.duration_ts) !== totalFrames * 1000) {
          throw new Error(`Expected ${totalFrames} H.264 frames at ${fps} fps, got ${video?.nb_frames} frames lasting ${video?.duration}s`);
        }
        if (audio?.codec_name !== 'aac' || Number(audio.duration_ts) !== Math.round(totalFrames * sampleRate / fps)) {
          throw new Error('Encoded replay does not contain the expected AAC timeline');
        }
      } catch (error) {
        signal?.throwIfAborted();
        if (error.code) throw error;
        failures.push(`${encoder[1]}: ${error.message}`);
        continue;
      }
      signal?.throwIfAborted();
      await fs.rename(encoded, destination);
      if (fast) fastEncoders.set(ffmpeg, encoder[1]);
      return durations;
    }
    throw new Error(`Could not encode H.264/AAC replay MP4.\n${failures.join('\n')}`);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
}

const videoCopyFields = [
  'extradata_hash', 'width', 'height', 'pix_fmt', 'sample_aspect_ratio', 'time_base',
  'color_range', 'color_space', 'color_transfer', 'color_primaries', 'chroma_location', 'field_order',
];

async function inspectPreparedClip(ffprobe, file, signal) {
  const { streams, format } = await probe(ffprobe, file, [
    '-show_streams', '-show_format', '-show_data_hash', 'sha256',
  ], signal);
  const [video, audio] = streams;
  const fps = ratio(video?.avg_frame_rate);
  const frames = Number(video?.nb_frames);
  const samples = Math.round(frames * sampleRate / fps);
  if (streams.length !== 2 || Number(format.start_time) !== 0 ||
      video?.codec_name !== 'h264' || video.codec_tag_string !== 'avc1' || !video.extradata_hash ||
      video.start_pts !== 0 || video.has_b_frames !== 0 || video.disposition?.attached_pic ||
      video.side_data_list?.length || !Number.isInteger(fps) || fps < 1 || fps > 60 ||
      !Number.isSafeInteger(frames) || frames < 1 || ratio(video.time_base) !== 1 / (fps * 1000) ||
      Number(video.duration_ts) !== frames * 1000 ||
      audio?.codec_name !== 'aac' || audio.start_pts !== 0 || Number(audio.sample_rate) !== sampleRate ||
      audio.channel_layout !== 'stereo' || ratio(audio.time_base) !== 1 / sampleRate ||
      Number(audio.duration_ts) !== samples) {
    throw new Error(`Incompatible prepared replay clip: ${path.basename(file)}`);
  }
  return { file, video, fps, frames, samples };
}

function concatFileLine(file) {
  if (/[\r\n]/.test(file)) throw new Error('Replay clip paths cannot contain line breaks');
  const filename = process.platform === 'win32' ? file.replaceAll('\\', '/') : file;
  return `file 'file:${filename.replaceAll("'", "'\\''")}'`;
}

// 已准备片段须共享同一视频编码参数和时基，满足条件时可直接拼接视频流，只重编码音频。
async function joinReplay({ ffmpeg, ffprobe, segments, output, signal, fast = false }) {
  signal?.throwIfAborted();
  if (!Array.isArray(segments) || !segments.length) throw new TypeError('Replay needs at least one clip');
  for (const segment of segments) {
    if (typeof segment?.file !== 'string' || !segment.file ||
        !Number.isFinite(segment.durationMs) || segment.durationMs <= 0) {
      throw new TypeError('Each prepared replay clip needs a file and positive durationMs');
    }
  }
  const sources = new Map();
  const clips = await Promise.all(segments.map(async ({ file, durationMs }) => {
    const localFile = path.resolve(file);
    if (!sources.has(localFile)) sources.set(localFile, inspectPreparedClip(ffprobe, localFile, signal));
    const clip = await sources.get(localFile);
    if (Math.round(clip.frames * 1000 / clip.fps) !== durationMs) {
      throw new Error(`Prepared replay duration does not match its video: ${path.basename(localFile)}`);
    }
    return clip;
  }));
  const first = clips[0];
  const { fps } = first;
  const durations = [], concat = ['ffconcat version 1.0'];
  const audioInputs = [], audioFilters = [], audioLabels = [];
  let totalFrames = 0;
  for (const [index, clip] of clips.entries()) {
    if (clip.fps !== fps || videoCopyFields.some(field => clip.video[field] !== first.video[field])) {
      throw new Error(`Incompatible video for replay stream copy: ${path.basename(clip.file)}`);
    }
    const before = totalFrames;
    totalFrames += clip.frames;
    durations.push(Math.round(totalFrames * 1000 / fps) - Math.round(before * 1000 / fps));
    if (clips.length === 1) continue;

    // The demuxer uses microseconds. Round cumulative boundaries before taking each difference.
    const micros = Math.round(totalFrames * 1e6 / fps) - Math.round(before * 1e6 / fps);
    concat.push(concatFileLine(clip.file), `duration ${(micros / 1e6).toFixed(6)}`);
    audioInputs.push('-vn', '-i', clip.file);
    const samples = Math.round(totalFrames * sampleRate / fps) - Math.round(before * sampleRate / fps);
    // MP4 removes each AAC encoder's priming on decode. Trim its trailing padding, then join PCM.
    const padding = samples > clip.samples ? `,apad=whole_len=${samples}` : '';
    audioFilters.push(
      `[${index + 1}:a:0]atrim=end_sample=${Math.min(samples, clip.samples)}${padding},asetpts=N/SR/TB[a${index}]`,
    );
    audioLabels.push(`[a${index}]`);
  }

  const destination = path.resolve(output);
  signal?.throwIfAborted();
  const temporary = await fs.mkdtemp(path.join(path.dirname(destination), '.replay-'));
  try {
    const joined = path.join(temporary, 'replay.mp4');
    if (clips.length === 1) {
      await fs.copyFile(first.file, joined);
    } else {
      const playlist = path.join(temporary, 'video.ffconcat');
      const graph = path.join(temporary, 'audio.txt');
      audioFilters.push(`${audioLabels.join('')}concat=n=${clips.length}:v=0:a=1,asetpts=N/SR/TB[audio]`);
      await fs.writeFile(playlist, concat.join('\n') + '\n', { signal });
      await fs.writeFile(graph, audioFilters.join(';\n'), { signal });
      // Preserve the video's zero timestamp when the AAC encoder emits negative priming timestamps.
      await run(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-xerror', '-y', '-filter_complex_threads', '2', '-copyts',
        '-f', 'concat', '-safe', '0', '-auto_convert', '0', '-protocol_whitelist', 'file', '-an', '-i', playlist,
        ...audioInputs, '-filter_complex_script', graph, '-map', '0:v:0', '-map', '[audio]',
        '-map_metadata', '-1', '-map_chapters', '-1', '-c:v', 'copy', '-c:a', 'aac', '-b:a', fast ? '128k' : '192k',
        '-avoid_negative_ts', 'disabled',
        '-video_track_timescale', String(fps * 1000), '-movie_timescale', String(fps * sampleRate),
        '-movflags', '+faststart', '-f', 'mp4', joined,
      ], signal);
      const checked = await inspectPreparedClip(ffprobe, joined, signal);
      if (checked.frames !== totalFrames || checked.fps !== fps) throw new Error('Joined replay has the wrong video timeline');
    }
    signal?.throwIfAborted();
    await fs.rename(joined, destination);
    return durations;
  } finally {
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
}

module.exports = { encodeReplay, joinReplay };
