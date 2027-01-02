import { useReducer, useState, type ReactNode } from 'react';
import { Check, LoaderCircle } from 'lucide-react';
import { availableLanguages, getLanguagePreference, previewLanguage, saveLanguagePreference } from './runtime';
import './language.css';

export default function LanguageGate({ children }: { children: ReactNode }) {
  const initial = getLanguagePreference();
  const [open, setOpen] = useState(initial.needsPrompt), [selection, setSelection] = useState(initial.selection);
  const [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  function select(value: string) {
    setSelection(value);
    void previewLanguage(value).then(refresh);
  }
  if (!open) return children;
  const recommended = availableLanguages.find(language => language.locale === initial.recommendation);
  async function confirm() {
    setBusy(true); setError('');
    try { await saveLanguagePreference(selection); setOpen(false); }
    catch (issue) { setError(issue instanceof Error ? issue.message : '语言设置保存失败，请重试'); }
    finally { setBusy(false); }
  }
  return <main className="language-onboarding" data-language-gate="true"><section className="language-onboarding-card" role="dialog" aria-modal="true" aria-labelledby="language-heading">
    <div className="language-brand"><img src="/assets/branding/fluentstudio.svg" alt="" width="30" height="30"/><span>FLUENT STUDIO</span></div>
    <span className="language-kicker">LANGUAGE / 语言</span><h1 id="language-heading">选择界面语言</h1>
    <p>已根据系统设置为你推荐语言。你可以在软件设置中随时更改。</p>
    <label className="language-select-label">显示语言<select data-language-selection="true" autoFocus disabled={busy} value={selection}
      onChange={event => select(event.target.value)}>
      <option value="system">跟随系统 · {recommended?.name}</option>
      {availableLanguages.map(language => <option key={language.locale} value={language.locale}>{language.name}</option>)}
    </select></label>
    <div className="language-native-names">{availableLanguages.map(language => <button type="button" disabled={busy} key={language.locale}
      className={(selection === 'system' ? initial.recommendation : selection) === language.locale ? 'selected' : ''}
      onClick={() => select(language.locale)}>
      {language.name}{(selection === 'system' ? initial.recommendation : selection) === language.locale && <Check size={14} />}</button>)}</div>
    <div className="language-note"><Check size={15} /><span>选手姓名、赛事名称及读取的数据保留原文。</span></div>
    {error && <p role="alert" className="language-error">{error}</p>}
    <button type="button" className="language-continue" data-language-confirm="true" disabled={busy} onClick={() => void confirm()}>{busy && <LoaderCircle size={17} />}确认并继续</button>
  </section></main>;
}
