import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EditorView, basicSetup } from "codemirror";
import { css } from "@codemirror/lang-css";
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import { Compartment } from "@codemirror/state";
import { Check, RotateCcw, X } from "lucide-react";
import { validateNodeCss } from "../../shared/canvas-node-css.mjs";
import "../styles/canvas-css-editor.css";
import { useClientAppearance } from "../client-appearance";
import { CodeBlock } from '../design/CodeBlock';

const editorTheme = (dark: boolean) => EditorView.theme({
  "&": { color: "var(--nx-code-text)", backgroundColor: "var(--nx-code-bg)" },
  ".cm-content": { caretColor: "var(--nx-accent)" },
  ".cm-cursor": { borderLeftColor: "var(--nx-accent)" },
  ".cm-gutters": { color: "var(--nx-code-muted)", backgroundColor: "var(--nx-code-bg)", borderColor: "var(--nx-code-border)" },
  ".cm-activeLine,.cm-activeLineGutter": { backgroundColor: "var(--nx-code-active)" },
  "&.cm-focused .cm-selectionBackground,.cm-selectionBackground": { backgroundColor: "var(--nx-code-selection)" },
  ".cm-panels,.cm-tooltip": { color: "var(--nx-code-text)", backgroundColor: "var(--nx-code-bg)", borderColor: "var(--nx-code-border)" },
}, { dark });
const codeHighlight = HighlightStyle.define([
  { tag: [tags.keyword, tags.modifier, tags.tagName], color: 'var(--nx-code-keyword)' },
  { tag: [tags.propertyName, tags.attributeName], color: 'var(--nx-code-property)' },
  { tag: [tags.string, tags.attributeValue], color: 'var(--nx-code-string)' },
  { tag: [tags.number, tags.unit, tags.color], color: 'var(--nx-code-number)' },
  { tag: tags.comment, color: 'var(--nx-code-muted)', fontStyle: 'italic' },
  { tag: tags.invalid, color: 'var(--nx-danger)' },
]);

export function CanvasCssEditor({
  name,
  value,
  originalCss = "",
  onChange,
  onClose,
}: {
  name: string;
  value: string;
  originalCss?: string;
  onChange: (source: string) => void;
  onClose: () => void;
}) {
  const appearance = useClientAppearance();
  const theme = useRef(new Compartment());
  const host = useRef<HTMLDivElement>(null),
    modal = useRef<HTMLElement>(null),
    editor = useRef<EditorView | null>(null);
  const initial = useRef(value),
    change = useRef(onChange),
    close = useRef(onClose);
  change.current = onChange;
  close.current = onClose;
  const [draft, setDraft] = useState(value),
    [error, setError] = useState("");
  const errorRef = useRef(error);
  errorRef.current = error;
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const view = new EditorView({
      doc: initial.current,
      parent: host.current!,
      extensions: [
        basicSetup,
        css(),
        theme.current.of(editorTheme(appearance.mode === 'dark')),
        syntaxHighlighting(codeHighlight),
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          "aria-label": `${name} CSS 编辑器`,
          spellcheck: "false",
        }),
        // 保留未通过校验的编辑文本供修正，画布继续显示最近一次通过校验的样式。
        EditorView.updateListener.of((update) => {
          if (!update.docChanged) return;
          const text = update.state.doc.toString();
          setDraft(text);
          try {
            validateNodeCss(text);
            setError("");
            errorRef.current = "";
            change.current(text);
          } catch (failure) {
            const message =
              failure instanceof Error ? failure.message : "CSS 语法有误";
            setError(message);
            errorRef.current = message;
          }
        }),
      ],
    });
    editor.current = view;
    view.focus();
    // Esc 恢复打开编辑器时的样式，快捷确认仅在当前文本通过校验时关闭。
    const keys = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        change.current(initial.current);
        close.current();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        if (!errorRef.current) close.current();
      }
      if (event.key !== "Tab" || (!event.shiftKey && view.hasFocus)) return;
      const targets = Array.from(
        modal.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled),[contenteditable="true"]',
        ) || [],
      );
      const first = targets[0],
        last = targets.at(-1);
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener("keydown", keys, true);
    return () => {
      document.removeEventListener("keydown", keys, true);
      view.destroy();
      editor.current = null;
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  useEffect(() => {
    editor.current?.dispatch({ effects: theme.current.reconfigure(editorTheme(appearance.mode === 'dark')) });
  }, [appearance.mode]);
  const replace = (text: string) => {
    const view = editor.current;
    if (view) {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
      });
      view.focus();
    }
  };
  return createPortal(
    <div className="canvas-css-backdrop">
      <section
        ref={modal}
        className="canvas-css-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="canvas-css-title"
      >
        <header>
          <div>
            <span>ELEMENT STYLE</span>
            <h2 id="canvas-css-title">编辑 {name} 的 CSS</h2>
          </div>
          <button
            type="button"
            aria-label="取消 CSS 编辑"
            onClick={() => {
              onChange(initial.current);
              onClose();
            }}
          >
            <X size={18} />
          </button>
        </header>
        <div className="canvas-css-body">
          <div className="canvas-css-code">
            <div className="canvas-css-caption">
              自定义样式
              <span>{new TextEncoder().encode(draft).length} / 20480 字节</span>
            </div>
            <div className="canvas-css-codemirror" ref={host} />
          </div>
          <aside>
            <strong>实时预览</strong>
            <p>有效的修改会立即预览；语法未完成时保留上一次有效效果。</p>
            <CodeBlock title="CSS 示例" language="CSS" code={"color: #ffffff;\nfont-size: 24px;\n\n&:hover {\n  opacity: 0.9;\n}\n\n& .name {\n  letter-spacing: 1px;\n}"}/>
            <p>
              支持当前元素、内部元素及 @media /
              @supports。图片可使用已上传的本地素材地址。
            </p>
            {originalCss && (
              <details>
                <summary>查看原始样式</summary>
                <CodeBlock title="原始样式" language="CSS" code={originalCss} maxHeight={170}/>
              </details>
            )}
          </aside>
        </div>
        <div
          className={`canvas-css-diagnostic ${error ? "invalid" : ""}`}
          role={error ? "alert" : "status"}
        >
          {error || "样式有效，预览已更新。"}
        </div>
        <footer>
          <button type="button" onClick={() => replace("")}>
            <RotateCcw size={14} />
            恢复默认
          </button>
          <span>Ctrl + Enter 完成 · Esc 取消</span>
          <button
            type="button"
            onClick={() => {
              onChange(initial.current);
              onClose();
            }}
          >
            取消
          </button>
          <button
            type="button"
            className="canvas-css-done"
            disabled={!!error}
            onClick={onClose}
          >
            <Check size={14} />
            完成
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
export default CanvasCssEditor;
