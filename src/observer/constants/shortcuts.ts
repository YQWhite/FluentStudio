export interface ShortcutItem {
  key: string;
  cmd: string;
  label: string;
  desc: string;
  group: "mode" | "waypoint" | "preview" | "save" | "fly" | "menu";
}

export interface CameraFlightKey {
  key: string;
  label: string;
}

export const OBSERVER_BOOTSTRAP_COMMAND = "exec fluent_broadcast.cfg";

export const RECORDER_SHORTCUTS: ShortcutItem[] = [
  {
    key: "F4",
    cmd: "fo_rec_mode",
    label: "进/出打点模式",
    desc: "一键切入或退出 HLAE 自由运镜模式 (mirv_input camera + 覆盖层提示)",
    group: "mode",
  },
  {
    key: "F5",
    cmd: "fo_wp_add",
    label: "记录当前路径点",
    desc: "把当前自由镜头坐标、朝向、Roll 与 FOV 追加为新关键航点",
    group: "waypoint",
  },
  {
    key: "F6",
    cmd: "fo_wp_del",
    label: "撤销末点",
    desc: "删除刚采集的最后一个路径点",
    group: "waypoint",
  },
  {
    key: "F7",
    cmd: "fo_smooth_play",
    label: "原地试飞轨迹",
    desc: "第三人称平滑预览当前路径（按覆盖层菜单中的时长与 LookAt 试飞，试飞完保持自由视角）",
    group: "preview",
  },
  {
    key: "F8",
    cmd: "fo_save_preset",
    label: "保存 / 追加机位",
    desc: "根据覆盖层菜单当前目标，自动追加到指定点位多机位池或新建独立点位（连录时自动锁同点位）",
    group: "save",
  },
  {
    key: "F9",
    cmd: "fo_stop",
    label: "停止/中止试飞",
    desc: "立即中止当前运镜（导播模式切回第一视角，配置/打点模式保持自由视角）",
    group: "preview",
  },
  {
    key: "F10",
    cmd: "fo_wp_clear",
    label: "清空当前路径点",
    desc: "开始录制下一条新轨迹前清空已缓存的路径点",
    group: "waypoint",
  },
  {
    key: "F11",
    cmd: "fo_path_rec_start",
    label: "开始连续采样",
    desc: "自动进入打点模式并按 0.25s 间隔连续记录自由飞行轨迹",
    group: "fly",
  },
  {
    key: "F12",
    cmd: "fo_path_rec_stop",
    label: "结束并抽稀生成",
    desc: "停止连续采样并用 Douglas-Peucker 算法平滑简化成关键航点",
    group: "fly",
  },
];

export const RECORDER_MENU_SHORTCUTS: ShortcutItem[] = [
  {
    key: "F1",
    cmd: "fo_menu_prev",
    label: "菜单上移一项",
    desc: "打点模式下高亮覆盖层打点菜单上一行设置",
    group: "menu",
  },
  {
    key: "F2",
    cmd: "fo_menu_next",
    label: "菜单下移一项",
    desc: "打点模式下高亮覆盖层打点菜单下一行设置",
    group: "menu",
  },
  {
    key: "F3",
    cmd: "fo_menu_val_next",
    label: "切换当前参数",
    desc: "循环修改当前菜单高亮行的参数（目标、连录、时长、LookAt、权重/触发、离区即停）",
    group: "menu",
  },
  {
    key: "[ / ]",
    cmd: "fo_menu_target_prev / next",
    label: "切换保存点位池",
    desc: "快速在「新建独立点位」与地图内已有各点位多机位池之间切换",
    group: "menu",
  },
  {
    key: "\\",
    cmd: "fo_menu_toggle",
    label: "折叠 / 展开菜单",
    desc: "收起或重新展开游戏覆盖层左侧打点菜单",
    group: "menu",
  },
];

export const MANUAL_SPEC_SHORTCUTS: ShortcutItem[] = [
  {
    key: "1–9 / 0",
    cmd: "slotN",
    label: "手选玩家并抑制 AI",
    desc: "数字键使用游戏原生切人，也可打断自动运镜。开启摄像机抑制后，每次按键都会重新计时 1 秒。",
    group: "mode",
  },
];

export const HLAE_CAMERA_CONTROLS: CameraFlightKey[] = [
  { key: "W A S D", label: "前/左/后/右 飞行" },
  { key: "R / F", label: "镜头升高 / 降低" },
  { key: "鼠标移动", label: "控制视角转向" },
  { key: "Z / X", label: "画面 Roll 滚转倾角" },
  { key: "PgUp / PgDn", label: "调整相机焦距 (FOV)" },
  { key: "+ / -", label: "加快 / 减慢飞行速度" },
];

