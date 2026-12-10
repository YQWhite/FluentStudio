import { isSteamId } from "../shared/library.mjs";
// 使用当前 GSI 帧解析事件选手，避免按昵称误匹配。演示 ID 仅在演示模式可用。
export function normalizeKill(
  input,
  frame,
  { mode = "live", now = Date.now() } = {},
) {
  const lookup = (id) => {
    if (
      typeof id !== "string" ||
      !(isSteamId(id) || (mode === "demo" && /^demo-\d$/.test(id)))
    )
      throw new Error("击杀事件需要 SteamID64，不能使用昵称匹配");
    const player = frame.players.find((p) => p.id === id);
    if (!player) throw new Error("事件选手不在当前 GSI 对局中");
    return { id: player.id, name: player.name, team: player.team };
  };
  if (
    typeof input.weapon !== "string" ||
    !/^[a-z0-9_]{1,40}$/.test(input.weapon)
  )
    throw new Error("武器标识无效");
  const id = String(
    input.id || `${now}-${input.attackerSteamId}-${input.victimSteamId}`,
  );
  if (id.length > 160) throw new Error("事件标识过长");
  return {
    id,
    attacker: lookup(input.attackerSteamId),
    victim: lookup(input.victimSteamId),
    assist: input.assistSteamId ? lookup(input.assistSteamId) : null,
    weapon: input.weapon,
    headshot: input.headshot === true,
    wallbang: input.wallbang === true,
    noScope: input.noScope === true,
    throughSmoke: input.throughSmoke === true,
    attackerBlind: input.attackerBlind === true,
    flashAssist: input.flashAssist === true,
    airborne: input.airborne === true,
    time: now,
    expiresAt: now + 6500,
  };
}
