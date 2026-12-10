import { useEffect, useEffectEvent, useRef, useState } from "react";
import type { ReplayStatus } from "../types";

export class LanError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }

  get timedOut() {
    return this.status === 408 || this.status === 504;
  }
}

export async function request<T>(route: string, body?: object): Promise<T> {
  const signal = AbortSignal.timeout(4000);
  const timeoutMessage = "等待桌面 Studio 响应超时";
  try {
    const response = await fetch(`/api/lan/${route}`, {
      cache: "no-store",
      signal,
      ...(body === undefined ? {} : {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      }),
    });
    if (response.status === 204) return undefined as T;
    if (response.status === 408 || response.status === 504) throw new LanError(timeoutMessage, response.status);
    const result = await response.json();
    if (!response.ok) throw new LanError(result?.error || "操作未完成", response.status);
    return result;
  } catch (issue) {
    if (signal.aborted) throw new LanError(timeoutMessage, 408);
    if (issue instanceof TypeError) throw new LanError("与桌面 Studio 的连接已中断", 0);
    throw issue;
  }
}

export const message = (error: unknown) => error instanceof Error ? error.message : "操作未完成";

export function useChannel<T>(route: string, active: boolean, interval: number, onUnpaired: () => void) {
  const [state, setState] = useState<T>();
  const [pollFailure, setPollFailure] = useState<{ message: string; timedOut: boolean }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const revision = useRef(0);
  const pending = useRef(false);
  const unpaired = useEffectEvent(onUnpaired);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let timer: number;
    // 命令发出时会更新版本号，避免命令之前发起的轮询用旧快照覆盖结果。
    const refresh = async () => {
      if (!pending.current) {
        const version = revision.current;
        try {
          const snapshot = await request<T>(route);
          if (!cancelled && version === revision.current) {
            setState(snapshot);
            setPollFailure(undefined);
          }
        } catch (issue) {
          if (!cancelled && version === revision.current) {
            if (issue instanceof LanError && issue.status === 401) unpaired();
            setPollFailure({ message: message(issue), timedOut: issue instanceof LanError && issue.timedOut });
          }
        }
      }
      if (!cancelled) timer = window.setTimeout(refresh, interval);
    };
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [route, active, interval]);

  async function send(command: object) {
    if (pending.current) throw new Error("请等待当前操作完成");
    pending.current = true;
    revision.current++;
    setBusy(true);
    setError("");
    try {
      const snapshot = await request<T>(route, command);
      setState(snapshot);
      setPollFailure(undefined);
      return snapshot;
    } catch (issue) {
      if (issue instanceof LanError && issue.status === 401) onUnpaired();
      setError(message(issue));
      throw issue;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return { state, fault: pollFailure?.message ?? "", timedOut: pollFailure?.timedOut ?? false, busy, error, send };
}

type ReplayReceipt = {
  intentId: string;
  status: "unknown" | "pending" | "succeeded" | "failed" | "cancelled";
  error?: string;
};
type ReplayProgress = {
  action: string;
  phase: Exclude<ReplayReceipt["status"], "unknown"> | "sending" | "confirming" | "unconfirmed";
  error?: string;
};

const replayRetryWindow = 20_000;
const replayUnconfirmed = "未能确认回放操作，请查看当前状态或在桌面检查";

export function useReplayChannel(onUnpaired: () => void) {
  const { state, fault } = useChannel<ReplayStatus | null>("replay", true, 500, onUnpaired);
  const active = useRef<{ action: string; intentId: string } | undefined>(undefined);
  const [progress, setProgress] = useState<ReplayProgress>();
  useEffect(() => () => { active.current = undefined; }, []);

  // 停止命令可以接管当前操作。收据返回后，只有仍在处理的操作可以更新界面。
  async function invoke(action: string, data?: Record<string, unknown>) {
    if (active.current && (action !== "stop" || active.current.action === "stop"))
      throw new Error("请等待当前回放操作完成");
    // LAN HTTP is not a secure context. getRandomValues is available there.
    const intentId = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, "0")).join("");
    const intent = { action, intentId };
    active.current = intent;
    setProgress({ action, phase: "sending" });
    let confirmationDeadline = performance.now() + replayRetryWindow;
    let accepted = false;

    async function readReceipt(command: object) {
      try {
        const receipt = await request<ReplayReceipt>("replay", { ...command, intentId });
        if (receipt?.intentId !== intentId || !["unknown", "pending", "succeeded", "failed", "cancelled"].includes(receipt.status))
          throw new Error(replayUnconfirmed);
        return receipt;
      } catch (issue) {
        if (issue instanceof SyntaxError ||
            (issue instanceof LanError && (issue.timedOut || issue.status === 0 || issue.status >= 500))) return undefined;
        throw issue;
      }
    }

    try {
      const command = { ...data, action };
      let receipt = await readReceipt(command);
      while (active.current === intent) {
        if (receipt?.status === "succeeded" || receipt?.status === "cancelled") {
          setProgress({ action, phase: receipt.status });
          return;
        }
        if (receipt?.status === "failed") throw new Error(receipt.error || "回放操作未完成");
        if (receipt?.status === "pending") {
          accepted = true;
          confirmationDeadline = performance.now() + replayRetryWindow;
        }
        if (performance.now() >= confirmationDeadline || (accepted && receipt?.status === "unknown"))
          throw new Error(replayUnconfirmed);
        setProgress({ action, phase: receipt?.status === "pending" ? "pending" : "confirming" });
        await new Promise(resolve => setTimeout(resolve, 750));
        if (active.current !== intent) return;
        receipt = await readReceipt({ action: "intent-status" });
        // A missing receipt is the only reason to resubmit. Keep the original ID.
        if (active.current === intent && receipt?.status === "unknown" && !accepted && performance.now() < confirmationDeadline)
          receipt = await readReceipt(command);
      }
    } catch (issue) {
      if (active.current !== intent) return;
      if (issue instanceof LanError && issue.status === 401) onUnpaired();
      const error = message(issue);
      setProgress({ action, phase: error === replayUnconfirmed ? "unconfirmed" : "failed", error });
      throw issue;
    } finally {
      if (active.current === intent) active.current = undefined;
    }
  }

  const busy = progress?.phase === "sending" || progress?.phase === "confirming" || progress?.phase === "pending";
  return { state, fault, busy, progress, invoke };
}
