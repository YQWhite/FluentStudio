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
    desc: "打开或退出 HLAE 自由运镜模式。",
    group: "mode",
  },
  {
    key: "F5",
    cmd: "fo_wp_add",
    label: "记录当前路径点",
    desc: "记录当前机位坐标、朝向、Roll 和 FOV。",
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
    desc: "按菜单时长和 LookAt 预览路径；结束后保持自由视角。",
    group: "preview",
  },
  {
    key: "F8",
    cmd: "fo_save_preset",
    label: "保存 / 追加机位",
    desc: "保存到目标点位或新建点位；连录时追加机位。",
    group: "save",
  },
  {
    key: "F9",
    cmd: "fo_stop",
    label: "停止/中止试飞",
    desc: "停止运镜。导播模式切回第一视角；配置模式保持自由视角。",
    group: "preview",
  },
  {
    key: "F10",
    cmd: "fo_wp_clear",
    label: "清空当前路径点",
    desc: "清空航点并开始新路径。",
    group: "waypoint",
  },
  {
    key: "F11",
    cmd: "fo_path_rec_start",
    label: "开始连续采样",
    desc: "进入打点模式，每 0.25 秒记录一个航点。",
    group: "fly",
  },
  {
    key: "F12",
    cmd: "fo_path_rec_stop",
    label: "结束并抽稀生成",
    desc: "停止采样并简化路径航点。",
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
    desc: "修改目标、连录、时长、LookAt、权重或触发条件。",
    group: "menu",
  },
  {
    key: "[ / ]",
    cmd: "fo_menu_target_prev / next",
    label: "切换保存点位池",
    desc: "切换新建点位或已有点位机位池。",
    group: "menu",
  },
  {
    key: "\\",
    cmd: "fo_menu_toggle",
    label: "折叠 / 展开菜单",
    desc: "折叠或展开打点菜单。",
    group: "menu",
  },
];

export const MANUAL_SPEC_SHORTCUTS: ShortcutItem[] = [
  {
    key: "1–9 / 0",
    cmd: "slotN",
    label: "手选玩家并抑制 AI",
    desc: "数字键切换选手或中止运镜。启用摄像机抑制后，每次按键重置 1 秒计时。",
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

