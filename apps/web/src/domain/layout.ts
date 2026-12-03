// Parametric assembly generation. Produces canonical schema objects (SI units, +Z up, positions = bbox centres).
import type {
  CellDefinition, CellInstance, CoolingPlateComponent, EnclosureComponent, FanComponent, ParallelGroup, SensorComponent,
  HolderComponent,
} from "@/api/types";
import type { AssemblySpec } from "./catalog";
import { uid } from "./ids";
import { area, ccw, distToBoundary, pointInPolygon, polygonProblems, type Pt } from "./polygon";

export const PLATE_T = 0.005;
export const TIM_T = 0.0005;

/** Footprint (dx, dy) and height (dz) of a cell for a given orientation. */
export function cellExtents(cd: CellDefinition, orientation: "vertical" | "horizontal" = "vertical") {
  const g = cd.geometry as any;
  if (g.shape === "cylindrical") {
    return orientation === "vertical"
      ? { dx: g.diameter, dy: g.diameter, dz: g.height, r: g.diameter / 2 }
      : { dx: g.height, dy: g.diameter, dz: g.diameter, r: g.diameter / 2 };
  }
  if (g.shape === "prismatic") return { dx: g.width, dy: g.depth, dz: g.height, r: 0 };
  return { dx: g.width, dy: g.thickness, dz: g.height, r: 0 };
}

export function cellRotation(cd: CellDefinition, orientation: "vertical" | "horizontal"): [number, number, number] {
  return cd.geometry.shape === "cylindrical" && orientation === "horizontal" ? [0, Math.PI / 2, 0] : [0, 0, 0];
}

export interface Slot { x: number; y: number; z: number; row: number; col: number; layer: number }

export interface AssemblyResult {
  cells: CellInstance[];
  groups: ParallelGroup[];
  emptySlots: Slot[];
  bounds: { min: [number, number, number]; max: [number, number, number] };
  problems: string[];
}

/** Lattice slots for a layout (before electrical assignment). */
export function layoutSlots(spec: AssemblySpec, cd: CellDefinition, zBase: number): Slot[] {
  const e = cellExtents(cd, spec.orientation);
  const gap = spec.gap_mm / 1000;
  const n = spec.series * spec.parallel;
  const slots: Slot[] = [];
  const layers = Math.max(1, spec.layers | 0);
  if (spec.kind === "stack") {
    // face-to-face along Y; groups of P consecutive cells
    const pitch = e.dy + gap;
    for (let i = 0; i < n; i++) slots.push({ x: 0, y: i * pitch, z: zBase + e.dz / 2, row: i, col: 0, layer: 0 });
  } else {
    const rows = spec.rows ?? Math.ceil(spec.series / layers);
    const cols = spec.cols ?? spec.parallel;
    const px = e.dx + gap;
    const hex = spec.kind === "hex" && cd.geometry.shape === "cylindrical" && spec.orientation === "vertical";
    const py = hex ? (e.dy + gap) * Math.sqrt(3) / 2 : e.dy + gap;
    for (let L = 0; L < layers; L++)
      for (let r = 0; r < rows; r++)
        for (let c = 0; c < cols; c++) {
          const cc = r % 2 === 0 ? c : cols - 1 - c; // serpentine order for sequential assignment
          slots.push({ x: cc * px + (hex && r % 2 ? px / 2 : 0), y: r * py, z: zBase + e.dz / 2 + L * (e.dz + 0.006), row: r, col: cc, layer: L });
        }
  }
  // centre in XY
  const xs = slots.map((s) => s.x), ys = slots.map((s) => s.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  for (const s of slots) { s.x -= cx; s.y -= cy; }
  return slots;
}

/** Assign S×P cells to slots in order; extra slots are reported as explicit empty slots. */
export function assignCells(slots: Slot[], spec: AssemblySpec, cd: CellDefinition, idPrefix = "c"): AssemblyResult {
  const n = spec.series * spec.parallel;
  const problems: string[] = [];
  if (slots.length < n) problems.push(`Layout has ${slots.length} slots but ${spec.series}S${spec.parallel}P needs ${n} cells.`);
  const rot = cellRotation(cd, spec.orientation);
  const cells: CellInstance[] = [];
  const groups: ParallelGroup[] = [];
  for (let g = 0; g < spec.series; g++) groups.push({ id: uid("grp"), name: `P${g + 1}`, cell_ids: [] });
  slots.slice(0, n).forEach((s, i) => {
    const g = Math.floor(i / spec.parallel);
    const id = `${idPrefix}${String(g + 1).padStart(2, "0")}-${String((i % spec.parallel) + 1).padStart(2, "0")}-${uid("").slice(-4)}`;
    cells.push({ id, name: `Cell ${g + 1}.${(i % spec.parallel) + 1}`, type: "cell", cell_def_id: cd.id,
      position: [s.x, s.y, s.z], rotation: [...rot], parent_id: null,
      polarity: spec.alternate_polarity && g % 2 === 1 ? "down" : "up" });
    groups[g].cell_ids.push(id);
  });
  const e = cellExtents(cd, spec.orientation);
  const used = cells.length ? cells : [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const c of used) {
    const h = [e.dx / 2, e.dy / 2, e.dz / 2];
    for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], c.position[k] - h[k]); max[k] = Math.max(max[k], c.position[k] + h[k]); }
  }
  return { cells, groups, emptySlots: slots.slice(n), bounds: { min, max }, problems };
}

export function generateAssembly(spec: AssemblySpec, cd: CellDefinition, zBase: number): AssemblyResult {
  return assignCells(layoutSlots(spec, cd, zBase), spec, cd);
}

export function boxFootprint(min: [number, number, number], max: [number, number, number], pad: number): Pt[] {
  return [[min[0] - pad, min[1] - pad], [max[0] + pad, min[1] - pad], [max[0] + pad, max[1] + pad], [min[0] - pad, max[1] + pad]];
}

export function lShapeFootprint(x0: number, y0: number, x1: number, y1: number, notchFrac: number): Pt[] {
  const xm = x1 - (x1 - x0) * notchFrac, ym = y1 - (y1 - y0) * notchFrac;
  return [[x0, y0], [x1, y0], [x1, ym], [xm, ym], [xm, y1], [x0, y1]];
}

export function makeEnclosure(footprint: Pt[], shape: EnclosureComponent["shape"], baseZ: number, height: number,
  wall: number, material: string, params: Record<string, number> = {}): EnclosureComponent {
  return { id: uid("enc"), name: "Enclosure", type: "enclosure", shape, footprint: ccw(footprint), base_z: baseZ,
    height, wall_thickness: wall, material_id: material, has_lid: true, mounting: "on_surface",
    position: [0, 0, 0], rotation: [0, 0, 0], parent_id: null, shape_params: params };
}

/**
 * Populate lattice positions inside a polygon footprint (outer wall boundary). A slot is valid when its whole
 * footprint keeps `clearance` from the inner wall surface. Returns slots sorted row-major (serpentine).
 */
export function populatePolygon(poly: Pt[], wall: number, cd: CellDefinition, spec: AssemblySpec, zBase: number,
  clearance = 0.001): { slots: Slot[]; problems: string[] } {
  const problems = polygonProblems(poly);
  if (problems.length) return { slots: [], problems };
  const e = cellExtents(cd, spec.orientation);
  const gap = spec.gap_mm / 1000;
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const hex = spec.kind === "hex" && cd.geometry.shape === "cylindrical" && spec.orientation === "vertical";
  const px = e.dx + gap, py = hex ? (e.dy + gap) * Math.sqrt(3) / 2 : e.dy + gap;
  const need = wall + clearance;
  const slots: Slot[] = [];
  let r = 0;
  for (let y = Math.min(...ys) + need + e.dy / 2; y <= Math.max(...ys) - need - e.dy / 2 + 1e-9; y += py, r++) {
    const row: Slot[] = [];
    let c = 0;
    for (let x = Math.min(...xs) + need + e.dx / 2 + (hex && r % 2 ? px / 2 : 0); x <= Math.max(...xs) - need - e.dx / 2 + 1e-9; x += px, c++) {
      const ok = e.r && cd.geometry.shape === "cylindrical" && spec.orientation === "vertical"
        ? pointInPolygon(x, y, poly) && distToBoundary(x, y, poly) >= need + e.r
        : [[x - e.dx / 2, y - e.dy / 2], [x + e.dx / 2, y - e.dy / 2], [x + e.dx / 2, y + e.dy / 2], [x - e.dx / 2, y + e.dy / 2]]
            .every(([qx, qy]) => pointInPolygon(qx, qy, poly) && distToBoundary(qx, qy, poly) >= need) &&
          distToBoundary(x, y, poly) >= need + Math.min(e.dx, e.dy) / 2;
      if (ok) row.push({ x, y, z: zBase + e.dz / 2, row: r, col: c, layer: 0 });
    }
    if (r % 2) row.reverse();
    slots.push(...row);
  }
  return { slots, problems: [] };
}

export function makePlate(min: [number, number, number], max: [number, number, number], mode: CoolingPlateComponent["mode"],
  margin = 0.003): CoolingPlateComponent {
  const sx = max[0] - min[0] + 2 * margin, sy = max[1] - min[1] + 2 * margin;
  return {
    id: uid("plate"), name: "Cooling plate", type: "cooling_plate", size: [sx, sy, PLATE_T],
    position: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, PLATE_T / 2], rotation: [0, 0, 0], parent_id: null,
    material_id: "aluminium_6061",
    tim: { material_id: "gap_pad", thickness_m: TIM_T, conductivity_W_mK: 3.0, contact_resistance_m2K_W: 0 },
    mode,
    liquid: mode === "liquid" ? { inlet_temperature_K: 298.15, mass_flow_kg_s: 0.02, coolant_cp_J_kgK: 3300, ua_W_K: 30,
      coolant_volume_m3: 3e-5, coolant_density_kg_m3: 1070, coolant_material_id: "water_glycol_50" } : null,
    fixed_temperature_K: mode === "fixed_temperature" ? 298.15 : null,
  };
}

export function makeFan(min: [number, number, number], max: [number, number, number]): FanComponent {
  return { id: uid("fan"), name: "Forced-air boundary", type: "fan", direction: "+x", h_forced_W_m2K: 30,
    volumetric_flow_m3_s: 0.005, region_min: null, region_max: null, parent_id: null, rotation: [0, 0, 0],
    position: [min[0] - 0.02, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2] };
}

export function makeSensor(cellId: string, name: string, usedByBms = true): SensorComponent {
  return { id: uid("probe"), name, type: "sensor", attached_to: cellId, node: "surface", delay_s: 0, noise_sigma_K: 0,
    used_by_bms: usedByBms, position: [0, 0, 0], rotation: [0, 0, 0], parent_id: null };
}

export function makeHolder(min: [number, number, number], max: [number, number, number]): HolderComponent {
  const t = 0.004;
  return { id: uid("holder"), name: "Cell holder (mass only)", type: "holder", material_id: "polycarbonate", solid_fraction: 0.35,
    size: [max[0] - min[0] + 0.004, max[1] - min[1] + 0.004, t], parent_id: null, rotation: [0, 0, 0],
    position: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, min[2] + 0.012] };
}

export function footprintArea(poly: Pt[]) { return Math.abs(area(poly)); }
