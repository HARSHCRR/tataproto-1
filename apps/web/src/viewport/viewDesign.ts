// Which design the viewport shows: the editable current design, or — when inspecting a result that
// belongs to an earlier revision — that run's immutable snapshot (never recolour new geometry with old data).
import { useMemo } from "react";
import type { CellInstance, Design } from "@/api/types";
import { useBackend } from "@/store/backend";
import { activeDesign, useProject } from "@/store/project";
import { useResults } from "@/store/results";
import { useUI } from "@/store/ui";

export interface ViewDesign { design: Design; readOnly: boolean; source: "current" | "snapshot" | "pybamm"; stale: boolean; note: string | null }

export function resultIsCurrent(): { current: boolean; verified: boolean } {
  const { active } = useResults.getState();
  const { project } = useProject.getState();
  const { preflight, online } = useBackend.getState();
  if (!active) return { current: false, verified: false };
  const d = activeDesign(project);
  if (online && preflight && preflight.engine === active.meta.engine) {
    return { current: preflight.design_hash === active.meta.design_hash && preflight.scenario_hash === active.meta.scenario_hash, verified: true };
  }
  return { current: active.run.design_id === d.id && active.run.design_revision === d.revision, verified: false };
}

export function useViewDesign(): ViewDesign {
  const design = useProject((s) => activeDesign(s.project));
  const mode = useUI((s) => s.mode);
  const active = useResults((s) => s.active);
  const snapshot = useResults((s) => s.snapshot);
  const preflight = useBackend((s) => s.preflight);
  return useMemo(() => {
    const showResult = (mode === "results" || mode === "compare") && active && snapshot;
    if (!showResult) return { design, readOnly: false, source: "current", stale: false, note: null };
    if (active.meta.engine === "pybamm_cell") {
      const cd = snapshot.design.cell_definitions.find((c) => c.id === active.meta.study_cell_def_id) ?? snapshot.design.cell_definitions[0];
      const g: any = cd.geometry;
      const h = g.height;
      const cell: CellInstance = { id: "pybamm-cell", name: `${cd.name} — PyBaMM cell study`, type: "cell", cell_def_id: cd.id,
        position: [0, 0, h / 2], rotation: [0, 0, 0], parent_id: null, polarity: "up" };
      return { design: { ...snapshot.design, components: [cell], electrical: { ...snapshot.design.electrical, groups: [] } },
        readOnly: true, source: "pybamm", stale: false,
        note: "PyBaMM Cell Study: one representative cell (volume-averaged temperature). Not spatially resolved." };
    }
    const { current } = resultIsCurrent();
    if (current) return { design, readOnly: false, source: "current", stale: false, note: null };
    return { design: snapshot.design, readOnly: true, source: "snapshot", stale: true,
      note: `Showing this result on its own design snapshot (rev ${active.run.design_revision}). The current design has changed since; edits are disabled in this view.` };
  }, [design, mode, active, snapshot, preflight]);
}

export const isCell = (c: Design["components"][number]): c is CellInstance => c.type === "cell";
