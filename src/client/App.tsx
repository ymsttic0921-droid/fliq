import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { Composer } from "./Composer";
import { TaskCard, type SwipeAction } from "./TaskCard";
import { Cloud, Google, Undo } from "./icons";
import {
  STATUSES, addTasks, login, logout, restoreTask, updateTask, useStore,
  type Status, type Task,
} from "./store";

const TAB_LABEL: Record<Status, string> = { todo: "未着手", doing: "進行中", done: "完了" };

type Toast = { id: number; msg: string; undo?: () => void; tone?: "error" };

const spring = { type: "spring", stiffness: 420, damping: 34 } as const;

export function App({ handoff }: { handoff: Parameters<typeof Composer>[0]["handoff"] }) {
  const tasks = useStore((s) => s.tasks);
  const user = useStore((s) => s.user);
  const ready = useStore((s) => s.ready);
  const syncing = useStore((s) => s.syncing);
  const online = useStore((s) => s.online);

  const [tab, setTab] = useState<Status>("todo");
  const [dir, setDir] = useState(0);
  const [toast, setToast] = useState<Toast | null>(null);
  const [sheet, setSheet] = useState<null | "account" | "login">(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const visible = useMemo(() => tasks.filter((t) => !t.deleted), [tasks]);
  const counts = useMemo(() => {
    const c: Record<Status, number> = { todo: 0, doing: 0, done: 0 };
    visible.forEach((t) => c[t.status]++);
    return c;
  }, [visible]);
  const list = useMemo(() => visible.filter((t) => t.status === tab), [visible, tab]);

  const showToast = (t: Omit<Toast, "id">) => {
    clearTimeout(toastTimer.current);
    setToast({ ...t, id: Date.now() });
    toastTimer.current = setTimeout(() => setToast(null), 3600);
  };

  useEffect(() => {
    const p = new URLSearchParams(location.search);
    if (p.get("login") === "failed") {
      showToast({ msg: "ログインできませんでした", tone: "error" });
      history.replaceState(null, "", "/");
    }
  }, []);

  const switchTab = (s: Status) => {
    setDir(Math.sign(STATUSES.indexOf(s) - STATUSES.indexOf(tab)));
    setTab(s);
  };

  const onAdd = (texts: string[]) => {
    addTasks(texts);
    if (tab !== "todo") switchTab("todo");
  };

  const onSwipe = (task: Task, action: SwipeAction) => {
    const prev = { ...task };
    // Let the card start flying before the list re-flows.
    setTimeout(() => {
      if (action.kind === "delete") {
        updateTask(task.id, { deleted: true });
        showToast({ msg: "削除しました", undo: () => restoreTask(prev) });
      } else {
        updateTask(task.id, { status: action.to });
        showToast({ msg: `${TAB_LABEL[action.to]}へ移動`, undo: () => restoreTask(prev) });
      }
    }, 140);
  };

  return (
    <>
      <Backdrop />
      <div className="app">
        <header className="top">
          <motion.div className="wordmark" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} transition={spring}>
            fliq
          </motion.div>
          <div className="top-right">
            <AnimatePresence>
              {user && (syncing || !online) && (
                <motion.span
                  key={online ? "sync" : "off"}
                  className={`sync-ind${online ? "" : " offline"}`}
                  initial={{ opacity: 0, scale: 0.6 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, scale: 0.6 }}
                  aria-label={online ? "同期中" : "オフライン"}
                >
                  <Cloud size={14} />
                </motion.span>
              )}
            </AnimatePresence>
            {!ready ? (
              <span className="bk" style={{ width: 36, height: 36 }} />
            ) : user ? (
              <motion.button
                className="avatar glass" onClick={() => setSheet("account")} aria-label="アカウント"
                data-testid="avatar"
                initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} whileTap={{ scale: 0.9 }} transition={spring}
              >
                {user.picture ? <img src={user.picture} alt="" referrerPolicy="no-referrer" /> : <span>{(user.name ?? user.email)[0]}</span>}
              </motion.button>
            ) : (
              <motion.button
                className="pill glass login-pill" onClick={login} data-testid="login"
                initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} whileTap={{ scale: 0.94 }} transition={spring}
              >
                <Google size={16} /> ログイン
              </motion.button>
            )}
          </div>
        </header>

        <Composer
          handoff={handoff}
          signedIn={!!user}
          onAdd={onAdd}
          onNeedLogin={() => setSheet("login")}
          onError={(msg) => showToast({ msg, tone: "error" })}
        />

        <div className="stage">
        <AnimatePresence initial={false}>
          {!ready ? (
            <motion.div key="skeleton" className="skeleton" exit={{ opacity: 0, filter: "blur(6px)", transition: { duration: 0.3 } }} aria-busy="true" data-testid="skeleton">
              <div className="bk tabs-skel" />
              {[72, 54, 80, 40, 63].map((w, i) => (
                <div key={i} className="glass card skel-card"><div className="bk" style={{ width: `${w}%`, height: 16 }} /></div>
              ))}
            </motion.div>
          ) : (
            <motion.main key="content" initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={spring}>
              <LayoutGroup>
                <nav className="tabs glass" role="tablist">
                  {STATUSES.map((s) => (
                    <button
                      key={s} role="tab" aria-selected={tab === s} data-testid={`tab-${s}`}
                      className={`tab${tab === s ? " active" : ""}`} onClick={() => switchTab(s)}
                    >
                      {tab === s && <motion.span layoutId="tab-ind" className="tab-ind" transition={{ type: "spring", stiffness: 500, damping: 38 }} />}
                      <span className={`dot ${s}`} />
                      <span className="tab-label">{TAB_LABEL[s]}</span>
                      <motion.span key={counts[s]} className="count" data-testid={`count-${s}`}
                        initial={{ scale: 1.5, opacity: 0.4 }} animate={{ scale: 1, opacity: 1 }} transition={{ type: "spring", stiffness: 600, damping: 18 }}>
                        {counts[s]}
                      </motion.span>
                    </button>
                  ))}
                </nav>
              </LayoutGroup>

              <AnimatePresence mode="popLayout" initial={false} custom={dir}>
                <motion.ul
                  key={tab}
                  className="list"
                  custom={dir}
                  initial={{ opacity: 0, x: dir * 36 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: dir * -36 }}
                  transition={spring}
                  data-testid="list"
                >
                  <AnimatePresence initial={false} mode="popLayout">
                    {list.map((t, i) => (
                      <TaskCard key={t.id} task={t} index={i} direction={0} onSwipe={onSwipe}
                        onEdit={(task, text) => updateTask(task.id, { text })} />
                    ))}
                  </AnimatePresence>
                  {list.length === 0 && <Empty status={tab} />}
                </motion.ul>
              </AnimatePresence>
            </motion.main>
          )}
        </AnimatePresence>
        </div>
      </div>

      <AnimatePresence>
        {toast && (
          <motion.div
            key={toast.id}
            className={`toast glass${toast.tone === "error" ? " error" : ""}`}
            role="status" data-testid="toast"
            initial={{ opacity: 0, y: 40, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 30, scale: 0.92 }}
            transition={{ type: "spring", stiffness: 480, damping: 30 }}
          >
            <span>{toast.msg}</span>
            {toast.undo && (
              <motion.button className="toast-undo" whileTap={{ scale: 0.9 }} data-testid="undo"
                onClick={() => { toast.undo!(); setToast(null); }}>
                <Undo size={15} /> 元に戻す
              </motion.button>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <Sheet open={sheet !== null} onClose={() => setSheet(null)}>
        {sheet === "account" && user && (
          <div className="sheet-body" data-testid="account-sheet">
            <div className="who">
              <div className="avatar big">{user.picture ? <img src={user.picture} alt="" referrerPolicy="no-referrer" /> : <span>{(user.name ?? user.email)[0]}</span>}</div>
              <div>
                <div className="who-name">{user.name}</div>
                <div className="who-mail">{user.email}</div>
              </div>
            </div>
            <motion.button className="pill wide danger" whileTap={{ scale: 0.97 }} data-testid="logout"
              onClick={async () => { setSheet(null); await logout(); }}>
              ログアウト
            </motion.button>
          </div>
        )}
        {sheet === "login" && (
          <div className="sheet-body">
            <div className="sheet-title">AI分解にはログインが必要です</div>
            <motion.button className="pill wide google" whileTap={{ scale: 0.97 }} onClick={login}>
              <Google size={18} /> Googleでログイン
            </motion.button>
          </div>
        )}
      </Sheet>
    </>
  );
}

function Empty({ status }: { status: Status }) {
  return (
    <motion.li className="empty" data-testid="empty"
      initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }} transition={{ delay: 0.12, ...spring }}>
      <motion.span className={`empty-orb ${status}`}
        animate={{ y: [0, -6, 0] }} transition={{ duration: 3.2, repeat: Infinity, ease: "easeInOut" }} />
    </motion.li>
  );
}

function Sheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div className="scrim" onClick={onClose}
            initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} />
          <motion.div
            className="sheet glass" role="dialog" aria-modal="true"
            initial={{ y: "110%" }} animate={{ y: 0 }} exit={{ y: "110%" }}
            transition={{ type: "spring", stiffness: 380, damping: 36 }}
            drag="y" dragConstraints={{ top: 0, bottom: 0 }} dragElastic={{ top: 0.05, bottom: 0.8 }}
            onDragEnd={(_, i) => { if (i.offset.y > 90 || i.velocity.y > 600) onClose(); }}
          >
            <div className="grabber" />
            {children}
          </motion.div>
        </>
      )}
    </AnimatePresence>
  );
}

function Backdrop() {
  return (
    <div className="backdrop" aria-hidden>
      <motion.span className="blob b1" animate={{ x: [0, 40, -20, 0], y: [0, 30, 60, 0] }} transition={{ duration: 22, repeat: Infinity, ease: "easeInOut" }} />
      <motion.span className="blob b2" animate={{ x: [0, -50, 10, 0], y: [0, 40, -30, 0] }} transition={{ duration: 26, repeat: Infinity, ease: "easeInOut" }} />
      <motion.span className="blob b3" animate={{ x: [0, 30, -40, 0], y: [0, -40, 20, 0] }} transition={{ duration: 30, repeat: Infinity, ease: "easeInOut" }} />
    </div>
  );
}
