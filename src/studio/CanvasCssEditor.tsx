import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EditorView, basicSetup } from "codemirror";
import { css } from "@codemirror/lang-css";
import { oneDark } from "@codemirror/theme-one-dark";
import { Compartment } from "@codemirror/state";
import { Check, Copy, RotateCcw, X } from "lucide-react";
import { validateNodeCss } from "../../shared/canvas-node-css.mjs";
import "../styles/canvas-css-editor.css";
import { useClientAppearance } from "../client-appearance";

const lightEditorTheme = EditorView.theme({
  "&": { color: "var(--client-text)", backgroundColor: "var(--client-input-bg)" },
  ".cm-content": { caretColor: "var(--client-accent)" },
  ".cm-gutters": { color: "var(--client-text-soft)", backgroundColor: "var(--client-control-bg)", borderColor: "var(--client-line)" },
  ".cm-activeLine,.cm-activeLineGutter": { backgroundColor: "#71896512" },
  "&.cm-focused .cm-selectionBackground,.cm-selectionBackground": { backgroundColor: "#7d9c6230" },
  ".cm-panels,.cm-tooltip": { color: "var(--client-text)", backgroundColor: "var(--client-panel)", borderColor: "var(--client-line)" },
}, { dark: false });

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
    [error, setError] = useState(""),
    [copied, setCopied] = useState(false);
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
        theme.current.of(appearance.mode === "light" ? lightEditorTheme : oneDark),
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
    editor.current?.dispatch({ effects: theme.current.reconfigure(appearance.mode === "light" ? lightEditorTheme : oneDark) });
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
            <pre>
              {
                "color: #ffffff;\nfont-size: 24px;\n\n&:hover {\n  opacity: 0.9;\n}\n\n& .name {\n  letter-spacing: 1px;\n}"
              }
            </pre>
            <p>
              支持当前元素、内部元素及 @media /
              @supports。图片可使用已上传的本地素材地址。
            </p>
            {originalCss && (
              <details>
                <summary>查看原始样式</summary>
                <pre className="canvas-css-original">{originalCss}</pre>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(originalCss);
                      setCopied(true);
                    } catch {
                      setCopied(false);
                    }
                  }}
                >
                  <Copy size={13} />
                  {copied ? "已复制" : "复制原始样式"}
                </button>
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
