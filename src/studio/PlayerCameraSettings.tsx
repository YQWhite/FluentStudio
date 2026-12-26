import { Input } from '@/components/ui/input';
import { useEffect, useState } from "react";
import { cameraUrl } from "../../shared/camera.mjs";
import { PlayerCamera } from "../components/PlayerCamera";
import type { PoolPlayer } from "../types";
import { Toggle } from "./controls";

export default function PlayerCameraSettings({
  player,
  onChange,
}: {
  player: PoolPlayer;
  onChange: (patch: Partial<PoolPlayer>) => void;
}) {
  const [preview, setPreview] = useState("");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("avatar");
  useEffect(() => {
    setPreview("");
    setError("");
  }, [player.steamId, player.cameraUrl]);
  // 即使地址没变也提升预览版本号，点「重新连接」时可重载同一路播放器。
  const open = () => {
    try {
      const url = cameraUrl(player.cameraUrl || "");
      if (!url) throw new Error("先填写摄像头播放器网页链接");
      setError("");
      setPreview(url);
      setRevision((n) => n + 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "链接无效");
    }
  };
  return (
    <section className="camera-config" aria-label="选手摄像头配置">
      <header>
        <strong>选手摄像头</strong>
        <Toggle
          label="启用选手摄像头"
          checked={player.cameraEnabled !== false}
          onChange={(enabled) => onChange({ cameraEnabled: enabled })}
        />
      </header>
      <label className="field">
        <span>摄像头播放器网页链接</span>
        <Input
          type="url"
          aria-label="摄像头播放器网页链接"
          value={player.cameraUrl || ""}
          placeholder="https://vdo.ninja/?view=..."
          onChange={(e) => {
            setPreview("");
            onChange({ cameraUrl: e.target.value });
          }}
        />
      </label>
      <p className="hint">
        填写只观看、允许嵌入的播放器网页链接。保存档案后按 SteamID
        随观战选手切换，当前对局的摄像头会提前连接；留空则显示头像。VDO.Ninja
        默认使用纯画面、无音频、裁切铺满，并提高接收清晰度。
      </p>
      <div className="camera-config-actions">
        <button type="button" className="button secondary fit" onClick={open}>
          {preview ? "重新连接预览" : "预览摄像头"}
        </button>
        {preview && (
          <button
            type="button"
            className="button secondary fit"
            onClick={() => setPreview("")}
          >
            关闭预览
          </button>
        )}
        <span role="status">
          {preview
            ? status === "ready"
              ? "播放器网页已载入"
              : status === "failed"
                ? "暂未载入，请检查链接"
                : "正在载入…"
            : "预览未开启"}
        </span>
      </div>
      {error && (
        <p className="camera-error" role="alert">
          {error}
        </p>
      )}
      {preview && (
        <div className="camera-preview-surface">
          <PlayerCamera
            source={preview}
            avatar={player.avatar || "/assets/logos/player_CT_default.png"}
            name={player.name || "选手"}
            steamId={player.steamId}
            revision={revision}
            onState={setStatus}
          />
        </div>
      )}
    </section>
  );
}
