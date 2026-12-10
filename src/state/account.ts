import { useSyncExternalStore } from "react";

export type AccountTier = "personal" | "professional" | "developer" | "flagship";
export interface AccountUser {
  id: string;
  loginId: string;
  registrationId?: string;
  avatar?: string | null;
  emailVerified?: boolean;
  email: string;
  nickname: string;
  tier: AccountTier;
}
export interface AccountUsage {
  allowed: boolean;
  unlimited?: boolean;
  remainingSeconds?: number | null;
  totalSeconds?: number | null;
  sessionUsedSeconds?: number;
  resetAt?: number | null;
  leaseId?: string | null;
  leaseExpiresAt?: number | null;
  serverNow?: number;
  reason?: string;
}
export interface AccountState {
  user: AccountUser | null;
  usage: AccountUsage | null;
  policy?: Record<string, unknown>;
  development?: boolean;
  cloudConfigured?: boolean;
  usageEnabled?: boolean;
  deviceRole?: 'replay';
  error?: string;
}
export const tierNames: Record<AccountTier, string> = {
  personal: "个人版",
  professional: "专业版",
  developer: "开发者版",
  flagship: "旗舰版",
};

let value: AccountState | null = null;
let flight: Promise<AccountState> | undefined;
let receivedAt = performance.now();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
function update(next: AccountState) {
  value = next;
  receivedAt = performance.now();
  listeners.forEach((fn) => fn());
  return next;
}
export const useAccount = () => useSyncExternalStore(subscribe, () => value);
export function accountElapsed() {
  return Math.max(0, (performance.now() - receivedAt) / 1000);
}
export function accountAllowed(account: AccountState | null) {
  return !!account && (account.development === true || !!(account.user && account.usage?.allowed));
}
export function accountCanvasAllowed(account: AccountState | null) {
  return account?.development === true || !!account?.user && ["professional", "developer", "flagship"].includes(account.user.tier);
}
export function accountFlagship(account: AccountState | null) {
  return account?.deviceRole !== "replay" && (account?.development === true || account?.user?.tier === "flagship");
}
export function formatDuration(seconds: number | null | undefined) {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return "--:--:--";
  const safe = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(safe / 3600)).padStart(2, "0")}:${String(Math.floor(safe / 60) % 60).padStart(2, "0")}:${String(safe % 60).padStart(2, "0")}`;
}
// 轮询和操作后的刷新共享在途请求。失败时保留上次账号资料，并将用量授权标记为不可用。
export async function refreshAccount() {
  if (flight) return flight;
  flight = (async () => {
    try {
      const response = await fetch("/api/account", {
        cache: "no-store",
        credentials: "same-origin",
        signal: AbortSignal.timeout(3000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "账号服务连接失败");
      return update(data);
    } catch (error) {
      return update({
        user: value?.user || null,
        usage: value?.usage ? { ...value.usage, allowed: false } : null,
        error: error instanceof Error ? error.message : "无法验证使用授权",
      });
    } finally { flight = undefined; }
  })();
  return flight;
}
export async function accountRequest(action: string, body?: unknown, method = "POST") {
  const response = await fetch(`/api/account/${action}`, {
    method,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(45000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "账号操作失败，请稍后重试");
  await refreshAccount();
  return data;
}
