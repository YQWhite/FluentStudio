import { Languages } from 'lucide-react';
import { useState } from 'react';
import { availableLanguages, getLanguagePreference, saveLanguagePreference } from '../i18n/runtime';
import { Card } from './controls';
export default function LanguageSettings() {
  const [selection, setSelection] = useState(getLanguagePreference().selection), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  async function change(value: string) { setBusy(true); setError(''); try { await saveLanguagePreference(value); setSelection(value); } catch (issue) { setError(issue instanceof Error ? issue.message : '语言设置保存失败，请重试'); } finally { setBusy(false); } }
  return <Card title="界面语言" kicker="LANGUAGE"><div className="ds-intro"><Languages size={24} /><div><p>选择软件界面的显示语言。</p><small>选手姓名、赛事信息和手动输入的内容保留原文。</small></div><label className="field" style={{ marginLeft: 'auto', minWidth: 160 }}>显示语言<select aria-label="界面显示语言" disabled={busy} value={selection} onChange={event => void change(event.target.value)}><option value="system">跟随系统</option>{availableLanguages.map(language => <option key={language.locale} value={language.locale}>{language.name}</option>)}</select></label></div>{error && <p className="ds-error" role="alert">{error}</p>}</Card>;
}
