import type { Dispatch, SetStateAction } from "react";
import type { DesktopState, Match, Settings, Status } from "../types";
export type Tab =
  "overview" | "match" | "tournament" | "radar" | "output" | "setup" | "canvas" | "customize" | "workspace" | "replay" | "observer" | "voice" | "listenin";
export interface PanelContext {
  settings: Settings;
  status: Status;
  connection: boolean;
  match: Match;
  desktop: DesktopState;
  scenario: string;
  run: (action: () => Promise<unknown>, success?: string) => Promise<void>;
  save: (patch: unknown) => void;
  copy: (text: string) => void;
  setMode: (mode: "live" | "demo") => void;
  toggleOverlay: () => void;
  download: () => void;
  setScenario: Dispatch<SetStateAction<string>>;
  setTab: Dispatch<SetStateAction<Tab>>;
  url: string;
  port: number;
  open: (value: string) => Promise<any>;
}
