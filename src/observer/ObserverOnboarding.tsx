import { useEffect, useRef, useState } from "react";
import { Clapperboard, Crosshair, Hand, X } from "lucide-react";
import { useModalSlot } from "../state/modal-queue";
import { observerApi, type ObserverStatus } from "./api";
import "./styles/onboarding.css";

const features = [
  { icon: Crosshair, name: "击杀预测切人", description: "根据交火概率切换第一人称视角。" },
  { icon: Clapperboard, name: "自动第三人称运镜", description: "按点位和比赛阶段播放机位轨迹。" },
  { icon: Hand, name: "摄像机抑制", description: "按数字键手切后，保留 1 秒人工控制。" },
];

export default function ObserverOnboarding({ onOpen }: { onOpen: () => void }) {
  const [pending, setPending] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const saveInFlight = useRef(false);
  const visible = useModalSlot("observer-onboarding", pending, 35);

  useEffect(() => {
    const controller = new AbortController();
    void observerApi<ObserverStatus>("status", "GET", undefined, controller.signal)
      .then((status) => setPending(status.onboardingPending === true))
      .catch(() => {});
    return () => controller.abort();
  }, []);
  useEffect(() => {
    if (!visible || !dialog.current) return;
    const element = dialog.current;
    element.showModal();
    heading.current?.focus();
    return () => element.close();
  }, [visible]);

  // 先确认服务端已记录引导完成，再关闭弹窗或打开工作区。保存失败时留在引导页。
  async function complete(open: boolean) {
    if (saveInFlight.current) return;
    saveInFlight.current = true;
    setSaving(true);
    setError("");
    try {
      await observerApi("onboarding", "POST");
      setPending(false);
      if (open) onOpen();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "保存引导状态失败，请重试。");
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  }
  if (!visible) return null;

  return (
    <dialog ref={dialog} className="observer-onboarding" aria-labelledby="observer-onboarding-title" aria-describedby="observer-onboarding-intro"
      onCancel={(event) => { event.preventDefault(); void complete(false); }}>
      <button type="button" className="fo-onboarding-close" aria-label="关闭 AI 导播引导" disabled={saving} onClick={() => void complete(false)}><X size={18} /></button>
      <header className="fo-onboarding-header">
        <span className="fo-onboarding-symbol"><Clapperboard size={22} aria-hidden="true" /></span>
        <div>
          <h2 ref={heading} id="observer-onboarding-title" tabIndex={-1}>认识 AI 导播</h2>
          <p id="observer-onboarding-intro">以下功能默认关闭，可在 AI 导播工作区按需开启。</p>
        </div>
      </header>
      <ul className="fo-onboarding-features">
        {features.map(({ icon: Icon, name, description }) => <li key={name}>
          <Icon size={17} aria-hidden="true" />
          <div><strong>{name}</strong><p>{description}</p></div>
        </li>)}
      </ul>
      <p className="fo-onboarding-note">在导播总览右上角点击「一键启动 CS2 观战」，即可连接 HLAE。</p>
      {error && <p role="alert" className="fo-onboarding-error">{error}</p>}
      <footer className="fo-onboarding-actions">
        <button type="button" className="button secondary" disabled={saving} onClick={() => void complete(false)}>暂不开启</button>
        <button type="button" className="button primary" disabled={saving} onClick={() => void complete(true)}>前往配置</button>
      </footer>
    </dialog>
  );
}
