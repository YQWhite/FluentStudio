import { AudioLines, Clapperboard, Crosshair, Film, Frame, LayoutDashboard, Layers3, Monitor, Radio, Settings2, Trophy, UsersRound, Users, type LucideIcon } from 'lucide-react';
import type { Tab } from '../studio/types';
export type PageDefinition = { id: Tab; label: string; group: string; description: string; icon: LucideIcon; keywords: string; };
export const navigation: PageDefinition[] = [
  { id: 'overview', label: '导播工作台', group: '播出控制', description: '查看节目画面，控制场景与播出状态。', icon: LayoutDashboard, keywords: 'overview 总览 开播检查 场景 HUD' },
  { id: 'observer', label: '自动导播', group: '播出控制', description: '管理自动切人、运镜策略与游戏连接。', icon: Clapperboard, keywords: 'observer AI 自动 机位 HLAE' },
  { id: 'replay', label: '击杀回放', group: '播出控制', description: '配置回放设备，管理录制片段与上屏播放。', icon: Film, keywords: 'replay OBS NDI 片段' },
  { id: 'voice', label: '语音捕获', group: '播出控制', description: '关联队伍语音与选手身份。', icon: AudioLines, keywords: 'voice OOPZ BOT 语音 频道' },
  { id: 'listenin', label: '局内互动', group: '播出控制', description: '管理语音片段、字幕和聊天信息。', icon: Radio, keywords: 'listenin 录音 字幕 文字 聊天' },
  { id: 'tournament', label: '锦标赛管理', group: '赛事准备', description: '从赛程找到下一场比赛，加载转播配置。', icon: Trophy, keywords: 'tournament 赛程 对阵 积分 赛制' },
  { id: 'match', label: '比赛配置', group: '赛事准备', description: '准备队伍、阵容、地图与赛事素材。', icon: UsersRound, keywords: 'match BO 阵容 BP 队伍 选手池' },
  { id: 'canvas', label: '画布编辑', group: '画面制作', description: '编排 HUD 元素，调整图层与交互规则。', icon: Frame, keywords: 'canvas 图层 HUD 画布 设计' },
  { id: 'customize', label: '素材与布局', group: '画面制作', description: '管理选手图片、摄像头和布局细节。', icon: Layers3, keywords: 'customize 自定义 头像 半身照 图片 素材' },
  { id: 'radar', label: '小地图', group: '画面制作', description: '调整地图样式、尺寸与渲染质量。', icon: Crosshair, keywords: 'radar 地图 FPS 效果' },
  { id: 'output', label: '输出设置', group: '画面制作', description: '设置画布尺寸，获取 OBS 捕获地址。', icon: Monitor, keywords: 'output OBS 分辨率 4K 捕获 输出' },
  { id: 'setup', label: '软件设置', group: '工作空间', description: '管理连接、网站数据、外观与本地配置。', icon: Settings2, keywords: 'setup connection GSI API 同步 外观 主题 背景 设置' },
  { id: 'workspace', label: '团队空间', group: '工作空间', description: '通过可选登录，与团队共享配置和素材。', icon: Users, keywords: 'workspace 团队 云同步 登录 账户' },
];
export const pageById = (id: string) => navigation.find(page => page.id === id);
export const navigationGroups = [...new Set(navigation.map(page => page.group))];
export function readPage(): Tab { return pageById(location.hash.replace(/^#\/?/, '').split('?')[0])?.id || 'overview'; }
