/** Beginner / Advanced mode, shared by the whole app and remembered in localStorage.
 *
 *  beginner  the guided Simulation and Ask, with default settings and no knobs
 *  advanced  every tab, plus developer controls on each Simulation step
 */
import { useSyncExternalStore } from "react";

export type Mode = "beginner" | "advanced";
const KEY = "groundtruth-rag:mode";
const listeners = new Set<() => void>();

export const getMode = (): Mode => (localStorage.getItem(KEY) === "advanced" ? "advanced" : "beginner");

export function setMode(m: Mode) {
  localStorage.setItem(KEY, m);
  listeners.forEach((f) => f());
}

export function useMode(): Mode {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getMode,
  );
}
