// Bottom panel: timeline + linked charts, event log, validation (preflight) and jobs.
import { Pause, Play, SkipBack, SkipForward, SquareStop } from "lucide-react";
import { useMemo, useState } from "react";
import { fmt, fmtDuration } from "@/domain/units";
import { useBackend } from "@/store/backend";
import { usePlayback, useResults, sampleAt, column, type ParsedResult } from "@/store/results";
import { activeDesign, useProject } from "@/store/project";
import { useUI } from "@/store/ui";
import { Badge, Button, cx, Empty, Tabs } from "@/ui/primitives";
import { Chart, type AxisSpec, type SeriesSpec } from "./Chart";

export function BottomPanel() {
  const tab = useUI((s) => s.bottomTab);
  const pf = useBackend((s) => s.preflight);
  const runs = useResults((s) => s.runs);
  const active = useResults((s) => s.active);
  const nErr = pf?.issues.filter((i) => i.severity === "error").length ?? 0;
  const nWarn = pf?.issues.filter((i) => i.severity === "warning").length ?? 0;
  const live = runs.filter((r) => r.status === "queued" || r.status === "running").length;
  return (
    <div className="flex h-full flex-col bg-bg-1" data-testid="bottom-panel">
      <Tabs value={tab} onChange={(v) => useUI.getState().set({ bottomTab: v })} tabs={[
        { value: "timeline", label: "Timeline & charts", badge: active ? null : <span className="text-fg-dim">·</span> },
        { value: "events", label: "Events", badge: active ? <span className="text-fg-dim">{active.meta.events.length}</span> : null },
        { value: "validation", label: "Validation", badge: nErr ? <Badge tone="err">{nErr}</Badge> : nWarn ? <Badge tone="warn">{nWarn}</Badge> : null },
        { value: "jobs", label: "Jobs", badge: live ? <Badge tone="accent">{live}</Badge> : null },
      ]} />
      <div className="min-h-0 flex-1 overflow-hidden">
        {tab === "timeline" && <Timeline />}
        {tab === "events" && <EventLog />}
        {tab === "validation" && <Validation />}
        {tab === "jobs" && <Jobs />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- timeline

const C = { max: "#f97316", mean: "#facc15", min: "#38bdf8", amb: "#6b7482", v: "#4aa3ff", i: "#2dd4bf", soc: "#a78bfa", q: "#f97316", cool: "#38bdf8", air: "#2dd4bf" };

function Timeline() {
  const r = useResults((s) => s.active);
  const pb = usePlayback();
  const selection = useUI((s) => s.selection);
  const [view, setView] = useState<"electrical" | "thermal" | "soc" | "heat" | "groups">("thermal");
  if (!r) return <Empty>No result open. Run a simulation (header ▶ Run) or open a completed run in Results.</Empty>;
  const ev = r.meta.events.filter((e) => e.severity !== "info" || e.kind.startsWith("step"));
  const evTimes = [...new Set(r.meta.events.map((e) => e.t_s))].sort((a, b) => a - b);
  const { interpolated } = sampleAt(r.t, pb.time);
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-line px-2 py-1">
        <button aria-label="Previous event" className="text-fg-muted hover:text-fg" onClick={() => { const p = [...evTimes].reverse().find((t) => t < pb.time - 1e-6); pb.setTime(p ?? pb.t0); }}><SkipBack size={14} /></button>
        <button aria-label={pb.playing ? "Pause" : "Play"} data-testid="play" className="text-fg hover:text-accent" onClick={() => pb.set({ playing: !pb.playing })}>{pb.playing ? <Pause size={15} /> : <Play size={15} />}</button>
        <button aria-label="Next event" className="text-fg-muted hover:text-fg" onClick={() => { const n = evTimes.find((t) => t > pb.time + 1e-6); pb.setTime(n ?? pb.t1); }}><SkipForward size={14} /></button>
        <div className="relative flex-1">
          <input type="range" aria-label="Playback time" data-testid="scrubber" min={pb.t0} max={pb.t1} step={(pb.t1 - pb.t0) / 2000 || 1} value={pb.time}
            onChange={(e) => pb.setTime(+e.target.value)} className="w-full accent-[var(--color-accent)]" />
          <div className="pointer-events-none absolute inset-x-0 -bottom-0.5 h-1.5">
            {ev.filter((e) => e.severity !== "info").map((e, i) => (
              <span key={i} className={cx("absolute h-1.5 w-0.5", e.severity === "error" ? "bg-err" : "bg-warn")} style={{ left: `${((e.t_s - pb.t0) / (pb.t1 - pb.t0 || 1)) * 100}%` }} />
            ))}
          </div>
        </div>
        <span className="num w-[150px] text-right text-[11px]" data-testid="time-readout">{fmtDuration(pb.time)} / {fmtDuration(pb.t1)}</span>
        <select aria-label="Playback speed" value={pb.speed} onChange={(e) => pb.set({ speed: +e.target.value })} className="h-6 rounded border border-line bg-bg-0 text-[11px]">
          {[1, 10, 30, 60, 120, 300, 600, 1800].map((s) => <option key={s} value={s}>{s}× </option>)}
        </select>
        <span className={cx("text-[10.5px]", interpolated ? "text-fg-dim" : "text-accent-2")} title="Between solver output samples values are linearly interpolated for display; no new physics is computed.">
          {interpolated ? "interpolated" : "solver sample"}
        </span>
      </div>
      <div className="flex items-center gap-1 px-2 pt-1">
        {([["thermal", "Temperatures"], ["electrical", "Voltage & current"], ["soc", "SOC"], ["heat", "Heat flows"], ["groups", "Group voltages"]] as const).map(([k, l]) => (
          <button key={k} onClick={() => setView(k)} className={cx("h-6 rounded px-2 text-[11px]", view === k ? "bg-accent-soft text-fg" : "text-fg-muted hover:text-fg")} data-testid={`chart-${k}`}>{l}</button>
        ))}
        {r.decimated && <span className="ml-auto text-[10.5px] text-fg-dim" title={r.decimationNote ?? ""}>{r.t.length} of {r.nTotal} samples (extrema kept)</span>}
      </div>
      <div className="min-h-0 flex-1 px-1">
        <ResultCharts r={r} view={view} selection={selection} />
      </div>
    </div>
  );
}

function ResultCharts({ r, view, selection }: { r: ParsedResult; view: string; selection: string[] }) {
  const sel = selection.filter((id) => r.cellIndex.has(id)).slice(0, 4);
  const spec = useMemo((): { series: SeriesSpec[]; axes: AxisSpec[] } => {
    const S = r.series;
    const K = (a: Float64Array) => Array.from(a, (v) => v - 273.15);
    if (view === "electrical") return {
      axes: [{ scale: "V", label: "pack voltage [V]" }, { scale: "A", label: "current [A] (+ discharge)", side: 1 }],
      series: [{ label: "V pack", color: C.v, values: S.V_pack, scale: "V" }, { label: "I actual", color: C.i, values: S.I_act, scale: "A" },
        { label: "I requested", color: "#6b7482", values: S.I_req, scale: "A", dash: [4, 3] }],
    };
    if (view === "soc") return {
      axes: [{ scale: "soc", label: "SOC [%]" }],
      series: [{ label: "mean", color: C.soc, values: Array.from(S.soc_mean, (v) => v * 100) }, { label: "min", color: "#6d5a8f", values: Array.from(S.soc_min, (v) => v * 100), dash: [3, 3] },
        { label: "max", color: "#c4b5fd", values: Array.from(S.soc_max, (v) => v * 100), dash: [3, 3] },
        ...sel.map((id, i) => ({ label: id.slice(0, 10), color: ["#e6e9ee", "#94a3b8", "#cbd5e1", "#64748b"][i], values: Array.from(column(r.m.cell_soc, r.cellIndex.get(id)!), (v) => v * 100), width: 1 }))],
    };
    if (view === "heat") return {
      axes: [{ scale: "W", label: "heat flow [W]" }],
      series: [{ label: "cell + link heat", color: C.q, values: S.Q_gen }, { label: "to coolant", color: C.cool, values: S.Q_coolant ?? [] }, { label: "to forced air", color: C.air, values: S.Q_air ?? [] },
        ...(S.Q_ohmic ? [{ label: "ohmic (R0)", color: "#fb923c", values: S.Q_ohmic, dash: [3, 3] }] : []),
        ...(S.Q_reversible ? [{ label: "reversible", color: "#a3e635", values: S.Q_reversible, dash: [2, 3] }] : [])],
    };
    if (view === "groups" && r.m.group_V) return {
      axes: [{ scale: "V", label: "group voltage [V]" }],
      series: r.meta.group_ids.map((g, k) => ({ label: `G${k + 1}`, color: ["#4aa3ff", "#2dd4bf", "#a78bfa", "#60a5fa", "#34d399", "#c084fc", "#38bdf8", "#22d3ee"][k % 8], values: column(r.m.group_V, k), width: 1 })),
    };
    const probes = r.m.probe_meas ? r.meta.sensor_ids.map((sid, j) => ({ label: `probe ${sid.slice(-4)}${r.meta.sensor_used_by_bms[j] ? " (BMS)" : ""}`, color: "#94a3b8", values: K(column(r.m.probe_meas, j)), dash: [2, 2], width: 1 })) : [];
    return {
      axes: [{ scale: "C", label: "temperature [°C]" }],
      series: [{ label: "cell max", color: C.max, values: K(S.T_cell_max) }, { label: "cell mean", color: C.mean, values: K(S.T_cell_mean) },
        { label: "cell min", color: C.min, values: K(S.T_cell_min) }, { label: "ambient", color: C.amb, values: K(S.T_ambient), dash: [5, 4] }, ...probes,
        ...sel.map((id, i) => ({ label: id.slice(0, 10), color: ["#e6e9ee", "#cbd5e1", "#94a3b8", "#64748b"][i], values: K(column(r.m.cell_T, r.cellIndex.get(id)!)), width: 1.2 }))],
    };
  }, [r, view, sel.join(",")]);
  return <Chart x={r.t} series={spec.series} axes={spec.axes} testId={`chart-canvas-${view}`} />;
}

// ---------------------------------------------------------------------------------------------- events

function EventLog() {
  const r = useResults((s) => s.active);
  const [filter, setFilter] = useState<"all" | "warn">("all");
  if (!r) return <Empty>No result open.</Empty>;
  const ev = r.meta.events.filter((e) => filter === "all" || e.severity !== "info");
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 px-2 py-1 text-[11px]">
        <button className={filter === "all" ? "text-fg" : "text-fg-muted"} onClick={() => setFilter("all")}>all ({r.meta.events.length})</button>
        <button className={filter === "warn" ? "text-fg" : "text-fg-muted"} onClick={() => setFilter("warn")}>warnings & errors</button>
        <span className="ml-auto text-fg-dim">{r.meta.status}: {r.meta.message}</span>
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-auto" data-testid="event-log">
        <table className="w-full text-[11.5px]">
          <tbody>
            {ev.map((e, i) => (
              <tr key={i} className="cursor-pointer border-t border-line/60 hover:bg-bg-2" onClick={() => {
                usePlayback.getState().setTime(e.t_s);
                if (e.component_ids.length) useUI.getState().select(e.component_ids.filter((id) => r.cellIndex.has(id) || true));
              }}>
                <td className="num w-[80px] px-2 py-0.5 text-fg-muted">{fmtDuration(e.t_s)}</td>
                <td className="w-[70px]"><span className={cx("text-[10.5px]", e.severity === "error" ? "text-err" : e.severity === "warning" ? "text-warn" : "text-fg-dim")}>{e.severity}</span></td>
                <td className="num w-[170px] text-fg-muted">{e.kind}</td>
                <td className="pr-2">{e.message}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!ev.length && <Empty>No events.</Empty>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- validation

function Validation() {
  const pf = useBackend((s) => s.preflight);
  const online = useBackend((s) => s.online);
  const checking = useBackend((s) => s.checking);
  const err = useBackend((s) => s.preflightError);
  const engine = useUI((s) => s.engine);
  if (!online) return <Empty>Backend offline. Start the API server (see README) — geometry checks, preflight and simulation run there.</Empty>;
  if (err) return <Empty><span className="text-err">Preflight request failed: {err}</span></Empty>;
  if (!pf) return <Empty>{checking ? "Checking…" : "Waiting for preflight…"}</Empty>;
  const order = { error: 0, warning: 1, info: 2 } as Record<string, number>;
  const issues = [...pf.issues].sort((a, b) => order[a.severity] - order[b.severity]);
  return (
    <div className="scroll-thin h-full overflow-auto" data-testid="validation">
      <div className="flex items-center gap-2 px-2 py-1 text-[11.5px]">
        {pf.ok ? <Badge tone="ok">ready to run</Badge> : <Badge tone="err">blocked</Badge>}
        <span className="text-fg-muted">{engine === "pack_network" ? "Pack Network" : "PyBaMM Cell Study"} preflight · {issues.length} issue(s){checking ? " · re-checking…" : ""}</span>
        <span className="num ml-auto text-[10.5px] text-fg-dim">design {pf.design_hash.slice(0, 8)} · scenario {pf.scenario_hash.slice(0, 8)}</span>
      </div>
      {issues.map((i, k) => (
        <div key={k} data-testid="issue" className="flex cursor-pointer items-start gap-2 border-t border-line/60 px-2 py-1 text-[11.5px] hover:bg-bg-2"
          onClick={() => { if (i.component_ids.length) { useUI.getState().select(i.component_ids); useUI.getState().requestView("frame"); } }}>
          <span className={cx("w-[56px] shrink-0 text-[10.5px]", i.severity === "error" ? "text-err" : i.severity === "warning" ? "text-warn" : "text-fg-dim")}>{i.severity}</span>
          <span className="num w-[170px] shrink-0 text-fg-dim">{i.code}</span>
          <span className="flex-1">{i.message}</span>
          {i.component_ids.length > 0 && <span className="text-fg-dim">{i.component_ids.length} item(s)</span>}
        </div>
      ))}
      {!issues.length && <Empty>No issues.</Empty>}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------- jobs

function Jobs() {
  const runs = useResults((s) => s.runs);
  const active = useResults((s) => s.active);
  const design = useProject((s) => activeDesign(s.project));
  if (!runs.length) return <Empty>No runs for this project yet.</Empty>;
  return (
    <div className="scroll-thin h-full overflow-auto" data-testid="jobs">
      <table className="w-full text-[11.5px]">
        <thead className="sticky top-0 bg-bg-1 text-left text-[10.5px] text-fg-dim">
          <tr><th className="px-2 py-1 font-normal">run</th><th className="font-normal">status</th><th className="font-normal">engine</th><th className="font-normal">design</th><th className="font-normal">progress</th><th className="font-normal">created</th><th /></tr>
        </thead>
        <tbody>
          {runs.slice(0, 80).map((r) => {
            const liveRun = r.status === "queued" || r.status === "running";
            const p = r.progress;
            return (
              <tr key={r.id} className={cx("border-t border-line/60", active?.runId === r.id && "bg-accent-soft/40")}>
                <td className="max-w-[260px] truncate px-2 py-0.5">{r.label}</td>
                <td><RunStatus status={r.status} /></td>
                <td className="text-fg-muted">{r.engine === "pack_network" ? "pack" : "PyBaMM"}</td>
                <td className="text-fg-muted">{r.design_name} r{r.design_revision}{r.design_id === design.id && r.design_revision !== design.revision ? " (older rev)" : ""}</td>
                <td className="num text-fg-muted">{liveRun ? `${p.sim_time_s != null ? fmtDuration(p.sim_time_s) : "…"}${p.message ? ` · ${p.message}` : ""}` : r.error ? <span className={r.status === "terminated_by_limit" ? "text-warn" : "text-err"} title={r.error}>{r.error.slice(0, 80)}</span> : p.wall_time_s != null ? `${fmt(p.wall_time_s, 1)} s wall` : ""}</td>
                <td className="num text-fg-dim">{new Date(r.created).toLocaleTimeString()}</td>
                <td className="pr-2 text-right">
                  {liveRun ? <Button size="sm" variant="danger" onClick={() => void useResults.getState().cancelRun(r.id)}><SquareStop size={12} /> cancel</Button>
                    : (r.status === "succeeded" || r.status === "terminated_by_limit" || r.status === "failed") && r.summary ? <Button size="sm" variant="ghost" onClick={() => void useResults.getState().openRun(r.id)}>open</Button> : null}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export function RunStatus({ status }: { status: string }) {
  const tone = status === "succeeded" ? "ok" : status === "terminated_by_limit" ? "warn" : status === "failed" || status === "interrupted" ? "err" : status === "running" || status === "queued" ? "accent" : "neutral";
  return <Badge tone={tone as any}>{status.replace(/_/g, " ")}</Badge>;
}

