// Results mode: runs list, active-result metrics, hottest-cell navigation, selected-cell readout, steps,
// provenance and exports. Every number here comes from the solver's result payload.
import { Flame, Trash } from "lucide-react";
import { useState } from "react";
import { api } from "@/api/client";
import { fmt, fmtDuration } from "@/domain/units";
import { matrixRowAt, usePlayback, useResults, type ParsedResult } from "@/store/results";
import { activeDesign, useProject } from "@/store/project";
import { useUI } from "@/store/ui";
import { Badge, Button, cx, Empty, KV, Section } from "@/ui/primitives";
import { resultIsCurrent } from "@/viewport/viewDesign";
import { viewportApi } from "@/viewport/interaction";
import { RunStatus } from "./BottomPanel";
import { download, exportReport } from "./exports";

export function ResultsPanel() {
  const active = useResults((s) => s.active);
  return (
    <div className="scroll-thin h-full overflow-auto" data-testid="results-panel">
      <RunList />
      {active ? <ActiveResult r={active} /> : <Empty>Open a completed run to inspect it in 3D.</Empty>}
    </div>
  );
}

function RunList() {
  const runs = useResults((s) => s.runs);
  const active = useResults((s) => s.active);
  const compareIds = useResults((s) => s.compareIds);
  const loading = useResults((s) => s.loading);
  const design = useProject((s) => activeDesign(s.project));
  const list = runs.filter((r) => !r.sweep_id).slice(0, 40);
  return (
    <Section title={`Runs · ${list.length}`} right={<button className="text-[11px] text-accent" onClick={() => void useResults.getState().refreshRuns()}>refresh</button>}>
      <div className="flex flex-col gap-1" data-testid="run-list">
        {list.map((r) => {
          const done = r.status === "succeeded" || r.status === "terminated_by_limit" || (r.status === "failed" && r.summary);
          const stale = r.design_id === design.id ? r.design_revision !== design.revision : null;
          const m = (r.summary as any)?.metrics ?? {};
          return (
            <div key={r.id} className={cx("rounded border p-1.5", active?.runId === r.id ? "border-accent bg-accent-soft/30" : "border-line bg-bg-0")} data-testid={`run-${r.id}`}>
              <div className="flex items-center gap-1.5">
                <input type="checkbox" aria-label="Include in comparison" disabled={!done} checked={compareIds.includes(r.id)}
                  onChange={(e) => useResults.getState().set({ compareIds: e.target.checked ? [...compareIds, r.id] : compareIds.filter((x) => x !== r.id) })} />
                <button className="min-w-0 flex-1 truncate text-left text-[12px] hover:text-accent disabled:hover:text-fg" disabled={!done || loading}
                  onClick={() => void useResults.getState().openRun(r.id)} title={r.label ?? ""}>{r.label}</button>
                <RunStatus status={r.status} />
              </div>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[10.5px] text-fg-dim">
                <span>{r.engine === "pack_network" ? "Pack" : "PyBaMM"}</span>
                <span>{r.design_name} r{r.design_revision}</span>
                {stale === true && <span className="text-warn">older revision</span>}
                {stale === false && <span className="text-accent-2">current revision</span>}
                {m.T_max_C != null && <span>Tmax {fmt(m.T_max_C, 1)} °C</span>}
                {m.delivered_energy_Wh ? <span>{fmt(m.delivered_energy_Wh, 1)} Wh out</span> : null}
                <button className="ml-auto text-fg-dim hover:text-err" aria-label="Delete run" onClick={async () => {
                  if (!confirm("Delete this run and its result file?")) return;
                  try { await api.deleteRun(r.id); } catch (e: any) { return useUI.getState().notify(e.message, "error"); }
                  if (active?.runId === r.id) useResults.getState().closeRun();
                  void useResults.getState().refreshRuns();
                }}><Trash size={11} /></button>
              </div>
            </div>
          );
        })}
        {!list.length && <Empty>No runs yet. Configure the experiment and press Run.</Empty>}
      </div>
    </Section>
  );
}

function ActiveResult({ r }: { r: ParsedResult }) {
  const m = r.meta.metrics;
  const time = usePlayback((s) => s.time);
  const selection = useUI((s) => s.selection);
  const [showProv, setShowProv] = useState(false);
  const cur = resultIsCurrent();
  const isPy = r.meta.engine === "pybamm_cell";
  const hottestNow = () => {
    const row = matrixRowAt(r.m.cell_T, r.t, usePlayback.getState().time);
    let k = 0; row.forEach((v, i) => { if (v > row[k]) k = i; });
    return { id: r.meta.cell_ids[k], T: row[k] };
  };
  const hottestEver = () => {
    const mx = r.m.cell_T; let best = -Infinity, bi = 0, bt = 0;
    for (let i = 0; i < r.t.length; i++) for (let j = 0; j < mx.cols; j++) { const v = mx.data[i * mx.cols + j]; if (v > best) { best = v; bi = j; bt = r.t[i]; } }
    return { id: r.meta.cell_ids[bi], T: best, t: bt };
  };
  const selCell = selection.find((id) => r.cellIndex.has(id));
  const val = (key: string, id: string) => { const mx = r.m[key]; const k = r.cellIndex.get(id); return mx && k !== undefined ? matrixRowAt(mx, r.t, time)[k] : NaN; };
  const he = r.m.cell_T ? hottestEver() : null;
  return (
    <>
      <Section title="Result">
        <div className="mb-1 flex flex-wrap items-center gap-1">
          <RunStatus status={r.run.status} />
          <Badge tone="accent">{isPy ? `PyBaMM ${String(r.meta.model?.model ?? "")}` : "Pack Network"} {r.meta.engine_version}</Badge>
          {!isPy && (cur.current ? <Badge tone="ok">matches current design</Badge> : <Badge tone="warn">older design revision — shown on snapshot</Badge>)}
        </div>
        <p className="text-[11.5px] leading-snug text-fg-muted" data-testid="result-message">{r.meta.message}</p>
        {r.meta.soc_note && <p className="mt-1 text-[10.5px] text-fg-dim">{r.meta.soc_note}</p>}
      </Section>
      <Section title="Key metrics">
        <div data-testid="metrics">
          <KV k="Duration" v={fmtDuration(m.duration_s)} />
          <KV k="Delivered energy" v={fmt(m.delivered_energy_Wh, 2, "Wh")} />
          <KV k="Accepted energy" v={fmt(m.accepted_energy_Wh, 2, "Wh")} />
          <KV k="Peak cell temperature" v={<span className={m.T_max_C > 45 ? "text-warn" : ""}>{fmt(m.T_max_C, 2, "°C")}</span>} />
          <KV k="Max cell-to-cell spread" v={fmt(m.T_spread_max_K, m.T_spread_max_K != null && m.T_spread_max_K < 0.1 ? 4 : 2, "K")} />
          <KV k="Cell voltage range" v={`${fmt(m.V_cell_min, 3)} – ${fmt(m.V_cell_max, 3)} V`} />
          {m.charge_duration_s != null && <KV k="Charge duration" v={fmtDuration(m.charge_duration_s)} tip={m.charge_criterion ?? ""} />}
          <KV k="Cell heat generated" v={fmt(m.cell_heat_Wh, 3, "Wh")} />
          {!isPy && <>
            <KV k="Interconnect + lead loss" v={fmt((m.interconnect_loss_Wh ?? 0) + (m.lead_loss_Wh ?? 0), 3, "Wh")} />
            <KV k="Heat to coolant / forced air" v={`${fmt(m.coolant_heat_Wh, 2)} / ${fmt(m.forced_air_heat_Wh, 2)} Wh`} />
            <KV k="Energy-balance residual" v={m.energy_balance_relative != null ? `${(m.energy_balance_relative * 100).toExponential(2)} %` : "—"} tip="(stored + exchanged − generated) / generated; a solver-consistency check." />
            <KV k="BMS cut-off" v={m.bms_cutoff ? <span className="text-err">yes</span> : "no"} />
            {m.bms_time_in_state_s && <KV k="BMS time in state" v={Object.entries(m.bms_time_in_state_s as Record<string, number>).filter(([, v]) => v > 0).map(([k, v]) => `${k} ${fmtDuration(v)}`).join(" · ") || "—"} />}
          </>}
          <KV k="Auxiliary power" v="not modelled" tip={m.auxiliary_energy_note} />
        </div>
      </Section>
      {r.m.cell_T && (
        <Section title="Navigate">
          <div className="flex flex-wrap gap-1.5">
            <Button onClick={() => { const h = hottestNow(); useUI.getState().select([h.id]); useUI.getState().requestView("frame"); }} data-testid="hottest-now"><Flame size={13} /> Hottest cell now</Button>
            {he && <Button onClick={() => { usePlayback.getState().setTime(he.t); useUI.getState().select([he.id]); useUI.getState().requestView("frame"); }} data-testid="hottest-ever">
              Peak: {fmt(he.T - 273.15, 1)} °C @ {fmtDuration(he.t)}</Button>}
          </div>
          {selCell ? (
            <div className="mt-2 rounded border border-line p-2" data-testid="cell-readout">
              <div className="mb-1 text-[11.5px] font-medium">{selCell} @ {fmtDuration(time)}</div>
              <KV k="Temperature" v={`${fmt(val("cell_T", selCell) - 273.15, 2)} °C`} />
              <KV k="SOC" v={`${fmt(val("cell_soc", selCell) * 100, 2)} %`} />
              <KV k="Voltage" v={`${fmt(val("cell_V", selCell), 4)} V`} />
              <KV k="Current" v={`${fmt(val("cell_I", selCell), 3)} A`} />
              <KV k="Heat" v={`${fmt(val("cell_Q", selCell), 3)} W`} />
              <p className="mt-1 text-[10.5px] text-fg-dim">Selected cells are also plotted in the Temperatures/SOC charts.</p>
            </div>
          ) : <p className="mt-2 text-[11px] text-fg-dim">Click a cell to read its values at the playback time.</p>}
        </Section>
      )}
      <Section title={`Steps · ${r.meta.steps.length}`} defaultOpen={r.meta.steps.length <= 12}>
        <table className="w-full text-[11px]" data-testid="step-table">
          <thead className="text-left text-fg-dim"><tr><th className="font-normal">#</th><th className="font-normal">step</th><th className="font-normal">dur.</th><th className="font-normal">end</th><th className="text-right font-normal">Tmax</th></tr></thead>
          <tbody>
            {r.meta.steps.map((s) => (
              <tr key={s.index} className="cursor-pointer border-t border-line/50 hover:bg-bg-2" onClick={() => usePlayback.getState().setTime(s.t_start_s)}>
                <td className="num text-fg-dim">{s.index + 1}</td>
                <td className="max-w-[90px] truncate">{s.label ?? s.kind}</td>
                <td className="num">{fmtDuration(s.t_end_s - s.t_start_s)}</td>
                <td className="max-w-[90px] truncate text-fg-muted" title={s.end_reason}>{s.end_reason}</td>
                <td className="num text-right">{fmt(s.T_max_K - 273.15, 1)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
      <Section title="Export">
        <div className="flex flex-wrap gap-1.5">
          <Button onClick={() => window.open(api.csvUrl(r.runId), "_blank")} data-testid="results-csv">CSV</Button>
          <Button onClick={() => window.open(api.jsonUrl(r.runId), "_blank")}>JSON</Button>
          <Button onClick={() => { const u = viewportApi.capture(); if (u) download(`volttwin-${r.runId.slice(0, 8)}.png`, dataUrlBlob(u)); }}>PNG</Button>
          <Button onClick={() => void exportReport(r.runId)} data-testid="results-report">HTML report</Button>
        </div>
      </Section>
      <Section title="Provenance & assumptions" defaultOpen={false} right={<button className="text-[11px] text-accent" onClick={() => setShowProv(!showProv)}>{showProv ? "less" : "all"}</button>}>
        <div className="text-[11.5px]" data-testid="provenance">
          <KV k="Engine" v={`${r.meta.engine} ${r.meta.engine_version}`} />
          <KV k="Model" v={Object.entries(r.meta.model ?? {}).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}`).join(" · ")} />
          <KV k="Solver" v={`${String(r.meta.solver?.method ?? "")} rtol ${String(r.meta.solver?.rtol ?? "")} · ${fmt(r.meta.solver?.wall_time_s as number, 2)} s wall`} />
          <KV k="Hashes" v={<span className="num">{r.meta.design_hash.slice(0, 8)} / {r.meta.scenario_hash.slice(0, 8)}</span>} />
          <KV k="Seed" v={r.meta.seed ?? "—"} />
          {r.meta.warnings.length > 0 && <div className="mt-1 text-warn">{r.meta.warnings.map((w, i) => <div key={i}>⚠ {w.message}</div>)}</div>}
          <div className="mt-2 font-medium text-fg-muted">Assumptions</div>
          <ul className="list-disc pl-4 text-fg-muted">{(showProv ? r.meta.assumptions : r.meta.assumptions.slice(0, 4)).map((a, i) => <li key={i}>{a}</li>)}</ul>
          <div className="mt-2 font-medium text-fg-muted">Not modelled</div>
          <ul className="list-disc pl-4 text-fg-muted">{(showProv ? r.meta.not_modelled : r.meta.not_modelled.slice(0, 4)).map((a, i) => <li key={i}>{a}</li>)}</ul>
          {showProv && (
            <>
              <div className="mt-2 font-medium text-fg-muted">Parameter sources</div>
              <pre className="num mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded bg-bg-0 p-1.5 text-[10.5px] text-fg-muted">{JSON.stringify(r.meta.parameter_sources, null, 1)}</pre>
            </>
          )}
        </div>
      </Section>
    </>
  );
}

function dataUrlBlob(u: string) {
  const [h, b] = u.split(",");
  const bin = atob(b);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: h.split(":")[1].split(";")[0] });
}
