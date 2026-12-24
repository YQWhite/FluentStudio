import { validateSettings } from '../shared/model.mjs';
import { captureActiveLayout, captureLayout } from '../shared/layout-library.mjs';

// Only successfully committed snapshots enter this cache. Their entire object
// graph is frozen; incoming JSON and changed branches always take full validation.
export function createSettingsValidation() {
  const trusted = new WeakSet();
  const diagnostics = { passes: 0, sections: {} };
  function remember(value) {
    if (!value || typeof value !== 'object' || trusted.has(value)) return value;
    for (const child of Object.values(value)) remember(child);
    Object.freeze(value); trusted.add(value); return value;
  }
  function capture(next, previous) {
    if (next.layoutLibrary !== previous.layoutLibrary || next.layoutLibrary?.version !== 2) return captureActiveLayout(next);
    const library = next.layoutLibrary;
    if (!library.items.length) return next;
    const active = library.items.find(item => item.id === library.activeId), configuration = captureLayout(next);
    if (!active || JSON.stringify(active.configuration) === JSON.stringify(configuration)) return next;
    return { ...next, layoutLibrary: { ...library, items: library.items.map(item => item === active ? { ...item, configuration, updatedAt: Math.max(Date.now(), item.updatedAt + 1) } : item) } };
  }
  return { remember, capture,
    validate(next) {
      diagnostics.passes++;
      const clean = validateSettings(next, { trusted, complete: true, onValidate: key => { diagnostics.sections[key] = (diagnostics.sections[key] || 0) + 1; } });
      return { ...next, ...clean };
    },
    diagnostics: () => structuredClone(diagnostics),
  };
}
