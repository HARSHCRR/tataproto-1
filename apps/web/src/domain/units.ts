// SI internally; convenient display units with explicit conversions.
export const K0 = 273.15;
export const toC = (K: number) => K - K0;
export const toK = (C: number) => C + K0;
export const mm = (m: number) => m * 1000;
export const fromMm = (v: number) => v / 1000;
export const mOhm = (ohm: number) => ohm * 1000;

export function fmt(v: number | null | undefined, digits = 2, unit = ""): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const s = Math.abs(v) >= 1e5 ? v.toExponential(2) : v.toFixed(digits);
  return unit ? `${s} ${unit}` : s;
}
export function fmtDuration(s: number | null | undefined): string {
  if (s === null || s === undefined || !Number.isFinite(s)) return "—";
  const neg = s < 0 ? "−" : "";
  const r = Math.round(Math.abs(s)); // round once, then split (avoids "59 min 60 s")
  if (r >= 3600) { const tm = Math.round(Math.abs(s) / 60); return `${neg}${Math.floor(tm / 60)} h ${(tm % 60).toString().padStart(2, "0")} min`; }
  const m = Math.floor(r / 60), sec = r % 60;
  return m ? `${neg}${m} min ${sec.toString().padStart(2, "0")} s` : `${neg}${sec} s`;
}

/** Unit descriptors used by NumberField: value stored in SI, displayed in `unit`. */
export interface UnitSpec { unit: string; toDisplay: (si: number) => number; fromDisplay: (d: number) => number; step?: number; digits?: number }
export const U = {
  mm: { unit: "mm", toDisplay: mm, fromDisplay: fromMm, step: 0.5, digits: 2 } as UnitSpec,
  degC: { unit: "°C", toDisplay: toC, fromDisplay: toK, step: 1, digits: 1 } as UnitSpec,
  K: { unit: "K", toDisplay: (v) => v, fromDisplay: (v) => v, step: 0.5, digits: 1 } as UnitSpec,
  deg: { unit: "°", toDisplay: (r) => (r * 180) / Math.PI, fromDisplay: (d) => (d * Math.PI) / 180, step: 15, digits: 1 } as UnitSpec,
  mOhm: { unit: "mΩ", toDisplay: mOhm, fromDisplay: (v) => v / 1000, step: 0.1, digits: 3 } as UnitSpec,
  plain: (unit: string, step = 1, digits = 3): UnitSpec => ({ unit, toDisplay: (v) => v, fromDisplay: (v) => v, step, digits }),
  g: { unit: "g", toDisplay: (kg) => kg * 1000, fromDisplay: (g) => g / 1000, step: 1, digits: 1 } as UnitSpec,
  min: { unit: "min", toDisplay: (s) => s / 60, fromDisplay: (m) => m * 60, step: 1, digits: 1 } as UnitSpec,
  pct: { unit: "%", toDisplay: (f) => f * 100, fromDisplay: (p) => p / 100, step: 5, digits: 1 } as UnitSpec,
  m3s_Lmin: { unit: "L/min", toDisplay: (q) => q * 60000, fromDisplay: (l) => l / 60000, step: 10, digits: 1 } as UnitSpec,
  kgs_gs: { unit: "g/s", toDisplay: (q) => q * 1000, fromDisplay: (g) => g / 1000, step: 5, digits: 1 } as UnitSpec,
};
