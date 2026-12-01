import { useEffect, useRef, useState } from "react";
import {
  animate, motion, useMotionValue, useMotionValueEvent, useTransform, type PanInfo,
} from "motion/react";
import type { Status, Task } from "./store";
import { Check, Play, Trash, Undo } from "./icons";

export type SwipeAction = { kind: "move"; to: Status } | { kind: "delete" };

/** What a right / left flick does from each status. */
export const ACTIONS: Record<Status, { right: SwipeAction; left: SwipeAction }> = {
  todo: { right: { kind: "move", to: "doing" }, left: { kind: "delete" } },
  doing: { right: { kind: "move", to: "done" }, left: { kind: "move", to: "todo" } },
  done: { right: { kind: "delete" }, left: { kind: "move", to: "doing" } },
};

const LABEL: Record<Status, string> = { todo: "未着手", doing: "進行中", done: "完了" };

const look = (a: SwipeAction) =>
  a.kind === "delete"
    ? { label: "削除", color: "var(--c-del)", Icon: Trash }
    : a.to === "doing"
      ? { label: LABEL.doing, color: "var(--c-doing)", Icon: Play }
      : a.to === "done"
        ? { label: LABEL.done, color: "var(--c-done)", Icon: Check }
        : { label: LABEL.todo, color: "var(--c-todo)", Icon: Undo };

type Props = {
  task: Task;
  index: number;
  direction: number;
  onSwipe: (task: Task, action: SwipeAction, dir: 1 | -1) => void;
  onEdit: (task: Task, text: string) => void;
};

export function TaskCard({ task, index, direction, onSwipe, onEdit }: Props) {
  const x = useMotionValue(0);
  const ref = useRef<HTMLLIElement>(null);
  const [editing, setEditing] = useState(false);
  const [armed, setArmed] = useState<0 | 1 | -1>(0);
  const exitDir = useRef<0 | 1 | -1>(0);

  const width = () => ref.current?.offsetWidth ?? 320;
  const threshold = () => Math.min(120, width() * 0.3);

  const rotate = useTransform(x, [-300, 0, 300], [-4, 0, 4]);
  const rightOpacity = useTransform(x, [0, 40, 110], [0, 0.6, 1]);
  const leftOpacity = useTransform(x, [-110, -40, 0], [1, 0.6, 0]);
  const rightScale = useTransform(x, [0, 120], [0.6, 1.1]);
  const leftScale = useTransform(x, [-120, 0], [1.1, 0.6]);

  useMotionValueEvent(x, "change", (v) => {
    const a = v > threshold() ? 1 : v < -threshold() ? -1 : 0;
    if (a !== armed) {
      setArmed(a);
      if (a !== 0) navigator.vibrate?.(8);
    }
  });

  const actions = ACTIONS[task.status];
  const R = look(actions.right);
  const L = look(actions.left);

  const onDragEnd = (_: unknown, info: PanInfo) => {
    const t = threshold();
    const flick = Math.abs(info.velocity.x) > 550 && Math.abs(info.offset.x) > 24;
    const dir: 0 | 1 | -1 =
      info.offset.x > t || (flick && info.velocity.x > 0) ? 1
      : info.offset.x < -t || (flick && info.velocity.x < 0) ? -1
      : 0;
    if (dir === 0) {
      animate(x, 0, { type: "spring", stiffness: 520, damping: 34 });
      return;
    }
    exitDir.current = dir;
    animate(x, dir * (width() + 60), {
      type: "spring", stiffness: 260, damping: 32, velocity: info.velocity.x,
    });
    onSwipe(task, dir === 1 ? actions.right : actions.left, dir);
  };

  return (
    <motion.li
      ref={ref}
      layout
      className="card-wrap"
      data-testid="task"
      data-status={task.status}
      initial={{ opacity: 0, y: -14, scale: 0.96, x: direction * 40 }}
      animate={{ opacity: 1, y: 0, scale: 1, x: 0, transition: { type: "spring", stiffness: 420, damping: 32, delay: Math.min(index, 8) * 0.035 } }}
      exit={{ opacity: 0, scale: 0.92, height: 0, marginTop: 0, transition: { duration: 0.28, ease: [0.4, 0, 0.2, 1] } }}
    >
      <div className="swipe-bg" aria-hidden>
        <motion.div className="swipe-side right" style={{ opacity: rightOpacity, color: R.color }}>
          <motion.span className="swipe-icon" style={{ scale: rightScale, background: R.color }}><R.Icon size={16} /></motion.span>
          <span className="swipe-label">{R.label}</span>
        </motion.div>
        <motion.div className="swipe-side left" style={{ opacity: leftOpacity, color: L.color }}>
          <span className="swipe-label">{L.label}</span>
          <motion.span className="swipe-icon" style={{ scale: leftScale, background: L.color }}><L.Icon size={16} /></motion.span>
        </motion.div>
      </div>

      <motion.div
        className={`card glass status-${task.status}${armed ? " armed" : ""}`}
        style={{ x, rotate, touchAction: "pan-y" }}
        drag={editing ? false : "x"}
        dragDirectionLock
        dragElastic={0.9}
        dragMomentum={false}
        dragConstraints={{ left: 0, right: 0 }}
        onDragEnd={onDragEnd}
        whileTap={editing ? undefined : { scale: 0.985 }}
      >
        <span className={`dot ${task.status}`} aria-hidden />
        {editing ? (
          <EditField
            initial={task.text}
            onDone={(v) => {
              setEditing(false);
              if (v.trim() && v.trim() !== task.text) onEdit(task, v.trim());
            }}
          />
        ) : (
          <button
            className="card-text"
            onClick={() => { if (Math.abs(x.get()) < 4) setEditing(true); }}
            onKeyDown={(e) => {
              // Keyboard equivalent of a flick.
              if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
                e.preventDefault();
                const dir = e.key === "ArrowRight" ? 1 : -1;
                animate(x, dir * (width() + 60), { type: "spring", stiffness: 260, damping: 32 });
                onSwipe(task, dir === 1 ? actions.right : actions.left, dir);
              }
            }}
            aria-label={`${task.text}（${LABEL[task.status]}）を編集`}
          >
            {task.text}
          </button>
        )}
      </motion.div>
    </motion.li>
  );
}

function EditField({ initial, onDone }: { initial: string; onDone: (v: string) => void }) {
  const [v, setV] = useState(initial);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = ref.current!;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  useEffect(() => {
    const el = ref.current!;
    el.style.height = "0px";
    el.style.height = `${el.scrollHeight}px`;
  }, [v]);
  return (
    <textarea
      ref={ref}
      className="card-edit"
      value={v}
      rows={1}
      aria-label="タスクを編集"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => onDone(v)}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); onDone(v); }
        if (e.key === "Escape") onDone(initial);
      }}
    />
  );
}
