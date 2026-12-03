// Compare mode. Centre: shared-scale top-view minimaps, overlaid traces and the ranking table.
// Right: run picker, mandatory constraints, preference weights, and bounded parameter sweeps.
import { Plus, Trash } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import uPlot from "uplot";
import { create } from "zustand";
import { api } from "@/api/client";
import type { Design } from "@/api/types";
import { cellExtents } from "@/domain/layout";
import { fmt, fmtDuration } from "@/domain/units";
import { useBackend } from "@/store/backend";
import { activeDesign, activeScenario, useProject } from "@/store/project";
import { useResults, type ParsedResult } from "@/store/results";
import { useUI } from "@/store/ui";
import { Badge, Button, cx, Empty, NumberField, Row, Section, Select } from "@/ui/primitives";
import { heatMap } from "@/viewport/colors";
import { Chart } from "./Chart";
import { RunStatus } from "./BottomPanel";

interface Constraint { metric: string; op: "<=" | ">="; value: number }
const useCompare = create<{ constraints: Constraint[]; weights: Record<string, number>; result: any; error: string | null; set: (p: any) => void }>((set) => ({
  constraints: [{ metric: "T_max_C", op: "<=", value: 45 }],
  weights: { delivered_energy_Wh: 1, T_max_C: 1, T_spread_max_K: 0.5, mass_kg: 0.5 },
  result: null, error: null,
  set: (p) => set(p),
}));

type Loaded = { id: string; result: ParsedResult; snapshot: { design: Design } };

function useLoadedRuns(ids: string[]) {
  const [loaded, setLoaded] = useState<Loaded[]>([]);
  useEffect(() => {
    let alive = true;
    Promise.all(ids.map(async (id) => { const e = await useResults.getState().loadForCompare(id); return e ? { id, ...e } : null; }))
      .then((xs) => alive && setLoaded(xs.filter(Boolean) as Loaded[]));
    return () => { alive = false; };
  }, [ids.join(",")]);
  return loaded;
}

function useRanking() {
  const ids = useResults((s) => s.compareIds);
  const { constraints, weights } = useCompare();
  const online = useBackend((s) => s.online);
  const runs = useResults((s) => s.runs);
  const statusKey = runs.filter((r) => ids.includes(r.id)).map((r) => r.status).join(",");
  useEffect(() => {
    if (!ids.length || !online) { useCompare.getState().set({ result: null }); return; }
    const t = setTimeout(() => {
      api.compare({ run_ids: ids, constraints, weights }).then((r) => useCompare.getState().set({ result: r, error: null }))
        .catch((e) => useCompare.getState().set({ error: e.message }));
    }, 200);
    return () => clearTimeout(t);
  }, [ids.join(","), JSON.stringify(constraints), JSON.stringify(weights), online, statusKey]);
}

const PALETTE = ["#4aa3ff", "#2dd4bf", "#a78bfa", "#facc15", "#f472b6", "#94a3b8"];

export function CompareView() {
  useRanking();
  const ids = useResults((s) => s.compareIds);
  const loaded = useLoadedRuns(ids);
  const result = useCompare((s) => s.result);
  const error = useCompare((s) => s.error);
  // shared colour scale: min/max of per-cell peak temperature over all compared runs
  const peaks = useMemo(() => loaded.map((l) => {
    const mx = l.result.m.cell_T; const out = new Float64Array(mx?.cols ?? 0).fill(-Infinity);
    if (mx) for (let i = 0; i < mx.data.length; i++) { const j = i % mx.cols; if (mx.data[i] > out[j]) out[j] = mx.data[i]; }
    return out;
  }), [loaded]);
  const all = peaks.flatMap((p) => Array.from(p)).filter(Number.isFinite);
  const lo = all.length ? Math.min(...all) - 273.15 : 20, hi = all.length ? Math.max(...all) - 273.15 : 40;
  const overlay = useMemo(() => {
    if (loaded.length < 1) return null;
    const joined = uPlot.join(loaded.map((l) => [Array.from(l.result.t), Array.from(l.result.series.T_cell_max, (v) => v - 273.15)] as [number[], number[]]));
    return { x: joined[0] as number[], series: loaded.map((l, i) => ({ label: (l.result.run.label ?? l.id).slice(0, 28), color: PALETTE[i % PALETTE.length], values: joined[i + 1] as unknown as number[] })) };
  }, [loaded]);
  if (!ids.length) return (
    <div className="flex h-full items-center justify-center bg-viewport text-[12.5px] text-fg-muted" data-testid="compare-view">
      Tick runs in the Compare panel (right) or the Results run list. Compare at least three designs or scenarios.
    </div>
  );
  return (
    <div className="scroll-thin h-full overflow-auto bg-viewport p-3" data-testid="compare-view">
      <div className="mb-2 flex items-center gap-2 text-[11.5px] text-fg-muted">
        <span>Peak cell temperature over each run · shared scale</span>
        <span className="h-2.5 w-28 rounded-sm" style={{ background: "linear-gradient(to right,#1e3a8a,#2563eb 25%,#14b8a6 45%,#facc15 65%,#f97316 82%,#dc2626)" }} />
        <span className="num">{fmt(lo, 1)} – {fmt(hi, 1)} °C</span>
        {ids.length < 3 && <Badge tone="warn">select ≥ 3 runs for a full comparison</Badge>}
      </div>
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(Math.max(loaded.length, 1), 4)}, minmax(0, 1fr))` }}>
        {loaded.map((l, i) => {
          const row = result?.rows?.find((x: any) => x.run_id === l.id);
          return (
            <div key={l.id} className="rounded border border-line bg-bg-1 p-2" data-testid="compare-card">
              <div className="mb-1 flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: PALETTE[i % PALETTE.length] }} />
                <span className="min-w-0 flex-1 truncate text-[12px] font-medium" title={l.result.run.label ?? ""}>{l.result.run.label}</span>
                {row?.rank && <Badge tone="accent">#{row.rank}</Badge>}
                {row && !row.feasible && <Badge tone="err">fails</Badge>}
              </div>
              <Minimap design={l.snapshot.design} result={l.result} peaks={peaks[i]} lo={lo} hi={hi} />
              <div className="mt-1 grid grid-cols-2 gap-x-2 text-[11px]">
                <span className="text-fg-dim">peak</span><span className="num text-right">{fmt(l.result.meta.metrics.T_max_C, 1)} °C</span>
                <span className="text-fg-dim">energy out</span><span className="num text-right">{fmt(l.result.meta.metrics.delivered_energy_Wh, 1)} Wh</span>
                <span className="text-fg-dim">duration</span><span className="num text-right">{fmtDuration(l.result.meta.metrics.duration_s)}</span>
              </div>
            </div>
          );
        })}
      </div>
      {overlay && (
        <div className="mt-3 h-[220px] rounded border border-line bg-bg-1 p-1">
          <Chart x={overlay.x} series={overlay.series} axes={[{ scale: "C", label: "max cell T [°C]" }]} seek={false} syncKey="cmp" testId="compare-chart" />
        </div>
      )}
      <div className="mt-3 rounded border border-line bg-bg-1">
        {error && <div className="p-2 text-[11.5px] text-err">{error}</div>}
        {result && <RankingTable result={result} />}
      </div>
    </div>
  );
}

function Minimap({ design, result, peaks, lo, hi }: { design: Design; result: ParsedResult; peaks: Float64Array; lo: number; hi: number }) {
  const cells = result.meta.engine === "pybamm_cell" ? [] : design.components.filter((c) => c.type === "cell");
  if (!cells.length) return <div className="flex h-[120px] items-center justify-center rounded bg-bg-0 text-[11px] text-fg-dim">PyBaMM single-cell study · {fmt(result.meta.metrics.T_max_C, 1)} °C peak</div>;
  const enc = design.components.find((c) => c.type === "enclosure");
  const pts = cells.map((c) => c.position);
  const fp = enc && enc.type === "enclosure" ? enc.footprint : null;
  const xs = [...pts.map((p) => p[0]), ...(fp ?? []).map((p) => p[0])], ys = [...pts.map((p) => p[1]), ...(fp ?? []).map((p) => p[1])];
  const cd = design.cell_definitions[0];
  const e = cellExtents(cd);
  const pad = Math.max(e.dx, e.dy);
  const x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, y0 = Math.min(...ys) - pad, y1 = Math.max(...ys) + pad;
  const W = 220, H = Math.max(80, Math.min(160, (W * (y1 - y0)) / (x1 - x0 || 1)));
  const sx = (x: number) => ((x - x0) / (x1 - x0)) * W, sy = (y: number) => H - ((y - y0) / (y1 - y0)) * H;
  const sc = W / (x1 - x0);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded bg-bg-0">
      {fp && <polygon points={fp.map(([x, y]) => `${sx(x)},${sy(y)}`).join(" ")} fill="none" stroke="#3a424f" />}
      {cells.map((c) => {
        if (c.type !== "cell") return null;
        const k = result.cellIndex.get(c.id);
        const v = k !== undefined ? peaks[k] - 273.15 : NaN;
        const col = Number.isFinite(v) ? `#${heatMap((v - lo) / (hi - lo || 1)).getHexString()}` : "#30353d";
        const d = design.cell_definitions.find((x) => x.id === c.cell_def_id) ?? cd;
        const ee = cellExtents(d, Math.abs(c.rotation[1]) > 0.1 ? "horizontal" : "vertical");
        return d.geometry.shape === "cylindrical" && Math.abs(c.rotation[1]) < 0.1
          ? <circle key={c.id} cx={sx(c.position[0])} cy={sy(c.position[1])} r={(ee.dx / 2) * sc} fill={col}><title>{c.id}: {fmt(v, 1)} °C</title></circle>
          : <rect key={c.id} x={sx(c.position[0] - ee.dx / 2)} y={sy(c.position[1] + ee.dy / 2)} width={ee.dx * sc} height={ee.dy * sc} fill={col}><title>{c.id}: {fmt(v, 1)} °C</title></rect>;
      })}
    </svg>
  );
}

function RankingTable({ result }: { result: any }) {
  const info = result.metric_info as Record<string, { label: string; unit: string; better: string }>;
  const keys = Object.keys(info);
  const rows = [...result.rows].sort((a: any, b: any) => (a.rank ?? 99) - (b.rank ?? 99) || (b.feasible ? 1 : 0) - (a.feasible ? 1 : 0));
  return (
    <div className="overflow-auto" data-testid="ranking">
      <div className="px-2 py-1.5 text-[11.5px] text-fg-muted">
        {result.message ?? `${result.n_feasible} of ${rows.length} pass the mandatory constraints (succeeded, no protection cut-off, user limits). Feasible runs are ranked by min–max normalised weighted score.`}
      </div>
      <table className="w-full text-[11px]">
        <thead className="text-left text-fg-dim">
          <tr><th className="px-2 font-normal">rank</th><th className="font-normal">run</th><th className="font-normal">score</th>
            {keys.map((k) => <th key={k} className="px-1 text-right font-normal" title={`${info[k].label} (${info[k].better} is better)`}>{info[k].label}<br /><span className="text-fg-dim">[{info[k].unit}] {info[k].better === "lower" ? "↓" : "↑"}{result.weights[k] ? ` w${result.weights[k]}` : ""}</span></th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r: any) => (
            <tr key={r.run_id} className="border-t border-line/60 align-top">
              <td className="px-2 py-1">{r.rank ? <Badge tone="accent">#{r.rank}</Badge> : r.feasible ? <span className="text-fg-dim">—</span> : <Badge tone="err">fails</Badge>}</td>
              <td className="max-w-[220px] py-1">
                <div className="truncate">{r.label}</div>
                {!r.feasible && <div className="text-[10.5px] text-err">{r.reasons.join("; ")}</div>}
                {r.score_note && <div className="text-[10.5px] text-fg-dim">{r.score_note}</div>}
              </td>
              <td className="num py-1">{r.score != null ? r.score.toFixed(3) : "—"}</td>
              {keys.map((k) => <td key={k} className="num px-1 py-1 text-right">{r.metrics[k] == null ? "—" : k.endsWith("_s") ? fmtDuration(r.metrics[k]) : fmt(r.metrics[k], 2)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------------------------------- right panel

export function ComparePanel() {
  const runs = useResults((s) => s.runs);
  const ids = useResults((s) => s.compareIds);
  const { constraints, weights, result } = useCompare();
  const info = result?.metric_info ?? DEFAULT_INFO;
  const done = runs.filter((r) => r.status === "succeeded" || r.status === "terminated_by_limit" || (r.status === "failed" && r.summary));
  const toggle = (id: string, on: boolean) => useResults.getState().set({ compareIds: on ? [...ids, id] : ids.filter((x) => x !== id) });
  return (
    <div className="scroll-thin h-full overflow-auto" data-testid="compare-panel">
      <Section title={`Runs to compare · ${ids.length}`} right={<button className="text-[11px] text-accent" onClick={() => useResults.getState().set({ compareIds: done.filter((r) => !r.sweep_id).slice(0, 6).map((r) => r.id) })}>latest 6</button>}>
        <div className="flex max-h-[240px] flex-col gap-0.5 overflow-auto">
          {done.slice(0, 60).map((r) => (
            <label key={r.id} className="flex items-center gap-1.5 rounded px-1 py-0.5 text-[11.5px] hover:bg-bg-2">
              <input type="checkbox" checked={ids.includes(r.id)} onChange={(e) => toggle(r.id, e.target.checked)} data-testid={`cmp-${r.id}`} />
              <span className="min-w-0 flex-1 truncate" title={r.label ?? ""}>{r.label}</span>
              <RunStatus status={r.status} />
            </label>
          ))}
          {!done.length && <Empty>No completed runs.</Empty>}
        </div>
      </Section>
      <Section title="Mandatory constraints">
        {constraints.map((c, i) => (
          <div key={i} className="mb-1 flex items-center gap-1">
            <Select value={c.metric} onChange={(v) => useCompare.getState().set({ constraints: constraints.map((x, j) => (j === i ? { ...x, metric: v } : x)) })}
              options={Object.entries(info).map(([k, v]: any) => ({ value: k, label: v.label }))} className="min-w-0 flex-1" />
            <Select value={c.op} onChange={(v) => useCompare.getState().set({ constraints: constraints.map((x, j) => (j === i ? { ...x, op: v } : x)) })} options={[{ value: "<=", label: "≤" }, { value: ">=", label: "≥" }]} />
            <NumberField width="w-[54px]" value={c.value} onChange={(v) => v !== null && useCompare.getState().set({ constraints: constraints.map((x, j) => (j === i ? { ...x, value: v } : x)) })} />
            <button className="text-fg-dim hover:text-err" onClick={() => useCompare.getState().set({ constraints: constraints.filter((_, j) => j !== i) })} aria-label="Remove constraint"><Trash size={12} /></button>
          </div>
        ))}
        <Button onClick={() => useCompare.getState().set({ constraints: [...constraints, { metric: "delivered_energy_Wh", op: ">=", value: 0 }] })}><Plus size={12} /> constraint</Button>
        <p className="mt-1 text-[10.5px] text-fg-dim">Always applied: run succeeded and no protection cut-off. Failing runs are never ranked.</p>
      </Section>
      <Section title="Preference weights">
        {Object.entries(info).map(([k, v]: any) => (
          <div key={k} className="flex items-center gap-2 py-0.5 text-[11.5px]">
            <span className="min-w-0 flex-1 truncate text-fg-muted">{v.label} <span className="text-fg-dim">{v.better === "lower" ? "↓" : "↑"}</span></span>
            <input type="range" min={0} max={3} step={0.5} value={weights[k] ?? 0} className="w-20 accent-[var(--color-accent)]"
              onChange={(e) => useCompare.getState().set({ weights: { ...weights, [k]: +e.target.value } })} />
            <span className="num w-6 text-right">{weights[k] ?? 0}</span>
          </div>
        ))}
        <p className="mt-1 text-[10.5px] text-fg-dim">Score = Σ wᵢ·uᵢ / Σ wᵢ, uᵢ = min–max normalised over feasible runs (1 = best).</p>
      </Section>
      <SweepSection />
    </div>
  );
}

const DEFAULT_INFO: Record<string, { label: string; unit: string; better: string }> = {
  delivered_energy_Wh: { label: "Delivered energy", unit: "Wh", better: "higher" }, T_max_C: { label: "Peak cell temperature", unit: "°C", better: "lower" },
  T_spread_max_K: { label: "Max cell-to-cell spread", unit: "K", better: "lower" }, charge_duration_s: { label: "Charge duration", unit: "s", better: "lower" },
  mass_kg: { label: "Mass (modelled items)", unit: "kg", better: "lower" }, bom_cost: { label: "BOM estimate", unit: "USD", better: "lower" },
};

function SweepSection() {
  const caps = useBackend((s) => s.caps);
  const params: Record<string, { label: string; unit: string }> = caps?.sweep?.parameters ?? {};
  const maxPts: number = caps?.sweep?.max_points ?? 25;
  const [p1, setP1] = useState<{ key: string; values: string }>({ key: "ambient_C", values: "15, 25, 35" });
  const [p2, setP2] = useState<{ key: string; values: string } | null>(null);
  const [sweep, setSweep] = useState<any>(null);
  const [metric, setMetric] = useState("T_max_C");
  const parse = (s: string) => s.split(/[,\s]+/).filter(Boolean).map(Number);
  const v1 = parse(p1.values), v2 = p2 ? parse(p2.values) : [];
  const n = v1.length * (p2 ? v2.length : 1);
  const bad = v1.some((x) => !Number.isFinite(x)) || v2.some((x) => !Number.isFinite(x)) || !v1.length || (p2 && !v2.length);
  useEffect(() => {
    if (!sweep || sweep.status !== "running") return;
    const t = setInterval(() => api.getSweep(sweep.id).then(setSweep).catch(() => {}), 1500);
    return () => clearInterval(t);
  }, [sweep?.id, sweep?.status]);
  const run = async () => {
    const st = useProject.getState().project;
    try {
      const res = await api.sweep({ project_id: st.id, label: `Sweep ${params[p1.key]?.label ?? p1.key}${p2 ? ` × ${params[p2.key]?.label ?? p2.key}` : ""}`, engine: "pack_network",
        design: activeDesign(st), scenario: activeScenario(st), params: [{ key: p1.key, values: v1 }, ...(p2 ? [{ key: p2.key, values: v2 }] : [])] });
      setSweep(res);
      void useResults.getState().refreshRuns();
    } catch (e: any) { useUI.getState().notify(`Sweep rejected: ${e.message}`, "error"); }
  };
  const opts = Object.entries(params).map(([k, v]) => ({ value: k, label: `${v.label} [${v.unit}]` }));
  return (
    <Section title="Parameter sweep (bounded)" testId="sweep">
      {!opts.length ? <Empty>Backend offline.</Empty> : (
        <>
          <Row label="Parameter 1"><Select value={p1.key} onChange={(v) => setP1({ ...p1, key: v })} options={opts} className="max-w-[170px]" /></Row>
          <input value={p1.values} onChange={(e) => setP1({ ...p1, values: e.target.value })} className="mb-1 h-6 w-full rounded border border-line bg-bg-0 px-1.5 text-[12px]" aria-label="Parameter 1 values" data-testid="sweep-values-1" />
          {p2 ? (
            <>
              <Row label="Parameter 2"><Select value={p2.key} onChange={(v) => setP2({ ...p2, key: v })} options={opts} className="max-w-[150px]" /><button className="text-fg-dim hover:text-err" onClick={() => setP2(null)}><Trash size={12} /></button></Row>
              <input value={p2.values} onChange={(e) => setP2({ ...p2, values: e.target.value })} className="mb-1 h-6 w-full rounded border border-line bg-bg-0 px-1.5 text-[12px]" aria-label="Parameter 2 values" />
            </>
          ) : <button className="mb-1 text-[11px] text-accent" onClick={() => setP2({ key: "external_h", values: "5, 15" })}>+ second parameter</button>}
          <div className="flex items-center gap-2">
            <Button variant="primary" disabled={!!bad || n > maxPts} onClick={run} data-testid="run-sweep">Run {n} point{n === 1 ? "" : "s"}</Button>
            <span className={cx("text-[11px]", n > maxPts ? "text-err" : "text-fg-dim")}>limit {maxPts}</span>
          </div>
          {sweep && (
            <div className="mt-2" data-testid="sweep-result">
              <div className="mb-1 flex items-center gap-2 text-[11px]">
                <Badge tone={sweep.status === "complete" ? "ok" : "accent"}>{sweep.status}</Badge>
                <Select value={metric} onChange={setMetric} options={Object.entries(DEFAULT_INFO).map(([k, v]) => ({ value: k, label: v.label }))} />
                {sweep.status === "running" && <button className="text-err" onClick={() => api.cancelSweep(sweep.id).then(setSweep)}>cancel</button>}
              </div>
              <table className="w-full text-[11px]">
                <thead className="text-left text-fg-dim"><tr>{Object.keys(sweep.points[0]?.point ?? {}).map((k) => <th key={k} className="font-normal">{params[k]?.label ?? k}</th>)}<th className="font-normal">status</th><th className="text-right font-normal">{DEFAULT_INFO[metric]?.label}</th></tr></thead>
                <tbody>
                  {sweep.points.map((p: any, i: number) => (
                    <tr key={i} className="border-t border-line/50">
                      {Object.values(p.point).map((v: any, j) => <td key={j} className="num">{v}</td>)}
                      <td><RunStatus status={p.status} /></td>
                      <td className="num text-right">{p.metrics?.[metric] != null ? fmt(p.metrics[metric], 2) : p.infeasible ? <span className="text-err" title={p.infeasible.join("; ")}>infeasible</span> : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="mt-1 text-[10.5px] text-fg-dim">{sweep.note}</p>
              {sweep.status === "complete" && <Button className="mt-1" onClick={() => useResults.getState().set({ compareIds: sweep.points.map((p: any) => p.run_id).filter(Boolean).slice(0, 12) })}>Compare sweep runs</Button>}
            </div>
          )}
        </>
      )}
    </Section>
  );
}
