import { createRoot } from "react-dom/client";
import { MotionConfig } from "motion/react";
import { App } from "./App";
import { boot } from "./store";
import "./styles.css";

// Hand over whatever was typed into the static boot field before JS loaded.
const bootEl = document.getElementById("boot-input") as HTMLTextAreaElement | null;
const handoff = {
  text: bootEl?.value ?? "",
  selection: bootEl ? [bootEl.selectionStart, bootEl.selectionEnd] as const : null,
  focused: bootEl ? document.activeElement === bootEl : true,
};

createRoot(document.getElementById("root")!).render(
  <MotionConfig reducedMotion="user">
    <App handoff={handoff} />
  </MotionConfig>,
);

void boot();
