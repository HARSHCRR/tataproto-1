// Environment mode: ambient, initial state, exterior boundaries, scheduled events, cooling hardware and
// thermal-network settings. Scenario edits never change the design revision; hardware edits do.
import { Plus, Trash } from "lucide-react";
import type { CoolingPlateComponent, FanComponent, ScheduledEvent } from "@/api/types";
import { MATERIALS } from "@/domain/catalog";
import { uid } from "@/domain/ids";
import { toK, U } from "@/domain/units";
import { activeDesign, editDesign, editScenario, useProject, activeScenario } from "@/store/project";
import { useUI } from "@/store/ui";
import { Button, Empty, NumberField, Row, Section, Select, Toggle } from "@/ui/primitives";
import { ScenarioBar } from "./ScenarioBar";
import { parseNumericCsv } from "./csv";
import { pickFile } from "./exports";

export function EnvironmentPanel() {
  const s = useProject((st) => activeScenario(st.project));
  const d = useProject((st) => activeDesign(st.project));
  const plates = d.components.filter((c): c is CoolingPlateComponent => c.type === "cooling_plate");
  const fans = d.components.filter((c): c is FanComponent => c.type === "fan");
  const hasEnc = d.components.some((c) => c.type === "enclosure");
  const targets = [...plates.filter((p) => p.mode === "liquid"), ...fans];
  return (
    <div className="flex h-full flex-col" data-testid="environment-panel">
      <ScenarioBar />
      <div className="scroll-thin min-h-0 flex-1 overflow-auto">
        <Section title="Ambient">
          <Row label="Profile">
            <Select testId="ambient-mode" value={s.ambient.mode} onChange={(v) => editScenario("Ambient mode", (x) => {
              x.ambient.mode = v;
              if (v === "series" && x.ambient.series.length < 2) x.ambient.series = [[0, x.ambient.T_K], [3600, x.ambient.T_K + 10]];
            })} options={[{ value: "constant", label: "constant" }, { value: "series", label: "time series (linear)" }]} />
          </Row>
          {s.ambient.mode === "constant" ? (
            <Row label="Ambient temperature"><NumberField testId="ambient-T" value={s.ambient.T_K} unit={U.degC} min={toK(-120)} max={toK(170)} onChange={(v) => v && editScenario("Ambient temperature", (x) => { x.ambient.T_K = v; })} /></Row>
          ) : (
            <div className="mt-1">
              <table className="w-full text-[11.5px]">
                <thead><tr className="text-fg-dim"><th className="text-left font-normal">t [min]</th><th className="text-left font-normal">T [°C]</th><th /></tr></thead>
                <tbody>
                  {s.ambient.series.map(([t, T], i) => (
                    <tr key={i}>
                      <td><NumberField width="w-[64px]" value={t} unit={U.min} min={0} onChange={(v) => v !== null && editScenario("Ambient point", (x) => { x.ambient.series[i][0] = v; })} /></td>
                      <td><NumberField width="w-[56px]" value={T} unit={U.degC} onChange={(v) => v && editScenario("Ambient point", (x) => { x.ambient.series[i][1] = v; })} /></td>
                      <td><button className="text-fg-dim hover:text-err disabled:opacity-30" disabled={s.ambient.series.length <= 2} onClick={() => editScenario("Remove ambient point", (x) => { x.ambient.series.splice(i, 1); })} aria-label="Remove"><Trash size={12} /></button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div className="mt-1 flex gap-1.5">
                <Button onClick={() => editScenario("Add ambient point", (x) => { const l = x.ambient.series[x.ambient.series.length - 1]; x.ambient.series.push([l[0] + 600, l[1]]); })}><Plus size={12} /> point</Button>
                <Button onClick={async () => {
                  const f = await pickFile(".csv,text/csv,text/plain");
                  if (!f) return;
                  const r = parseNumericCsv(await f.text(), 2, 5000);
                  if (r.error) return useUI.getState().notify(`Ambient CSV rejected: ${r.error}`, "error");
                  editScenario("Import ambient CSV", (x) => { x.ambient.series = r.rows.map(([t, c]) => [t, toK(c)]); });
                  useUI.getState().notify(`Imported ${r.rows.length} ambient points (t [s], T [°C]).`);
                }}>Import CSV (t s, T °C)</Button>
              </div>
              <p className="mt-1 text-[10.5px] text-fg-dim">Times must increase strictly; held constant after the last point.</p>
            </div>
          )}
        </Section>
        <Section title="Initial state">
          <Row label="Initial cell temperature"><NumberField testId="initial-T" value={s.initial_temperature_K} unit={U.degC} onChange={(v) => v && editScenario("Initial temperature", (x) => { x.initial_temperature_K = v; })} /></Row>
          <Row label="Initial SOC"><NumberField testId="initial-soc" value={s.initial_soc} unit={U.pct} min={0} max={1} onChange={(v) => v !== null && editScenario("Initial SOC", (x) => { x.initial_soc = v; })} /></Row>
          <p className="text-[10.5px] text-fg-dim">All nodes (cells, air, plates, coolant) start at the initial temperature.</p>
        </Section>
        <Section title="Exterior boundary">
          <Row label="External h (natural conv.)" tip="Applied to enclosure exterior or, without an enclosure, to exposed cell surfaces."><NumberField testId="external-h" value={s.external_h_W_m2K} unit={U.plain("W/m²K", 1, 1)} min={0} onChange={(v) => v !== null && editScenario("External h", (x) => { x.external_h_W_m2K = v; })} /></Row>
          <Row label="Solar irradiance" tip="Absorbed on the enclosure lid (or cell tops without enclosure)."><NumberField value={s.solar.irradiance_W_m2} unit={U.plain("W/m²", 50, 0)} min={0} max={1500} onChange={(v) => v !== null && editScenario("Solar", (x) => { x.solar.irradiance_W_m2 = v; })} /></Row>
          <Row label="Solar absorptivity"><NumberField value={s.solar.absorptivity} unit={U.plain("", 0.05, 2)} min={0} max={1} onChange={(v) => v !== null && editScenario("Absorptivity", (x) => { x.solar.absorptivity = v; })} /></Row>
          <Row label="Radiation to ambient"><Toggle checked={s.radiation.enabled} onChange={(v) => editScenario("Radiation", (x) => { x.radiation.enabled = v; })} /></Row>
          {s.radiation.enabled && <Row label="Exterior emissivity"><NumberField value={s.radiation.emissivity} unit={U.plain("", 0.05, 2)} min={0} max={1} onChange={(v) => v !== null && editScenario("Emissivity", (x) => { x.radiation.emissivity = v; })} /></Row>}
          {s.radiation.enabled && !hasEnc && <p className="text-[10.5px] text-warn">Radiation applies to the enclosure exterior; this design has no enclosure.</p>}
        </Section>
        <Section title={`Scheduled events · ${s.events.length}`}>
          {s.events.map((e, i) => (
            <div key={e.id} className="mb-1 flex flex-wrap items-center gap-1 rounded border border-line bg-bg-0 p-1.5">
              <Select value={e.kind} onChange={(v) => editScenario("Event kind", (x) => { x.events[i].kind = v; })}
                options={[{ value: "fan_failure", label: "fan failure" }, { value: "fan_restore", label: "fan restore" }, { value: "coolant_failure", label: "coolant failure" }, { value: "coolant_restore", label: "coolant restore" }]} />
              <span className="text-fg-dim">at</span>
              <NumberField width="w-[54px]" value={e.t_s} unit={U.min} min={0} onChange={(v) => v !== null && editScenario("Event time", (x) => { x.events[i].t_s = v; })} />
              <Select value={e.target_id ?? ""} onChange={(v) => editScenario("Event target", (x) => { x.events[i].target_id = v || null; })} className="max-w-[120px]"
                options={[{ value: "", label: e.kind.startsWith("fan") ? "all fans" : "all loops" }, ...targets.filter((t) => (e.kind.startsWith("fan") ? t.type === "fan" : t.type === "cooling_plate")).map((t) => ({ value: t.id, label: t.name }))]} />
              <button className="ml-auto text-fg-dim hover:text-err" onClick={() => editScenario("Remove event", (x) => { x.events.splice(i, 1); })} aria-label="Remove event"><Trash size={12} /></button>
            </div>
          ))}
          <div className="flex flex-wrap gap-1.5">
            <Button onClick={() => editScenario("Add event", (x) => { x.events.push({ id: uid("ev"), t_s: 600, kind: "fan_failure", target_id: null } as ScheduledEvent); })}><Plus size={12} /> Fan failure</Button>
            <Button onClick={() => editScenario("Add event", (x) => { x.events.push({ id: uid("ev"), t_s: 600, kind: "coolant_failure", target_id: null } as ScheduledEvent); })}><Plus size={12} /> Coolant failure</Button>
          </div>
          {s.events.length > 0 && !targets.length && <p className="mt-1 text-[10.5px] text-warn">This design has no fan or liquid loop for these events to act on.</p>}
        </Section>
        <Section title="Cooling hardware (design)">
          {!plates.length && !fans.length && <Empty>No plates or forced-air boundaries. Add them from the Library.</Empty>}
          {plates.map((p) => (
            <div key={p.id} className="mb-2 rounded border border-line p-2">
              <button className="mb-1 text-[12px] font-medium hover:text-accent" onClick={() => useUI.getState().select([p.id])}>{p.name} · {p.mode.replace("_", " ")}</button>
              {p.mode === "liquid" && p.liquid && <>
                <Row label="Coolant inlet"><NumberField value={p.liquid.inlet_temperature_K} unit={U.degC} onChange={(v) => v && editDesign("Coolant inlet", (dd) => { (dd.components.find((c) => c.id === p.id) as CoolingPlateComponent).liquid!.inlet_temperature_K = v; })} /></Row>
                <Row label="Mass flow"><NumberField value={p.liquid.mass_flow_kg_s} unit={U.kgs_gs} min={0} onChange={(v) => v !== null && editDesign("Coolant flow", (dd) => { (dd.components.find((c) => c.id === p.id) as CoolingPlateComponent).liquid!.mass_flow_kg_s = v; })} /></Row>
                <Row label="UA"><NumberField value={p.liquid.ua_W_K} unit={U.plain("W/K", 1, 2)} min={0.001} onChange={(v) => v && editDesign("Plate UA", (dd) => { (dd.components.find((c) => c.id === p.id) as CoolingPlateComponent).liquid!.ua_W_K = v; })} /></Row>
              </>}
              {p.mode === "fixed_temperature" && <Row label="Plate T"><NumberField value={p.fixed_temperature_K} unit={U.degC} onChange={(v) => v && editDesign("Plate T", (dd) => { (dd.components.find((c) => c.id === p.id) as CoolingPlateComponent).fixed_temperature_K = v; })} /></Row>}
              {p.mode === "passive" && <p className="text-[10.5px] text-fg-dim">Heat spreader; exchanges with interior air / exterior via the enclosure.</p>}
            </div>
          ))}
          {fans.map((f) => (
            <div key={f.id} className="mb-2 rounded border border-line p-2">
              <button className="mb-1 text-[12px] font-medium hover:text-accent" onClick={() => useUI.getState().select([f.id])}>{f.name} · {f.direction}</button>
              <Row label="h (forced)"><NumberField value={f.h_forced_W_m2K} unit={U.plain("W/m²K", 5, 1)} min={0.1} onChange={(v) => v && editDesign("Fan h", (dd) => { (dd.components.find((c) => c.id === f.id) as FanComponent).h_forced_W_m2K = v; })} /></Row>
              <Row label="Air flow"><NumberField value={f.volumetric_flow_m3_s} unit={U.m3s_Lmin} min={0.000001} onChange={(v) => v && editDesign("Air flow", (dd) => { (dd.components.find((c) => c.id === f.id) as FanComponent).volumetric_flow_m3_s = v; })} /></Row>
            </div>
          ))}
        </Section>
        <Section title="Thermal network settings (design)" defaultOpen={false}>
          <Row label="Cell model" tip="Two-node splits each cell into core and surface (uses k radial and core mass fraction).">
            <Select value={d.thermal.cell_node_model} onChange={(v) => editDesign("Cell node model", (x) => { x.thermal.cell_node_model = v; })} options={[{ value: "one_node", label: "one-node (lumped)" }, { value: "two_node", label: "two-node (core/surface)" }]} />
          </Row>
          <Row label="Gap medium"><Select value={d.thermal.interstitial_material_id} onChange={(v) => editDesign("Gap medium", (x) => { x.thermal.interstitial_material_id = v; })}
            options={MATERIALS.filter((m) => ["gas", "interface", "foam"].includes(m.category)).map((m) => ({ value: m.id, label: m.name }))} /></Row>
          <Row label="Max conduction gap"><NumberField value={d.thermal.max_conduction_gap_m} unit={U.mm} min={0.0001} onChange={(v) => v && editDesign("Max conduction gap", (x) => { x.thermal.max_conduction_gap_m = v; })} /></Row>
          <Row label="Min effective gap"><NumberField value={d.thermal.min_effective_gap_m} unit={U.mm} min={0.00001} onChange={(v) => v && editDesign("Min effective gap", (x) => { x.thermal.min_effective_gap_m = v; })} /></Row>
          <Row label="Contact resistance"><NumberField value={d.thermal.contact_resistance_m2K_W} unit={U.plain("m²K/W", 0.0001, 5)} min={0} onChange={(v) => v !== null && editDesign("Contact resistance", (x) => { x.thermal.contact_resistance_m2K_W = v; })} /></Row>
          <Row label="Internal h"><NumberField value={d.thermal.internal_h_W_m2K} unit={U.plain("W/m²K", 0.5, 2)} min={0.01} onChange={(v) => v && editDesign("Internal h", (x) => { x.thermal.internal_h_W_m2K = v; })} /></Row>
          <Row label="Shading length" tip="Exposed-area heuristic: area facing a neighbour within gap g counts as exp(−g/δ) shaded."><NumberField value={d.thermal.shading_length_m} unit={U.mm} min={0.0001} onChange={(v) => v && editDesign("Shading length", (x) => { x.thermal.shading_length_m = v; })} /></Row>
          <p className="text-[10.5px] text-fg-dim">Contacts and conductances are recompiled from geometry on every run; values here are model assumptions.</p>
        </Section>
      </div>
    </div>
  );
}

