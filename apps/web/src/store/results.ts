// Runs, the active result (bound to its immutable design snapshot) and playback.
import { create } from "zustand";
import { api } from "@/api/client";
import type { Design, Engine, ResultMeta, ResultPayload, RunInfo, Scenario } from "@/api/types";
import { activeDesign, activeScenario, useProject } from "./project";
import { useUI } from "./ui";

export interface Matrix { data: Float32Array; cols: number }
export interface ParsedResult {
  runId: string;
  meta: ResultMeta;
  run: RunInfo;
  t: Float64Array;
  series: Record<string, Float64Array>;
  m: Record<string, Matrix>;
  cellIndex: Map<string, number>;
  decimated: boolean | null;
  decimationNote: string | null;
  nTotal: number;
}

function parse(p: ResultPayload, runId: string): ParsedResult {
  const series: Record<string, Float64Array> = {};
  for (const [k, v] of Object.entries(p.series)) series[k] = Float64Array.from(v, (x) => (x === null ? NaN : x));
  const m: Record<string, Matrix> = {};
  for (const [k, rows] of Object.entries(p.matrices)) {
    const cols = rows.length ? rows[0].length : 0;
    const data = new Float32Array(rows.length * cols);
    rows.forEach((r, i) => r.forEach((x, j) => (data[i * cols + j] = x === null ? NaN : x)));
    m[k] = { data, cols };
  }
  return { runId, meta: p.meta, run: p.run, t: series.t, series, m,
    cellIndex: new Map(p.meta.cell_ids.map((id, i) => [id, i])), decimated: p.decimated,
    decimationNote: p.decimation_note, nTotal: p.n_total_samples };
}

/** Linear interpolation strictly between recorded samples (never beyond the simulated horizon). */
export function sampleAt(t: Float64Array, time: number): { i: number; f: number; interpolated: boolean } {
  const n = t.length;
  if (n === 0) return { i: 0, f: 0, interpolated: false };
  if (time <= t[0]) return { i: 0, f: 0, interpolated: false };
  if (time >= t[n - 1]) return { i: n - 1, f: 0, interpolated: false };
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (t[mid] <= time) lo = mid; else hi = mid; }
  const f = (time - t[lo]) / (t[hi] - t[lo] || 1);
  return { i: lo, f, interpolated: f > 1e-9 && f < 1 - 1e-9 };
}
export function matrixRowAt(mx: Matrix, t: Float64Array, time: number, out?: Float32Array): Float32Array {
  const { i, f } = sampleAt(t, time);
  const res = out ?? new Float32Array(mx.cols);
  const a = i * mx.cols, b = Math.min(i + 1, t.length - 1) * mx.cols;
  for (let j = 0; j < mx.cols; j++) res[j] = mx.data[a + j] * (1 - f) + mx.data[b + j] * f;
  return res;
}
export function seriesAt(s: Float64Array, t: Float64Array, time: number) {
  const { i, f } = sampleAt(t, time);
  return s[i] * (1 - f) + s[Math.min(i + 1, t.length - 1)] * f;
}
export function column(mx: Matrix, j: number): Float64Array {
  const n = mx.data.length / Math.max(mx.cols, 1);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i++) out[i] = mx.data[i * mx.cols + j];
  return out;
}

interface Snapshot { design: Design; scenario: Scenario; engine: Engine; cell_def_id: string | null }

interface ResultsStore {
  runs: RunInfo[];
  active: ParsedResult | null;
  snapshot: Snapshot | null;
  loading: boolean;
  error: string | null;
  compareIds: string[];
  cache: Map<string, { result: ParsedResult; snapshot: Snapshot }>;
  refreshRuns: () => Promise<void>;
  openRun: (id: string) => Promise<void>;
  closeRun: () => void;
  startRun: (label?: string | null) => Promise<RunInfo | null>;
  cancelRun: (id: string) => Promise<void>;
  loadForCompare: (id: string) => Promise<{ result: ParsedResult; snapshot: Snapshot } | null>;
  set: (p: Partial<ResultsStore>) => void;
}

export const useResults = create<ResultsStore>((set, get) => ({
  runs: [],
  active: null,
  snapshot: null,
  loading: false,
  error: null,
  compareIds: [],
  cache: new Map(),
  set: (p) => set(p),
  refreshRuns: async () => {
    const pid = useProject.getState().project.id;
    try { set({ runs: await api.listRuns(pid) }); } catch { /* offline: keep list */ }
  },
  loadForCompare: async (id) => {
    const c = get().cache.get(id);
    if (c) return c;
    try {
      const [payload, snapshot] = await Promise.all([api.result(id), api.snapshot(id)]);
      const entry = { result: parse(payload, id), snapshot };
      get().cache.set(id, entry);
      return entry;
    } catch { return null; }
  },
  openRun: async (id) => {
    set({ loading: true, error: null });
    try {
      const entry = await get().loadForCompare(id);
      if (!entry) throw new Error("Result unavailable (backend offline, run incomplete or not retained).");
      set({ active: entry.result, snapshot: entry.snapshot, loading: false });
      usePlayback.getState().reset(entry.result.t);
      const ui = useUI.getState();
      if (ui.display === "geometry" || ui.display === "material") ui.set({ display: "temperature" });
      ui.set({ mode: "results", bottomTab: "timeline" });
    } catch (e: any) {
      set({ loading: false, error: e.message });
      useUI.getState().notify(e.message, "error");
    }
  },
  closeRun: () => set({ active: null, snapshot: null }),
  startRun: async (label = null) => {
    const { project } = useProject.getState();
    const ui = useUI.getState();
    const design = activeDesign(project), scenario = activeScenario(project);
    try {
      const info = await api.createRun({ project_id: project.id, engine: ui.engine, design, scenario,
        label: label ?? `#${get().runs.filter((r) => !r.sweep_id).length + 1} ${design.name.split(" — ")[0]} r${design.revision} · ${scenario.name.split(":")[0]}${ui.engine === "pybamm_cell" ? " · PyBaMM" : ""}`, sweep_id: null,
        cell_def_id: ui.engine === "pybamm_cell" ? ui.pybammCellDefId : null });
      set({ runs: [info, ...get().runs.filter((r) => r.id !== info.id)] });
      ui.set({ bottomTab: "jobs" });
      return info;
    } catch (e: any) {
      ui.notify(`Run not started: ${e.message}`, "error");
      return null;
    }
  },
  cancelRun: async (id) => {
    try { const r = await api.cancelRun(id); set({ runs: get().runs.map((x) => (x.id === id ? r : x)) }); }
    catch (e: any) { useUI.getState().notify(e.message, "error"); }
  },
}));

// ---------------------------------------------------------------- playback (transient, subscribed by viewport)
interface Playback {
  time: number;
  t0: number;
  t1: number;
  playing: boolean;
  speed: number; // simulated seconds per real second
  setTime: (t: number) => void;
  reset: (t: Float64Array) => void;
  set: (p: Partial<Playback>) => void;
}
export const usePlayback = create<Playback>((set, get) => ({
  time: 0, t0: 0, t1: 0, playing: false, speed: 60,
  setTime: (t) => set({ time: Math.min(Math.max(t, get().t0), get().t1) }),
  reset: (t) => set({ t0: t[0] ?? 0, t1: t[t.length - 1] ?? 0, time: t[t.length - 1] ?? 0, playing: false,
    speed: Math.max(10, Math.round(((t[t.length - 1] ?? 60) / 40) / 10) * 10) }),
  set: (p) => set(p),
}));

let raf = 0;
let last = 0;
usePlayback.subscribe((s, prev) => {
  if (s.playing && !prev.playing) {
    last = performance.now();
    const tick = (now: number) => {
      const st = usePlayback.getState();
      if (!st.playing) return;
      const dt = (now - last) / 1000;
      last = now;
      const nt = st.time + dt * st.speed;
      if (nt >= st.t1) { st.set({ time: st.t1, playing: false }); return; }
      st.set({ time: nt });
      raf = requestAnimationFrame(tick);
    };
    if (s.time >= s.t1) s.set({ time: s.t0 });
    raf = requestAnimationFrame(tick);
  } else if (!s.playing && prev.playing) cancelAnimationFrame(raf);
});
