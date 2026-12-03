// Right-panel inspector for the Design mode: summary when nothing is selected, multi-selection actions,
// and tabbed property editing (Geometry / Electrical / Thermal / Material / Limits / Source) for one item.
import { Copy, Group, Lock, Trash, Ungroup } from "lucide-react";
import { useState } from "react";
import type { CellDefinition, CellInstance, Component, CoolingPlateComponent, Design, EnclosureComponent, FanComponent, HolderComponent, SensorComponent } from "@/api/types";
import { MATERIALS, materialById, CELLS } from "@/domain/catalog";
import { cellExtents, makePlate } from "@/domain/layout";
import { deriveCustomCell } from "@/domain/project";
import { fmt, toC, U } from "@/domain/units";
import { useBackend } from "@/store/backend";
import {
  addSensor, componentBounds, deleteComponents, duplicateComponents, expandSelection, flipPolarity, groupComponents, renameComponent,
  replaceCellDefinition, setPosition, setRotation, ungroup,
} from "@/store/commands";
import { activeDesign, editDesign, useProject } from "@/store/project";
import { useUI } from "@/store/ui";
import { Badge, Button, Empty, KV, NumberField, Row, Section, Select, StatusBadge, Tabs, TextField, Toggle } from "@/ui/primitives";
import { useViewDesign } from "@/viewport/viewDesign";

type Tab = "geometry" | "electrical" | "thermal" | "material" | "limits" | "source";

export function Inspector() {
  const view = useViewDesign();
  const selection = useUI((s) => s.selection);
  const d = view.design;
  const ids = expandSelection(d, selection);
  const comps = ids.map((id) => d.components.find((c) => c.id === id)).filter(Boolean) as Component[];
  const group = selection.length === 1 ? d.groups.find((g) => g.id === selection[0]) : null;
  return (
    <div className="flex h-full flex-col" data-testid="inspector">
      {view.readOnly && <div className="border-b border-warn/40 bg-[#2a2113] px-3 py-1.5 text-[11px] text-[#f6d39b]">Read-only: this is the design snapshot the selected result was computed on.</div>}
      {comps.length === 0 ? <DesignSummary design={d} /> :
        comps.length === 1 && !group ? <Single c={comps[0]} design={d} readOnly={view.readOnly} /> :
          <Multi comps={comps} design={d} readOnly={view.readOnly} groupId={group?.id ?? null} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------- summary

function DesignSummary({ design }: { design: Design }) {
  const pf = useBackend((s) => s.preflight);
  const online = useBackend((s) => s.online);
  const s = pf?.summary;
  const counts = design.components.reduce<Record<string, number>>((a, c) => ((a[c.type] = (a[c.type] ?? 0) + 1), a), {});
  return (
    <div className="scroll-thin overflow-auto" data-testid="design-summary">
      <Section title="Design">
        <Row label="Name"><TextField value={design.name} onChange={(v) => editDesign("Rename design", (d) => { d.name = v || "Untitled design"; }, "meta")} className="w-[170px]" /></Row>
        <KV k="Revision" v={design.revision} tip="Increments on every engineering edit; results remember the revision they were computed on." />
        <KV k="Components" v={Object.entries(counts).map(([k, v]) => `${v} ${k.replace("_", " ")}`).join(", ") || "none"} />
        <div className="mt-2">
          <div className="mb-1 text-[11px] text-fg-muted">Notes</div>
          <textarea defaultValue={design.notes} key={design.id} onBlur={(e) => e.target.value !== design.notes && editDesign("Edit notes", (d) => { d.notes = e.target.value; }, "meta")}
            className="h-16 w-full resize-none rounded border border-line bg-bg-0 p-1.5 text-[12px] outline-none focus:border-accent" />
        </div>
      </Section>
      <Section title="Pack (from backend compiler)">
        {!online ? <Empty>Backend offline — summary unavailable.</Empty> : !s ? <Empty>{pf ? "Fix blocking issues to compute the summary." : "Computing…"}</Empty> : (
          <>
            <KV k="Configuration" v={`${s.n_series}S · ${[...new Set(s.n_parallel)].join("/")}P · ${s.n_cells} cells`} />
            <KV k="Nominal voltage" v={fmt(s.nominal_voltage_V, 1, "V")} />
            <KV k="Nominal capacity" v={fmt(s.nominal_capacity_Ah, 2, "Ah")} />
            <KV k="Nominal energy" v={fmt(s.nominal_energy_Wh, 1, "Wh")} />
            <KV k="DC resistance (25 °C, 50 % SOC)" v={fmt(s.pack_resistance_ohm != null ? s.pack_resistance_ohm * 1000 : null, 1, "mΩ")} tip="Cells R0 + tabs + busbar links + leads, from the ECM tables." />
            <KV k="Mass (modelled items)" v={fmt(s.total_mass_kg, 3, "kg")} tip={Object.entries(s.mass_breakdown_kg).map(([k, v]) => `${k}: ${v.toFixed(3)} kg`).join(" · ")} />
            <KV k="BOM estimate" v={s.bom_cost != null ? `${s.bom_cost.toFixed(2)} ${s.currency}` : "—"} tip="Assumption-labelled unit costs; incomplete where costs are missing." />
            <KV k="Bounding box" v={s.bounding_box_m ? s.bounding_box_m.map((v) => (v * 1000).toFixed(0)).join(" × ") + " mm" : "—"} />
            <KV k="Min cell gap" v={fmt(s.min_cell_gap_m != null ? s.min_cell_gap_m * 1000 : null, 2, "mm")} />
            <KV k="Min wall clearance" v={fmt(s.min_wall_clearance_m != null ? s.min_wall_clearance_m * 1000 : null, 2, "mm")} />
            <KV k="Thermal network" v={`${s.n_thermal_nodes} nodes · ${s.n_interfaces} interfaces · ${s.n_boundaries} boundaries`} />
          </>
        )}
      </Section>
      {s && (
        <Section title="Not modelled / limitations" defaultOpen={false}>
          <ul className="list-disc space-y-1 pl-4 text-[11.5px] text-fg-muted">
            {[...s.limitations, ...s.not_modelled].map((x, i) => <li key={i}>{x}</li>)}
          </ul>
        </Section>
      )}
      <Section title="Hints">
        <p className="text-[11.5px] leading-relaxed text-fg-dim">Click or box-select items in the viewport or tree. G / R move and rotate (X/Y/Z lock, type a value). Shift+D duplicates, Delete removes, Ctrl+Z undoes.</p>
      </Section>
    </div>
  );
}

// ------------------------------------------------------------------------------------------- multi

function Multi({ comps, design, readOnly, groupId }: { comps: Component[]; design: Design; readOnly: boolean; groupId: string | null }) {
  const ids = comps.map((c) => c.id);
  const cells = comps.filter((c) => c.type === "cell") as CellInstance[];
  const b = componentBounds(design, ids);
  return (
    <div className="scroll-thin overflow-auto">
      <Section title={`${comps.length} items selected`}>
        <KV k="Types" v={[...new Set(comps.map((c) => c.type))].join(", ")} />
        {b && <KV k="Extent" v={[0, 1, 2].map((k) => ((b.max[k] - b.min[k]) * 1000).toFixed(1)).join(" × ") + " mm"} />}
        {!readOnly && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            <Button onClick={() => duplicateComponents(ids)}><Copy size={13} /> Duplicate</Button>
            <Button variant="danger" onClick={() => deleteComponents(ids)}><Trash size={13} /> Delete</Button>
            {groupId ? <Button onClick={() => ungroup(groupId)}><Ungroup size={13} /> Ungroup</Button> : <Button onClick={() => groupComponents(ids)}><Group size={13} /> Group as module</Button>}
            {cells.length > 0 && <Button onClick={() => flipPolarity(cells.map((c) => c.id))}>Flip polarity</Button>}
          </div>
        )}
      </Section>
      {cells.length > 0 && (
        <Section title="Cells in selection">
          {Object.entries(cells.reduce<Record<string, number>>((a, c) => ((a[c.cell_def_id] = (a[c.cell_def_id] ?? 0) + 1), a), {})).map(([id, n]) => (
            <KV key={id} k={design.cell_definitions.find((x) => x.id === id)?.name ?? id} v={`${n}×`} />
          ))}
          <p className="mt-1 text-[11px] text-fg-dim">Assign to parallel groups in the Connections mode.</p>
        </Section>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------- single

function Single({ c, design, readOnly }: { c: Component; design: Design; readOnly: boolean }) {
  const tabsFor: Record<Component["type"], Tab[]> = {
    cell: ["geometry", "electrical", "thermal", "limits", "source"],
    enclosure: ["geometry", "material", "thermal", "source"],
    cooling_plate: ["geometry", "thermal", "material", "source"],
    fan: ["geometry", "thermal", "source"],
    sensor: ["geometry", "thermal", "source"],
    holder: ["geometry", "material", "source"],
  };
  const avail = tabsFor[c.type];
  const [tab, setTab] = useState<Tab>("geometry");
  const t = avail.includes(tab) ? tab : avail[0];
  const LABEL: Record<Tab, string> = { geometry: "Geometry", electrical: "Electrical", thermal: "Thermal", material: "Material", limits: "Limits", source: "Source" };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-line px-3 py-2">
        <span className="rounded bg-bg-3 px-1.5 py-0.5 text-[10.5px] uppercase tracking-wide text-fg-muted">{c.type.replace("_", " ")}</span>
        {readOnly ? <span className="truncate font-medium">{c.name}</span> :
          <TextField value={c.name} onChange={(v) => renameComponent(c.id, v || c.name)} className="min-w-0 flex-1" testId="inspector-name" />}
      </div>
      <Tabs value={t} onChange={setTab} tabs={(["geometry", "electrical", "thermal", "material", "limits", "source"] as Tab[]).map((x) => ({ value: x, label: LABEL[x], disabled: !avail.includes(x) }))} className="!px-1 [&>button]:!px-1.5 [&>button]:text-[11.5px]" />
      <div className="scroll-thin min-h-0 flex-1 overflow-auto" data-testid={`inspector-tab-${t}`}>
        <fieldset disabled={readOnly} className="contents">
          {c.type === "cell" && <CellInspector c={c} design={design} tab={t} readOnly={readOnly} />}
          {c.type === "enclosure" && <EnclosureInspector c={c} tab={t} />}
          {c.type === "cooling_plate" && <PlateInspector c={c} tab={t} />}
          {c.type === "fan" && <FanInspector c={c} tab={t} />}
          {c.type === "sensor" && <SensorInspector c={c} design={design} tab={t} />}
          {c.type === "holder" && <HolderInspector c={c} tab={t} />}
        </fieldset>
        <div className="px-3 py-2 text-[10.5px] text-fg-dim">id: <span className="num">{c.id}</span></div>
      </div>
    </div>
  );
}

function Transform({ c }: { c: Component }) {
  const isEnc = c.type === "enclosure";
  const design = useProject((s) => activeDesign(s.project));
  const b = isEnc ? componentBounds(design, [c.id]) : null;
  const pos = isEnc && b ? [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (c as EnclosureComponent).base_z] : c.position;
  return (
    <Section title="Transform">
      {(["X", "Y", "Z"] as const).map((a, k) => (
        <Row key={a} label={`${isEnc && k === 2 ? "Base " : "Position "}${a}`}>
          <NumberField testId={`pos-${a.toLowerCase()}`} value={pos[k]} unit={U.mm} onChange={(v) => v !== null && setPosition(c.id, k as 0 | 1 | 2, v)} />
        </Row>
      ))}
      {c.type !== "enclosure" && c.type !== "sensor" && c.type !== "fan" && (["X", "Y", "Z"] as const).map((a, k) => (
        <Row key={a} label={`Rotation ${a}`}><NumberField value={c.rotation[k]} unit={U.deg} onChange={(v) => v !== null && setRotation(c.id, k as 0 | 1 | 2, v)} /></Row>
      ))}
    </Section>
  );
}

// ----------------------------------------------------------------------------- cell definitions (locked flow)

function setPath(obj: any, path: string, value: unknown) {
  const ks = path.split(".");
  let o = obj;
  for (const k of ks.slice(0, -1)) o = o[k];
  o[ks[ks.length - 1]] = value;
}
const isCatalog = (cd: CellDefinition) => CELLS.some((x) => x.id === cd.id);

function CellInspector({ c, design, tab, readOnly }: { c: CellInstance; design: Design; tab: Tab; readOnly: boolean }) {
  const cd = design.cell_definitions.find((x) => x.id === c.cell_def_id);
  const [pending, setPending] = useState<{ path: string; value: unknown; label: string } | null>(null);
  const nSame = design.components.filter((x) => x.type === "cell" && x.cell_def_id === c.cell_def_id).length;
  if (!cd) return <Empty>Cell definition {c.cell_def_id} missing from design.</Empty>;
  const g = design.electrical.groups.findIndex((x) => x.cell_ids.includes(c.id));

  const editDef = (path: string, value: unknown, label: string) => {
    if (cd.locked || isCatalog(cd)) { setPending({ path, value, label }); return; }
    editDesign(label, (d) => {
      const x = d.cell_definitions.find((y) => y.id === cd.id)!;
      setPath(x, path, value);
      x.provenance[path] = { status: "user_input", source: "Edited in inspector", note: null };
    });
  };
  const confirmDerive = (scope: "one" | "all") => {
    if (!pending) return;
    const der = deriveCustomCell(cd, pending.path);
    setPath(der, pending.path, pending.value);
    der.provenance[pending.path] = { status: "custom_unvalidated", source: "User edit of a derived cell", note: null };
    replaceCellDefinition(cd.id, der, scope === "one" ? [c.id] : "all", `Create custom cell (${pending.label})`);
    setPending(null);
  };
  const F = ({ label, path, value, unit, min, tip }: { label: string; path: string; value: number | null | undefined; unit?: any; min?: number; tip?: string }) => (
    <Row label={label} tip={tip}>
      <NumberField value={value} unit={unit} min={min} allowNull={value === null} onChange={(v) => editDef(path, v, label)} disabled={readOnly} />
      {cd.locked && <Lock size={11} className="text-fg-dim" />}
    </Row>
  );
  const geo: any = cd.geometry;
  const e = cellExtents(cd);
  return (
    <>
      {pending && (
        <div className="m-2 rounded border border-warn/50 bg-[#2a2113] p-2.5 text-[11.5px] text-[#f6d39b]" data-testid="derive-confirm">
          <div className="mb-1 font-medium">{cd.locked ? "This cell's physical specification is sourced and locked." : "This is a catalogue cell."}</div>
          <div className="mb-2 leading-snug">Changing <b>{pending.label}</b> creates a <b>custom, unvalidated derivative</b>. Capacity, resistance and mass are <b>not</b> rescaled automatically, and PyBaMM parameter sets no longer apply.</div>
          <div className="flex flex-wrap gap-1.5">
            <Button onClick={() => confirmDerive("one")} data-testid="derive-one">Derive for this cell</Button>
            <Button onClick={() => confirmDerive("all")} data-testid="derive-all">Derive for all {nSame} cells of this type</Button>
            <Button variant="ghost" onClick={() => setPending(null)}>Cancel</Button>
          </div>
        </div>
      )}
      {tab === "geometry" && (
        <>
          <Transform c={c} />
          <Section title="Cell">
            <Row label="Definition">
              <span className="max-w-[170px] truncate text-right">{cd.name}</span>
            </Row>
            <Row label="Polarity (+ terminal)">
              <Select value={c.polarity} onChange={(v) => editDesign("Set polarity", (d) => { const x = d.components.find((y) => y.id === c.id) as CellInstance; x.polarity = v; })}
                options={[{ value: "up", label: "up (+Z)" }, { value: "down", label: "down (−Z)" }]} />
            </Row>
            {geo.shape === "cylindrical" && <>
              {F({ label: "Diameter", path: "geometry.diameter", value: geo.diameter, unit: U.mm, min: 0.001 })}
              {F({ label: "Height", path: "geometry.height", value: geo.height, unit: U.mm, min: 0.001 })}
            </>}
            {geo.shape === "prismatic" && <>
              {F({ label: "Width", path: "geometry.width", value: geo.width, unit: U.mm, min: 0.001 })}
              {F({ label: "Depth", path: "geometry.depth", value: geo.depth, unit: U.mm, min: 0.001 })}
              {F({ label: "Height", path: "geometry.height", value: geo.height, unit: U.mm, min: 0.001 })}
            </>}
            {geo.shape === "pouch" && <>
              {F({ label: "Width", path: "geometry.width", value: geo.width, unit: U.mm, min: 0.001 })}
              {F({ label: "Thickness", path: "geometry.thickness", value: geo.thickness, unit: U.mm, min: 0.0005 })}
              {F({ label: "Height", path: "geometry.height", value: geo.height, unit: U.mm, min: 0.001 })}
            </>}
            <KV k="Bounding box" v={`${(e.dx * 1000).toFixed(1)} × ${(e.dy * 1000).toFixed(1)} × ${(e.dz * 1000).toFixed(1)} mm`} />
            {!readOnly && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Button onClick={() => duplicateComponents([c.id])}><Copy size={13} /> Duplicate</Button>
                <Button onClick={() => addSensor(c.id)}>Add probe</Button>
                <Button variant="danger" onClick={() => deleteComponents([c.id])}><Trash size={13} /></Button>
              </div>
            )}
          </Section>
        </>
      )}
      {tab === "electrical" && (
        <>
          <Section title="Topology">
            <KV k="Parallel group" v={g >= 0 ? `${design.electrical.groups[g].name} (series position ${g + 1} of ${design.electrical.groups.length})` : <span className="text-warn">unassigned</span>} />
            <KV k="Cells in group" v={g >= 0 ? design.electrical.groups[g].cell_ids.length : "—"} />
          </Section>
          <Section title="Equivalent-circuit model">
            <KV k="Model" v={cd.electrical.model === "rint" ? "Rint (R0)" : "Thevenin 1-RC (R0 + R1‖C1)"} />
            {F({ label: "Nominal capacity", path: "nominal_capacity_Ah", value: cd.nominal_capacity_Ah, unit: U.plain("Ah", 0.1, 4), min: 0.001 })}
            {F({ label: "Nominal voltage", path: "nominal_voltage_V", value: cd.nominal_voltage_V, unit: U.plain("V", 0.01, 3), min: 0.1 })}
            <TableSummary cd={cd} />
          </Section>
        </>
      )}
      {tab === "thermal" && (
        <Section title="Thermal properties">
          {F({ label: "Mass", path: "mass_kg", value: cd.mass_kg, unit: U.g, min: 0.0001 })}
          {F({ label: "Specific heat", path: "thermal.specific_heat_J_kgK", value: cd.thermal.specific_heat_J_kgK, unit: U.plain("J/kgK", 10, 1), min: 1 })}
          {F({ label: "k radial / through", path: "thermal.k_radial_W_mK", value: cd.thermal.k_radial_W_mK, unit: U.plain("W/mK", 0.1, 3), min: 0.001 })}
          {F({ label: "k axial / in-plane", path: "thermal.k_axial_W_mK", value: cd.thermal.k_axial_W_mK, unit: U.plain("W/mK", 1, 3), min: 0.001 })}
          {F({ label: "Emissivity", path: "thermal.emissivity", value: cd.thermal.emissivity, unit: U.plain("", 0.05, 2), min: 0 })}
          {F({ label: "Core mass fraction", path: "thermal.core_mass_fraction", value: cd.thermal.core_mass_fraction, unit: U.plain("", 0.05, 2), min: 0.01, tip: "Used only with the two-node cell model (Thermal settings in Environment)." })}
          <KV k="Heat capacity" v={fmt(cd.mass_kg * cd.thermal.specific_heat_J_kgK, 1, "J/K")} />
          <KV k="Reversible heat" v={cd.electrical.entropic_dUdT ? "included (dU/dT table)" : "omitted (no entropic data)"} />
        </Section>
      )}
      {tab === "limits" && (
        <Section title="Operating limits">
          {F({ label: "Min voltage", path: "v_min_V", value: cd.v_min_V, unit: U.plain("V", 0.01, 3), min: 0.1 })}
          {F({ label: "Max voltage", path: "v_max_V", value: cd.v_max_V, unit: U.plain("V", 0.01, 3), min: 0.1 })}
          {F({ label: "Max cont. discharge", path: "limits.max_continuous_discharge_A", value: cd.limits.max_continuous_discharge_A, unit: U.plain("A", 1, 2) })}
          {F({ label: "Max cont. charge", path: "limits.max_continuous_charge_A", value: cd.limits.max_continuous_charge_A, unit: U.plain("A", 0.5, 2) })}
          {F({ label: "Charge T min", path: "limits.charge_T_min_K", value: cd.limits.charge_T_min_K, unit: U.degC })}
          {F({ label: "Charge T max", path: "limits.charge_T_max_K", value: cd.limits.charge_T_max_K, unit: U.degC })}
          {F({ label: "Discharge T min", path: "limits.discharge_T_min_K", value: cd.limits.discharge_T_min_K, unit: U.degC })}
          {F({ label: "Discharge T max", path: "limits.discharge_T_max_K", value: cd.limits.discharge_T_max_K, unit: U.degC })}
          {cd.limits.recommended_note && <p className="mt-1 text-[11px] text-fg-dim">{cd.limits.recommended_note}</p>}
          <p className="mt-2 text-[11px] text-fg-dim">BMS thresholds are configured separately in Experiments → BMS; the default derives them from these limits.</p>
        </Section>
      )}
      {tab === "source" && <CellSource cd={cd} />}
    </>
  );
}

function TableSummary({ cd }: { cd: CellDefinition }) {
  const r0 = cd.electrical.r0;
  const iT = r0.temperature_K.reduce((b, T, i) => (Math.abs(T - 298.15) < Math.abs(r0.temperature_K[b] - 298.15) ? i : b), 0);
  const iS = r0.soc.reduce((b, s, i) => (Math.abs(s - 0.5) < Math.abs(r0.soc[b] - 0.5) ? i : b), 0);
  const ocv: any = cd.electrical.ocv;
  const ocvVals: number[] = "values" in ocv ? ocv.values.flat() : ocv.y;
  return (
    <div className="mt-1 rounded border border-line p-2 text-[11.5px]">
      <KV k={`R0 @ ${toC(r0.temperature_K[iT]).toFixed(0)} °C, ${(r0.soc[iS] * 100).toFixed(0)} % SOC`} v={`${(r0.values[iT][iS] * 1000).toFixed(2)} mΩ`} />
      <KV k="R0 table" v={`${r0.temperature_K.length} T × ${r0.soc.length} SOC (bilinear, clamped)`} />
      <KV k="R0 range" v={`${(Math.min(...r0.values.flat()) * 1000).toFixed(1)} – ${(Math.max(...r0.values.flat()) * 1000).toFixed(1)} mΩ`} />
      <KV k="OCV range" v={`${Math.min(...ocvVals).toFixed(3)} – ${Math.max(...ocvVals).toFixed(3)} V`} />
      {cd.electrical.r1 && <KV k="R1 / C1 (25 °C, 50 %)" v={`${(cd.electrical.r1.values[iT]?.[iS] * 1000).toFixed(2)} mΩ / ${cd.electrical.c1!.values[iT]?.[iS].toFixed(0)} F`} />}
      <p className="mt-1 text-[10.5px] text-fg-dim">Values outside the table range are clamped; the solver reports when a run used extrapolated conditions.</p>
    </div>
  );
}

function CellSource({ cd }: { cd: CellDefinition }) {
  return (
    <>
      <Section title="Data status">
        <div className="mb-2 flex flex-wrap gap-1"><StatusBadge status={cd.data_status} />{cd.locked && <Badge><Lock size={10} /> locked</Badge>}{cd.derived_from && <Badge tone="warn">derived from {cd.derived_from}</Badge>}</div>
        <KV k="Manufacturer" v={cd.manufacturer ?? "—"} />
        <KV k="Model number" v={cd.model_number ?? "—"} />
        <KV k="Chemistry / form" v={`${cd.chemistry} · ${cd.form_factor}`} />
        <KV k="Unit cost" v={cd.cost.unit_cost != null ? `${cd.cost.unit_cost} ${cd.cost.currency} (${cd.cost.label})` : "not set"} />
        {cd.description && <p className="mt-1 text-[11.5px] leading-snug text-fg-muted">{cd.description}</p>}
      </Section>
      <Section title="Sources">
        {cd.sources.length ? cd.sources.map((s, i) => (
          <div key={i} className="mb-1.5 text-[11.5px]">
            <div>{s.title}</div>
            {s.url && <a href={s.url} target="_blank" rel="noreferrer noopener" className="break-all text-accent">{s.url}</a>}
            <div className="text-fg-dim">{[s.revision, s.accessed && `accessed ${s.accessed}`].filter(Boolean).join(" · ")}</div>
          </div>
        )) : <Empty>No external sources recorded.</Empty>}
      </Section>
      <Section title="Parameter provenance">
        {Object.entries(cd.provenance).map(([k, p]) => (
          <div key={k} className="mb-1.5 text-[11.5px]">
            <div className="flex items-center justify-between gap-2"><span className="num text-fg-muted">{k}</span><StatusBadge status={p.status} /></div>
            {p.source && <div className="text-fg-dim">{p.source}</div>}
            {p.note && <div className="text-fg-dim">{p.note}</div>}
          </div>
        ))}
        {!Object.keys(cd.provenance).length && <Empty>No per-parameter provenance.</Empty>}
      </Section>
      {cd.missing_fields.length > 0 && (
        <Section title="Missing / unverified">
          <ul className="list-disc pl-4 text-[11.5px] text-warn">{cd.missing_fields.map((m, i) => <li key={i}>{m}</li>)}</ul>
        </Section>
      )}
      <Section title="PyBaMM">
        <KV k="Parameter set" v={cd.pybamm.parameter_set ?? "none (PyBaMM study unavailable for this cell)"} />
        <KV k="Models" v={cd.pybamm.compatible_models.join(", ") || "—"} />
        {cd.pybamm.note && <p className="text-[11px] text-fg-dim">{cd.pybamm.note}</p>}
      </Section>
    </>
  );
}

// ------------------------------------------------------------------------------------------- hardware

function MaterialPick({ value, onChange, categories }: { value: string; onChange: (v: string) => void; categories: string[] }) {
  const m = materialById(value);
  return (
    <Section title="Material">
      <Row label="Material"><Select value={value} onChange={onChange} options={MATERIALS.filter((x) => categories.includes(x.category)).map((x) => ({ value: x.id, label: x.name }))} /></Row>
      {m ? (
        <>
          <KV k="Density" v={`${m.density_kg_m3} kg/m³`} />
          <KV k="Conductivity" v={`${m.conductivity_W_mK} W/mK`} />
          <KV k="Specific heat" v={`${m.specific_heat_J_kgK} J/kgK`} />
          {m.emissivity != null && <KV k="Emissivity" v={m.emissivity} />}
          <KV k="Cost" v={m.cost_per_kg != null ? `${m.cost_per_kg} ${m.currency}/kg (assumption)` : "—"} />
          <div className="mt-1 flex items-center gap-1"><StatusBadge status={m.provenance.status} /><span className="text-[10.5px] text-fg-dim">{m.provenance.source}</span></div>
        </>
      ) : <Empty>Unknown material id.</Empty>}
    </Section>
  );
}

const upd = <T extends Component>(id: string, label: string, fn: (c: T) => void) =>
  editDesign(label, (d) => { const c = d.components.find((x) => x.id === id) as T | undefined; if (c) fn(c); });

function EnclosureInspector({ c, tab }: { c: EnclosureComponent; tab: Tab }) {
  if (tab === "material") return <MaterialPick value={c.material_id} categories={["metal", "polymer"]} onChange={(v) => upd<EnclosureComponent>(c.id, "Enclosure material", (x) => { x.material_id = v; })} />;
  if (tab === "thermal") return (
    <Section title="Thermal boundary">
      <p className="text-[11.5px] leading-snug text-fg-muted">Walls, floor and lid are lumped panel nodes (one per polygon edge). The interior air is one well-mixed node. Exterior convection (h) and radiation are set per scenario in Environment.</p>
      <Row label="Mounting" tip="On surface: floor is insulated from the support (adiabatic). Suspended: floor exchanges with ambient.">
        <Select value={c.mounting} onChange={(v) => upd<EnclosureComponent>(c.id, "Mounting", (x) => { x.mounting = v; })} options={[{ value: "on_surface", label: "on surface (adiabatic floor)" }, { value: "suspended", label: "suspended" }]} />
      </Row>
    </Section>
  );
  if (tab === "source") return <Section title="Source"><StatusBadge status="user_input" /><p className="mt-1 text-[11.5px] text-fg-muted">Geometry is user-defined. Material provenance under Material.</p></Section>;
  return (
    <>
      <Transform c={c} />
      <Section title="Enclosure">
        <KV k="Shape" v={`${c.shape} · ${c.footprint.length} vertices`} />
        <Row label="Height (outer)"><NumberField value={c.height} unit={U.mm} min={0.005} onChange={(v) => v && upd<EnclosureComponent>(c.id, "Enclosure height", (x) => { x.height = v; })} /></Row>
        <Row label="Wall thickness"><NumberField value={c.wall_thickness} unit={U.mm} min={0.0003} onChange={(v) => v && upd<EnclosureComponent>(c.id, "Wall thickness", (x) => { x.wall_thickness = v; })} /></Row>
        <Row label="Lid"><Toggle checked={c.has_lid} onChange={(v) => upd<EnclosureComponent>(c.id, "Toggle lid", (x) => { x.has_lid = v; })} /></Row>
        <div className="mt-2"><Button onClick={() => useUI.getState().set({ dialog: "polygon" })}>Edit footprint polygon…</Button></div>
      </Section>
    </>
  );
}

function PlateInspector({ c, tab }: { c: CoolingPlateComponent; tab: Tab }) {
  const u = (label: string, fn: (x: CoolingPlateComponent) => void) => upd<CoolingPlateComponent>(c.id, label, fn);
  if (tab === "material") return <MaterialPick value={c.material_id} categories={["metal"]} onChange={(v) => u("Plate material", (x) => { x.material_id = v; })} />;
  if (tab === "source") return <Section title="Source"><StatusBadge status="engineering_assumption" /><p className="mt-1 text-[11.5px] text-fg-muted">Loop UA, flow and coolant properties are user inputs / assumptions; the plate is a lumped node.</p></Section>;
  if (tab === "thermal") return (
    <>
      <Section title="Cooling mode">
        <Row label="Mode">
          <Select testId="plate-mode" value={c.mode} onChange={(v) => u("Plate mode", (x) => {
            x.mode = v;
            if (v === "liquid" && !x.liquid) x.liquid = makePlate([0, 0, 0], [0.1, 0.1, 0.1], "liquid").liquid;
            if (v === "fixed_temperature" && x.fixed_temperature_K == null) x.fixed_temperature_K = 298.15;
          })} options={[{ value: "passive", label: "Passive (heat spreader)" }, { value: "liquid", label: "Liquid loop (ε-NTU)" }, { value: "fixed_temperature", label: "Fixed temperature (ideal)" }]} />
        </Row>
        {c.mode === "fixed_temperature" && <Row label="Plate temperature"><NumberField value={c.fixed_temperature_K} unit={U.degC} onChange={(v) => v && u("Plate temperature", (x) => { x.fixed_temperature_K = v; })} /></Row>}
      </Section>
      {c.mode === "liquid" && c.liquid && (
        <Section title="Liquid loop">
          <Row label="Inlet temperature"><NumberField testId="coolant-inlet" value={c.liquid.inlet_temperature_K} unit={U.degC} onChange={(v) => v && u("Coolant inlet", (x) => { x.liquid!.inlet_temperature_K = v; })} /></Row>
          <Row label="Mass flow"><NumberField value={c.liquid.mass_flow_kg_s} unit={U.kgs_gs} min={0} onChange={(v) => v !== null && u("Coolant flow", (x) => { x.liquid!.mass_flow_kg_s = v; })} /></Row>
          <Row label="Coolant cp"><NumberField value={c.liquid.coolant_cp_J_kgK} unit={U.plain("J/kgK", 10, 0)} min={1} onChange={(v) => v && u("Coolant cp", (x) => { x.liquid!.coolant_cp_J_kgK = v; })} /></Row>
          <Row label="Plate–coolant UA" tip="Overall conductance between plate and coolant at the design flow (user input)."><NumberField value={c.liquid.ua_W_K} unit={U.plain("W/K", 1, 2)} min={0.001} onChange={(v) => v && u("Plate UA", (x) => { x.liquid!.ua_W_K = v; })} /></Row>
          <Row label="Coolant volume"><NumberField value={c.liquid.coolant_volume_m3} unit={U.plain("L", 0.01, 3)} onChange={(v) => v !== null && u("Coolant volume", (x) => { x.liquid!.coolant_volume_m3 = v; })} /></Row>
          <p className="text-[10.5px] text-fg-dim">Outlet temperature and coolant heat are computed by ε-NTU each step. Pump power is not modelled.</p>
        </Section>
      )}
      <Section title="Thermal interface (TIM)">
        <Row label="Thickness"><NumberField value={c.tim.thickness_m} unit={U.mm} min={0} onChange={(v) => v !== null && u("TIM thickness", (x) => { x.tim.thickness_m = v; })} /></Row>
        <Row label="Conductivity"><NumberField value={c.tim.conductivity_W_mK} unit={U.plain("W/mK", 0.1, 2)} min={0.001} onChange={(v) => v && u("TIM k", (x) => { x.tim.conductivity_W_mK = v; })} /></Row>
        <Row label="Contact resistance"><NumberField value={c.tim.contact_resistance_m2K_W} unit={U.plain("m²K/W", 0.0001, 5)} min={0} onChange={(v) => v !== null && u("TIM contact R", (x) => { x.tim.contact_resistance_m2K_W = v; })} /></Row>
      </Section>
    </>
  );
  return (
    <>
      <Transform c={c} />
      <Section title="Size">
        {(["X", "Y", "Z (thickness)"] as const).map((a, k) => (
          <Row key={a} label={a}><NumberField value={c.size[k]} unit={U.mm} min={0.0005} onChange={(v) => v && u("Plate size", (x) => { x.size[k] = v; })} /></Row>
        ))}
      </Section>
    </>
  );
}

function FanInspector({ c, tab }: { c: FanComponent; tab: Tab }) {
  const u = (label: string, fn: (x: FanComponent) => void) => upd<FanComponent>(c.id, label, fn);
  if (tab === "source") return <Section title="Source"><StatusBadge status="engineering_assumption" /><p className="mt-1 text-[11.5px] text-fg-muted">A prescribed forced-convection boundary. The arrows are schematic; no air velocity field is solved (no CFD). Fan power is not modelled.</p></Section>;
  if (tab === "thermal") return (
    <Section title="Forced-air boundary">
      <Row label="Flow direction"><Select value={c.direction} onChange={(v) => u("Fan direction", (x) => { x.direction = v; })} options={["+x", "-x", "+y", "-y"].map((v) => ({ value: v as any, label: v }))} /></Row>
      <Row label="h (forced)" tip="Prescribed heat-transfer coefficient on exposed cell surfaces."><NumberField testId="fan-h" value={c.h_forced_W_m2K} unit={U.plain("W/m²K", 5, 1)} min={0.1} onChange={(v) => v && u("Fan h", (x) => { x.h_forced_W_m2K = v; })} /></Row>
      <Row label="Air flow" tip="Sets the air temperature rise along the flow (upwind energy balance)."><NumberField value={c.volumetric_flow_m3_s} unit={U.m3s_Lmin} min={0.000001} onChange={(v) => v && u("Air flow", (x) => { x.volumetric_flow_m3_s = v; })} /></Row>
      <KV k="Region" v={c.region_min ? "custom AABB" : "all cells"} />
    </Section>
  );
  return <Section title="Placement"><p className="text-[11.5px] text-fg-muted">The boundary acts on all cells (or its region); its position is cosmetic. Use the direction under Thermal.</p></Section>;
}

function SensorInspector({ c, design, tab }: { c: SensorComponent; design: Design; tab: Tab }) {
  const u = (label: string, fn: (x: SensorComponent) => void) => upd<SensorComponent>(c.id, label, fn);
  const hosts = design.components.filter((x) => x.type === "cell" || x.type === "cooling_plate");
  if (tab === "source") return <Section title="Source"><StatusBadge status="user_input" /><p className="mt-1 text-[11.5px] text-fg-muted">Measured value = node temperature through a first-order lag plus optional Gaussian noise (seeded).</p></Section>;
  if (tab === "thermal") return (
    <Section title="Probe">
      <Row label="Node"><Select value={c.node} onChange={(v) => u("Probe node", (x) => { x.node = v; })} options={[{ value: "surface", label: "surface" }, { value: "core", label: "core (two-node model)" }]} /></Row>
      <Row label="Time constant"><NumberField value={c.delay_s} unit={U.plain("s", 1, 1)} min={0} onChange={(v) => v !== null && u("Probe lag", (x) => { x.delay_s = v; })} /></Row>
      <Row label="Noise σ"><NumberField value={c.noise_sigma_K} unit={U.plain("K", 0.05, 2)} min={0} onChange={(v) => v !== null && u("Probe noise", (x) => { x.noise_sigma_K = v; })} /></Row>
      <Row label="Used by BMS"><Toggle checked={c.used_by_bms} onChange={(v) => u("Probe BMS use", (x) => { x.used_by_bms = v; })} /></Row>
    </Section>
  );
  return (
    <Section title="Attachment">
      <Row label="Attached to"><Select value={c.attached_to} onChange={(v) => u("Re-attach probe", (x) => { x.attached_to = v; })} options={hosts.map((h) => ({ value: h.id, label: h.name }))} className="max-w-[180px]" /></Row>
      <p className="text-[11px] text-fg-dim">Probes follow their host; move the host to move the probe.</p>
    </Section>
  );
}

function HolderInspector({ c, tab }: { c: HolderComponent; tab: Tab }) {
  const u = (label: string, fn: (x: HolderComponent) => void) => upd<HolderComponent>(c.id, label, fn);
  if (tab === "material") return <MaterialPick value={c.material_id} categories={["polymer", "foam", "metal"]} onChange={(v) => u("Holder material", (x) => { x.material_id = v; })} />;
  if (tab === "source") return <Section title="Source"><p className="text-[11.5px] text-fg-muted">Holders count toward mass and cost only (thermally insulating assumption).</p></Section>;
  return (
    <>
      <Transform c={c} />
      <Section title="Holder">
        {(["X", "Y", "Z"] as const).map((a, k) => <Row key={a} label={`Size ${a}`}><NumberField value={c.size[k]} unit={U.mm} min={0.0005} onChange={(v) => v && u("Holder size", (x) => { x.size[k] = v; })} /></Row>)}
        <Row label="Solid fraction"><NumberField value={c.solid_fraction} unit={U.pct} min={0.01} max={1} onChange={(v) => v && u("Holder solid fraction", (x) => { x.solid_fraction = v; })} /></Row>
      </Section>
    </>
  );
}

