import type { Tab } from '../studio/types';

export type SearchSection = { id: string; label: string; list: string };
export type SearchTarget = { source: string; name: string };
export type SearchReveal = SearchTarget & { state: string; value: string | boolean };
export type ControlSearchEntry = {
  id: string;
  page: Tab;
  tabs: SearchSection[];
  groups: string[];
  name: string;
  kind: 'page' | 'section' | 'control' | 'action' | 'option';
  targets: SearchTarget[];
  options: string[];
  reveals: SearchReveal[];
  sourceFile?: string;
  option?: string;
  fieldId?: string;
};
