import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { defaults } from '../shared/model.mjs';
import { buildMatchImport, validateMatchData } from '../server/match-data-import.mjs';
const root = path.resolve(import.meta.dirname, '..');
const steamId = index => '76561198000000' + String(index).padStart(3, '0');
const example = {
  format: 'fluent-match-data', version: 1, matchId: 'example-final-bo3', updatedAt: '2026-12-13T15:00:00+08:00',
  settings: {
    event: '示例电竞超级联赛', stage: '总决赛 · BO3', mapScoreSync: true,
    matchRules: { bestOf: 3, autoSides: true, regulationHalf: 12, overtimeHalf: 3 },
    broadcast: { title: '总决赛即将开始', subtitle: 'ALPHA VS BRAVO · BEST OF THREE', brandText: 'EXAMPLE\nCHAMPIONSHIP', location: '上海 · 2026',
      ctColor: '#9bdcf1', tColor: '#f2d489', sponsorLogo: '', scene: 'game', motion: 'full', showGG: false,
      autoResults: false, economyCurve: false, overtimePersistent: true, pauseBrowserAudio: true, pauseSystemAudio: true, overtimeIntroSeconds: 10,
      transition: { style: 'fade', durationMs: 700, color: '#101a45', accent: '#9bdcf1', logo: '' } },
    focus: { showAvatar: true, showAvatarBackground: true, showPortrait: true, hideDefaultAvatar: false, hideRosterDefaultAvatars: false },
    visible: { scoreboard: true, rosters: true, radar: true, focus: true, series: true, announcement: true, killfeed: false },
    announcement: { visible: false, title: '比赛暂停', subtitle: '技术暂停 · 请稍候' },
    sponsors: { enabled: false, interval: 10, items: [{ id: 'example-sponsor', name: '示例赞助商', image: '/assets/logos/g2.webp' }] },
    radar: { fps: 30, effects: true, quality: 'balanced', size: 452, opacity: 0.88 },
    output: { width: 1920, height: 1080, safeArea: 28 },
  },
  players: Array.from({ length: 12 }, (_, index) => ({ steamId: steamId(index + 1), name: index < 6 ? index === 5 ? 'ALPHA COACH' : `ALPHA ${index + 1}` : index === 11 ? 'BRAVO COACH' : `BRAVO ${index - 5}`,
    realName: `示例成员 ${index + 1}`, country: 'CN', isCoach: index === 5 || index === 11,
    avatar: `https://your-server.example/players/player-${String(index + 1).padStart(2, '0')}.png`, portrait: '', avatarJsonUrl: '', avatarJsonPath: 'avatar', cameraUrl: '', cameraEnabled: false })),
  teams: {
    A: { id: 'team-example-alpha', name: 'ALPHA ESPORTS', short: 'ALP', logo: '/assets/logos/g2.webp', color: '#9bdcf1', side: 'CT', series: 1, roster: [1, 2, 3, 4, 5].map(steamId), coachSteamId: steamId(6) },
    B: { id: 'team-example-bravo', name: 'BRAVO ESPORTS', short: 'BRV', logo: '/assets/logos/falcons.webp', color: '#f2d489', side: 'T', series: 0, roster: [7, 8, 9, 10, 11].map(steamId), coachSteamId: steamId(12) },
  },
  veto: [
    { map: 'Dust2', pickerKey: 'A', action: 'ban', picker: 'ALP BAN', state: 'next', score: '', resultKnown: false },
    { map: 'Inferno', pickerKey: 'B', action: 'ban', picker: 'BRV BAN', state: 'next', score: '', resultKnown: false },
    { map: 'Ancient', pickerKey: 'A', action: 'pick', picker: 'ALP PICK', state: 'complete', score: '13 : 9', resultKnown: true },
    { map: 'Mirage', pickerKey: 'B', action: 'pick', picker: 'BRV PICK', state: 'live', score: '8 : 7', resultKnown: true },
    { map: 'Anubis', pickerKey: 'A', action: 'ban', picker: 'ALP BAN', state: 'next', score: '', resultKnown: false },
    { map: 'Train', pickerKey: 'B', action: 'ban', picker: 'BRV BAN', state: 'next', score: '', resultKnown: false },
    { map: 'Nuke', pickerKey: 'decider', action: 'pick', picker: 'DECIDER', state: 'next', score: '', resultKnown: false },
  ],
};
example.veto.forEach((row, index) => { row.order = index + 1; });
const checked = validateMatchData(example);
checked.players.forEach(player => { player.avatar = ''; });
buildMatchImport(structuredClone(defaults), checked);
const output = path.join(root, 'public/examples/match-data.example.json');
fs.mkdirSync(path.dirname(output), { recursive: true }); fs.writeFileSync(output, JSON.stringify(example, null, 2) + '\n');
if (process.argv.includes('--desktop')) {
  const desktop = path.join(os.homedir(), 'Desktop');
  fs.copyFileSync(output, path.join(desktop, 'FluentStudio-比赛数据完整示例.json'));
  fs.copyFileSync(path.join(root, 'docs/第三方比赛数据接入.md'), path.join(desktop, 'FluentStudio-JSON接入说明.md'));
}
console.log('Validated match JSON example: ' + output);
