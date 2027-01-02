const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { promisify } = require('node:util');
const { gzip } = require('node:zlib');
const { createPresentFps } = require('./present-fps.cjs');

const compress = promisify(gzip);
const interval = 250;
const maxTime = 30 * 60 * 1000;
const maxReportBytes = 1024 * 1024;
const maxEncodedBytes = 700000;
const maxLogicalCores = 256;
const gpuQuery = `
  $engines = Get-CimInstance -Query "SELECT Name,UtilizationPercentage FROM Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine"
  $groups = @{}
  foreach ($engine in $engines) {
    if ($engine.Name -match '^pid_[0-9]+_(.*)$') {
      $key = $Matches[1]
      $groups[$key] += [double] $engine.UtilizationPercentage
    }
  }
  if ($groups.Count) { ($groups.Values | Measure-Object -Maximum).Maximum }
`;

function windowsGpuUsage() {
  if (process.platform !== 'win32') return Promise.resolve(null);
  const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise(resolve => {
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(gpuQuery, 'utf16le').toString('base64')],
      { windowsHide: true, timeout: 3500, maxBuffer: 4096 }, (error, stdout) => {
        const value = Number(stdout.trim());
        resolve(error || !stdout.trim() || !Number.isFinite(value) ? null : Math.min(100, Math.max(0, value)));
      });
  });
}

function cpuTimes(cpus = os.cpus()) {
  return cpus.map(({ times }) => ({
    idle: times.idle,
    total: times.user + times.nice + times.sys + times.idle + times.irq,
  }));
}

const rounded = (value, max) => Number.isFinite(value) ? Math.round(Math.min(max, Math.max(0, value)) * 10) / 10 : null;

async function encodeReport(report) {
  for (;;) {
    const bytes = Buffer.from(JSON.stringify(report));
    if (bytes.length <= maxReportBytes - 4096) {
      const encoded = (await compress(bytes)).toString('base64');
      if (encoded.length <= maxEncodedBytes) return encoded;
    }
    if (!report.cpuCores?.length) throw new Error('Diagnostic report exceeds size limit');
    // Thin per-core readings only on unusually large reports. Preserve the existing time series.
    report.cpuCores = report.cpuCores.filter((_, index) => index % 2 === 1);
  }
}

function createPerformanceDiagnostics({ dataDir, version, getUser, service, getHardware, upload, presentMon, onChange = () => {}, gpuUsage = windowsGpuUsage }) {
  const pendingPath = path.join(dataDir, 'performance-diagnostics-pending.json');
  let session, pending, uploadPromise;
  let phase = 'idle', reportId = '', error = '';
  try {
    const value = JSON.parse(fs.readFileSync(pendingPath, 'utf8'));
    if (typeof value.owner === 'string' && typeof value.data === 'string' && value.data.length <= maxEncodedBytes &&
        Date.now() - value.createdAt < 7 * 86400000) pending = value;
    else fs.rmSync(pendingPath, { force: true });
  } catch {}
  if (pending) phase = 'failed';
  let timer, hardwareTimer;
  const stopTimers = () => { clearInterval(timer); clearInterval(hardwareTimer); };
  const state = () => ({
    phase, count: session?.samples.length ?? 0, frameCapture: session?.fps.status(),
    reportId, error, canRetry: !!pending && pending.owner === getUser(),
  });
  function set(next, failure = '') {
    phase = next;
    error = failure;
    onChange();
    return state();
  }
  function discard() {
    if (phase === 'uploading' || session) return state();
    fs.rmSync(pendingPath, { force: true });
    pending = undefined;
    reportId = '';
    return set('idle');
  }
  async function retry() {
    if (uploadPromise) return uploadPromise;
    if (!pending || getUser() !== pending.owner) return set('failed', '请使用采集时登录的账号上传。');
    const report = pending;
    set('uploading');
    uploadPromise = (async () => {
      try {
        const result = await upload(report.data);
        fs.rmSync(pendingPath, { force: true });
        pending = undefined;
        reportId = result.id;
        return set('uploaded');
      } catch (issue) {
        return set('failed', issue?.message || '上传未完成，请重试。');
      } finally { uploadPromise = undefined; }
    })();
    return uploadPromise;
  }
  // 先解除采样并将报告绑定到采集账号，再写入本地待上传文件，便于上传失败后重试。
  async function finish() {
    if (!session) return uploadPromise || state();
    const current = session;
    session = undefined;
    stopTimers();
    current.loop.disable();
    current.fps.stop();
    service.setDiagnosticsActive(false);
    if (!current.samples.length) return set('idle', '没有采集到实战数据。');
    set('uploading');
    try {
      const samples = current.samples;
      const report = {
        id: crypto.randomUUID(), version, createdAt: current.createdAt,
        durationMs: samples.at(-1)[0], platform: process.platform,
        hardware: { ...current.hardware, frameCapture: current.fps.status(), ...(current.sourceKind ? { sourceKind: current.sourceKind } : {}) }, samples,
        ...(current.cpuCores.length ? { cpuCores: current.cpuCores } : {}),
      };
      pending = { owner: current.owner, createdAt: current.createdAt, data: await encodeReport(report) };
      const temporary = pendingPath + '.tmp';
      try {
        fs.writeFileSync(temporary, JSON.stringify(pending), { mode: 0o600 });
        fs.renameSync(temporary, pendingPath);
      } finally { fs.rmSync(temporary, { force: true }); }
      return retry();
    } catch {
      return set('failed', '暂未保存诊断报告，请重试上传。');
    }
  }
  // 会话先等待实战数据再记录样本，账号切换或超过采集时限时自动结束。
  function start() {
    const owner = getUser();
    if (!owner) return set('idle', '请先登录账号再开启性能诊断。');
    if (session || uploadPromise || phase === 'uploading') return state();
    if (pending) return set('failed', '请先处理上一次未上传的报告。');
    const cpus = os.cpus();
    const current = {
      owner, createdAt: Date.now(), start: performance.now(), samples: [], cpuCores: [], cpu: null, ram: null, gpu: null, sourceKind: null,
      hardware: { cpu: cpus[0]?.model.trim(), logicalCores: cpus.length, ramBytes: os.totalmem(), os: os.release(), arch: process.arch },
      loop: monitorEventLoopDelay({ resolution: 20 }),
      fps: createPresentFps(presentMon, { onStatus: () => { if (session === current) onChange(); } }),
    };
    let priorCpu = cpuTimes(cpus), perCore, samplingGpu = false, lastGsiSequence = -1;
    current.loop.enable();
    session = current;
    service.setDiagnosticsActive(true);
    void Promise.resolve().then(getHardware).then(hardware => Object.assign(current.hardware, hardware)).catch(() => {});
    const sampleHardware = () => {
      const next = cpuTimes();
      let total = 0, idle = 0;
      if (next.length === current.hardware.logicalCores && next.length === priorCpu.length) {
        perCore = next.map((cpu, index) => {
          const ticks = cpu.total - priorCpu[index].total;
          const idleTicks = cpu.idle - priorCpu[index].idle;
          if (ticks <= 0 || idleTicks < 0 || idleTicks > ticks) return null;
          total += ticks;
          idle += idleTicks;
          return Math.round(100 * (ticks - idleTicks) / ticks);
        }).slice(0, maxLogicalCores);
      } else {
        perCore = undefined;
      }
      current.cpu = total ? rounded(100 * (total - idle) / total, 100) : null;
      priorCpu = next;
      current.ram = rounded(100 * (1 - os.freemem() / current.hardware.ramBytes), 100);
      if (!samplingGpu && service.readDiagnostics()?.live) {
        samplingGpu = true;
        void gpuUsage().then(gpu => { current.gpu = gpu; }).catch(() => { current.gpu = null; }).finally(() => { samplingGpu = false; });
      }
    };
    hardwareTimer = setInterval(sampleHardware, 1500);
    timer = setInterval(() => {
      const elapsed = Math.round(performance.now() - current.start);
      if (elapsed >= maxTime || current.owner !== getUser()) { void finish(); return; }
      const value = service.readDiagnostics();
      if (!value?.live) {
        perCore = undefined;
        current.loop.reset();
        if (phase !== 'waiting') set('waiting');
        return;
      }
      const source = value.source;
      if (source?.kind) current.sourceKind = source.kind;
      current.fps.start();
      const delay = current.loop.count ? rounded(current.loop.max / 1e6 - 20, 60000) : null;
      current.loop.reset();
      const gsiGap = value.sequence === lastGsiSequence ? null : rounded(value.gsiGap, 60000);
      lastGsiSequence = value.sequence;
      current.samples.push([
        elapsed, gsiGap, source?.fps ?? null, source?.drawMs ?? null, source?.rafGap ?? null,
        current.cpu, current.ram, current.gpu, current.fps.sample(), delay, Math.min(100, value.sourceCount),
        source?.rafFps ?? null, rounded(value.gsiAge, 60000), rounded(value.gsiWork, 5000),
      ]);
      if (perCore?.some(value => value !== null)) current.cpuCores.push([elapsed, ...perCore]);
      perCore = undefined;
      if (phase !== 'recording' || current.samples.length % 20 === 0) set('recording');
    }, interval);
    set('waiting');
    current.fps.request();
    return state();
  }
  return { state, start, finish, retry, discard };
}

module.exports = { createPerformanceDiagnostics };
