import { io } from "socket.io-client";
import type { CinematicPreset, DirectorSnapshot, HlaeStatus, MapMeta } from "./types";
import { trackInputSave } from '../design/save-feedback';
import { errorText } from '../i18n/message';

export interface ObserverStatus {
  onboardingPending: boolean;
  snapshot: DirectorSnapshot | null;
  strategy: Record<string, unknown>;
  cinematics: { settings: Record<string, unknown>; cinematics: CinematicPreset[] };
  maps: Record<string, MapMeta>;
  hlae: HlaeStatus;
}

// 导播服务可能在 HTTP 成功时返回业务失败，两层结果都需要检查。
export async function observerApi<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  return trackInputSave(method, async () => {
  const response = await fetch(`/api/observer/${path}`, {
    method,
    cache: "no-store",
    credentials: "same-origin",
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(errorText(data?.error || "无法连接 AI 导播服务"));
  if (data.ok === false) throw new Error(errorText(data.error || "AI 导播操作失败"));
  return data as T;
  });
}

export function connectObserver() {
  return io("/observer", { autoConnect: false });
}
