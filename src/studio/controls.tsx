import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Copy, ImagePlus, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Field as FormField, FieldLabel } from '@/components/ui/field';
import { api } from "../state/store";
import type { Settings } from "../types";
import "../styles/assets.css";
import CropDialog from "./CropDialog";
import { SwitchControl } from '../design/ui';
export function AssetField({
  label,
  value,
  onSave,
}: {
  label: string;
  value: string;
  onSave: (value: string) => void;
}) {
  const [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [cropFile, setCropFile] = useState<File | null>(null),
    [notice, setNotice] = useState("");
  const saveLatest = useRef(onSave);
  saveLatest.current = onSave;
  // 上传确认后才替换素材路径。错误也传回裁剪框，保留当前裁剪以便重试。
  const upload = async (data: string, resultInfo: { notice: string }) => {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const result = await api<{ path: string }>("assets", "POST", { data });
      saveLatest.current(result.path);
      setNotice(resultInfo.notice);
    } catch (e) {
      setError(e instanceof Error ? e.message : "上传失败");
      throw e;
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="asset-uploader">
      <span className="asset-uploader-label">{label}</span>
      <div className="asset-uploader-body">
        <div className="asset-uploader-preview">
          {value ? (
            <img src={value} alt={`${label}预览`} />
          ) : (
            <ImagePlus size={24} />
          )}
        </div>
        <div className="asset-uploader-actions">
          <label className="button secondary file-button">
            {busy ? "正在上传…" : value ? "替换图片" : "上传图片"}
            <input
              aria-label={`上传${label}`}
              type="file"
              disabled={busy}
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                const file = e.target.files?.[0];
                setError("");
                setNotice("");
                if (file) {
                  if (file.size > 15 * 1024 * 1024)
                    setError("原图不能大于 15 MB");
                  else if (
                    !["image/png", "image/jpeg", "image/webp"].includes(
                      file.type,
                    )
                  )
                    setError("请选择 PNG、JPEG 或 WebP 图片");
                  else setCropFile(file);
                }
                e.target.value = "";
              }}
            />
          </label>
          <button
            className="button secondary"
            type="button"
            disabled={busy || !value}
            aria-label={`清除${label}`}
            onClick={() => {
              setError("");
              saveLatest.current("");
            }}
          >
            <X size={13} /> 清除
          </button>
          <small>PNG / JPEG / WebP，原图最大 15 MB，上传前可裁剪</small>
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <small role="status">{notice}</small>}
      {cropFile && (
        <CropDialog
          file={cropFile}
          label={label}
          onClose={() => setCropFile(null)}
          onApply={upload}
        />
      )}
    </div>
  );
}
export function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
  ...props
}: {
  checked: boolean;
  onChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
  'data-search-id'?: string;
}) {
  return <SwitchControl {...props} checked={checked} onCheckedChange={onChange} label={label} disabled={disabled}/>;
}
export function Card({
  title,
  kicker,
  children,
  className = "",
}: {
  title: string;
  kicker?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`card ${className}`}>
      <div className="card-heading">
        <div>
          {kicker && <span>{kicker}</span>}
          <h3>{title}</h3>
        </div>
      </div>
      <div className="nx-card-body">{children}</div>
    </section>
  );
}
export function Field({
  label,
  value,
  onSave,
  type = "text",
  suffix,
  multiline = false,
}: {
  label: string;
  value: string | number;
  onSave: (v: string) => void;
  type?: string;
  suffix?: string;
  multiline?: boolean;
}) {
  const [text, setText] = useState(String(value));
  const fieldId = useId();
  useEffect(() => setText(String(value)), [value]);
  return (
    <FormField className="field">
      <FieldLabel htmlFor={fieldId}>
        {label}
        {suffix && <small>{suffix}</small>}
      </FieldLabel>
      {multiline ? (
        <Textarea
          id={fieldId} aria-label={label}
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            if (text !== String(value)) onSave(text);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.ctrlKey) e.currentTarget.blur();
          }}
        />
      ) : (
        <Input
          id={fieldId} aria-label={label}
          type={type}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            if (text !== String(value)) onSave(text);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
          }}
        />
      )}
    </FormField>
  );
}
export function TeamPreview({ team }: { team: Settings["teams"]["A"] }) {
  return (
    <div className="team-preview">
      {team.logo ? (
        <img src={team.logo} alt={team.short} />
      ) : (
        <b>{team.short}</b>
      )}
      <span>
        {team.name}
        <small>{team.side}</small>
      </span>
    </div>
  );
}
export function Metric({
  icon,
  label,
  value,
  detail,
  tag,
}: {
  icon: ReactNode;
  label: string;
  value: string;
  detail: string;
  tag: string;
}) {
  return (
    <div className="card metric">
      <div className="metric-heading">
        <span>
          {icon}
          {label}
        </span>
        <small>{tag}</small>
      </div>
      <strong>{value}</strong>
      <p>{detail}</p>
    </div>
  );
}
export function SourceRow({
  name,
  note,
  url,
  onCopy,
}: {
  name: string;
  note: string;
  url: string;
  onCopy: (v: string) => void;
}) {
  return (
    <div className="source-row">
      <div>
        <strong>{name}</strong>
        <span>{note}</span>
      </div>
      <code>{url}</code>
      <button className="button secondary" onClick={() => onCopy(url)}>
        <Copy size={14} />
        复制
      </button>
    </div>
  );
}
// 将旧队标路径映射到当前素材目录。换算后两队在同一侧时，以 A 队为准调整 B 队。
export function convertLegacy(input: any) {
  const result: any = {
    event: input.tournamentName,
    stage: input.hudState?.topRight || "PLAYOFFS",
    visible: {
      scoreboard: input.hudScorebarVisible !== false,
      rosters: input.hudSidesVisible !== false,
      radar: input.hudRadarVisible !== false,
      series: input.hudVetoVisible !== false,
    },
    players: {},
  };
  if (input.teams?.A && input.teams?.B) {
    result.teams = {};
    for (const key of ["A", "B"]) {
      const t = input.teams[key];
      result.teams[key] = {
        name: t.name,
        short: t.name.slice(0, 5),
        color: t.color,
        side: t.side === "T" ? "T" : "CT",
        logo: t.logo?.startsWith("/logos/") ? `/assets${t.logo}` : "",
        series: Number(t.series || 0),
      };
    }
    if (result.teams.A.side === result.teams.B.side)
      result.teams.B.side = result.teams.A.side === "CT" ? "T" : "CT";
  }
  for (const [id, name] of Object.entries(input.playerCustomNames || {}))
    result.players[id] = { name };
  return result;
}
