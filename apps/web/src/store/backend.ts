// Backend availability, capabilities and debounced preflight of the active design/scenario.
import { create } from "zustand";
import { api } from "@/api/client";
import type { PreflightReport } from "@/api/types";
import { activeDesign, activeScenario, useProject } from "./project";
import { useUI } from "./ui";

interface BackendStore {
  online: boolean | null;
  health: any;
  caps: any;
  preflight: PreflightReport | null;
  preflightKey: string | null;
  preflightError: string | null;
  checking: boolean;
  set: (p: Partial<BackendStore>) => void;
}
export const useBackend = create<BackendStore>((set) => ({
  online: null, health: null, caps: null, preflight: null, preflightKey: null, preflightError: null, checking: false,
  set: (p) => set(p),
}));

export async function pollHealth() {
  try {
    const h = await api.health();
    const was = useBackend.getState().online;
    useBackend.getState().set({ online: true, health: h });
    if (!was) {
      useBackend.getState().set({ caps: await api.capabilities().catch(() => null) });
      schedulePreflight(0);
    }
  } catch {
    useBackend.getState().set({ online: false });
  }
}

let timer: ReturnType<typeof setTimeout> | null = null;
let seq = 0;
export function schedulePreflight(delay = 350) {
  if (timer) clearTimeout(timer);
  timer = setTimeout(runPreflight, delay);
}
async function runPreflight() {
  const b = useBackend.getState();
  if (!b.online) return;
  const { project } = useProject.getState();
  const ui = useUI.getState();
  const d = activeDesign(project), s = activeScenario(project);
  const key = `${d.id}:${d.revision}:${s.id}:${ui.engine}:${ui.pybammCellDefId}:${project.modified}`;
  const my = ++seq;
  b.set({ checking: true });
  try {
    const rep = await api.preflight(d, s, ui.engine, ui.engine === "pybamm_cell" ? ui.pybammCellDefId : null);
    if (my === seq) useBackend.getState().set({ preflight: rep, preflightKey: key, preflightError: null, checking: false });
  } catch (e: any) {
    if (my === seq) useBackend.getState().set({ preflightError: e.message, checking: false, preflight: null });
  }
}
