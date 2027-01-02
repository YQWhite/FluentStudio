export type PreflightTarget =
  | "setup"
  | "overview"
  | "account"
  | "tournament"
  | "observer"
  | "replay"
  | "match"
  | "customize"
  | "canvas";
export type PreflightStatus = "pass" | "warn" | "fail" | "skip";
export interface PreflightItem {
  id: string;
  title: string;
  status: PreflightStatus;
  detail: string;
  target: PreflightTarget;
}
export interface PreflightAsset {
  path: string;
  kind: "image" | "font" | "audio";
  target: PreflightTarget;
}
export interface PreflightReport {
  checkedAt: number;
  items: PreflightItem[];
  assets: PreflightAsset[];
  summary: ReturnType<typeof summarizePreflight>;
}
export const preflightLabels: Record<PreflightStatus, string>;
export function summarizePreflight(items: PreflightItem[]): {
  pass: number;
  warn: number;
  fail: number;
  skip: number;
  status: PreflightStatus;
};
export function buildPreflight(input: any): PreflightReport;
export function collectPreflightAssets(
  settings: any,
  match: any,
): PreflightAsset[];
export function desktopPreflight(input: any): PreflightItem[];
