const { launchElevatedCapture } = require('./present-elevation.cjs');

function createPresentFps(executable, { launch = launchElevatedCapture, onStatus = () => {} } = {}) {
  let capture, attempted = false, index;
  const records = new Map();
  let status = 'unavailable';
  const update = next => {
    if (next === status || status === 'available') return;
    status = next;
    onStatus(status);
  };
  // 按 CSV 表头定位字段，并按进程与交换链分别保留帧间隔。
  function ingest(line, now = performance.now()) {
    const columns = line.split(',');
    const application = columns[0].trim().toLowerCase();
    if (application === 'application') {
      const header = columns.map(column => column.trim().toLowerCase());
      index = ['processid', 'swapchainaddress', 'msbetweenpresents'].map(name => header.indexOf(name));
      return;
    }
    if (!index || index.includes(-1) || application !== 'cs2.exe') return;
    const delta = Number(columns[index[2]]);
    if (!(delta > 0 && delta <= 2000)) return;
    const key = columns[index[0]] + ':' + columns[index[1]];
    if (!records.has(key) && records.size >= 24) records.delete(records.keys().next().value);
    const samples = records.get(key) || [];
    samples.push({ now, delta });
    if (samples.length > 512) samples.shift();
    records.set(key, samples);
  }
  function request() {
    if (!executable || attempted) return;
    attempted = true;
    try { capture = launch(executable, { onLine: ingest, onStatus: update }); }
    catch { update('unavailable'); }
  }
  // 从近期仍在提交帧的交换链中选样本最多的一条，避免把不同交换链的帧混在一起计算。
  function sample(now = performance.now()) {
    let fps = null, largest = 0;
    for (const [key, samples] of records) {
      const recent = samples.filter(item => now - item.now <= 1000);
      if (recent.length) records.set(key, recent);
      else records.delete(key);
      if (recent.length < 3 || recent.length <= largest || now - recent.at(-1).now > 500) continue;
      largest = recent.length;
      fps = Math.min(2000, Math.round(10000 * recent.length / recent.reduce((sum, item) => sum + item.delta, 0)) / 10);
    }
    if (fps !== null) update('available');
    return fps;
  }
  return { request, start: () => capture?.begin(), sample, stop: () => capture?.close(), status: () => status };
}

module.exports = { createPresentFps };
