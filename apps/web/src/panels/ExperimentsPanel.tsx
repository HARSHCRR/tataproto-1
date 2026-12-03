// Experiments mode: protocol builder (CC, CP, CC-CV, CV, rest, pulse, CSV profile, repeat), BMS, solver, engine.
import { ArrowDown, ArrowUp, Copy, Plus, Trash } from "lucide-react";
import type { BMSConfig, LeafStep, ProtocolStep, Scenario, Termination } from "@/api/types";
import { plainClone, uid } from "@/domain/ids";
import { defaultBms, emptyTermination, normStep } from "@/domain/project";
import { fmtDuration, U } from "@/domain/units";
import { useBackend } from "@/store/backend";
import { activeDesign, activeScenario, editDesign, editScenario, useProject } from "@/store/project";
import { useUI } from "@/store/ui";
import { Badge, Button, cx, KV, NumberField, Row, Section, Select, StatusBadge, Toggle } from "@/ui/primitives";
import { MenuItem, MenuShell } from "./Header";
import { ScenarioBar } from "./ScenarioBar";
import { parseNumericCsv } from "./csv";
import { pickFile } from "./exports";

type Kind = ProtocolStep["kind"];
const KIND_LABEL: Record<Kind, string> = { cc: "Constant current", cp: "Constant power", cccv: "CC-CV charge", cv: "Constant voltage", rest: "Rest", pulse: "Pulse train", profile: "Drive profile (CSV)", repeat: "Repeat block" };

export function newStep(kind: Kind): ProtocolStep {
  const id = uid("step");
  const base: Record<Kind, any> = {
    cc: { id, kind, direction: "discharge", value: 1, unit: "C", until: emptyTermination() },
    cp: { id, kind, direction: "discharge", power_W: 100, until: emptyTermination({ max_duration_s: 1800 }) },
    cccv: { id, kind, value: 0.5, unit: "C", cv_voltage_cell_V: 4.2, cutoff_value: 0.05, cutoff_unit: "C", until: emptyTermination({ max_duration_s: 4 * 3600 }) },
    cv: { id, kind, voltage_cell_V: 4.2, max_value: 1, max_unit: "C", cutoff_value: 0.05, cutoff_unit: "C", until: emptyTermination({ max_duration_s: 3600 }) },
    rest: { id, kind, duration_s: 600 },
    pulse: { id, kind, direction: "discharge", high_value: 2, low_value: 0, unit: "C", t_high_s: 10, t_low_s: 30, cycles: 10, until: emptyTermination() },
    profile: { id, kind, quantity: "current_A", interpolation: "linear", data: [[0, 0], [60, 10], [120, 0]], until: emptyTermination() },
    repeat: { id, kind, count: 3, steps: [newStep("cc"), newStep("rest")] },
  };
  return normStep(base[kind]);
}

export function ExperimentsPanel() {
  const s = useProject((st) => activeScenario(st.project));
  const d = useProject((st) => activeDesign(st.project));
  const engine = useUI((st) => st.engine);
  const pf = useBackend((st) => st.preflight);
  const protoIssues = pf?.issues.filter((i) => /PROTOCOL|PULSE|CURRENT_LIMIT|PYBAMM|BMS/.test(i.code)) ?? [];
  return (
    <div className="flex h-full flex-col" data-testid="experiments-panel">
      <ScenarioBar />
      <div className="scroll-thin min-h-0 flex-1 overflow-auto">
        <EngineSection />
        {protoIssues.length > 0 && (
          <div className="border-b border-line px-3 py-2">
            {protoIssues.map((i, k) => <div key={k} className={cx("mb-1 text-[11px]", i.severity === "error" ? "text-err" : "text-warn")}>{i.message}</div>)}
          </div>
        )}
        <Section title={`Protocol · ${s.protocol.length} step${s.protocol.length === 1 ? "" : "s"}`} right={<AddStepMenu onAdd={(k) => editScenario(`Add ${KIND_LABEL[k]}`, (x) => { x.protocol.push(newStep(k)); })} />} testId="protocol">
          <div className="flex flex-col gap-1.5">
            {s.protocol.map((st, i) => (
              <StepCard key={st.id} step={st} index={i} count={s.protocol.length} path={[i]} />
            ))}
          </div>
          <p className="mt-2 text-[10.5px] leading-snug text-fg-dim">Current/power positive = discharge. "C" rates refer to the pack nominal capacity (sum of parallel-group cell capacities). Voltage limits in steps are per cell.</p>
        </Section>
        {engine === "pack_network" && <BmsSection bms={d.bms} cellName={d.cell_definitions[0]?.name ?? "cell"} />}
        <SolverSection s={s} />
      </div>
    </div>
  );
}

function AddStepMenu({ onAdd, leafOnly }: { onAdd: (k: Kind) => void; leafOnly?: boolean }) {
  return (
    <MenuShell label={<span className="flex items-center gap-1 text-accent"><Plus size={12} /> step</span>} testId={leafOnly ? "add-leaf-step" : "add-step"}>
      {(Object.keys(KIND_LABEL) as Kind[]).filter((k) => !leafOnly || k !== "repeat").map((k) => (
        <MenuItem key={k} onSelect={() => onAdd(k)} testId={`add-step-${k}`}>{KIND_LABEL[k]}</MenuItem>
      ))}
    </MenuShell>
  );
}

/** Edit the step at path ([i] or [i, j] for steps inside a repeat). */
function editStep(path: number[], label: string, fn: (st: any) => void) {
  editScenario(label, (x) => {
    let st: any = x.protocol[path[0]];
    if (path.length === 2) st = st.steps[path[1]];
    fn(st);
  });
}

function StepCard({ step, index, count, path, nested }: { step: ProtocolStep | LeafStep; index: number; count: number; path: number[]; nested?: boolean }) {
  const st: any = step;
  const e = (label: string, fn: (x: any) => void) => editStep(path, label, fn);
  const move = (dir: -1 | 1) => editScenario("Reorder steps", (x) => {
    const arr: any[] = path.length === 1 ? x.protocol : (x.protocol[path[0]] as any).steps;
    const i = path[path.length - 1], j = i + dir;
    if (j < 0 || j >= arr.length) return;
    [arr[i], arr[j]] = [arr[j], arr[i]];
  });
  const remove = () => editScenario("Remove step", (x) => {
    const arr: any[] = path.length === 1 ? x.protocol : (x.protocol[path[0]] as any).steps;
    if (arr.length <= 1) return;
    arr.splice(path[path.length - 1], 1);
  });
  const dup = () => editScenario("Duplicate step", (x) => {
    const arr: any[] = path.length === 1 ? x.protocol : (x.protocol[path[0]] as any).steps;
    const c = plainClone(arr[path[path.length - 1]]);
    const reid = (s: any) => { s.id = uid("step"); s.steps?.forEach(reid); };
    reid(c);
    arr.splice(path[path.length - 1] + 1, 0, c);
  });
  const unitSel = (key: string) => <Select value={st[key]} onChange={(v) => e("Unit", (x) => { x[key] = v; })} options={[{ value: "C", label: "C" }, { value: "A", label: "A" }]} />;
  const dirSel = <Select value={st.direction} onChange={(v) => e("Direction", (x) => { x.direction = v; })} options={[{ value: "discharge", label: "discharge" }, { value: "charge", label: "charge" }]} />;
  return (
    <div className={cx("rounded border bg-bg-0 p-2", nested ? "border-line/70" : "border-line")} data-testid={`step-${index}`}>
      <div className="mb-1 flex items-center gap-1">
        <span className="num text-[10.5px] text-fg-dim">{path.map((p) => p + 1).join(".")}</span>
        <span className="flex-1 text-[12px] font-medium">{KIND_LABEL[st.kind as Kind]}</span>
        <button className="text-fg-dim hover:text-fg disabled:opacity-30" disabled={index === 0} onClick={() => move(-1)} aria-label="Move up"><ArrowUp size={12} /></button>
        <button className="text-fg-dim hover:text-fg disabled:opacity-30" disabled={index === count - 1} onClick={() => move(1)} aria-label="Move down"><ArrowDown size={12} /></button>
        <button className="text-fg-dim hover:text-fg" onClick={dup} aria-label="Duplicate"><Copy size={12} /></button>
        <button className="text-fg-dim hover:text-err disabled:opacity-30" disabled={count <= 1} onClick={remove} aria-label="Remove"><Trash size={12} /></button>
      </div>
      {st.kind === "cc" && <Row label={dirSel}><NumberField testId={`step-${index}-value`} value={st.value} min={1e-6} onChange={(v) => v && e("Current", (x) => { x.value = v; })} width="w-[60px]" />{unitSel("unit")}</Row>}
      {st.kind === "cp" && <Row label={dirSel}><NumberField value={st.power_W} unit={U.plain("W", 10, 1)} min={1e-6} onChange={(v) => v && e("Power", (x) => { x.power_W = v; })} /></Row>}
      {st.kind === "cccv" && <>
        <Row label="CC current"><NumberField value={st.value} min={1e-6} width="w-[60px]" onChange={(v) => v && e("CC current", (x) => { x.value = v; })} />{unitSel("unit")}</Row>
        <Row label="CV voltage (cell)"><NumberField value={st.cv_voltage_cell_V} unit={U.plain("V", 0.01, 3)} min={0.5} onChange={(v) => v && e("CV voltage", (x) => { x.cv_voltage_cell_V = v; })} /></Row>
        <Row label="Cut-off current"><NumberField value={st.cutoff_value} min={1e-6} width="w-[60px]" onChange={(v) => v && e("Cut-off", (x) => { x.cutoff_value = v; })} />{unitSel("cutoff_unit")}</Row>
      </>}
      {st.kind === "cv" && <>
        <Row label="Voltage (cell)"><NumberField value={st.voltage_cell_V} unit={U.plain("V", 0.01, 3)} min={0.5} onChange={(v) => v && e("CV voltage", (x) => { x.voltage_cell_V = v; })} /></Row>
        <Row label="Max current"><NumberField value={st.max_value} min={1e-6} width="w-[60px]" onChange={(v) => v && e("Max current", (x) => { x.max_value = v; })} />{unitSel("max_unit")}</Row>
        <Row label="Cut-off current"><NumberField value={st.cutoff_value} min={1e-6} width="w-[60px]" onChange={(v) => v && e("Cut-off", (x) => { x.cutoff_value = v; })} />{unitSel("cutoff_unit")}</Row>
      </>}
      {st.kind === "rest" && <Row label="Duration"><NumberField value={st.duration_s} unit={U.min} min={0.001} onChange={(v) => v && e("Rest duration", (x) => { x.duration_s = v; })} /></Row>}
      {st.kind === "pulse" && <>
        <Row label={dirSel}>{unitSel("unit")}</Row>
        <Row label="High / low"><NumberField value={st.high_value} min={0} width="w-[50px]" onChange={(v) => v !== null && e("Pulse high", (x) => { x.high_value = v; })} /><NumberField value={st.low_value} min={0} width="w-[50px]" onChange={(v) => v !== null && e("Pulse low", (x) => { x.low_value = v; })} /></Row>
        <Row label="t high / t low"><NumberField value={st.t_high_s} unit={U.plain("s", 1, 1)} width="w-[44px]" min={0.01} onChange={(v) => v && e("t high", (x) => { x.t_high_s = v; })} /><NumberField value={st.t_low_s} unit={U.plain("s", 1, 1)} width="w-[44px]" min={0.01} onChange={(v) => v && e("t low", (x) => { x.t_low_s = v; })} /></Row>
        <Row label="Cycles"><NumberField value={st.cycles} min={1} max={10000} onChange={(v) => v && e("Cycles", (x) => { x.cycles = Math.round(v); })} /></Row>
      </>}
      {st.kind === "profile" && <ProfileEditor step={st} onChange={e} />}
      {st.kind === "repeat" && (
        <div>
          <Row label="Repeat count"><NumberField value={st.count} min={1} max={1000} onChange={(v) => v && e("Repeat count", (x) => { x.count = Math.round(v); })} /></Row>
          <div className="mt-1 flex flex-col gap-1 border-l border-line pl-2">
            {st.steps.map((c: LeafStep, j: number) => <StepCard key={c.id} step={c} index={j} count={st.steps.length} path={[path[0], j]} nested />)}
            <AddStepMenu leafOnly onAdd={(k) => e(`Add ${KIND_LABEL[k]} to repeat`, (x) => { x.steps.push(newStep(k)); })} />
          </div>
        </div>
      )}
      {st.kind !== "rest" && st.kind !== "repeat" && <TerminationEditor t={st.until} onChange={(fn) => e("Termination", (x) => fn(x.until))} />}
    </div>
  );
}

function ProfileEditor({ step, onChange }: { step: any; onChange: (label: string, fn: (x: any) => void) => void }) {
  const data: number[][] = step.data;
  const dur = data.length ? data[data.length - 1][0] - data[0][0] : 0;
  const vals = data.map((r) => r[1]);
  return (
    <>
      <Row label="Quantity"><Select value={step.quantity} onChange={(v) => onChange("Profile quantity", (x) => { x.quantity = v; })} options={[{ value: "current_A", label: "pack current [A]" }, { value: "power_W", label: "pack power [W]" }]} /></Row>
      <Row label="Interpolation"><Select value={step.interpolation} onChange={(v) => onChange("Profile interpolation", (x) => { x.interpolation = v; })} options={[{ value: "linear", label: "linear" }, { value: "previous", label: "zero-order hold" }]} /></Row>
      <KV k="Points / duration" v={`${data.length} · ${fmtDuration(dur)}`} />
      <KV k="Range" v={`${Math.min(...vals).toFixed(2)} … ${Math.max(...vals).toFixed(2)} ${step.quantity === "power_W" ? "W" : "A"}`} />
      <Sparkline data={data} />
      <Button className="mt-1" onClick={async () => {
        const f = await pickFile(".csv,text/csv,text/plain");
        if (!f) return;
        const r = parseNumericCsv(await f.text(), 2, 100000);
        if (r.error) return useUI.getState().notify(`Profile rejected: ${r.error}`, "error");
        const t0 = r.rows[0][0];
        onChange("Import profile CSV", (x) => { x.data = r.rows.map(([t, v]) => [t - t0, v]); });
        useUI.getState().notify(`Imported ${r.rows.length} profile points (t [s], value; positive = discharge).`);
      }} data-testid="import-profile">Import CSV (t [s], value)</Button>
    </>
  );
}

function Sparkline({ data }: { data: number[][] }) {
  if (data.length < 2) return null;
  const t0 = data[0][0], t1 = data[data.length - 1][0];
  const vs = data.map((r) => r[1]);
  const lo = Math.min(...vs, 0), hi = Math.max(...vs, 0);
  const step = Math.max(1, Math.floor(data.length / 300));
  const pts = data.filter((_, i) => i % step === 0).map(([t, v]) => `${((t - t0) / (t1 - t0 || 1)) * 240},${40 - ((v - lo) / (hi - lo || 1)) * 38}`).join(" ");
  const z = 40 - ((0 - lo) / (hi - lo || 1)) * 38;
  return (
    <svg viewBox="0 0 240 42" className="mt-1 h-10 w-full rounded bg-bg-1">
      <line x1={0} x2={240} y1={z} y2={z} stroke="#3a424f" strokeWidth={0.6} />
      <polyline points={pts} fill="none" stroke="#4aa3ff" strokeWidth={1.1} />
    </svg>
  );
}

function TerminationEditor({ t, onChange }: { t: Termination; onChange: (fn: (u: Termination) => void) => void }) {
  const fields: [keyof Termination, string, any][] = [
    ["max_duration_s", "Max duration", U.min], ["v_cell_min_V", "Cell V ≤", U.plain("V", 0.01, 3)], ["v_cell_max_V", "Cell V ≥", U.plain("V", 0.01, 3)],
    ["soc_min", "SOC ≤", U.pct], ["soc_max", "SOC ≥", U.pct], ["T_max_K", "Cell T ≥", U.degC],
  ];
  const active = fields.filter(([k]) => t[k] != null);
  return (
    <details className="mt-1 text-[11.5px]" open={active.length > 0}>
      <summary className="cursor-pointer select-none text-fg-muted">End when… {active.length ? active.map(([, l]) => l.replace(" ≤", "").replace(" ≥", "")).join(", ") : <span className="text-fg-dim">(protection limits only)</span>}</summary>
      <div className="mt-1 grid grid-cols-1 gap-0.5">
        {fields.map(([k, l, u]) => (
          <Row key={k} label={l}><NumberField allowNull value={t[k] as number | null} unit={u} onChange={(v) => onChange((x) => { (x as any)[k] = v; })} width="w-[64px]" /></Row>
        ))}
      </div>
    </details>
  );
}

function EngineSection() {
  const engine = useUI((s) => s.engine);
  const cellId = useUI((s) => s.pybammCellDefId);
  const caps = useBackend((s) => s.caps);
  const d = useProject((st) => activeDesign(st.project));
  const s = useProject((st) => activeScenario(st.project));
  const pyCap = caps?.engines?.find((e: any) => e.id === "pybamm_cell");
  const eligible = d.cell_definitions.filter((c) => c.pybamm?.parameter_set);
  return (
    <Section title="Engine">
      <Row label="Simulation engine">
        <Select testId="engine-select-panel" value={engine} onChange={(v) => useUI.getState().set({ engine: v })}
          options={[{ value: "pack_network", label: "Pack Network (ECM + thermal)" }, { value: "pybamm_cell", label: "PyBaMM Cell Study" }]} />
      </Row>
      {engine === "pack_network" ? (
        <p className="text-[11px] leading-snug text-fg-dim">Every cell is simulated: OCV/R0/(R1C1) tables with KCL current sharing inside each parallel group, coupled to a transient lumped thermal network (cells, plates, enclosure panels, interior air, coolant).</p>
      ) : (
        <>
          <div className="mb-1 flex items-center gap-1.5">{pyCap?.available ? <Badge tone="ok">PyBaMM {pyCap.version} installed</Badge> : <Badge tone="err">PyBaMM not available</Badge>}</div>
          <Row label="Cell to study">
            <Select value={cellId ?? ""} onChange={(v) => useUI.getState().set({ pybammCellDefId: v || null })}
              options={[{ value: "", label: eligible.length ? "auto (first eligible)" : "no eligible cell in design" }, ...d.cell_definitions.map((c) => ({ value: c.id, label: `${c.name}${c.pybamm?.parameter_set ? ` · ${c.pybamm.parameter_set}` : " · no parameter set"}`, disabled: !c.pybamm?.parameter_set }))]} />
          </Row>
          <Row label="Model"><Select value={s.pybamm.model} onChange={(v) => editScenario("PyBaMM model", (x) => { x.pybamm.model = v; })} options={[{ value: "SPM", label: "SPM" }, { value: "SPMe", label: "SPMe" }, { value: "DFN", label: "DFN" }]} /></Row>
          <Row label="Thermal"><Select value={s.pybamm.thermal} onChange={(v) => editScenario("PyBaMM thermal", (x) => { x.pybamm.thermal = v; })} options={[{ value: "lumped", label: "lumped" }, { value: "isothermal", label: "isothermal" }]} /></Row>
          <Row label="Cell h to ambient"><NumberField value={s.pybamm.heat_transfer_coefficient_W_m2K} unit={U.plain("W/m²K", 1, 1)} min={0} onChange={(v) => v !== null && editScenario("PyBaMM h", (x) => { x.pybamm.heat_transfer_coefficient_W_m2K = v; })} /></Row>
          <p className="text-[11px] leading-snug text-fg-dim">One representative cell with its validated parameter set (Chen2020 applies to the LG M50 only). Pack topology, cooling hardware, BMS and scheduled events are not part of this study; the result is shown on a single cell.</p>
        </>
      )}
    </Section>
  );
}

function BmsSection({ bms, cellName }: { bms: BMSConfig; cellName: string }) {
  const d = useProject((st) => activeDesign(st.project));
  const nProbes = d.components.filter((c) => c.type === "sensor" && c.used_by_bms).length;
  const thr = (dir: "charge" | "discharge") => (
    <div className="rounded border border-line p-1.5">
      <div className="mb-0.5 text-[11px] font-medium capitalize text-fg-muted">{dir}</div>
      {(["T_min_K", "T_warn_K", "T_derate_K", "T_cutoff_K"] as const).map((k) => (
        <Row key={k} label={{ T_min_K: "blocked below", T_warn_K: "warning ≥", T_derate_K: "derate ≥", T_cutoff_K: "cut-off ≥" }[k]}>
          <NumberField width="w-[52px]" value={bms[dir][k]} unit={U.degC} onChange={(v) => v && editDesign("BMS threshold", (x) => { x.bms[dir][k] = v; x.bms.threshold_provenance = { status: "user_input", source: "Edited in Experiments → BMS", note: null }; })} />
        </Row>
      ))}
    </div>
  );
  return (
    <Section title="BMS">
      <Row label="Enabled"><Toggle checked={bms.enabled} onChange={(v) => editDesign("BMS enabled", (x) => { x.bms.enabled = v; })} testId="bms-enabled" /></Row>
      <Row label="Temperature source" tip="Probes: decisions use the measured (lagged, noisy) probe temperatures. All cells (ideal): uses every cell's true temperature.">
        <Select value={bms.temperature_source} onChange={(v) => editDesign("BMS source", (x) => { x.bms.temperature_source = v; })} options={[{ value: "probes", label: `probes (${nProbes})` }, { value: "all_cells_ideal", label: "all cells (ideal)" }]} />
      </Row>
      <div className="grid grid-cols-2 gap-1.5">{thr("charge")}{thr("discharge")}</div>
      <Row label="Hysteresis"><NumberField value={bms.hysteresis_K} unit={U.plain("K", 0.5, 1)} min={0} onChange={(v) => v !== null && editDesign("BMS hysteresis", (x) => { x.bms.hysteresis_K = v; })} /></Row>
      <Row label="Derate floor" tip="Current factor reached at the cut-off temperature (linear from the derate threshold)."><NumberField value={bms.derate_min_factor} unit={U.pct} min={0} max={1} onChange={(v) => v !== null && editDesign("Derate floor", (x) => { x.bms.derate_min_factor = v; })} /></Row>
      <Row label="On cut-off"><Select value={bms.on_cutoff} onChange={(v) => editDesign("BMS cut-off action", (x) => { x.bms.on_cutoff = v; })} options={[{ value: "terminate", label: "terminate run" }, { value: "hold_and_recover", label: "zero current, recover with hysteresis" }]} /></Row>
      <Row label="Enforce cell current limits"><Toggle checked={bms.enforce_cell_current_limits} onChange={(v) => editDesign("Enforce current limits", (x) => { x.bms.enforce_cell_current_limits = v; })} /></Row>
      <div className="mt-1 flex items-start gap-1.5 text-[10.5px] text-fg-dim"><StatusBadge status={bms.threshold_provenance.status} /><span>{bms.threshold_provenance.source}</span></div>
      <Button className="mt-1.5" onClick={() => editDesign("Reset BMS from cell limits", (x) => { x.bms = defaultBms(x.cell_definitions[0]); })}>Reset from {cellName} limits</Button>
    </Section>
  );
}

function SolverSection({ s }: { s: Scenario }) {
  const sv = s.solver;
  const u = (label: string, fn: (x: Scenario["solver"]) => void) => editScenario(label, (x) => fn(x.solver));
  return (
    <Section title="Solver" defaultOpen={false}>
      <Row label="Integrator"><Select value={sv.method} onChange={(v) => u("Integrator", (x) => { x.method = v; })} options={["BDF", "LSODA", "Radau", "RK45"].map((m) => ({ value: m as any, label: m }))} /></Row>
      <Row label="rtol / atol"><NumberField width="w-[58px]" value={sv.rtol} min={1e-10} max={0.1} onChange={(v) => v && u("rtol", (x) => { x.rtol = v; })} /><NumberField width="w-[58px]" value={sv.atol} min={1e-12} max={0.1} onChange={(v) => v && u("atol", (x) => { x.atol = v; })} /></Row>
      <Row label="Max step"><NumberField value={sv.max_step_s} unit={U.plain("s", 1, 2)} min={0.001} onChange={(v) => v && u("Max step", (x) => { x.max_step_s = v; })} /></Row>
      <Row label="Controller period" tip="BMS / CV controller sample period."><NumberField value={sv.control_dt_s} unit={U.plain("s", 0.5, 2)} min={0.01} onChange={(v) => v && u("Control dt", (x) => { x.control_dt_s = v; })} /></Row>
      <Row label="Event-driven BMS" tip="When the BMS is in normal state and no limit binds, integrate in longer quiet intervals with threshold-crossing events."><Toggle checked={sv.bms_event_driven} onChange={(v) => u("Event-driven", (x) => { x.bms_event_driven = v; })} /></Row>
      <Row label="Quiet interval"><NumberField value={sv.quiet_dt_s} unit={U.plain("s", 5, 1)} min={0.1} onChange={(v) => v && u("Quiet dt", (x) => { x.quiet_dt_s = v; })} /></Row>
      <Row label="Output interval"><NumberField value={sv.output_dt_s} unit={U.plain("s", 1, 1)} min={0.01} onChange={(v) => v && u("Output dt", (x) => { x.output_dt_s = v; })} /></Row>
      <Row label="Max simulated time"><NumberField value={sv.max_sim_time_s} unit={U.min} min={1} onChange={(v) => v && u("Max sim time", (x) => { x.max_sim_time_s = v; })} /></Row>
      <Row label="Wall-time limit"><NumberField value={sv.max_wall_time_s} unit={U.plain("s", 10, 0)} min={1} max={3600} onChange={(v) => v && u("Wall limit", (x) => { x.max_wall_time_s = v; })} /></Row>
      <Row label="Random seed"><NumberField value={sv.seed} onChange={(v) => v !== null && u("Seed", (x) => { x.seed = Math.round(v); })} /></Row>
    </Section>
  );
}

