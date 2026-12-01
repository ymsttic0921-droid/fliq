import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ArrowUp, Sparkle } from "./icons";
import { aiSplit } from "./store";

type Props = {
  handoff: { text: string; selection: readonly [number, number] | null; focused: boolean };
  signedIn: boolean;
  onAdd: (texts: string[]) => void;
  onNeedLogin: () => void;
  onError: (msg: string) => void;
};

const K_DRAFT = "fliq:draft";

export function Composer({ handoff, signedIn, onAdd, onNeedLogin, onError }: Props) {
  const [text, setText] = useState(handoff.text);
  const [focused, setFocused] = useState(handoff.focused);
  const [ai, setAi] = useState<{ loading: boolean; items: { t: string; on: boolean }[] } | null>(null);
  const [pulse, setPulse] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);

  // Take over focus + caret from the static boot field on the first frame.
  useLayoutEffect(() => {
    const el = ref.current!;
    if (handoff.focused) {
      el.focus({ preventScroll: true });
      if (handoff.selection) el.setSelectionRange(handoff.selection[0], handoff.selection[1]);
    }
  }, []);

  useEffect(() => {
    const el = ref.current!;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
    try { localStorage.setItem(K_DRAFT, text); } catch {}
  }, [text]);

  const submit = () => {
    const v = text.trim();
    if (!v) return;
    onAdd([v]);
    setText("");
    setPulse((p) => p + 1);
    ref.current?.focus();
  };

  const runAi = async () => {
    const v = text.trim();
    if (!v) return;
    if (!signedIn) return onNeedLogin();
    setAi({ loading: true, items: [] });
    try {
      const tasks = await aiSplit(v);
      setAi({ loading: false, items: tasks.map((t) => ({ t, on: true })) });
    } catch {
      setAi(null);
      onError("AIに接続できませんでした");
    }
  };

  const acceptAi = () => {
    if (!ai) return;
    const picked = ai.items.filter((i) => i.on).map((i) => i.t);
    if (!picked.length) return;
    onAdd(picked);
    setAi(null);
    setText("");
    setPulse((p) => p + 1);
  };

  const hasText = text.trim().length > 0;

  return (
    <motion.section
      className={`composer glass${focused ? " focused" : ""}`}
      layout
      transition={{ type: "spring", stiffness: 400, damping: 34 }}
    >
      <AnimatePresence>
        <motion.span
          key={pulse}
          className="composer-pulse"
          initial={{ opacity: pulse ? 0.9 : 0, scale: 0.9 }}
          animate={{ opacity: 0, scale: 1.08 }}
          transition={{ duration: 0.6, ease: "easeOut" }}
          aria-hidden
        />
      </AnimatePresence>
      <textarea
        ref={ref}
        className="composer-input"
        value={text}
        placeholder="メモ"
        aria-label="メモ"
        data-testid="composer"
        rows={2}
        enterKeyHint="send"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            submit();
          }
        }}
      />

      <AnimatePresence initial={false}>
        {ai && (
          <motion.div
            className="ai-panel"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ type: "spring", stiffness: 380, damping: 36 }}
            data-testid="ai-panel"
          >
            {ai.loading ? (
              <div className="ai-loading" aria-label="AIで分解中">
                {[68, 52, 80].map((w, i) => (
                  <motion.span key={i} className="bk" style={{ width: `${w}%` }}
                    initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: i * 0.08 }} />
                ))}
              </div>
            ) : (
              <>
                <ul className="ai-list">
                  {ai.items.map((it, i) => (
                    <motion.li key={i}
                      initial={{ opacity: 0, y: 8, filter: "blur(4px)" }}
                      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
                      transition={{ delay: i * 0.06, type: "spring", stiffness: 400, damping: 30 }}>
                      <button
                        className={`ai-chip${it.on ? " on" : ""}`}
                        aria-pressed={it.on}
                        onClick={() => setAi({ ...ai, items: ai.items.map((x, j) => (j === i ? { ...x, on: !x.on } : x)) })}
                      >
                        <span className="ai-check" aria-hidden />{it.t}
                      </button>
                    </motion.li>
                  ))}
                </ul>
                <div className="ai-actions">
                  <motion.button className="pill ghost" whileTap={{ scale: 0.94 }} onClick={() => setAi(null)}>キャンセル</motion.button>
                  <motion.button className="pill primary" whileTap={{ scale: 0.94 }} onClick={acceptAi} data-testid="ai-accept">
                    {ai.items.filter((i) => i.on).length}件追加
                  </motion.button>
                </div>
              </>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <div className="composer-bar">
        <motion.button
          className={`icon-btn ai-btn${ai?.loading ? " spinning" : ""}`}
          aria-label="AIでタスクに分解"
          data-testid="ai-split"
          disabled={!hasText || !!ai?.loading}
          onMouseDown={(e) => e.preventDefault()}
          onClick={runAi}
          whileTap={{ scale: 0.88 }}
          animate={{ opacity: hasText ? 1 : 0.35 }}
        >
          <Sparkle size={18} />
        </motion.button>
        <motion.button
          className="icon-btn send-btn"
          aria-label="追加"
          data-testid="add"
          disabled={!hasText}
          onMouseDown={(e) => e.preventDefault()}
          onClick={submit}
          whileTap={{ scale: 0.86 }}
          animate={{ scale: hasText ? 1 : 0.82, opacity: hasText ? 1 : 0.35 }}
          transition={{ type: "spring", stiffness: 500, damping: 26 }}
        >
          <ArrowUp size={18} />
        </motion.button>
      </div>
    </motion.section>
  );
}
