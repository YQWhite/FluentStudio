const metrics = [
  ['GSI 到包间隔', 'ms'], ['小地图帧率', 'FPS'], ['小地图绘制耗时', 'ms'],
  ['浏览器帧间隔', 'ms'], ['CPU 占用', '%'], ['内存占用', '%'],
  ['GPU 占用', '%'], ['游戏帧率', 'FPS'], ['服务端事件循环延迟', 'ms'],
  ['HUD 输出源数量', '个'], ['浏览器动画帧率', 'FPS'], ['等待下一次 GSI 的时间', 'ms'],
  ['GSI 处理耗时', 'ms'],
];
const summaryMetrics = [
  ['gsiP95', 'GSI 间隔 P95', 'ms'], ['radarAvg', '小地图平均帧率', 'FPS'],
  ['rafP95', '浏览器帧间隔 P95', 'ms'], ['cpuPeak', 'CPU 峰值', '%'], ['gpuPeak', 'GPU 峰值', '%'],
];
const palette = ['#d9f469', '#78d4ff', '#ffb988', '#ddaaff', '#72e4c5', '#ff91ad'];
const finite = Number.isFinite;
const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 });
const format = (value, unit = '') => finite(value) ? number.format(value) + (unit === '%' ? '%' : unit ? ' ' + unit : '') : '—';
const timeNumber = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 });
const elapsed = (ms) => finite(ms) ? timeNumber.format(ms / 1000) + ' 秒' : '—';
const timestamp = (value) => {
  const time = new Date(value ?? NaN);
  return finite(time.getTime()) ? time.toLocaleString('zh-CN', { hour12: false }) : '时间未知';
};
const dateOrder = (value) => new Date(value ?? NaN).getTime() || 0;
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const escapeText = (value) => {
  if (Array.isArray(value)) return value.length ? value.map(escapeText).join(' / ') : '—';
  if (value && typeof value === 'object') {
    return Object.entries(value).map(([key, item]) => escape(key) + ' ' + escapeText(item)).join(' · ') || '—';
  }
  return escape(value ?? '—') || '—';
};
const status = (message) => `<p class="diag-state muted" role="status">${escape(message)}</p>`;

function details(entry) {
  const report = entry.report || entry.record;
  const hw = report.hardware || {};
  const facts = [
    ['客户端', [report.version, report.platform].filter(Boolean).join(' · ')],
    ['采集时长', elapsed(report.durationMs ?? NaN)],
    ['样本数', format(report.sampleCount ?? report.samples?.length)],
    ['CPU', hw.cpu], ['GPU', hw.gpu], ['逻辑核心', hw.logicalCores],
    ['内存', finite(hw.ramBytes) ? format(hw.ramBytes / 2 ** 30, 'GiB') : hw.ramBytes],
    ['系统', hw.os], ['架构', hw.arch], ['显示设备', hw.display], ['驱动', hw.drivers],
    ['CS2 帧率采集', ({ available: '已取得数据', waiting: '没有取得有效帧', requesting: '未完成 Windows 授权', cancelled: '已取消 Windows 授权', permission: 'Windows 性能跟踪权限不足', unavailable: '不可用' })[hw.frameCapture]],
    ['HUD 采样来源', ({ obs: 'OBS 浏览器源', native: '客户端透明遮罩', browser: '独立浏览器窗口' })[hw.sourceKind]],
    ['报告 ID', report.id],
  ];
  return `<article class="diag-detail">
    <div class="diag-report-header">
      <h3><i data-color="${entry.index}"></i>${escape(entry.label)}</h3>
      <a class="button secondary small" href="/api/diagnostics/${escape(encodeURIComponent(report.id))}/download">下载报告</a>
    </div>
    <div class="diag-summary">${summaryMetrics.map(([key, label, unit]) => `<div><span>${label}</span><strong>${format(report.summary?.[key], unit)}</strong></div>`).join('')}</div>
    <details><summary>设备与报告信息</summary>
      <dl class="diag-facts">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${escapeText(value)}</dd></div>`).join('')}</dl>
    </details>
    <details class="diag-raw"><summary>原始日志</summary><pre tabindex="0" aria-label="原始诊断报告"></pre></details>
  </article>`;
}

// 采样按相对时间排序。报告采集区间外不提供读数，避免光标沿用边界采样。
function nearestSample(samples, time) {
  if (!samples.length || time < samples[0][0] || time > samples.at(-1)[0]) return undefined;
  let low = 0;
  let high = samples.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (samples[middle][0] < time) low = middle + 1;
    else high = middle;
  }
  return low && time - samples[low - 1][0] < samples[low][0] - time ? samples[low - 1] : samples[low];
}

// A finite plateau has one extremum only when the slopes on both sides reverse.
function extremaTimes(samples, column) {
  const times = [];
  let start = 0;
  let previousSlope = 0;
  for (let end = 1; end < samples.length; end++) {
    const current = samples[end - 1][column];
    const next = samples[end][column];
    if (finite(current) && finite(next) && next === current) continue;
    const slope = finite(current) && finite(next) ? Math.sign(next - current) : 0;
    if (slope && previousSlope === -slope) times.push(samples[(start + end - 1) >>> 1][0]);
    start = end;
    previousSlope = slope;
  }
  return times;
}

function nearestExtremum(times, time) {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (times[middle] < time) low = middle + 1;
    else high = middle;
  }
  const before = times[low - 1] ?? -Infinity;
  const after = times[low] ?? Infinity;
  return time - before < after - time ? before : after;
}

function rawText(report) {
  const entries = Object.entries(report).map(([key, value]) => {
    const formatted = (key === 'samples' || key === 'cpuCores') && value.length
      ? '[\n    ' + value.map(row => JSON.stringify(row)).join(',\n    ') + '\n  ]'
      : JSON.stringify(value, null, 2).replaceAll('\n', '\n  ');
    return '  ' + JSON.stringify(key) + ': ' + formatted;
  });
  return '{\n' + entries.join(',\n') + '\n}';
}

// 多份报告按各自的采集经过时间对齐。切换逻辑核心时重建图表并保留光标位置。
function createTimeline(root, series, signal, selection = { core: 0, time: 0 }) {
  const end = Math.max(0, ...series.map(({ report, samples }) => Math.max(
    finite(report.durationMs) ? report.durationMs : 0, samples.at(-1)?.[0] ?? 0,
  )));
  const axisEnd = Math.max(1, Math.ceil(end));
  const logicalCount = Math.max(0, ...series.map(({ report }) => report.cpuCores?.[0]?.length - 1 || 0));
  const coreSeries = series.map(item => ({ ...item, samples: item.report.cpuCores ?? [] }));
  const definitions = metrics.map(([label, unit], index) => ({ label, unit, column: index + 1, data: series }));
  definitions.splice(5, 0, { label: '每个逻辑处理器的占用', unit: '%', column: selection.core + 1, data: coreSeries, core: true });
  const shown = definitions.map((metric) => {
    const { unit, column, data } = metric;
    let max = 0;
    let present = false;
    for (const { samples } of data) {
      for (const sample of samples) {
        if (!finite(sample[column])) continue;
        present = true;
        max = Math.max(max, sample[column]);
      }
    }
    return { ...metric, present, max: Math.max(1, unit === '%' ? 100 : 0, max) };
  });
  if (!shown.some((metric) => metric.present)) {
    root.innerHTML = status('所选报告没有可绘制的采样数据。');
    return;
  }
  root.innerHTML = `<section class="panel diag-timeline">
    <div class="panel-heading"><h2>采样时间轴</h2></div>
    <div class="diag-timeline-body">
      <ul class="diag-legend" aria-label="图例">${series.map(({ index, label }) => `<li><i data-color="${index}"></i>${escape(label)}</li>`).join('')}</ul>
      <label class="diag-range">距采集开始 <output>${elapsed(0)}</output><input aria-label="采集经过时间" type="range" min="0" max="${axisEnd}" step="1" value="0"></label>
      <div class="diag-charts">${shown.map(({ label, unit, present, max, core }) => `<section class="diag-chart">
        <div class="diag-chart-header"><h3>${label} <span>${unit}</span></h3>
        ${core && logicalCount ? `<select class="diag-core-picker" aria-label="选择逻辑处理器">${Array.from({ length: logicalCount }, (_, index) =>
          `<option value="${index}"${selection.core === index ? ' selected' : ''}>CPU ${index}</option>`).join('')}</select>` : ''}</div>
        ${present ? `<div class="diag-plot-row"><div class="diag-y" aria-hidden="true"><span>${format(max)}</span><span>0</span></div>
          <div class="diag-plot"><canvas aria-hidden="true"></canvas><b aria-hidden="true"></b></div></div>
          <div class="diag-x" aria-hidden="true"><span>0 秒</span><span>${elapsed(axisEnd / 2)}</span><span>${elapsed(axisEnd)}</span></div>` : '<p class="diag-missing">未采集到此指标</p>'}
        <ul class="diag-readings" aria-label="${label}游标读数"></ul>
      </section>`).join('')}</div>
    </div></section>`;
  const slider = root.querySelector('input');
  const output = root.querySelector('output');
  const corePicker = root.querySelector('.diag-core-picker');
  const charts = [...root.querySelectorAll('.diag-chart')].map((element, i) => {
    const readings = element.querySelector('.diag-readings');
    readings.innerHTML = series.map(({ index, label }) => `<li title="${escape(label)}"><i data-color="${index}"></i><span class="diag-sr">${escape(label)} </span><strong>—</strong></li>`).join('');
    const metric = shown[i];
    const extrema = metric.data.flatMap(({ samples }) => extremaTimes(samples, metric.column)).sort((a, b) => a - b);
    const plot = element.querySelector('.diag-plot');
    return { ...metric, plot, cursor: plot?.querySelector('b'), extrema, readings: [...readings.querySelectorAll('strong')] };
  });
  // 缺失采样会断开折线，避免在采集间隙插值或显示零值。
  const draw = (plot, { column, max, data }) => {
    const width = plot.clientWidth;
    const height = plot.clientHeight;
    if (!width || !height) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const canvas = plot.querySelector('canvas');
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(ratio, ratio);
    ctx.strokeStyle = '#384043';
    ctx.beginPath();
    for (const portion of [0, 0.25, 0.5, 0.75, 1]) {
      const y = 1 + portion * (height - 2);
      ctx.moveTo(0, y);
      ctx.lineTo(width, y);
    }
    for (const portion of [0, 0.5, 1]) {
      const x = 1 + portion * (width - 2);
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
    }
    ctx.stroke();
    ctx.lineWidth = 1.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const { color, samples } of data) {
      ctx.strokeStyle = color;
      ctx.beginPath();
      let connected = false;
      for (const row of samples) {
        const value = row[column];
        if (!finite(value)) {
          connected = false;
          continue;
        }
        const x = 1 + row[0] / axisEnd * (width - 2);
        const y = height - 1 - Math.max(0, value) / max * (height - 2);
        if (connected) ctx.lineTo(x, y);
        else {
          ctx.moveTo(x, y);
          ctx.lineTo(x + 0.1, y);
        }
        connected = true;
      }
      ctx.stroke();
    }
  };
  const plots = new Map(charts.filter(({ plot }) => plot).map((chart) => [chart.plot, chart]));
  const controller = new AbortController();
  const events = { signal: controller.signal };
  const resize = new ResizeObserver((entries) => {
    for (const { target } of entries) draw(target, plots.get(target));
  });
  const updateCursor = (time) => {
    selection.time = time;
    slider.value = time;
    slider.setAttribute('aria-valuetext', elapsed(time));
    output.value = elapsed(time);
    const rows = series.map(({ samples }) => nearestSample(samples, time));
    for (const { cursor, column, unit, readings, core } of charts) {
      if (cursor) cursor.style.left = `calc(1px + (100% - 2px) * ${time / axisEnd})`;
      const atTime = core ? coreSeries.map(({ samples }) => nearestSample(samples, time)) : rows;
      readings.forEach((reading, index) => { reading.textContent = format(atTime[index]?.[column], unit); });
    }
  };
  function bindDrag(element, extrema, inset) {
    let drag;
    element.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      if (element === slider) slider.focus({ preventScroll: true });
      drag = { id: event.pointerId, x: event.clientX, moved: false };
      element.setPointerCapture(event.pointerId);
    }, events);
    element.addEventListener('pointermove', (event) => {
      if (event.pointerId !== drag?.id || !(event.buttons & 1)) return;
      if (!drag.moved && Math.abs(event.clientX - drag.x) < 3) return;
      drag.moved = true;
      const box = element.getBoundingClientRect();
      const width = Math.max(1, box.width - 2 * inset);
      const time = Math.min(axisEnd, Math.max(0, (event.clientX - box.left - inset) / width * axisEnd));
      const point = nearestExtremum(extrema, time);
      // Keep the snap zone in screen pixels, independent of the length of the report.
      updateCursor(Math.round(Math.abs(time - point) * width / axisEnd <= 5 ? point : time));
    }, events);
    element.addEventListener('lostpointercapture', (event) => {
      if (drag?.id === event.pointerId) drag = undefined;
    }, events);
  }
  for (const [plot, chart] of plots) {
    resize.observe(plot);
    bindDrag(plot, chart.extrema, 1);
  }
  const allExtrema = [...new Set(charts.flatMap(({ extrema }) => extrema))].sort((a, b) => a - b);
  bindDrag(slider, allExtrema, 8);
  slider.addEventListener('input', () => updateCursor(slider.valueAsNumber), events);
  slider.addEventListener('keydown', (event) => {
    const step = event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -100
      : event.key === 'ArrowRight' || event.key === 'ArrowUp' ? 100 : 0;
    if (!step) return;
    event.preventDefault();
    updateCursor(Math.max(0, Math.min(axisEnd, slider.valueAsNumber + step)));
  }, events);
  const disconnect = () => { resize.disconnect(); controller.abort(); };
  signal.addEventListener('abort', disconnect, { once: true, signal: controller.signal });
  corePicker?.addEventListener('change', () => {
    selection.core = Number(corePicker.value);
    disconnect();
    createTimeline(root, series, signal, selection);
    root.querySelector('.diag-core-picker')?.focus({ preventScroll: true });
  }, events);
  updateCursor(Math.min(axisEnd, selection.time));
}

export async function renderDiagnostics(root, api, signal) {
  root.innerHTML = `<div class="page-heading"><div><h1>性能诊断</h1><p>查看实战采样，按采集经过时间对比报告。</p></div>
    <button class="button secondary small" data-action="refresh-view">刷新报告</button></div>
    <div class="diag-body">${status('正在读取诊断报告…')}</div>`;
  const body = root.querySelector('.diag-body');
  let records;
  try {
    const result = await api('/api/diagnostics', { signal });
    signal.throwIfAborted();
    if (!Array.isArray(result.reports)) throw new Error('报告列表格式无效');
    records = result.reports.filter((record) => (
      typeof record?.id === 'string' && record.id && record.id !== '.' && record.id !== '..'
    )).sort((a, b) => dateOrder(b.createdAt) - dateOrder(a.createdAt));
  } catch (error) {
    if (!signal.aborted) body.innerHTML = status(`读取报告列表失败 · ${error.message}`);
    return;
  }
  if (!records.length) {
    body.innerHTML = status('暂无诊断报告。');
    return;
  }
  const groups = new Map();
  for (const record of records) {
    const key = record.userId == null || record.userId === '' ? null : String(record.userId);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  const users = [...groups.values()];
  const userLabel = (record) => {
    const name = record.userName || (record.userId == null || record.userId === '' ? '未关联用户' : `用户 ${record.userId}`);
    return record.userEmail && record.userEmail !== name ? `${name} · ${record.userEmail}` : name;
  };
  body.innerHTML = `<div class="diag-layout">
    <section class="panel diag-picker">
      <div class="panel-heading"><h2>最近报告</h2></div>
      <div class="diag-picker-body"><label>用户<select>${users.map((items, i) => `<option value="${i}">${escape(userLabel(items[0]))}（${items.length}）</option>`).join('')}</select></label>
        <fieldset><legend>选择报告</legend><div class="diag-list"></div></fieldset>
      </div>
    </section>
    <div class="diag-results"><div class="diag-issues" aria-live="polite"></div><div class="diag-details"></div><div class="diag-graphs"></div></div>
  </div>`;
  const user = body.querySelector('select');
  const list = body.querySelector('.diag-list');
  const issues = body.querySelector('.diag-issues');
  const graphs = body.querySelector('.diag-graphs');
  const cards = body.querySelector('.diag-details');
  let entries = [];
  let chartController;
  const closeCharts = () => chartController?.abort();
  const reset = () => {
    closeCharts();
    for (const entry of entries) entry.controller?.abort();
  };
  signal.addEventListener('abort', reset, { once: true });

  function paint() {
    if (signal.aborted) return;
    closeCharts();
    const selected = entries.filter(({ checked }) => checked);
    const ready = selected.filter(({ report }) => report);
    issues.innerHTML = selected.map(({ report, error, label, index }) => {
      if (report) return '';
      return error ? `<div class="diag-issue" role="status"><span>${escape(label)} 读取失败 · ${escape(error)}</span><button class="button small secondary" data-diag-retry="${index}">重试</button></div>` : status(`正在读取 ${label}…`);
    }).join('');
    cards.innerHTML = ready.map(details).join('');
    cards.querySelectorAll('.diag-raw').forEach((element, index) => {
      element.addEventListener('toggle', () => {
        const content = element.querySelector('pre');
        if (element.open && !content.textContent) content.textContent = rawText(ready[index].rawReport);
      });
    });
    if (!ready.length) {
      graphs.innerHTML = selected.length ? '' : status('勾选一份或多份报告查看采样。');
      return;
    }
    chartController = new AbortController();
    createTimeline(graphs, ready, chartController.signal);
    for (const marker of body.querySelectorAll('[data-color]')) {
      marker.style.backgroundColor = entries[Number(marker.dataset.color)].color;
    }
  }

  // 报告详情按勾选状态加载，切换用户或取消勾选时终止请求，防止旧结果刷新图表。
  async function load(entry) {
    const request = new AbortController();
    entry.controller = request;
    entry.error = '';
    paint();
    try {
      const result = await api(`/api/diagnostics/${encodeURIComponent(entry.record.id)}`, { signal: request.signal });
      request.signal.throwIfAborted();
      if (!result.report || !Array.isArray(result.report.samples)) throw new Error('报告详情格式无效');
      entry.rawReport = result.report;
      entry.report = {
        ...entry.record, ...result.report,
        summary: { ...entry.record.summary, ...result.report.summary },
        hardware: { ...entry.record.hardware, ...result.report.hardware },
      };
      entry.samples = result.report.samples.filter((row) => Array.isArray(row) && finite(row[0]) && row[0] >= 0).sort((a, b) => a[0] - b[0]);
    } catch (error) {
      if (!request.signal.aborted) entry.error = error.message || '请求失败';
    }
    if (!request.signal.aborted) paint();
  }

  function selectUser() {
    reset();
    entries = users[Number(user.value)].map((record, index) => ({
      record, index, checked: index === 0,
      label: `${timestamp(record.createdAt)} · ${record.version || '未知版本'} · #${index + 1}`,
      color: palette[index] || `hsl(${Math.round(index * 137.508) % 360} 78% 72%)`,
    }));
    list.innerHTML = entries.map(({ record, index, label, checked }) => `<label class="diag-option">
      <input type="checkbox" value="${index}"${checked ? ' checked' : ''}>
      <span><strong>${escape(label)}</strong><small>${escape(record.platform || '—')} · ${elapsed(record.durationMs ?? NaN)} · ${format(record.sampleCount, '个样本')}</small></span>
    </label>`).join('');
    void load(entries[0]);
  }

  user.addEventListener('change', selectUser, { signal });
  list.addEventListener('change', (event) => {
    const entry = entries[Number(event.target.value)];
    entry.checked = event.target.checked;
    if (!entry.checked) entry.controller?.abort();
    if (entry.checked && !entry.report) void load(entry);
    else paint();
  }, { signal });
  issues.addEventListener('click', (event) => {
    const retry = event.target.closest('[data-diag-retry]');
    if (retry) void load(entries[Number(retry.dataset.diagRetry)]);
  }, { signal });
  selectUser();
}
