// Named, undoable editing commands. Every geometry/topology change goes through editDesign so it is recorded
// as an immer patch, bumps the design revision and triggers preflight.
import * as THREE from "three";
import type {
  CellDefinition, CellInstance, Component, CoolingPlateComponent, Design, EnclosureComponent, ParallelGroup,
} from "@/api/types";
import { plainClone, uid } from "@/domain/ids";
import { cellExtents, makeEnclosure, makeFan, makeHolder, makePlate, makeSensor, boxFootprint, PLATE_T, TIM_T } from "@/domain/layout";
import { activeDesign, editDesign, useProject } from "./project";
import { useUI } from "./ui";

type V3 = [number, number, number];

/** Expand a selection: physical-group ids select their members. Unknown ids are dropped. */
export function expandSelection(d: Design, ids: string[]): string[] {
  const out = new Set<string>();
  const comp = new Set(d.components.map((c) => c.id));
  for (const id of ids) {
    if (comp.has(id)) out.add(id);
    const g = d.groups.find((x) => x.id === id);
    if (g) d.components.filter((c) => c.parent_id === g.id).forEach((c) => out.add(c.id));
  }
  return [...out];
}

/** Axis-aligned bounds of components (cells use their real extents). */
export function componentBounds(d: Design, ids?: string[]): { min: V3; max: V3 } | null {
  const want = ids ? new Set(ids) : null;
  const min: V3 = [Infinity, Infinity, Infinity], max: V3 = [-Infinity, -Infinity, -Infinity];
  const grow = (c: number[], h: number[]) => { for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], c[k] - h[k]); max[k] = Math.max(max[k], c[k] + h[k]); } };
  for (const c of d.components) {
    if (want && !want.has(c.id)) continue;
    if (c.type === "cell") {
      const cd = d.cell_definitions.find((x) => x.id === c.cell_def_id);
      if (!cd) continue;
      const horiz = Math.abs(c.rotation[1]) > 0.1 || Math.abs(c.rotation[0]) > 0.1;
      const e = cellExtents(cd, horiz && cd.geometry.shape === "cylindrical" ? "horizontal" : "vertical");
      const rz = Math.abs(Math.sin(c.rotation[2]));
      const dx = e.dx * (1 - rz) + e.dy * rz, dy = e.dy * (1 - rz) + e.dx * rz;
      grow(c.position, [dx / 2, dy / 2, e.dz / 2]);
    } else if (c.type === "enclosure") {
      for (const [x, y] of c.footprint) { grow([x, y, c.base_z], [0, 0, 0]); grow([x, y, c.base_z + c.height], [0, 0, 0]); }
    } else if (c.type === "cooling_plate" || c.type === "holder") {
      grow(c.position, c.size.map((s) => s / 2));
    } else if (c.type === "sensor") {
      const t = d.components.find((x) => x.id === c.attached_to);
      if (t) grow(t.position, [0.002, 0.002, 0.002]);
    } else grow(c.position, [0.005, 0.005, 0.005]);
  }
  return Number.isFinite(min[0]) ? { min, max } : null;
}
export const centre = (b: { min: V3; max: V3 }): V3 => [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];

const movable = (c: Component) => c.type !== "sensor";

export function moveComponents(ids: string[], offset: V3, label?: string) {
  if (!ids.length || offset.every((v) => Math.abs(v) < 1e-12)) return;
  editDesign(label ?? `Move ${ids.length} item${ids.length > 1 ? "s" : ""}`, (d) => {
    const set = new Set(ids);
    for (const c of d.components) {
      if (!set.has(c.id) || !movable(c)) continue;
      if (c.type === "enclosure") {
        c.footprint = c.footprint.map(([x, y]) => [x + offset[0], y + offset[1]]);
        c.base_z += offset[2];
      } else {
        c.position = [c.position[0] + offset[0], c.position[1] + offset[1], c.position[2] + offset[2]];
      }
    }
  });
}

/** Rotate about a pivot by quaternion q (x,y,z,w). Enclosures only support rotation about Z (footprint rotated). */
export function rotateComponents(ids: string[], q: [number, number, number, number], pivot: V3, label?: string) {
  const Q = new THREE.Quaternion(...q);
  if (Math.abs(Q.w) > 1 - 1e-12) return;
  const pureZ = Math.abs(Q.x) < 1e-9 && Math.abs(Q.y) < 1e-9;
  let skipped = 0;
  editDesign(label ?? `Rotate ${ids.length} item${ids.length > 1 ? "s" : ""}`, (d) => {
    const set = new Set(ids);
    const P = new THREE.Vector3(...pivot);
    for (const c of d.components) {
      if (!set.has(c.id) || !movable(c)) continue;
      if (c.type === "enclosure") {
        if (!pureZ) { skipped++; continue; }
        c.footprint = c.footprint.map(([x, y]) => { const v = new THREE.Vector3(x, y, 0).sub(P).applyQuaternion(Q).add(P); return [v.x, v.y]; });
        continue;
      }
      if (c.type === "fan") { skipped++; continue; }
      const v = new THREE.Vector3(...(c.position as V3)).sub(P).applyQuaternion(Q).add(P);
      c.position = [v.x, v.y, v.z];
      const r = new THREE.Quaternion().setFromEuler(new THREE.Euler(c.rotation[0], c.rotation[1], c.rotation[2], "XYZ")).premultiply(Q);
      const e = new THREE.Euler().setFromQuaternion(r, "XYZ");
      const clean = (a: number) => (Math.abs(a) < 1e-9 ? 0 : +a.toFixed(9));
      c.rotation = [clean(e.x), clean(e.y), clean(e.z)];
    }
  });
  if (skipped) useUI.getState().notify(`${skipped} item(s) not rotated (enclosures rotate about Z only; fan boundaries use a flow direction).`, "warn");
}

export function setPosition(id: string, axis: 0 | 1 | 2, value: number) {
  const d = activeDesign(useProject.getState().project);
  const c = d.components.find((x) => x.id === id);
  if (!c) return;
  if (c.type === "enclosure") {
    const b = componentBounds(d, [id])!;
    const cur = axis === 2 ? c.base_z : centre(b)[axis];
    const off: V3 = [0, 0, 0];
    off[axis] = value - cur;
    moveComponents([id], off, `Set ${c.name} ${"XYZ"[axis]}`);
    return;
  }
  editDesign(`Set ${c.name} ${"XYZ"[axis]}`, (dd) => {
    const x = dd.components.find((y) => y.id === id)!;
    x.position[axis] = value;
  });
}

export function setRotation(id: string, axis: 0 | 1 | 2, value: number) {
  editDesign(`Rotate ${"XYZ"[axis]}`, (d) => {
    const c = d.components.find((y) => y.id === id);
    if (c && c.type !== "enclosure" && c.type !== "sensor") c.rotation[axis] = value;
  });
}

/** Duplicate components with new stable ids. Duplicated cells are left electrically unassigned (preflight flags them). */
export function duplicateComponents(ids: string[], offset?: V3): string[] {
  const d = activeDesign(useProject.getState().project);
  const sel = expandSelection(d, ids).filter((id) => d.components.find((c) => c.id === id)?.type !== "enclosure" || ids.length === 1);
  if (!sel.length) return [];
  const b = componentBounds(d, sel)!;
  const off: V3 = offset ?? [b.max[0] - b.min[0] + 0.004, 0, 0];
  const map = new Map<string, string>();
  const newIds: string[] = [];
  editDesign(`Duplicate ${sel.length} item${sel.length > 1 ? "s" : ""}`, (dd) => {
    const src = dd.components.filter((c) => sel.includes(c.id));
    for (const c of src) {
      const n = plainClone(c) as Component;
      n.id = uid(c.type === "cell" ? "c" : c.type);
      n.name = `${c.name} copy`;
      map.set(c.id, n.id);
      if (n.type === "enclosure") { n.footprint = n.footprint.map(([x, y]) => [x + off[0], y + off[1]]); n.base_z += off[2]; }
      else if (n.type !== "sensor") n.position = [n.position[0] + off[0], n.position[1] + off[1], n.position[2] + off[2]];
      dd.components.push(n);
      newIds.push(n.id);
    }
    // duplicated sensors follow their duplicated host (a sensor duplicated alone stays on its original host)
    for (const c of dd.components) if (c.type === "sensor" && newIds.includes(c.id) && map.has(c.attached_to)) c.attached_to = map.get(c.attached_to)!;
  });
  useUI.getState().select(newIds);
  const nCells = newIds.filter((id) => activeDesign(useProject.getState().project).components.find((c) => c.id === id)?.type === "cell").length;
  if (nCells) useUI.getState().notify(`${nCells} duplicated cell(s) are not in any parallel group yet — assign them in Connections.`, "warn");
  return newIds;
}

export function deleteComponents(ids: string[]) {
  const d = activeDesign(useProject.getState().project);
  const sel = new Set(expandSelection(d, ids));
  if (!sel.size) return;
  // sensors attached to deleted hosts go too
  for (const c of d.components) if (c.type === "sensor" && sel.has(c.attached_to)) sel.add(c.id);
  let removedGroups = 0;
  editDesign(`Delete ${sel.size} item${sel.size > 1 ? "s" : ""}`, (dd) => {
    dd.components = dd.components.filter((c) => !sel.has(c.id));
    for (const g of dd.electrical.groups) g.cell_ids = g.cell_ids.filter((id) => !sel.has(id));
    const before = dd.electrical.groups.length;
    dd.electrical.groups = dd.electrical.groups.filter((g) => g.cell_ids.length > 0);
    removedGroups = before - dd.electrical.groups.length;
    dd.explicit_interfaces = dd.explicit_interfaces.filter((i) => !sel.has(i.a) && !sel.has(i.b));
    dd.groups = dd.groups.filter((g) => dd.components.some((c) => c.parent_id === g.id));
  });
  useUI.getState().set({ selection: [] });
  if (removedGroups) useUI.getState().notify(`${removedGroups} empty parallel group(s) removed; series order renumbered.`, "info");
}

export function renameComponent(id: string, name: string) {
  editDesign("Rename", (d) => { const c = d.components.find((x) => x.id === id); if (c) c.name = name; }, "meta");
}

export function groupComponents(ids: string[], name?: string) {
  if (ids.length < 2) return;
  const gid = uid("mod");
  editDesign("Group into module", (d) => {
    d.groups.push({ id: gid, name: name ?? `Module ${d.groups.length + 1}`, kind: "module" });
    for (const c of d.components) if (ids.includes(c.id)) c.parent_id = gid;
  }, "meta");
}
export function ungroup(gid: string) {
  editDesign("Ungroup", (d) => {
    d.groups = d.groups.filter((g) => g.id !== gid);
    for (const c of d.components) if (c.parent_id === gid) c.parent_id = null;
  }, "meta");
}

export function flipPolarity(ids: string[]) {
  editDesign("Flip polarity", (d) => {
    for (const c of d.components) if (c.type === "cell" && ids.includes(c.id)) c.polarity = c.polarity === "up" ? "down" : "up";
  });
}

// ------------------------------------------------------------------------------------------- electrical topology

export function assignToGroup(cellIds: string[], groupId: string) {
  editDesign("Assign to parallel group", (d) => {
    for (const g of d.electrical.groups) g.cell_ids = g.cell_ids.filter((id) => !cellIds.includes(id));
    const g = d.electrical.groups.find((x) => x.id === groupId);
    if (g) g.cell_ids.push(...cellIds);
    d.electrical.groups = d.electrical.groups.filter((x) => x.cell_ids.length);
  });
}
export function newGroupFrom(cellIds: string[], index?: number) {
  editDesign("New parallel group", (d) => {
    for (const g of d.electrical.groups) g.cell_ids = g.cell_ids.filter((id) => !cellIds.includes(id));
    d.electrical.groups = d.electrical.groups.filter((x) => x.cell_ids.length);
    const g: ParallelGroup = { id: uid("grp"), name: `P${d.electrical.groups.length + 1}`, cell_ids: [...cellIds] };
    d.electrical.groups.splice(index ?? d.electrical.groups.length, 0, g);
  });
}
export function unassignCells(cellIds: string[]) {
  editDesign("Unassign cells", (d) => {
    for (const g of d.electrical.groups) g.cell_ids = g.cell_ids.filter((id) => !cellIds.includes(id));
    d.electrical.groups = d.electrical.groups.filter((x) => x.cell_ids.length);
  });
}
export function moveGroup(groupId: string, dir: -1 | 1) {
  editDesign("Reorder series groups", (d) => {
    const i = d.electrical.groups.findIndex((g) => g.id === groupId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= d.electrical.groups.length) return;
    const gs = d.electrical.groups;
    [gs[i], gs[j]] = [gs[j], gs[i]];
  });
}
export function renameGroups() {
  editDesign("Renumber groups", (d) => d.electrical.groups.forEach((g, k) => (g.name = `P${k + 1}`)), "meta");
}
/**
 * Auto-assign all cells into `series` groups of `parallel` cells by spatial order: sorted along the primary axis,
 * serpentine along the secondary axis. Returns a problem message if counts don't match.
 */
export function autoAssign(series: number, parallel: number, primary: "x" | "y" = "y"): string | null {
  const d = activeDesign(useProject.getState().project);
  const cells = d.components.filter((c): c is CellInstance => c.type === "cell");
  if (series * parallel !== cells.length) return `${series}S${parallel}P needs ${series * parallel} cells; the design has ${cells.length}.`;
  const a = primary === "y" ? 1 : 0, b = 1 - a;
  const tol = 0.25 * Math.min(...cells.map((c) => { const cd = d.cell_definitions.find((x) => x.id === c.cell_def_id)!; const e = cellExtents(cd); return Math.min(e.dx, e.dy); }));
  const sorted = [...cells].sort((p, q) => (Math.abs(p.position[a] - q.position[a]) > tol ? p.position[a] - q.position[a] : p.position[b] - q.position[b]));
  // serpentine rows
  const rows: CellInstance[][] = [];
  for (const c of sorted) {
    const last = rows[rows.length - 1];
    if (last && Math.abs(last[0].position[a] - c.position[a]) <= tol) last.push(c); else rows.push([c]);
  }
  const ordered = rows.flatMap((r, i) => (i % 2 ? [...r].reverse() : r));
  editDesign(`Auto-assign ${series}S${parallel}P`, (dd) => {
    dd.electrical.groups = Array.from({ length: series }, (_, k) => ({ id: uid("grp"), name: `P${k + 1}`,
      cell_ids: ordered.slice(k * parallel, (k + 1) * parallel).map((c) => c.id) }));
  });
  return null;
}

// ------------------------------------------------------------------------------------------- adding components

function freeSpotRight(d: Design): V3 {
  const b = componentBounds(d);
  return b ? [b.max[0] + 0.03, (b.min[1] + b.max[1]) / 2, 0] : [0, 0, 0];
}
export function addCell(cd: CellDefinition) {
  const d = activeDesign(useProject.getState().project);
  const e = cellExtents(cd);
  const p = freeSpotRight(d);
  const id = uid("c");
  const plate = d.components.find((c) => c.type === "cooling_plate");
  editDesign(`Add ${cd.name}`, (dd) => {
    if (!dd.cell_definitions.some((x) => x.id === cd.id)) dd.cell_definitions.push(structuredClone(cd));
    dd.components.push({ id, name: `Cell ${dd.components.filter((c) => c.type === "cell").length + 1}`, type: "cell", cell_def_id: cd.id,
      position: [p[0] + e.dx / 2, p[1], (plate ? PLATE_T + TIM_T : 0) + e.dz / 2], rotation: [0, 0, 0], parent_id: null, polarity: "up" });
  });
  useUI.getState().select([id]);
  useUI.getState().notify("Cell placed outside the pack and left unassigned — move it into place and assign it in Connections.", "info");
}
export function addPlate(mode: CoolingPlateComponent["mode"]) {
  const d = activeDesign(useProject.getState().project);
  const cells = d.components.filter((c) => c.type === "cell").map((c) => c.id);
  const b = componentBounds(d, cells);
  if (!b) return useUI.getState().notify("Add cells before adding a cooling plate.", "warn");
  const p = makePlate(b.min, b.max, mode);
  p.position[2] = b.min[2] - TIM_T - PLATE_T / 2;
  editDesign(`Add ${mode} cooling plate`, (dd) => { dd.components.push(p); });
  useUI.getState().select([p.id]);
}
export function addEnclosure() {
  const d = activeDesign(useProject.getState().project);
  const b = componentBounds(d, d.components.filter((c) => c.type !== "fan" && c.type !== "enclosure").map((c) => c.id));
  if (!b) return useUI.getState().notify("Add cells before adding an enclosure.", "warn");
  const wall = 0.003, pad = 0.004 + wall;
  const e: EnclosureComponent = makeEnclosure(boxFootprint(b.min, b.max, pad), "box", b.min[2] - wall, b.max[2] - b.min[2] + 0.012 + 2 * wall, wall, "aluminium_6061");
  editDesign("Add enclosure", (dd) => { dd.components.push(e); });
  useUI.getState().select([e.id]);
}
export function addFan() {
  const d = activeDesign(useProject.getState().project);
  const b = componentBounds(d, d.components.filter((c) => c.type === "cell").map((c) => c.id));
  if (!b) return useUI.getState().notify("Add cells before adding a forced-air boundary.", "warn");
  const f = makeFan(b.min, b.max);
  editDesign("Add forced-air boundary", (dd) => { dd.components.push(f); });
  useUI.getState().select([f.id]);
}
export function addHolder() {
  const d = activeDesign(useProject.getState().project);
  const b = componentBounds(d, d.components.filter((c) => c.type === "cell").map((c) => c.id));
  if (!b) return useUI.getState().notify("Add cells before adding a holder.", "warn");
  const h = makeHolder(b.min, b.max);
  editDesign("Add holder", (dd) => { dd.components.push(h); });
}
export function addSensor(hostId: string) {
  const d = activeDesign(useProject.getState().project);
  const host = d.components.find((c) => c.id === hostId);
  if (!host || (host.type !== "cell" && host.type !== "cooling_plate")) return useUI.getState().notify("Select a cell or cooling plate to attach a probe.", "warn");
  const n = d.components.filter((c) => c.type === "sensor").length;
  const s = makeSensor(hostId, `Probe ${String.fromCharCode(65 + (n % 26))}${n >= 26 ? Math.floor(n / 26) : ""}`);
  editDesign("Add temperature probe", (dd) => { dd.components.push(s); });
  useUI.getState().select([s.id]);
}

/** Replace the cell definition of selected cells (or add a derived definition) — used by the locked-cell flow. */
export function replaceCellDefinition(oldId: string, cd: CellDefinition, cellIds: string[] | "all", label: string) {
  editDesign(label, (d) => {
    if (!d.cell_definitions.some((x) => x.id === cd.id)) d.cell_definitions.push(cd);
    else d.cell_definitions = d.cell_definitions.map((x) => (x.id === cd.id ? cd : x));
    for (const c of d.components) if (c.type === "cell" && c.cell_def_id === oldId && (cellIds === "all" || cellIds.includes(c.id))) c.cell_def_id = cd.id;
    d.cell_definitions = d.cell_definitions.filter((x) => d.components.some((c) => c.type === "cell" && c.cell_def_id === x.id) || x.id === cd.id);
  });
}
