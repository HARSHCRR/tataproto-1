// Display-mode quantities and colour scales computed from the actual result arrays.
import type * as THREE from "three";
import type { DisplayMode } from "@/store/ui";
import type { ParsedResult } from "@/store/results";
import { divMap, heatMap, seqMap, CSS_GRADIENT } from "./colors";

export interface Quantity { key: string; label: string; unit: string; toDisplay: (v: number) => number; map: (t: number, out?: THREE.Color) => THREE.Color; gradient: string; symmetric?: boolean }

export const QUANTITIES: Partial<Record<DisplayMode, Quantity>> = {
  temperature: { key: "cell_T", label: "Cell temperature", unit: "°C", toDisplay: (k) => k - 273.15, map: heatMap, gradient: CSS_GRADIENT.heat },
  soc: { key: "cell_soc", label: "State of charge", unit: "%", toDisplay: (f) => f * 100, map: seqMap, gradient: CSS_GRADIENT.seq },
  voltage: { key: "cell_V", label: "Cell voltage", unit: "V", toDisplay: (v) => v, map: seqMap, gradient: CSS_GRADIENT.seq },
  current: { key: "cell_I", label: "Cell current (+ discharge)", unit: "A", toDisplay: (v) => v, map: divMap, gradient: CSS_GRADIENT.div, symmetric: true },
  heat: { key: "cell_Q", label: "Cell heat generation", unit: "W", toDisplay: (v) => v, map: heatMap, gradient: CSS_GRADIENT.heat },
};

const rangeCache = new WeakMap<ParsedResult, Map<string, [number, number]>>();
/** Global (whole-run) range of a matrix quantity in display units — stable colours during playback. */
export function autoRange(r: ParsedResult, q: Quantity): [number, number] {
  let m = rangeCache.get(r);
  if (!m) { m = new Map(); rangeCache.set(r, m); }
  const hit = m.get(q.key);
  if (hit) return hit;
  const mx = r.m[q.key];
  let lo = Infinity, hi = -Infinity;
  if (mx) for (const v of mx.data) if (Number.isFinite(v)) { const d = q.toDisplay(v); if (d < lo) lo = d; if (d > hi) hi = d; }
  if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
  if (q.symmetric) { const a = Math.max(Math.abs(lo), Math.abs(hi), 1e-6); lo = -a; hi = a; }
  if (hi - lo < 1e-6) { lo -= 0.5; hi += 0.5; }
  const res: [number, number] = [lo, hi];
  m.set(q.key, res);
  return res;
}
