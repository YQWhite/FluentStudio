import { useLayoutEffect, useSyncExternalStore } from 'react';

const requests = new Map<string, number>();
const listeners = new Set<() => void>();
let active: string | null = null;
// 优先级数值越小越先显示，同级按 ID 固定顺序。仅当前弹窗易主时通知订阅者。
function publish() {
  const next = [...requests].sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]))[0]?.[0] || null;
  if (next === active) return;
  active = next;
  listeners.forEach((listener) => listener());
}
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const activeModal = () => active;
export function useActiveModal() { return useSyncExternalStore(subscribe, activeModal, () => null); }
/** One modal owns focus at a time; a suspended account form keeps its draft. */
export function useModalSlot(id: string, requested: boolean, priority: number) {
  const owner = useActiveModal();
  useLayoutEffect(() => {
    if (requested) requests.set(id, priority); else requests.delete(id);
    publish();
    return () => { requests.delete(id); publish(); };
  }, [id, requested, priority]);
  return requested && owner === id;
}
