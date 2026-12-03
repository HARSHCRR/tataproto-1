// Presentation/editor state. Nothing here affects physics: camera, panels, exploded view, transparency,
// clipping, visibility and display modes never invalidate results.
import { create } from "zustand";

export type Mode = "design" | "connections" | "environment" | "experiments" | "results" | "compare";
export type DisplayMode = "geometry" | "temperature" | "soc" | "voltage" | "current" | "heat" | "topology" | "material";
export type ViewKind = "front" | "back" | "top" | "right" | "left" | "iso";
export type Tool = "select" | "navigate" | "measure";

interface UIState {
  mode: Mode;
  selection: string[];
  tool: Tool;
  gizmo: "translate" | "rotate" | null;
  axisLock: { x: boolean; y: boolean; z: boolean };
  snap: boolean;
  snapMm: number;
  rotSnapDeg: number;
  projection: "persp" | "ortho";
  viewRequest: { kind: ViewKind | "frame" | "frameAll"; nonce: number } | null;
  display: DisplayMode;
  legend: { auto: boolean; min: number; max: number };
  hidden: string[];
  isolated: string[] | null;
  exploded: number;
  enclosureOpacity: number;
  wireframe: boolean;
  clip: { enabled: boolean; axis: "x" | "y" | "z"; offset: number; flip: boolean };
  showDims: boolean;
  showBusbars: boolean;
  showGrid: boolean;
  measure: [number, number, number][];
  panels: { left: boolean; right: boolean; bottom: boolean };
  dialog: null | "wizard" | "polygon" | "projects" | "templates" | "palette" | "shortcuts" | "cells" | "provenance" | "about";
  bottomTab: "timeline" | "events" | "validation" | "jobs";
  engine: "pack_network" | "pybamm_cell";
  pybammCellDefId: string | null;
  toast: { text: string; kind: "info" | "warn" | "error"; nonce: number } | null;
  set: (p: Partial<UIState>) => void;
  select: (ids: string[], mode?: "replace" | "add" | "toggle" | "remove") => void;
  requestView: (kind: ViewKind | "frame" | "frameAll") => void;
  notify: (text: string, kind?: "info" | "warn" | "error") => void;
}

export const useUI = create<UIState>((set, get) => ({
  mode: "design",
  selection: [],
  tool: "select",
  gizmo: "translate",
  axisLock: { x: true, y: true, z: true },
  snap: true,
  snapMm: 1,
  rotSnapDeg: 90,
  projection: "persp",
  viewRequest: null,
  display: "geometry",
  legend: { auto: true, min: 20, max: 45 },
  hidden: [],
  isolated: null,
  exploded: 0,
  enclosureOpacity: 0.18,
  wireframe: false,
  clip: { enabled: false, axis: "x", offset: 0.5, flip: false },
  showDims: false,
  showBusbars: true,
  showGrid: true,
  measure: [],
  panels: { left: true, right: true, bottom: true },
  dialog: null,
  bottomTab: "validation",
  engine: "pack_network",
  pybammCellDefId: null,
  toast: null,
  set: (p) => set(p),
  select: (ids, mode = "replace") => {
    const cur = new Set(get().selection);
    if (mode === "replace") return set({ selection: [...new Set(ids)] });
    for (const id of ids) {
      if (mode === "add") cur.add(id);
      else if (mode === "remove") cur.delete(id);
      else if (cur.has(id)) cur.delete(id);
      else cur.add(id);
    }
    set({ selection: [...cur] });
  },
  requestView: (kind) => set({ viewRequest: { kind, nonce: Math.random() } }),
  notify: (text, kind = "info") => set({ toast: { text, kind, nonce: Math.random() } }),
}));

