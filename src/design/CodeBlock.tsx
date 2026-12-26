import { useEffect, useRef, useState } from 'react';
import { Check, Copy, FileCode2 } from 'lucide-react';
import { Button } from './ui';
import './code.css';

export function CodeBlock({ code, title = '代码', language, maxHeight = 260 }: { code: string; title?: string; language?: string; maxHeight?: number }) {
  const [copied, setCopied] = useState(false), [error, setError] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    try { await navigator.clipboard.writeText(code); setCopied(true); setError(''); clearTimeout(timer.current); timer.current = setTimeout(() => setCopied(false), 1500); }
    catch { setError('复制失败，请选中文本复制。'); }
  }
  return <section className="nx-code-block" aria-label={title}>
    <div className="nx-code-heading"><span><FileCode2 size={14}/>{title}</span><div>{language && <small>{language}</small>}<Button variant="ghost" size="small" aria-label={`复制${title}`} onClick={() => void copy()}>{copied ? <Check size={13}/> : <Copy size={13}/>}<span>{copied ? '已复制' : '复制'}</span></Button></div></div>
    <pre tabIndex={0} style={{ maxHeight }}><code>{code}</code></pre>
    {error && <p className="nx-code-error" role="alert">{error}</p>}
  </section>;
}
