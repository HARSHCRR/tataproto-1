// Project / design construction, normalisation and cloning.
import type {
  BMSConfig, CellDefinition, Component, Design, Project, ProtocolStep, Scenario, Termination,
} from "@/api/types";
import { CELLS, RAW_SCENARIOS, TEMPLATES, cellById, type TemplateSpec } from "./catalog";
import { nowIso, uid } from "./ids";
import {
  PLATE_T, TIM_T, assignCells, boxFootprint, cellExtents, generateAssembly, lShapeFootprint, layoutSlots,
  makeEnclosure, makeFan, makePlate, makeSensor, populatePolygon,
} from "./layout";
import type { Pt } from "./polygon";

export const SCHEMA_VERSION = "1.0.0";

/** Mirror of backend builders.default_bms: thresholds derived from the cell's limits, with provenance. */
export function defaultBms(cd: CellDefinition): BMSConfig {
  const l = cd.limits;
  const missing = [l.charge_T_min_K, l.charge_T_max_K, l.discharge_T_min_K, l.discharge_T_max_K].some((v) => v == null);
  const cmin = l.charge_T_min_K ?? 273.15, cmax = l.charge_T_max_K ?? 318.15;
  const dmin = l.discharge_T_min_K ?? 253.15, dmax = l.discharge_T_max_K ?? 333.15;
  return {
    enabled: true, temperature_source: "probes",
    charge: { T_min_K: cmin, T_warn_K: cmax - 10, T_derate_K: cmax - 5, T_cutoff_K: cmax },
    discharge: { T_min_K: dmin, T_warn_K: dmax - 10, T_derate_K: dmax - 5, T_cutoff_K: dmax },
    hysteresis_K: 3, derate_min_factor: 0.3, on_cutoff: "terminate", enforce_cell_current_limits: true,
    threshold_provenance: {
      status: missing ? "engineering_assumption" : "user_input",
      source: `Derived from cell limits of '${cd.name}' (${cd.data_status}): cutoff = cell max, derate = max − 5 K, warning = max − 10 K.` +
        (missing ? " Missing limits replaced by illustrative defaults." : ""),
      note: null,
    },
  };
}

export const emptyTermination = (t: Partial<Termination> = {}): Termination => ({
  max_duration_s: null, v_cell_min_V: null, v_cell_max_V: null, soc_min: null, soc_max: null, T_max_K: null, ...t,
});

export function normStep(s: any): ProtocolStep {
  const out = { ...s };
  if ("until" in out || !["rest", "repeat"].includes(out.kind)) out.until = emptyTermination(out.until ?? {});
  if (out.kind === "repeat") out.steps = out.steps.map(normStep);
  if (out.kind === "cc" || out.kind === "cccv" || out.kind === "pulse") out.unit = out.unit ?? "C";
  if (out.kind === "cccv") out.cutoff_unit = out.cutoff_unit ?? "C";
  if (out.kind === "cv") { out.max_unit = out.max_unit ?? "C"; out.cutoff_unit = out.cutoff_unit ?? "C"; }
  if (out.kind === "profile") out.interpolation = out.interpolation ?? "linear";
  return out as ProtocolStep;
}

export function normScenario(raw: any): Scenario {
  return {
    id: raw.id, name: raw.name, description: raw.description ?? "",
    ambient: { mode: raw.ambient?.mode ?? "constant", T_K: raw.ambient?.T_K ?? 298.15, series: raw.ambient?.series ?? [] },
    initial_temperature_K: raw.initial_temperature_K ?? 298.15, initial_soc: raw.initial_soc ?? 1,
    external_h_W_m2K: raw.external_h_W_m2K ?? 6,
    solar: { irradiance_W_m2: raw.solar?.irradiance_W_m2 ?? 0, absorptivity: raw.solar?.absorptivity ?? 0.5 },
    radiation: { enabled: raw.radiation?.enabled ?? false, emissivity: raw.radiation?.emissivity ?? 0.85 },
    events: (raw.events ?? []).map((e: any) => ({ target_id: null, ...e })),
    protocol: raw.protocol.map(normStep),
    solver: { method: "BDF", rtol: 1e-5, atol: 1e-6, max_step_s: 5, control_dt_s: 2, bms_event_driven: true, quiet_dt_s: 30,
      output_dt_s: 10, max_sim_time_s: 21600, max_wall_time_s: 300, seed: 1234, ...(raw.solver ?? {}) },
    pybamm: { model: "SPMe", thermal: "lumped", heat_transfer_coefficient_W_m2K: 10, ...(raw.pybamm ?? {}) },
  };
}

export const presetScenarios = (): Scenario[] => RAW_SCENARIOS.map((s) => normScenario(structuredClone(s)));

export function normCell(cd: any): CellDefinition {
  const c = structuredClone(cd);
  c.manufacturer ??= null; c.model_number ??= null; c.derived_from ??= null; c.description ??= null;
  c.sources ??= []; c.provenance ??= {}; c.missing_fields ??= [];
  c.limits.recommended_note ??= null;
  c.thermal.core_mass_fraction ??= 0.9;
  c.electrical.r1 ??= null; c.electrical.c1 ??= null; c.electrical.entropic_dUdT ??= null;
  c.cost = { unit_cost: null, currency: "USD", date: null, label: "assumption", ...(c.cost ?? {}) };
  c.pybamm = { parameter_set: null, compatible_models: [], note: null, ...(c.pybamm ?? {}) };
  if (c.geometry.shape !== "cylindrical") c.geometry[c.geometry.shape === "pouch" ? "tab" : "terminal"].offset ??= 0;
  for (const s of c.sources) { s.url ??= null; s.revision ??= null; s.accessed ??= null; }
  for (const k of Object.keys(c.provenance)) { c.provenance[k].source ??= null; c.provenance[k].note ??= null; }
  const fixT = (t: any) => { if (!t) return t; if ("soc" in t) t.interpolation ??= "bilinear"; else { t.interpolation ??= "linear"; t.x_name ??= "soc"; } return t; };
  ["ocv", "r0", "r1", "c1", "entropic_dUdT"].forEach((k) => fixT(c.electrical[k]));
  return c as CellDefinition;
}

export interface BuildOptions {
  name?: string;
  enclosure?: TemplateSpec["enclosure"];
  plate?: TemplateSpec["plate"];
  fan?: boolean;
  sensors?: TemplateSpec["sensors"];
  fill_enclosure?: boolean;
  polygon?: Pt[];
  /** Use this definition instead of looking the id up in the catalogue (custom / project cells). */
  cellDef?: CellDefinition;
}

/** Build a complete design from a template-like spec. */
export function buildDesign(t: Pick<TemplateSpec, "cell" | "layout"> & BuildOptions & { name: string }): { design: Design; problems: string[] } {
  const raw = t.cellDef ?? cellById(t.cell);
  if (!raw) throw new Error(`Unknown cell ${t.cell}`);
  const cd = normCell(raw);
  const zBase = t.plate ? PLATE_T + TIM_T : 0;
  const problems: string[] = [];
  let asm;
  let footprint: Pt[] | null = null;
  const enc = t.enclosure;
  const wall = enc ? enc.wall_mm / 1000 : 0;
  if (enc && (enc.shape === "l_shape" || enc.shape === "polygon") && (t.fill_enclosure || t.polygon)) {
    const need = t.layout.series * t.layout.parallel;
    if (t.polygon) {
      footprint = t.polygon;
    } else {
      const e = cellExtents(cd, t.layout.orientation);
      const pitch = Math.max(e.dx, e.dy) + t.layout.gap_mm / 1000;
      let W = Math.sqrt(need * pitch * pitch * 1.6 / (1 - (enc.notch_frac ?? 0.4) ** 2)) + 2 * (wall + enc.margin_mm / 1000);
      for (let it = 0; it < 60; it++) {
        const D = W * 0.8;
        footprint = lShapeFootprint(-W / 2, -D / 2, W / 2, D / 2, enc.notch_frac ?? 0.4);
        const { slots } = populatePolygon(footprint, wall + enc.margin_mm / 1000 - 0.001, cd, t.layout, zBase);
        if (slots.length >= need) break;
        W *= 1.06;
      }
    }
    const { slots, problems: pp } = populatePolygon(footprint!, wall + (enc.margin_mm / 1000) - 0.001, cd, t.layout, zBase);
    problems.push(...pp);
    asm = assignCells(slots, t.layout, cd);
  } else {
    asm = generateAssembly(t.layout, cd, zBase);
  }
  problems.push(...asm.problems);
  const comps: Component[] = [...asm.cells];
  const { min, max } = asm.bounds;
  if (t.plate) comps.push(makePlate(min, max, t.plate.mode));
  if (enc) {
    const pad = enc.margin_mm / 1000 + wall;
    const height = max[2] + enc.headroom_mm / 1000 + 2 * wall;
    if (!footprint) {
      footprint = enc.shape === "l_shape"
        ? lShapeFootprint(min[0] - pad, min[1] - pad, max[0] + pad, max[1] + pad, enc.notch_frac ?? 0.4)
        : boxFootprint(min, max, pad);
    }
    comps.push(makeEnclosure(footprint, enc.shape, -wall, height, wall, enc.material,
      enc.shape === "l_shape" ? { notch_frac: enc.notch_frac ?? 0.4 } : {}));
  }
  if (t.fan) comps.push(makeFan(min, max));
  if (t.sensors === "corners" && asm.cells.length) {
    const first = asm.cells[0], last = asm.cells[asm.cells.length - 1];
    const mid = asm.cells[Math.floor(asm.cells.length / 2)];
    comps.push(makeSensor(first.id, "Probe A"));
    if (mid.id !== first.id) comps.push(makeSensor(mid.id, "Probe B"));
    if (last.id !== first.id && last.id !== mid.id) comps.push(makeSensor(last.id, "Probe C"));
  }
  const design: Design = {
    id: uid("design"), name: t.name, revision: 1, parent_design_id: null, notes: "",
    cell_definitions: [cd], components: comps, groups: [],
    electrical: { architecture: "series_of_parallel", groups: asm.groups,
      interconnect: { busbar_material_id: "copper", busbar_width_m: 0.008, busbar_thickness_m: 0.0003,
        cell_tab_resistance_ohm: 0.0005, lead_resistance_ohm: 0.001 } },
    thermal: { cell_node_model: "one_node", interstitial_material_id: "air", max_conduction_gap_m: 0.005,
      min_effective_gap_m: 0.0001, contact_resistance_m2K_W: 0.0005, internal_h_W_m2K: 4, shading_length_m: 0.002 },
    explicit_interfaces: [],
    variation: { enabled: false, capacity_sigma_frac: 0.01, r0_sigma_frac: 0.03, seed: 7 },
    bms: defaultBms(cd), bms_mass_kg: 0.05, bms_cost: 0, sensor_mass_kg: 0.002,
  };
  return { design, problems };
}

export function designFromTemplate(id: string): Design {
  const t = TEMPLATES.find((x) => x.id === id) ?? TEMPLATES[0];
  return buildDesign({ ...t, name: t.name }).design;
}

export function newProject(templateId = "sample-m50-4s3p", name?: string): Project {
  const design = designFromTemplate(templateId);
  const scenarios = presetScenarios();
  const t = nowIso();
  return {
    schema_version: SCHEMA_VERSION, id: uid("proj"), name: name ?? design.name.split(" — ")[0] ?? "Untitled project",
    created: t, modified: t, designs: [design], active_design_id: design.id, scenarios,
    active_scenario_id: scenarios[0].id, baseline_design_id: null,
    assumptions: ["SI units internally; +Z vertical; positive current = discharge.",
      "Results are estimates under the displayed model and assumptions; not safety certification."],
  };
}

export function cloneDesign(d: Design, name?: string): Design {
  const c = structuredClone(d);
  c.id = uid("design");
  c.name = name ?? `${d.name} (variant)`;
  c.parent_design_id = d.id;
  return c;
}

/** Create an explicitly custom/unvalidated derivative of a cell definition (used before geometry edits). */
export function deriveCustomCell(cd: CellDefinition, changed: string): CellDefinition {
  const c = structuredClone(cd);
  c.id = `${cd.id}-custom-${uid("").slice(-5)}`;
  c.name = `${cd.name.replace(/ \(custom.*\)$/, "")} (custom)`;
  c.derived_from = cd.id;
  c.locked = false;
  c.data_status = "custom_unvalidated";
  c.pybamm = { parameter_set: null, compatible_models: [], note: `Derived from ${cd.id}; the PyBaMM parameter set does not apply to a modified cell.` };
  c.provenance = { ...c.provenance, [changed]: { status: "custom_unvalidated", source: "User geometry edit", note: "Capacity, resistance and mass were NOT rescaled." } };
  c.missing_fields = Array.from(new Set([...(c.missing_fields ?? []),
    "capacity, resistance and mass not re-derived after geometry change — supply values with provenance"]));
  return c;
}

export const allCells = () => CELLS.map(normCell);
