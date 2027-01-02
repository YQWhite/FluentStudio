export interface FinishedMapSnapshot<T> {
  version: string | null;
  report: T | null;
}
export function receiveFinishedMap<T>(cache: Map<string, T>, snapshot: unknown): Map<string, T>;
export function resolveFinishedMap<T>(match: { finishedMapVersion?: string | null; finishedMap?: T }, cache: ReadonlyMap<string, T>): T | undefined;
