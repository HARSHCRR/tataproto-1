// Engineering state: the canonical project. Every edit is a named command recorded as immer patches
// (undo/redo). Design edits bump the design revision so older results are recognisably stale.
import { create } from "zustand";
import { applyPatches, enablePatches, produceWithPatches, type Patch } from "immer";
import type { Design, Project, Scenario } from "@/api/types";
import { nowIso } from "@/domain/ids";
import { newProject } from "@/domain/project";

enablePatches();

export type EditKind = "design" | "scenario" | "meta";
interface Entry { label: string; patches: Patch[]; inverse: Patch[] }

interface ProjectStore {
  project: Project;
  past: Entry[];
  future: Entry[];
  revisionCounter: number;
  saveState: "saved" | "saving" | "local" | "error";
  saveMessage: string | null;
  lastSavedAt: string | null;
  apply: (label: string, recipe: (draft: Project) => void, kind?: EditKind) => void;
  undo: () => void;
  redo: () => void;
  load: (p: Project) => void;
  setSaveState: (s: ProjectStore["saveState"], msg?: string | null) => void;
}

const HISTORY_LIMIT = 300;
const maxRev = (p: Project) => Math.max(1, ...p.designs.map((d) => d.revision));

export const useProject = create<ProjectStore>((set, get) => ({
  project: newProject(),
  past: [],
  future: [],
  revisionCounter: 1,
  saveState: "local",
  saveMessage: null,
  lastSavedAt: null,
  apply: (label, recipe, kind = "design") => {
    const st = get();
    const nextRev = st.revisionCounter + 1;
    const [next, patches, inverse] = produceWithPatches(st.project, (draft: Project) => {
      recipe(draft);
      if (kind === "design") {
        const d = draft.designs.find((x) => x.id === draft.active_design_id);
        if (d) d.revision = nextRev;
      }
      draft.modified = nowIso();
    });
    // no-op unless something other than the 'modified' timestamp changed (it may be unchanged within the same second)
    if (!patches.some((pt) => !(pt.path.length === 1 && pt.path[0] === "modified"))) return;
    set({
      project: next,
      past: [...st.past.slice(-HISTORY_LIMIT + 1), { label, patches, inverse }],
      future: [],
      revisionCounter: kind === "design" ? nextRev : st.revisionCounter,
    });
  },
  undo: () => {
    const st = get();
    const e = st.past[st.past.length - 1];
    if (!e) return;
    set({ project: applyPatches(st.project, e.inverse), past: st.past.slice(0, -1), future: [e, ...st.future] });
  },
  redo: () => {
    const st = get();
    const e = st.future[0];
    if (!e) return;
    set({ project: applyPatches(st.project, e.patches), past: [...st.past, e], future: st.future.slice(1) });
  },
  load: (p) => set({ project: p, past: [], future: [], revisionCounter: maxRev(p) }),
  setSaveState: (s, msg = null) => set({ saveState: s, saveMessage: msg, lastSavedAt: s === "saved" || s === "local" ? nowIso() : get().lastSavedAt }),
}));

export const activeDesign = (p: Project): Design => p.designs.find((d) => d.id === p.active_design_id) ?? p.designs[0];
export const activeScenario = (p: Project): Scenario => p.scenarios.find((s) => s.id === p.active_scenario_id) ?? p.scenarios[0];
export const useDesign = () => useProject((s) => activeDesign(s.project));
export const useScenario = () => useProject((s) => activeScenario(s.project));

/** Edit helper for the active design. */
export function editDesign(label: string, fn: (d: Design, p: Project) => void, kind: EditKind = "design") {
  useProject.getState().apply(label, (p) => fn(activeDesign(p), p), kind);
}
export function editScenario(label: string, fn: (s: Scenario, p: Project) => void) {
  useProject.getState().apply(label, (p) => fn(activeScenario(p), p), "scenario");
}
