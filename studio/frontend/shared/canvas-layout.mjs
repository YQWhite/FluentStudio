// Metadata and pure layout math shared by the control editor and the protected HUD.
// Coordinates are offsets in fractions of each logical parent's size; zero preserves the original design.
import { validateCanvasElements, validateCanvasTypography, validateCanvasAsset, validateCanvasBinding, canvasFontFamily, isCanvasShapeType, canvasShapeMetadata } from './canvas-elements.mjs';
import { validateNodeCss, compileNodeCss } from './canvas-node-css.mjs';
import { validateCanvasTextFrame, canvasTextFrameCss } from './canvas-text-frame.mjs';
import { getCanvasDefaultLogic, getCanvasDefaultLogicDescription, validateCanvasNodeLogic, registerCanvasLogicNodeIds } from './canvas-logic.mjs';
const rows = [];
function node(id, name, selector, parent = null, text = false, extra = {}) { rows.push({ id, name, selector, parent, text, ...extra }); }
node('scoreboard', '顶部分数板', '.scoreboard');
node('scoreboard.event', '赛事名称', '.score-event > span:first-child', 'scoreboard', true);
node('scoreboard.stage', '比赛阶段', '.score-event > span:last-child', 'scoreboard', true);
node('scoreboard.emblem', '赛事标志', '.event-emblem', 'scoreboard');
node('scoreboard.main', '比分背景', '.score-main', 'scoreboard');
node('scoreboard.logoA', 'A 队标', '.score-logo.a', 'scoreboard.main');
node('scoreboard.logoB', 'B 队标', '.score-logo.b', 'scoreboard.main');
node('scoreboard.scoreA', 'A 比分', '.score-number.a', 'scoreboard.main', true);
node('scoreboard.scoreB', 'B 比分', '.score-number.b', 'scoreboard.main', true);
node('scoreboard.clock', '回合 / 炸弹时钟', '.score-clock', 'scoreboard.main');
node('scoreboard.phase', '回合标签', '.score-clock > small', 'scoreboard.clock', true);
node('scoreboard.time', '回合倒计时', '.score-clock > strong', 'scoreboard.clock', true);
node('scoreboard.gg', '比赛结束 GG', '.score-gg', 'scoreboard.clock', true);
node('scoreboard.technicalPause', '技术暂停状态', '.score-technical-pause', 'scoreboard.clock');
node('scoreboard.technicalPause.label', '暂停提示', '.score-technical-label', 'scoreboard.technicalPause', true);
node('scoreboard.technicalPause.plug', '插头图标', '.score-technical-plug', 'scoreboard.technicalPause');
node('scoreboard.bomb', '炸弹 / 拆弹标志', '.bomb-arrival', 'scoreboard.clock');
node('scoreboard.winsA', 'A 系列赛胜场', '.score-main > .series-pips:nth-of-type(1)', 'scoreboard.main');
node('scoreboard.winsB', 'B 系列赛胜场', '.score-main > .series-pips:nth-of-type(2)', 'scoreboard.main');
node('scoreboard.alive', '存活人数提示', '.alive-counter', 'scoreboard', true);
node('scoreboard.overtime', '加时提示', '.score-overtime', 'scoreboard');
node('scoreboard.overtime.title', '加时标题', '.score-overtime-copy > strong', 'scoreboard.overtime', true);
node('scoreboard.overtime.target', '制胜比分', '.score-overtime-copy > span', 'scoreboard.overtime', true);
node('scoreboard.bombBar', '炸弹爆炸进度', '.bomb-countdown', 'scoreboard');
node('scoreboard.defuseBar', '拆弹进度', '.defuse-countdown', 'scoreboard');
node('radar', '比赛小地图', '.radar-module');
node('radar.image', '地图与选手画面', '.radar-canvas', 'radar');
node('series', '地图 BP 序列', '.veto-strip');
for (let i = 1; i <= 5; i++) {
  node(`series.map${i}`, `地图 ${i}`, `.veto-strip > :nth-child(${i})`, 'series');
  node(`series.map${i}.name`, '地图名', `.veto-strip > :nth-child(${i}) > strong`, `series.map${i}`, true);
  node(`series.map${i}.score`, '地图比分', `.veto-strip > :nth-child(${i}) > small`, `series.map${i}`, true);
}
for (const [side, label] of [['left', 'A'], ['right', 'B']]) {
  const id = side === 'left' ? 'rosterLeft' : 'rosterRight';
  node(id, `${label} 队选手栏`, `.roster.${side}`);
  node(`${id}.title`, '队伍名称', `.roster.${side} .roster-label`, id, true);
  for (let i = 1; i <= 5; i++) {
    const row = `${id}.player${i}`, prefix = `.roster.${side} .player-row:nth-child(${i})`;
    node(row, `选手 ${i}`, prefix, id);
    for (const [key, name, selector, text] of [
      ['slot', '选手编号', '.player-slot', true], ['name', '选手名称', '.player-info > strong', true],
      ['kd', '击杀 / 死亡', '.player-kd', true], ['money', '经济', '.player-money', true],
      ['portrait', '选手头像', '.player-portrait', false], ['hp', '生命值', '.player-hp > b', true],
      ['weapon', '主武器', '.player-loadout > .weapon-icon', false], ['tools', '副枪与投掷物', '.player-tools', false],
      ['equipment', '护甲 / 拆弹器', '.player-equipment', false], ['ammo', '弹药', '.canvas-roster-ammo', true],
    ]) node(`${row}.${key}`, name, `${prefix} ${selector}`, row, text);
  }
}
node('focus', '当前观战卡片', '.focus-card');
node('focus.camera', '摄像头区域', '.focus-camera', 'focus');
node('focus.avatar', '观战选手头像', '.focus-camera .camera-fallback > .camera-view-avatar', 'focus.camera');
node('focus.portrait', '人物立绘', '[data-ui-node="focus.portrait"]', 'focus');
node('focus.bar', '信息栏', '.focus-bar', 'focus');
node('focus.name', '观战选手名称', '.focus-bar > strong', 'focus.bar', true);
node('focus.ammo', '弹药区域', '.focus-ammo', 'focus.bar');
node('focus.ammoValue', '弹匣弹药', '.focus-ammo > b', 'focus.ammo', true);
node('focus.ammoReserve', '备用弹药', '.focus-ammo > small', 'focus.ammo', true);
node('focus.weapon', '武器图标', '[data-ui-node="focus.weapon"]', 'focus.ammo');
node('focus.hp', '生命值', '.focus-hp', 'focus.bar', true);
node('round', '回合胜利 / 表现', '.round-result');
node('round.panel', '胜利面板', '.winner-panel', 'round');
node('round.heading', '胜利标题', '.winner-team .winner-heading', 'round.panel', true);
node('round.logo', '获胜队标', '.winner-mark', 'round.panel');
node('round.team', '获胜队伍', '.winner-copy', 'round.panel', true);
node('round.score', '回合比分', '.winner-score', 'round.panel', true);
node('round.impact', '回合最佳', '.winner-impact', 'round.panel');
node('round.impact.avatar', '最佳选手头像', '.impact-portrait', 'round.impact');
node('round.impact.name', '最佳选手', '.impact-copy', 'round.impact', true);
node('timeout', '暂停画面', '.timeout-shell');
node('timeout.badge', '暂停计时牌', '.timeout-badge', 'timeout');
node('timeout.time', '暂停倒计时', '.timeout-badge > b', 'timeout.badge', true);
node('timeout.label', '暂停标签', '.timeout-badge strong', 'timeout.badge', true);
node('timeout.count', '暂停次数', '.timeout-badge span', 'timeout.badge', true);
node('timeout.logo', '暂停队标', '.timeout-badge > :is(.team-mark,.team-monogram)', 'timeout.badge');
for (const side of ['left', 'right']) {
  const id = `timeout.coach.${side}`;
  node(id, `${side === 'left' ? 'A' : 'B'} 教练`, `.coach-label.${side}`, 'timeout');
  node(`${id}.name`, '教练名称', `.coach-label.${side} strong`, id, true);
  node(`${id}.avatar`, '教练头像', `.coach-label.${side} img`, id);
  const equipment = `timeout.equipment.${side}`;
  node(equipment, `${side === 'left' ? 'A' : 'B'} 装备栏`, `.equipment-table.${side}`, 'timeout');
  for (let i = 1; i <= 5; i++) {
    const row = `${equipment}.player${i}`, selector = `.equipment-table.${side} .equipment-row:nth-child(${i})`;
    node(row, `选手 ${i}`, selector, equipment);
    node(`${row}.name`, '选手名称', `${selector} .equipment-identity > strong`, row, true);
    node(`${row}.avatar`, '选手头像', `${selector} .equipment-identity > img`, row);
    node(`${row}.weapons`, '武器 / 道具', `${selector} .equipment-weapons`, row);
    node(`${row}.money`, '经济', `${selector} .equipment-money`, row, true);
  }
}
node('timeout.economy', '经济总览', '.economy-summary', 'timeout');
node('timeout.match', '暂停队伍与比分', '.economy-match', 'timeout.economy');
node('timeout.brand', '暂停品牌区域', '.timeout-brand', 'timeout');
node('timeout.brand.logo', '品牌标志', '.timeout-brand > img', 'timeout.brand');
node('timeout.brand.title', '品牌标题', '.timeout-brand > strong', 'timeout.brand', true);
node('timeout.brand.location', '品牌副标题', '.timeout-brand > small', 'timeout.brand', true);
node('sponsor', '赞助商轮播', '.sponsor-banner');
node('sponsor.image', '赞助图片', '.sponsor-carousel', 'sponsor');
node('watermark', '赛事水印', '.broadcast-watermark');
node('killfeed', '击杀信息', '.killfeed');
node('announcement', '赛事公告', '.iem-announcement');
node('announcement.brand', '公告标志', '.announcement-brand', 'announcement');
node('announcement.event', '公告赛事名称', '.announcement-event', 'announcement', true);
node('announcement.title', '公告标题', '.announcement-title', 'announcement', true);
node('announcement.subtitle', '公告副标题', '.announcement-subtitle', 'announcement', true);
node('presentation', '阵容 / 待机画面', '.presentation-scene');
node('presentation.header', '赛事标识', '.presentation-scene > header', 'presentation');
node('presentation.event', '赛事名称', '.presentation-scene > header > span', 'presentation.header', true);
node('presentation.stage', '比赛阶段', '.presentation-scene > header > b', 'presentation.header', true);
node('presentation.title', '主标题', '.scene-title', 'presentation');
node('presentation.title.main', '标题文字', '.scene-title > strong', 'presentation.title', true);
node('presentation.title.sub', '副标题', '.scene-title > p', 'presentation.title', true);
node('presentation.title.location', '地点', '.scene-title > span', 'presentation.title', true);
for (let i = 1; i <= 2; i++) {
  const id = `presentation.team${i}`, selector = `.scene-teams > section:nth-child(${i})`;
  node(id, `${i === 1 ? 'A' : 'B'} 队阵容`, selector, 'presentation');
  node(`${id}.name`, '队伍名称', `${selector} .scene-team-title > strong`, id, true);
  node(`${id}.logo`, '队伍标志', `${selector} .scene-team-title > :first-child`, id);
  for (let p = 1; p <= 5; p++) {
    node(`${id}.player${p}`, `选手 ${p}`, `${selector} .lineup-players > div:nth-child(${p})`, id);
    node(`${id}.player${p}.name`, '选手名称', `${selector} .lineup-players > div:nth-child(${p}) > strong`, `${id}.player${p}`, true);
    node(`${id}.player${p}.avatar`, '选手头像', `${selector} .lineup-players > div:nth-child(${p}) > img`, `${id}.player${p}`);
  }
}
node('presentation.footer', '页脚品牌', '.presentation-scene > footer', 'presentation');
node('bp', '地图 BP 展示', '.bp-scene');
node('bp.backdrop', '背景', '.bp-scene .bp-backdrop', 'bp');
node('bp.backdrop.liquid', '流体纹理', '.bp-scene .bp-liquid', 'bp.backdrop');
node('bp.masthead', '赛事页眉', '.bp-masthead', 'bp');
node('bp.masthead.event', '赛事名称', '.bp-event', 'bp.masthead', true);
node('bp.masthead.stage', '比赛阶段', '.bp-stage-label', 'bp.masthead', true);
node('bp.matchup', '对阵区', '.bp-matchup', 'bp');
node('bp.heading', '标题区', '.bp-heading', 'bp.matchup');
node('bp.heading.title', '主标题', '.bp-heading > h1', 'bp.heading', true);
node('bp.heading.bestof', '赛制', '.bp-bestof', 'bp.heading', true);
for (const team of ['A', 'B']) {
  const id = 'bp.team' + team, selector = '.bp-team-' + team.toLowerCase();
  node(id, team + ' 队', selector, 'bp.matchup');
  node(id + '.logo', '队伍标志', selector + ' .bp-team-logo', id);
  node(id + '.name', '队伍名称', selector + ' .bp-team-name', id, true);
  node(id + '.short', '队伍简称', selector + ' .bp-team-short', id, true);
}
node('bp.cards', '禁选卡片组', '.bp-cards', 'bp');
node('bp.cards.empty', '空状态', '.bp-empty', 'bp.cards', true);
for (let i = 1; i <= 7; i++) {
  const id = `bp.card${i}`, selector = `.bp-card[data-slot="${i}"]`;
  node(id, `地图卡片 ${i}`, selector, 'bp.cards');
  node(id + '.face', '卡面', selector + ' .bp-card-face', id);
  node(id + '.cover', '地图图片', selector + ' .bp-cover', id + '.face');
  node(id + '.shade', '卡面遮罩', selector + ' .bp-card-shade', id + '.face');
  node(id + '.index', '禁选顺序', selector + ' .bp-index', id + '.face', true);
  node(id + '.operation', '地图操作', selector + ' .bp-card-operation', id + '.face');
  node(id + '.mark', '操作队标', selector + ' .bp-card-mark', id + '.operation');
  node(id + '.action', '操作标签', selector + ' .bp-action', id + '.operation', true);
  node(id + '.name', '地图名', selector + ' .bp-map-name', id + '.face', true);
  node(id + '.meta', '卡片底栏', selector + ' .bp-card-meta', id);
  node(id + '.picker', '操作队伍', selector + ' .bp-picker', id + '.meta', true);
  node(id + '.score', '比分或状态', selector + ' .bp-score', id + '.meta', true);
}
node('bp.footer', '页脚', '.bp-footer', 'bp');
node('bp.footer.label', '顺序说明', '.bp-footer > :first-child', 'bp.footer', true);
node('bp.footer.count', '地图数量', '.bp-footer > :last-child', 'bp.footer', true);
const resultLayers = new Map();
function result(id, name, selector, parent = '', kind = 'group', binding = name) {
  const key = id ? `results.${id}` : 'results';
  node(key, name, selector, id ? (parent ? `results.${parent}` : 'results') : null, kind === 'text' || kind === 'gsi');
  resultLayers.set(key, { kind, binding });
}
result('', '赛后结算', '.mr-scene');
result('backdrop', '背景', '.mr-scene .bp-backdrop');
result('backdrop.liquid', '流体纹理', '.mr-scene .bp-liquid', 'backdrop', 'image', '内置流体渐变');
result('masthead', '品牌页眉', '.mr-masthead');
result('masthead.logo', '品牌标志', '.mr-brand img', 'masthead', 'image', 'Fluent Studio 标志');
result('masthead.wordmark', '品牌文字', '.mr-brand > span', 'masthead', 'text');
result('masthead.event', '赛事名称', '.mr-event strong', 'masthead', 'text', 'event');
result('masthead.stage', '赛事阶段', '.mr-event span', 'masthead', 'text', 'stage');
result('masthead.edition', '节目名称', '.mr-edition', 'masthead', 'text');
result('titlebar', '标题与用时', '.mr-titlebar');
result('titlebar.accent', '标题色条', '.mr-title > span', 'titlebar', 'graphic');
result('title', '战报标题', '.mr-title h1', 'titlebar', 'text');
result('titlebar.english', '英文标题', '.mr-title p', 'titlebar', 'text');
result('titlebar.status', '数据状态', '.mr-state > span', 'titlebar', 'gsi', 'results completeness');
result('titlebar.durationLabel', '用时标签', '.mr-duration span', 'titlebar', 'text');
result('duration', '地图用时', '.mr-duration strong', 'titlebar', 'gsi', 'results.durationMs');
result('hero', '队伍与比分', '.mr-hero');
result('hero.poster', '地图背景图', '.mr-poster', 'hero', 'image', 'map.name → 地图封面');
for (const team of ['A', 'B']) {
  const id = `team${team}`, selector = `.mr-identity[data-team="${team}"]`;
  result(id, `${team} 队标识`, selector, 'hero');
  result(`${id}.badge`, '队标底板', `${selector} .mr-team-badge`, id, 'graphic');
  result(`${id}.logo`, '队伍标志', `${selector} .mr-team-logo`, `${id}.badge`, 'image', `teams.${team}.logo`);
  result(`${id}.name`, '队伍名称', `${selector} .mr-team-name`, id, 'text', `teams.${team}.name`);
  result(`${id}.status`, '队伍状态', `${selector} .mr-team-kicker > span`, id, 'gsi', 'map final score');
}
result('scoreboard', '地图与比分', '.mr-scoreboard', 'hero');
result('map', '地图名称', '.mr-map strong', 'scoreboard', 'gsi', 'map.name');
result('mapScore', '地图比分', '.mr-map-score', 'scoreboard');
result('scoreA', 'A 队地图比分', '.mr-score-value[data-team="A"]', 'mapScore', 'gsi', 'map score / mapSeries');
result('scoreB', 'B 队地图比分', '.mr-score-value[data-team="B"]', 'mapScore', 'gsi', 'map score / mapSeries');
result('mapScore.divider', '比分分隔符', '.mr-score-divider', 'mapScore', 'text');
result('series', '系列赛总比分', '.mr-series', 'scoreboard');
result('series.scoreA', 'A 队系列赛比分', '.mr-series b[data-team="A"]', 'series', 'gsi', 'mapSeries / teams.A.series');
result('series.divider', '系列赛分隔符', '.mr-series i', 'series', 'text');
result('series.scoreB', 'B 队系列赛比分', '.mr-series b[data-team="B"]', 'series', 'gsi', 'mapSeries / teams.B.series');
result('analysis', '选手与经济数据', '.mr-analysis');
result('players', '选手表现', '.mr-players', 'analysis');
result('economy', '经济走势', '.mr-economy', 'analysis');
result('history', '回合历史', '.mr-history');
for (const [id, selector] of [['players', '.mr-players'], ['economy', '.mr-economy'], ['history', '.mr-history']]) {
  result(`${id}.head`, '标题栏', `${selector} .mr-panel-head`, id);
  result(`${id}.index`, '标题编号', `${selector} .mr-panel-index`, `${id}.head`, 'text');
  result(`${id}.title`, '面板标题', `${selector} .mr-panel-label`, `${id}.head`, 'text');
  result(`${id}.english`, '英文标题', `${selector} .mr-panel-title small`, `${id}.head`, 'text');
  if (id !== 'players') for (const team of ['A', 'B']) {
    result(`${id}.legend${team}`, `${team} 队图例`, `${selector} .mr-legend [data-team="${team}"] b`, `${id}.head`, 'text', `teams.${team}.short`);
  }
}
const playerColumns = [['name', '选手', 'mr-player-name'], ['kills', '击杀', 'mr-player-kills'], ['deaths', '死亡', 'mr-player-deaths'], ['assists', '助攻', 'mr-player-assists'], ['rating', 'Rating', 'mr-rating']];
for (const team of ['A', 'B']) {
  const id = `players.roster${team}`, selector = `.mr-roster[data-team="${team}"]`;
  result(id, `${team} 队选手`, selector, 'players');
  result(`${id}.name`, '队名', `${selector} .mr-roster-head strong > span`, id, 'text', `teams.${team}.name`);
  result(`${id}.count`, '选手人数', `${selector} .mr-roster-head > span`, id, 'gsi', 'results.players');
  result(`${id}.columns`, '表头', `${selector} thead`, id);
  for (const [field, label] of playerColumns) result(`${id}.columns.${field}`, `${label}列标题`, `${selector} thead [data-field="${field}"]`, `${id}.columns`, 'text');
  for (let slot = 1; slot <= 5; slot++) {
    const player = `player${team}${slot}`, row = `${selector} tr[data-slot="${slot}"]`;
    result(player, `第 ${slot} 位选手`, row, id);
    for (const [field, label, css] of playerColumns) result(`${player}.${field}`, label, `${row} .${css}`, player, 'gsi', `results.players (${team}${slot}).${field}`);
  }
}
result('players.kdaLabel', 'K/D/A 图例', '.mr-players .mr-panel-note span:first-child', 'players', 'text');
result('players.ratingLabel', 'Rating 署名', '.mr-players .mr-panel-note span:last-child', 'players', 'text');
result('economy.chart', '经济曲线图', '.mr-chart', 'economy', 'gsi-graphic', 'results.economy');
result('economy.emptyTitle', '空状态标题', '.mr-chart-empty strong', 'economy.chart', 'text');
result('economy.emptyHint', '空状态说明', '.mr-chart-empty span', 'economy.chart', 'text');
result('economy.dataNote', '采样状态', '.mr-economy .mr-panel-note span:first-child', 'economy', 'gsi', 'results.economy');
result('economy.valueLabel', '装备价值标签', '.mr-economy .mr-panel-note span:last-child', 'economy', 'text');
result('history.count', '已记录回合数', '.mr-history-meta > span', 'history.head', 'gsi', 'results.rounds');
result('history.timeline', '回合时间线', '.mr-round-groups', 'history', 'gsi-graphic', 'results.rounds');
for (let segment = 1; segment <= 21; segment++) result(`history.segment${segment}`, `第 ${segment} 段标题`, `.mr-round-group[data-segment="${segment}"] h3`, 'history.timeline', 'gsi', 'matchRules / results.rounds');
for (let slot = 1; slot <= 42; slot++) {
  const id = `history.round${slot}`, selector = `.mr-round[data-slot="${slot}"]`;
  result(id, `第 ${slot} 格`, selector, 'history.timeline');
  result(`${id}.number`, '回合编号', `${selector} .mr-round-number`, id, 'gsi', 'results.rounds[].round');
  result(`${id}.result`, '回合结果', `${selector} .mr-round-result`, id, 'gsi-graphic', 'results.rounds[].winner / reason');
  result(`${id}.side`, '胜方阵营', `${selector} .mr-round-result b`, `${id}.result`, 'gsi', 'results.rounds[].side');
}
result('footer', '战报页脚', '.mr-footer');
result('footer.brand', '品牌署名', '.mr-footer > span:first-child > span', 'footer', 'text');
result('footer.caption', '页脚文字', '.mr-footer > span:last-child', 'footer', 'text');

export const canvasKindLabels = Object.freeze({
  gsi: 'GSI 文字', 'steam-image': 'SteamID 图片', text: '配置文字', image: '配置图片', setting: '设置字段', shape: '设计图形',
  'gsi-graphic': 'GSI 图形', graphic: '配置图形', media: '媒体', group: '组合图层',
});
export const canvasSourceLabels = Object.freeze({ gsi: '游戏数据', steamid: '选手 SteamID', settings: '配置数据', custom: '自定义字段', media: '媒体素材', mixed: '组合来源' });
function metadata(kind, source, binding, description, playerBinding) {
  return { kind, source, binding, description, assetPolicy: kind === 'steam-image' ? 'steamid' : kind === 'image' ? 'config' : 'none', ...(playerBinding ? { playerBinding: Object.freeze(playerBinding) } : {}) };
}
function classify(entry) {
  const id = entry.id;
  const group = (binding, description) => metadata('group', 'mixed', binding, description);
  const configured = (binding, description) => metadata(entry.text ? 'text' : 'image', 'settings', binding, description);
  const gsi = (binding, description) => metadata(entry.text ? 'gsi' : 'gsi-graphic', 'gsi', binding, description);
  const playerImage = (binding, description, playerBinding) => metadata('steam-image', 'steamid', binding, description, playerBinding);
  let match;
  if (resultLayers.has(id)) {
    const { kind, binding } = resultLayers.get(id);
    if (kind === 'group') return group(binding, `赛后战报的${entry.name}，可展开单独调整子图层。`);
    if (kind === 'gsi' || kind === 'gsi-graphic') return gsi(binding, `随比赛数据更新的${entry.name}，可在画布调整位置和样式。`);
    if (kind === 'graphic') return metadata('graphic', 'settings', binding, `赛后战报的${entry.name}。`);
    return configured(binding, `赛后战报的${entry.name}，可在画布内单独编辑。`);
  }
  if ((match = /^bp\.team([AB])(?:\.(logo|name|short))?$/.exec(id))) {
    const path = `teams.${match[1]}`;
    return match[2] ? configured(`${path}.${match[2]}`, `来自比赛准备中配置的${entry.name}。`) : group(path, '队伍位置固定为 A / B，换边不交换位置。');
  }
  if ((match = /^bp\.card([1-7])(?:\.(.+))?$/.exec(id))) {
    const index = Number(match[1]) - 1, field = match[2], path = `veto[${index}]`;
    if (!field || ['face', 'operation', 'meta'].includes(field)) return group(path, '按比赛准备中的禁选顺序读取本卡片及子图层。');
    if (field === 'shade') return metadata('graphic', 'settings', '地图封面的渐变遮罩', '独立调整该地图卡面遮罩。');
    if (field === 'score') return metadata('gsi', 'mixed', `mapSeries[${index}].score / ${path}.score / state`, '和比赛 HUD 共用地图比分；禁图不显示比分。');
    const paths = { cover: `${path}.map → 地图封面`, name: `${path}.map`, index: 'veto 顺序', mark: `${path}.pickerKey → teams / 品牌标志`, action: `${path}.action / pickerKey`, picker: `${path}.pickerKey → teams / 决胜图` };
    return configured(paths[field], `按地图 BP 中的配置显示${entry.name}，可在画布内替换。`);
  }
  if ((match = /^(rosterLeft|rosterRight)\.player([1-5])(?:\.(.+))?$/.exec(id))) {
    const team = match[1] === 'rosterLeft' ? 'A' : 'B', slot = Number(match[2]), field = match[3];
    const player = `allplayers[A/B 队伍=${team}, 队内位置=${slot}]`;
    const identity = `${player}.steamid → library.players[steamId]`;
    if (!field) return group(player, `${team} 队当前显示的第 ${slot} 名选手；子元素跟随该选手的数据。`);
    if (field === 'portrait') return playerImage(`${identity}.avatar`, `随 ${team} 队第 ${slot} 个选手槽位的 SteamID 切换头像。请在自定义设置中分别配置每位选手。`, { kind: 'roster', team, slot, asset: 'avatar' });
    const fields = { slot: 'observer_slot', name: 'name', kd: 'match_stats.kills / match_stats.deaths', money: 'state.money', hp: 'state.health', weapon: 'weapons[主武器或手枪].name', tools: 'weapons[副枪和投掷物]', equipment: 'state.armor / state.helmet / state.defusekit / weapons.c4', ammo: 'weapons[显示武器].ammo_clip / ammo_reserve' };
    return gsi(`${player}.${fields[field] || field}`, field === 'name' ? `显示 ${team} 队第 ${slot} 名选手的比赛昵称；已配置的选手别名优先。` : `${team} 队第 ${slot} 名选手的${entry.name}，随比赛数据实时更新。`);
  }
  if ((match = /^timeout\.equipment\.(left|right)\.player([1-5])(?:\.(.+))?$/.exec(id))) {
    const team = match[1] === 'left' ? 'A' : 'B', slot = Number(match[2]), field = match[3];
    const player = `allplayers[A/B 队伍=${team}, 暂停装备行=${slot}]`;
    if (!field) return group(player, `暂停画面 ${team} 队第 ${slot} 名选手的装备行。`);
    if (field === 'avatar') return playerImage(`${player}.steamid → library.players[steamId].avatar`, `按暂停装备栏 ${team} 队第 ${slot} 名选手的 SteamID 读取专属头像。`, { kind: 'roster', team, slot, asset: 'avatar' });
    return gsi(`${player}.${field === 'name' ? 'name（选手别名优先）' : field === 'money' ? 'state.money' : 'weapons'}`, `暂停画面中对应选手的${entry.name}。`);
  }
  if ((match = /^presentation\.team([12])(?:\.player([1-5]))?(?:\.(.+))?$/.exec(id))) {
    const team = match[1] === '1' ? 'A' : 'B', slot = match[2] ? Number(match[2]) : null, field = match[3];
    if (!slot) {
      if (!field) return group(`teams.${team}.roster / allplayers[队伍=${team}]`, `${team} 队阵容，优先使用已配置首发阵容，未配置时使用比赛选手。`);
      return configured(`teams.${team}.${field === 'logo' ? 'logo' : 'name'}`, `${team} 队的${entry.name}，在「比赛准备」中配置。`);
    }
    const identity = `teams.${team}.roster[${slot - 1}]（或 GSI ${team} 队第 ${slot} 人）→ library.players[steamId]`;
    if (!field) return group(identity, `${team} 队阵容中的第 ${slot} 名选手。`);
    if (field === 'avatar') return playerImage(`${identity}.avatar`, `阵容画面 ${team} 队第 ${slot} 名选手的专属头像；通过 SteamID 匹配，不固定覆盖该槽位。`, { kind: 'lineup', team, slot, asset: 'avatar' });
    return metadata('gsi', 'mixed', `${identity}.name`, `按阵容 SteamID 显示选手库昵称，未配置阵容时使用比赛选手名称。`);
  }
  if ((match = /^series\.map([1-5])(?:\.(.+))?$/.exec(id))) {
    const index = Number(match[1]) - 1;
    if (!match[2]) return group(`veto[${index}] / mapSeries[${index}]`, `地图 BP 中的第 ${index + 1} 张地图。`);
    return match[2] === 'name' ? configured(`veto[${index}].map`, '地图 BP 配置的地图名称。') : metadata('gsi', 'mixed', `mapSeries[${index}].score / veto[${index}].score`, '启用比分同步时读取比赛地图比分，否则显示手动配置的比分。');
  }
  if ((match = /^timeout\.coach\.(left|right)(?:\.(.+))?$/.exec(id))) {
    const team = match[1] === 'left' ? 'A' : 'B';
    return match[2] ? configured(`library.players[教练 SteamID].${match[2]}`, `${team} 队教练${entry.name}，跟随「比赛准备」选择的教练档案。`) : group(`broadcast.coaches.${team}.steamId / library.players`, `${team} 队教练选手池档案；发言状态来自语音捕获。`);
  }
  const specific = {
    'scoreboard.event': configured('event', '赛事名称，来自「比赛准备」中的赛事设置。'),
    'scoreboard.stage': configured('stage', '比赛阶段和赛制说明，来自「比赛准备」中的赛事设置。'),
    'scoreboard.emblem': configured('/assets/marks/fluent-tight.svg', '分数板赛事标志，可单独替换图片。'),
    'scoreboard.logoA': configured('teams.A.logo', 'A 队配置的队标，换边后继续跟随同一支队伍。'),
    'scoreboard.logoB': configured('teams.B.logo', 'B 队配置的队标，换边后继续跟随同一支队伍。'),
    'scoreboard.scoreA': gsi('map.team_[A 队当前阵营].score', 'A 队实时比分；阵营换边不会交换队伍身份。'),
    'scoreboard.scoreB': gsi('map.team_[B 队当前阵营].score', 'B 队实时比分；阵营换边不会交换队伍身份。'),
    'scoreboard.phase': gsi('map.round / phase_countdowns.phase', '当前回合编号、冻结阶段或暂停标签。'),
    'scoreboard.time': gsi('phase_countdowns.phase_ends_in / bomb.countdown', '回合或炸弹剩余时间；根据收到的比赛计时继续倒数。'),
    'scoreboard.gg': metadata('gsi', 'mixed', 'map.phase / matchRules / broadcast.showGG', '本场比赛结束后在中央显示 GG，遵循开关和可编辑的显示规则。'),
    'scoreboard.technicalPause': group('phase_countdowns.phase / broadcast.technicalPauseDefaultUI', '技术暂停默认画面的顶栏状态。'),
    'scoreboard.technicalPause.label': metadata('text', 'settings', 'TECH PAUSE', '技术暂停提示文字。'),
    'scoreboard.technicalPause.plug': metadata('gsi-graphic', 'gsi', 'phase_countdowns.phase', '技术暂停时循环连接与断开的插头。'),
    'scoreboard.bomb': gsi('bomb.state', '安包、已下包、拆包及成功拆除的动态图形。'),
    'scoreboard.bombBar': gsi('bomb.state / bomb.countdown', '炸弹爆炸倒计时进度。'),
    'scoreboard.defuseBar': gsi('bomb.state / phase_countdowns.phase_ends_in', '拆弹剩余时间和进度。'),
    'scoreboard.alive': gsi('allplayers[*].team / state.health', '按双方当前阵营统计存活人数，在人数变化时显示。'),
    'scoreboard.overtime': gsi('map.round / matchRules / broadcast', '顶栏下方的加时提示，加时中显示，回合胜利面板出现时让位。'),
    'scoreboard.overtime.title': metadata('text', 'settings', '加时提示标题', '默认显示 OVERTIME，可在画布中覆盖文字。'),
    'scoreboard.overtime.target': gsi('map.round / matchRules', '按当前加时轮次和赛制计算制胜比分。'),
    'scoreboard.winsA': metadata('graphic', 'settings', 'teams.A.series / matchRules.bestOf', 'A 队的系列赛胜场标记，来自赛事配置。'),
    'scoreboard.winsB': metadata('graphic', 'settings', 'teams.B.series / matchRules.bestOf', 'B 队的系列赛胜场标记，来自赛事配置。'),
    radar: gsi('map.name / allplayers[*].position / allgrenades / bomb', '当前比赛地图、选手位置、炸弹和投掷物。'),
    'radar.image': gsi('map.name / allplayers[*].position / allgrenades', '随比赛数据绘制地图、选手与投掷物；不是可固定替换的选手图片。'),
    'focus.camera': metadata('media', 'media', 'player.steamid → library.players[steamId].cameraUrl', '当前观战选手的摄像头显示区域，按 SteamID 切换。未配置摄像头时显示下方独立头像图层。'),
    'focus.avatar': playerImage('player.steamid → library.players[steamId].avatar', '当前观战选手的专属头像，随 SteamID 切换；有摄像头时按摄像头设置显示。', { kind: 'observed', asset: 'avatar' }),
    'focus.portrait': playerImage('player.steamid → library.players[steamId].portrait', '当前观战选手的独立人物立绘；与头像、摄像头分别配置。', { kind: 'observed', asset: 'portrait' }),
    'focus.name': gsi('player.name（library.players[steamId].name 别名优先）', '当前观战选手名称，随观战目标切换。'),
    'focus.hp': gsi('player.state.health', '当前观战选手实时生命值。'),
    'focus.ammo': group('player.weapons[active]', '当前观战选手的武器、弹匣与备用弹药。'),
    'focus.ammoValue': gsi('player.weapons[active].ammo_clip', '当前手持武器的弹匣剩余弹药。'),
    'focus.ammoReserve': gsi('player.weapons[active].ammo_reserve', '当前手持武器的备用弹药。'),
    'focus.weapon': gsi('player.weapons[active].name', '当前观战选手手持武器图标，随游戏状态更新。'),
    'round.heading': metadata('gsi', 'mixed', 'map.round + 固定标签 ROUND WINNER', '回合编号与回合胜利标题。'),
    'round.logo': configured('teams[本回合获胜队伍].logo', '按本回合获胜队伍选择其已配置队标。'),
    'round.team': configured('teams[本回合获胜队伍].short / name', '按本回合获胜队伍显示其配置的简称和名称。'),
    'round.score': gsi('map.team_ct.score / map.team_t.score', '胜利方和对手的当前比分。'),
    'round.impact.avatar': playerImage('allplayers[获胜阵营按 roundKills、damage 排序首位].steamid → library.players[steamId].avatar', '本回合获胜队伍中，优先击杀、其次伤害最高的选手头像。', { kind: 'impact', asset: 'avatar' }),
    'round.impact.name': gsi('allplayers[回合最佳].name（选手别名优先）', '本回合表现最佳选手名称和队伍简称。'),
    'timeout.time': gsi('phase_countdowns.phase_ends_in', '战术暂停剩余秒数；技术暂停显示不限时标志。'),
    'timeout.label': gsi('phase_countdowns.phase', '根据比赛暂停状态显示战术暂停或技术暂停。'),
    'timeout.count': gsi('map.team_[暂停阵营].timeouts_remaining', '对应阵营剩余暂停次数。'),
    'timeout.logo': configured('teams[当前暂停队伍].logo', '按当前暂停阵营读取对应队伍的已配置队标。'),
    'timeout.brand.logo': configured('/assets/marks/fluent-white.svg', '暂停画面的品牌标志，可单独替换图片。'),
    'timeout.brand.title': configured('broadcast.brandText', '暂停画面的品牌标题。'),
    'timeout.brand.location': configured('broadcast.location', '暂停画面的副标题或地点。'),
    sponsor: metadata('media', 'media', 'sponsors.items / sponsors.interval', '按「比赛准备」中的赞助素材列表和间隔轮播图片。'),
    'sponsor.image': metadata('media', 'media', 'sponsors.items[轮播中的项目].image', '当前轮播的赞助图片；请在「比赛准备」中管理每张赞助素材。'),
    watermark: configured('/assets/marks/fluent-tight.svg', '赛事画面的固定水印，可单独替换图片。'),
    killfeed: group('player_death', '在导播工作台打开「击杀信息」。画布中使用示例，比赛时显示最近五条击杀。'),
    'announcement.brand': configured('/assets/marks/fluent-tight.svg', '赛事公告中的品牌标志，可单独替换图片。'),
    'announcement.event': configured('event', '赛事公告显示的赛事名称。'),
    'announcement.title': configured('announcement.title', '自定义公告标题。'),
    'announcement.subtitle': configured('announcement.subtitle', '自定义公告副标题。'),
    'bp.backdrop.liquid': configured('内置渐变', '全屏漂移的渐变色带，可替换为自定义背景图。'),
    'bp.masthead.event': configured('event', '来自比赛准备的赛事名称。'),
    'bp.masthead.stage': configured('stage', '来自比赛准备的比赛阶段。'),
    'bp.heading.title': configured('内置文案 / MAP VETO', '全屏地图 BP 的主标题。'),
    'bp.heading.bestof': configured('matchRules.bestOf', '当前系列赛赛制。'),
    'bp.cards.empty': configured('内置文案 / VETO PENDING', '未配置禁选序列时显示。'),
    'bp.footer.label': configured('内置文案 / VETO ORDER', '卡片排列顺序的说明。'),
    'bp.footer.count': configured('veto.length', '已配置的 BP 操作数。'),
    'presentation.event': configured('event', '阵容和待机画面的赛事名称。'),
    'presentation.stage': configured('stage', '阵容和待机画面的比赛阶段。'),
    'presentation.title.main': configured('broadcast.title', '阵容或待机画面的主标题。'),
    'presentation.title.sub': configured('broadcast.subtitle', '阵容或待机画面的副标题。'),
    'presentation.title.location': configured('broadcast.location', '阵容或待机画面的地点文字。'),
  };
  if (specific[id]) return specific[id];
  if (/^(rosterLeft|rosterRight)\.title$/.test(id)) return configured(`teams.${id.startsWith('rosterLeft') ? 'A' : 'B'}.name`, '对应队伍的已配置名称。');
  const groupBindings = {
    scoreboard: 'map / teams / event / stage', 'scoreboard.main': 'map.team_ct / map.team_t / phase_countdowns / teams',
    'scoreboard.clock': 'map.round / phase_countdowns / bomb', series: 'veto / mapSeries',
    rosterLeft: 'allplayers[A 队当前阵营] / teams.A', rosterRight: 'allplayers[B 队当前阵营] / teams.B',
    focus: 'player / allplayers[当前观战 SteamID] / library.players', 'focus.bar': 'player.state / player.weapons / player.name',
    round: 'round / map / allplayers / teams', 'round.panel': 'round / map / allplayers / teams', 'round.impact': 'allplayers[本回合最佳]',
    timeout: 'phase_countdowns / map / allplayers / teams / broadcast', 'timeout.badge': 'phase_countdowns / map[暂停队伍]',
    'timeout.equipment.left': 'allplayers[A 队当前阵营]', 'timeout.equipment.right': 'allplayers[B 队当前阵营]',
    'timeout.economy': 'allplayers[*].weapons / map.team_ct / map.team_t', 'timeout.match': 'map.team_ct / map.team_t / teams',
    'timeout.brand': 'broadcast.brandText / broadcast.location', announcement: 'announcement / event',
    bp: 'broadcast.scene / veto / teams / matchRules.bestOf', 'bp.backdrop': '默认设计背景', 'bp.cards': 'veto / mapSeries',
    'bp.heading': '内置文案 / matchRules.bestOf', 'bp.matchup': 'teams / matchRules.bestOf', 'bp.footer': 'veto.length / 内置文案',
    presentation: 'broadcast.scene / teams / library.players / allplayers', 'presentation.header': 'event / stage',
    'presentation.title': 'broadcast.title / subtitle / location', 'presentation.footer': 'broadcast.location / 品牌素材',
  };
  return group(groupBindings[id] || id, `${entry.name}包含多个可分别编辑的子元素，来源和绑定请展开子图层查看。`);
}
// Explicit design priorities. These are metadata until a sibling layer order is
// edited; an untouched live HUD keeps its native CSS and animation contexts.
const defaultRootZ = Object.freeze({ scoreboard: 30, series: 40, rosterLeft: 50, rosterRight: 60, focus: 70, radar: 80, killfeed: 85, round: 90, timeout: 100, presentation: 110, bp: 115, results: 116, announcement: 120, sponsor: 130, watermark: 140 });
const defaultSiblingCounts = new Map();
const defaultPriorities = Object.fromEntries(rows.map(entry => {
  const next = (defaultSiblingCounts.get(entry.parent) || 0) + 1; defaultSiblingCounts.set(entry.parent, next);
  return [entry.id, entry.parent === null ? defaultRootZ[entry.id] ?? next * 10 : entry.id === 'scoreboard.emblem' ? 100 : next * 10];
}));
/** Every stock or custom node has a deterministic priority, even without a saved override. */
export function getCanvasDefaultZ(id) { return typeof id === 'string' && id.startsWith('custom_') ? 150 : defaultPriorities[id] ?? 0; }
/** Conservative native paint scopes; grouping never reparents React-owned DOM. */
export function getCanvasStackScope(id) {
  if (typeof id !== 'string') return 'unknown';
  if (id.startsWith('custom_')) return '$stage';
  const entry = rows.find(entry => entry.id === id); if (!entry) return 'unknown:' + id;
  if (entry.parent === null) return '$stage';
  let match;
  if ((match = /^(rosterLeft|rosterRight)\.player([1-5])\.(name|kd|money|weapon|tools|hp|equipment)$/.exec(id))) {
    const row = `${match[1]}.player${match[2]}`;
    return row + (['name', 'kd', 'money'].includes(match[3]) ? '/info' : ['weapon', 'tools'].includes(match[3]) ? '/loadout' : '/hp');
  }
  if ((match = /^timeout\.equipment\.(left|right)\.player([1-5])\.(name|avatar)$/.exec(id))) return `timeout.equipment.${match[1]}.player${match[2]}/identity`;
  if ((match = /^(bp\.team[AB])\.(name|short)$/.exec(id))) return match[1] + '/copy';
  if (['scoreboard.event', 'scoreboard.stage'].includes(id)) return 'scoreboard/event-row';
  if (['timeout.label', 'timeout.count'].includes(id)) return 'timeout.badge/copy';
  if ((match = /^timeout\.coach\.(left|right)\.(name|avatar)$/.exec(id))) return `timeout.coach.${match[1]}/body`;
  if ((match = /^presentation\.team([12])\.(name|logo)$/.exec(id))) return `presentation.team${match[1]}/heading`;
  if ((match = /^presentation\.team([12])\.player[1-5]$/.exec(id))) return `presentation.team${match[1]}/players`;
  // Animated winner composites contain multiple internal native contexts. Use
  // their whole module until a common editable sublayer has been established.
  if (entry.parent === 'round.panel' || entry.parent === 'announcement') return entry.parent + '/' + id;
  return entry.parent;
}
export const canvasCatalog = Object.freeze(rows.map((entry) => Object.freeze({ ...entry, defaultZ: getCanvasDefaultZ(entry.id), stackScope: getCanvasStackScope(entry.id), defaultLogic: getCanvasDefaultLogic(entry.id), defaultLogicDescription: getCanvasDefaultLogicDescription(entry.id), ...classify(entry) })));
registerCanvasLogicNodeIds(canvasCatalog);
export const canvasNodeMap = Object.freeze(Object.fromEntries(canvasCatalog.map((entry) => [entry.id, entry])));
export const canvasDefaults = Object.freeze({ version: 1, nodes: {}, groups: [], elements: [] });
/** @param {any} config */
export function getCanvasCatalog(config = canvasDefaults) {
  const custom = (Array.isArray(config?.elements) ? config.elements : []).filter((element) => /^custom_[A-Za-z0-9_-]{1,72}$/.test(element.id));
  const builtIn = canvasCatalog.map(entry => {
    const binding = config?.nodes?.[entry.id]?.binding;
    if (!binding) return entry;
    return {...entry,source:binding.source === 'custom'?'custom':'settings',binding:binding.source === 'custom'?`studio.values[${binding.fieldId}]`:binding.path,description:binding.source === 'custom'?'读取 Studio 自定义字段，控件值变化时自动更新。':'读取所选配置字段，设置变化时自动更新。'};
  });
  return [...builtIn, ...custom.map((element) => {
    const detail = element.type === 'gsi' ? metadata('gsi', 'gsi', element.gsiPath || '尚未设置字段路径', '从游戏原始 GSI JSON 中按字段路径读取文字。')
      : isCanvasShapeType(element.type) ? metadata('shape', 'settings', `canvas.elements[].shape / ${element.type}`, canvasShapeMetadata[element.type].description)
      : element.type === 'steam-image' ? metadata('steam-image', 'steamid', `${element.playerSource || 'observed'}${element.playerSlot ? ` / 槽位 ${element.playerSlot}` : ''}${element.steamId ? ` / ${element.steamId}` : ''} → library.players[steamId].${element.assetField || 'avatar'}`, '根据所选选手来源匹配 SteamID，并读取该选手头像或人物立绘。')
      : element.type === 'image' ? metadata('image', 'settings', element.asset || '自定义上传图片', '自定义固定图片，可在此元素属性中单独替换。')
      : element.type === 'setting' ? metadata('setting',element.fieldId?'custom':'settings',element.fieldId?`studio.values[${element.fieldId}]`:element.settingPath || 'event','读取配置或自定义字段，文字与图片随设置实时更新。')
      : metadata('text', 'settings', 'canvas.elements[].text', '自定义固定文字，不随比赛数据变化。');
    return { id: element.id, name: element.name, selector: `[data-ui-node="${element.id}"]`, parent: null, text: false, custom: true, defaultZ: getCanvasDefaultZ(element.id), stackScope: getCanvasStackScope(element.id), defaultLogic: getCanvasDefaultLogic(element.id), defaultLogicDescription: getCanvasDefaultLogicDescription(element.id), ...detail };
  })];
}
/** @param {any} config */
export function getCanvasNodeMap(config = canvasDefaults) { return Object.fromEntries(getCanvasCatalog(config).map((entry) => [entry.id, entry])); }
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const fail = (message) => { throw new Error(`画布设置无效：${message}`); };
// Older layouts can still contain the retired BP background text layer.
const retiredVetoText = 'bp.backdrop.ghost';
export function validateCanvas(input) {
  if (!object(input)) fail('需要对象');
  if (Object.keys(input).some((key) => !['version', 'nodes', 'groups', 'elements'].includes(key))) fail('未知字段');
  if (input.version !== undefined && input.version !== 1) fail('版本不支持');
  const result = { version: 1, nodes: {}, groups: [], elements: validateCanvasElements(input.elements || []) };
  const nodeMap = getCanvasNodeMap(result), catalog = getCanvasCatalog(result);
  if (input.nodes !== undefined) {
    if (!object(input.nodes)) fail('图层列表无效');
    const nodes = Object.entries(input.nodes).filter(([id]) => id !== retiredVetoText);
    if (nodes.length > catalog.length) fail('图层列表无效');
    for (const [id, value] of nodes) {
      if (!Object.hasOwn(nodeMap, id) || !object(value)) fail(`未知图层 ${id}`);
      const item = {};
      for (const [key, entry] of Object.entries(value)) {
        if (['x', 'y'].includes(key)) { if (!Number.isFinite(entry) || Math.abs(entry) > 5) fail('位置超出范围'); if (entry !== 0) item[key] = Math.round(entry * 1e8) / 1e8; }
        else if (key === 'scale') { if (!Number.isFinite(entry) || entry < 0.1 || entry > 5) fail('缩放需要为 10%–500%'); if (entry !== 1) item.scale = Math.round(entry * 1e6) / 1e6; }
        else if (key === 'typography') { const typography = validateCanvasTypography(entry); if (Object.keys(typography).length) item.typography = typography; }
        else if (key === 'frame') {
          if (entry === undefined) continue;
          const custom = result.elements.find(element => element.id === id);
          if (!nodeMap[id].text && !['text', 'gsi', 'setting'].includes(custom?.type)) fail('仅文字图层支持显示区域');
          item.frame = validateCanvasTextFrame(entry);
        }
        else if (key === 'logic') { if (entry !== undefined) item.logic = validateCanvasNodeLogic(entry, { nodeId: id }); }
        else if (key === 'asset') { const asset = validateCanvasAsset(entry); if (asset) item.asset = asset; }
        else if (key === 'binding') {
          if (entry === undefined) continue;
          if (nodeMap[id].custom || (!nodeMap[id].text && !['image','steam-image'].includes(nodeMap[id].kind) && id !== 'sponsor.image')) fail('仅文字和图片图层支持字段绑定');
          item.binding = validateCanvasBinding(entry);
        }
        else if (key === 'css') { const css = validateNodeCss(entry); if (css) item.css = css; }
        else if (key === 'z') { if (!Number.isSafeInteger(entry) || Math.abs(entry) > 10000) fail('层级无效'); item.z = entry; }
        else if (['hidden', 'locked', 'deleted'].includes(key)) { if (typeof entry !== 'boolean') fail('开关无效'); if (entry) item[key] = true; }
        else if (['prefix', 'suffix', 'text'].includes(key)) {
          if (!nodeMap[id].text || typeof entry !== 'string' || entry.length > (key === 'text' ? 200 : 80) || /[\u0000-\u0008\u000b-\u001f\u007f]/.test(entry)) fail('文字无效');
          if (entry) item[key] = entry;
        } else fail(`未知图层属性 ${key}`);
      }
      if (Object.keys(item).length) result.nodes[id] = item;
    }
  }
  if (input.groups !== undefined) {
    if (!Array.isArray(input.groups) || input.groups.length > 50) fail('分组数量无效');
    const ids = new Set();
    for (const group of input.groups) {
      if (!object(group) || !/^[a-zA-Z0-9_-]{1,50}$/.test(group.id) || ids.has(group.id) || typeof group.name !== 'string' || !group.name.trim() || group.name.length > 60 || !Array.isArray(group.nodes) || group.nodes.length < 1) fail('分组无效');
      const nodes = group.nodes.filter((id) => id !== retiredVetoText);
      if (nodes.length > catalog.length) fail('分组无效');
      if (Object.keys(group).some((key) => !['id', 'name', 'nodes', 'z'].includes(key)) || nodes.some((id) => !Object.hasOwn(nodeMap, id))) fail('分组图层无效');
      if (group.z !== undefined && (!Number.isSafeInteger(group.z) || Math.abs(group.z) > 10000)) fail('分组层级无效');
      ids.add(group.id);
      if (nodes.length) result.groups.push({ id: group.id, name: group.name, nodes: [...new Set(nodes)], ...(group.z === undefined ? {} : { z: group.z }) });
    }
  }
  return result;
}
/** @param {any} config */
export function canvasAncestors(id, config = canvasDefaults) {
  const ancestors = [];
  // Custom elements are roots; only the immutable stock catalog has parents.
  let parent = canvasNodeMap[id]?.parent;
  while (parent) { ancestors.push(parent); parent = canvasNodeMap[parent]?.parent; }
  return ancestors;
}
/** @param {any} config */
export function canvasSelectionRoots(selection, config = canvasDefaults) {
  const map = getCanvasNodeMap(config);
  const selected = new Set(selection);
  return [...selected].filter((id) => Object.hasOwn(map, id) && !canvasAncestors(id, config).some((parent) => selected.has(parent)));
}
export function canvasLocked(config, id) { return [id, ...canvasAncestors(id, config)].some((key) => config.nodes?.[key]?.locked); }
export function canvasDeleted(config, id) { return [id, ...canvasAncestors(id, config)].some((key) => config.nodes?.[key]?.deleted); }
export function deleteCanvasSelection(config, selection) {
  const next = validateCanvas(config), map = getCanvasNodeMap(next);
  const removable = canvasSelectionRoots(selection, next).filter((id) => !canvasLocked(next, id) && !canvasDeleted(next, id));
  const removedCustom = new Set(removable.filter((id) => map[id].custom));
  next.elements = next.elements.filter((element) => !removedCustom.has(element.id));
  for (const id of removable) {
    if (removedCustom.has(id)) delete next.nodes[id];
    else next.nodes[id] = { ...next.nodes[id], deleted: true };
  }
  next.groups = next.groups.map((group) => ({ ...group, nodes: group.nodes.filter((id) => !removedCustom.has(id)) })).filter((group) => group.nodes.length);
  return next;
}
export function restoreCanvasSelection(config, selection) {
  const next = validateCanvas(config);
  for (const id of selection) for (const key of [id, ...canvasAncestors(id, next)]) {
    if (next.nodes[key]?.deleted) delete next.nodes[key].deleted;
  }
  return validateCanvas(next);
}
export function canvasOffset(config, id, parent) {
  const value = config.nodes?.[id] || {};
  return { x: (value.x || 0) * parent.width, y: (value.y || 0) * parent.height };
}
export function canvasCss(config) {
  const safe = validateCanvas(config || canvasDefaults);
  return Object.entries(safe.nodes).map(([id, item]) => {
    const rules = [];
    if (item.x || item.y || item.scale !== undefined) rules.push(`translate:calc(var(--canvas-parent-w,1920px) * ${item.x || 0} + var(--canvas-anchor-x,0px)) calc(var(--canvas-parent-h,1080px) * ${item.y || 0} + var(--canvas-anchor-y,0px)) !important`);
    if (item.scale !== undefined) rules.push(`scale:${item.scale} !important`);
    if (item.z !== undefined) rules.push(`z-index:${item.z} !important`);
    if (item.hidden) rules.push('visibility:hidden !important');
    if (item.frame) rules.push(canvasTextFrameCss(item.frame));
    const font = item.typography;
    if (font) {
      if (font.fontFamily !== undefined) rules.push(`font-family:${canvasFontFamily(font)} !important`);
      if (font.fontSize !== undefined) rules.push(`font-size:${font.fontSize}px !important`);
      if (font.fontWeight !== undefined) rules.push(`font-weight:${font.fontWeight} !important`);
      if (font.italic !== undefined) rules.push(`font-style:${font.italic ? 'italic' : 'normal'} !important`);
      if (font.underline !== undefined) rules.push(`text-decoration:${font.underline ? 'underline' : 'none'} !important`);
      if (font.color !== undefined) rules.push(`color:${font.color} !important`);
      if (font.align !== undefined) rules.push(`text-align:${font.align} !important`);
      if (font.lineHeight !== undefined) rules.push(`line-height:${font.lineHeight} !important`);
      if (font.letterSpacing !== undefined) rules.push(`letter-spacing:${font.letterSpacing}px !important`);
    }
    const base = rules.length ? `.overlay-stage [data-ui-node="${id}"]{${rules.join(';')}}` : '';
    const deleted = item.deleted ? `\n.overlay-stage [data-ui-node="${id}"][data-ui-node="${id}"][data-ui-node="${id}"][data-ui-node="${id}"]{display:none!important}` : '';
    const textFrame = item.frame ? `\n.overlay-stage [data-ui-node="${id}"][data-canvas-custom="true"]::after{${canvasTextFrameCss(item.frame)}}` : '';
    return base + textFrame + (item.css ? '\n' + compileNodeCss(id, item.css) : '') + deleted;
  }).join('\n');
}
// Snap a single selection bounding box to canvas/parent/peer edges and centers.
export function canvasSnap(rect, references, threshold = 6) {
  let dx = 0, dy = 0, bestX = threshold + 1, bestY = threshold + 1, guideX = null, guideY = null;
  for (const target of references) {
    for (const from of [rect.x, rect.x + rect.width / 2, rect.x + rect.width]) for (const to of [target.x, target.x + target.width / 2, target.x + target.width]) {
      const distance = Math.abs(to - from); if (distance <= threshold && distance < bestX) { bestX = distance; dx = to - from; guideX = to; }
    }
    for (const from of [rect.y, rect.y + rect.height / 2, rect.y + rect.height]) for (const to of [target.y, target.y + target.height / 2, target.y + target.height]) {
      const distance = Math.abs(to - from); if (distance <= threshold && distance < bestY) { bestY = distance; dy = to - from; guideY = to; }
    }
  }
  return { dx, dy, guideX, guideY };
}
export function canvasResize(rect, corner, pointer, initialScale = 1) {
  if (!['nw', 'ne', 'sw', 'se'].includes(corner) || !Number.isFinite(pointer.x) || !Number.isFinite(pointer.y) || !Number.isFinite(initialScale) || initialScale <= 0) throw new Error('无效的缩放参数');
  const west = corner.includes('w'), north = corner.includes('n');
  const opposite = { x: rect.x + (west ? rect.width : 0), y: rect.y + (north ? rect.height : 0) };
  const vector = { x: (west ? -1 : 1) * rect.width, y: (north ? -1 : 1) * rect.height };
  const ratio = ((pointer.x - opposite.x) * vector.x + (pointer.y - opposite.y) * vector.y) / (vector.x * vector.x + vector.y * vector.y || 1);
  const scale = Math.max(0.1, Math.min(5, initialScale * ratio));
  const width = rect.width * scale / initialScale, height = rect.height * scale / initialScale;
  return { x: west ? opposite.x - width : opposite.x, y: north ? opposite.y - height : opposite.y, width, height, scale };
}
