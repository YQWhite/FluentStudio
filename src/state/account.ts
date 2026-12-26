import { useSyncExternalStore } from "react";
import { errorText } from '../i18n/message';

export interface AccountUser {
  id: string;
  loginId: string;
  registrationId?: string;
  avatar?: string | null;
  emailVerified?: boolean;
  email: string;
  nickname: string;
}

export interface AccountState {
  user: AccountUser | null;
  development?: boolean;
  cloudConfigured?: boolean;
  deviceRole?: 'replay';
  error?: string;
}


let value: AccountState | null = null;
let revision = 0;
let flight: Promise<AccountState> | undefined;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
};
function update(next: AccountState) {
  if (value && JSON.stringify(value) === JSON.stringify(next)) return value;
  value = next;
  revision++;
  listeners.forEach((fn) => fn());
  return next;
}
export const useAccount = () => useSyncExternalStore(subscribe, () => value);
export const receiveAccount = (next: AccountState) => update(next);
// Share concurrent identity refreshes. Cloud failures never block local tools.
export async function refreshAccount() {
  if (flight) return flight;
  flight = (async () => {
    const requestedRevision = revision;
    try {
      const response = await fetch("/api/account", {
        cache: "no-store",
        credentials: "same-origin",
        signal: AbortSignal.timeout(3000),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "账号服务连接失败");
      return revision !== requestedRevision && value ? value : update(data);
    } catch (error) {
      if (revision !== requestedRevision && value) return value;
      return update({
        user: value?.user || null,
        error: error instanceof Error ? error.message : "无法读取账户信息",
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
  if (!response.ok) throw new Error(errorText(data.error || "账号操作失败，请稍后重试"));
  await refreshAccount();
  return data;
}
