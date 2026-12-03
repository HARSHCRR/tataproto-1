// Enclosure, cooling plates, fans (schematic), sensors, holders and topology-derived busbars.
import { Line } from "@react-three/drei";
import { Label } from "./labels";
import { useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo } from "react";
import * as THREE from "three";
import type {
  CellInstance, CoolingPlateComponent, Design, EnclosureComponent, FanComponent, HolderComponent, SensorComponent,
} from "@/api/types";
import { cellExtents } from "@/domain/layout";
import { usePlayback, useResults } from "@/store/results";
import { useUI } from "@/store/ui";
import { registerClip } from "./clip";
import { groupColor, MATERIAL_COLORS } from "./colors";
import { dragPos, hoverStore, pickState, useDrag, type DragState } from "./interaction";

type Off = Map<string, [number, number, number]>;

function clickSelect(id: string) {
  return (e: ThreeEvent<MouseEvent>) => {
    if (pickState.suppressClick) return;
    e.stopPropagation();
    const ui = useUI.getState();
    if (ui.tool === "measure") { ui.set({ measure: [...ui.measure.slice(-1), [e.point.x, e.point.y, e.point.z]] }); return; }
    const m = e.nativeEvent;
    ui.select([id], m.shiftKey ? "add" : m.ctrlKey || m.metaKey ? "toggle" : "replace");
  };
}
const hover = (id: string) => ({
  onPointerMove: (e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); hoverStore.setState({ id, x: e.nativeEvent.clientX, y: e.nativeEvent.clientY, point: [e.point.x, e.point.y, e.point.z] }); },
  onPointerOut: () => hoverStore.setState({ id: null }),
});
const useVisible = (id: string) => {
  const hidden = useUI((s) => s.hidden);
  const iso = useUI((s) => s.isolated);
  return !hidden.includes(id) && (!iso || iso.includes(id));
};
const useSelected = (id: string) => useUI((s) => s.selection.includes(id));
/** Re-render only when a drag involving this component changes. */
const useDragFor = (id: string): DragState | null => {
  const s = useDrag((d) => d);
  return s.active && s.ids.has(id) ? s : null;
};
const dragQuat = (d: DragState | null, rot: readonly number[]) => {
  if (!d) return rot as [number, number, number];
  const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(rot[0], rot[1], rot[2], "XYZ")).premultiply(new THREE.Quaternion(...d.quat));
  const e = new THREE.Euler().setFromQuaternion(q, "XYZ");
  return [e.x, e.y, e.z] as [number, number, number];
};

/** Inset a simple CCW polygon by d using mitred edge offsets (valid for convex and L-shaped footprints). */
export function insetPolygon(poly: number[][], d: number): number[][] {
  const n = poly.length;
  const lines = poly.map((a, i) => {
    const b = poly[(i + 1) % n];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const nx = -(b[1] - a[1]) / L, ny = (b[0] - a[0]) / L;
    return { p: [a[0] + nx * d, a[1] + ny * d], dir: [(b[0] - a[0]) / L, (b[1] - a[1]) / L] };
  });
  return poly.map((_, i) => {
    const l1 = lines[(i - 1 + n) % n], l2 = lines[i];
    const den = l1.dir[0] * l2.dir[1] - l1.dir[1] * l2.dir[0];
    if (Math.abs(den) < 1e-9) return l2.p;
    const t = ((l2.p[0] - l1.p[0]) * l2.dir[1] - (l2.p[1] - l1.p[1]) * l2.dir[0]) / den;
    return [l1.p[0] + l1.dir[0] * t, l1.p[1] + l1.dir[1] * t];
  });
}
const shapeOf = (poly: number[][]) => new THREE.Shape(poly.map(([x, y]) => new THREE.Vector2(x, y)));

/** Transparent enclosures let clicks/hover pass through to what is inside (cells, plates, probes). */
const passThrough = (e: ThreeEvent<PointerEvent | MouseEvent>, opacity: number) =>
  opacity < 0.9 && e.intersections.some((i) => !i.object.userData?.enclosure && i.object.visible);

export function Enclosure({ c, offsets }: { c: EnclosureComponent; offsets: Off }) {
  const opacity = useUI((s) => s.enclosureOpacity);
  const wire = useUI((s) => s.wireframe);
  const selected = useSelected(c.id);
  const visible = useVisible(c.id);
  const invalidate = useThree((s) => s.invalidate);
  const t = c.wall_thickness;
  const geo = useMemo(() => {
    const inner = insetPolygon(c.footprint, t);
    const ring = shapeOf(c.footprint);
    ring.holes.push(new THREE.Path(inner.map(([x, y]) => new THREE.Vector2(x, y))));
    const wallH = c.height - t * (c.has_lid ? 2 : 1);
    const walls = new THREE.ExtrudeGeometry(ring, { depth: wallH, bevelEnabled: false }).translate(0, 0, c.base_z + t);
    const floor = new THREE.ExtrudeGeometry(shapeOf(c.footprint), { depth: t, bevelEnabled: false }).translate(0, 0, c.base_z);
    const lid = c.has_lid ? new THREE.ExtrudeGeometry(shapeOf(c.footprint), { depth: t, bevelEnabled: false }).translate(0, 0, c.base_z + c.height - t) : null;
    return { walls, floor, lid, edges: [walls, floor, lid].filter(Boolean).map((g) => new THREE.EdgesGeometry(g!, 25)) };
  }, [c]);
  const mat = useMemo(() => registerClip(new THREE.MeshStandardMaterial({ color: MATERIAL_COLORS[c.material_id] ?? "#8b929a", transparent: true, depthWrite: false, roughness: 0.6, metalness: 0.4, side: THREE.DoubleSide })), [c.material_id]);
  const lineMat = useMemo(() => registerClip(new THREE.LineBasicMaterial({ color: "#7f8a99", transparent: true, opacity: 0.55 })), []);
  useEffect(() => { mat.opacity = opacity; mat.wireframe = wire; lineMat.color.set(selected ? "#4aa3ff" : "#7f8a99"); invalidate(); }, [opacity, wire, selected]);
  const lidOff = offsets.get(`${c.id}:lid`) ?? [0, 0, 0];
  const drag = useDragFor(c.id);
  if (!visible) return null;
  return (
    <group position={drag ? drag.offset : [0, 0, 0]}
      onClick={(e) => { if (passThrough(e, opacity)) return; clickSelect(c.id)(e); }}
      onPointerMove={(e) => { if (passThrough(e, opacity)) return; hover(c.id).onPointerMove(e); }}
      onPointerOut={hover(c.id).onPointerOut}>
      <mesh geometry={geo.walls} material={mat} renderOrder={2} userData={{ enclosure: true }} />
      <mesh geometry={geo.floor} material={mat} renderOrder={2} userData={{ enclosure: true }} />
      {geo.lid && <mesh geometry={geo.lid} material={mat} position={lidOff} renderOrder={2} userData={{ enclosure: true }} />}
      {geo.edges.map((e, i) => <lineSegments key={i} geometry={e} material={lineMat} position={i === 2 ? lidOff : [0, 0, 0]} raycast={() => null} />)}
    </group>
  );
}

export function Plate({ c, offsets }: { c: CoolingPlateComponent; offsets: Off }) {
  const selected = useSelected(c.id);
  const visible = useVisible(c.id);
  const display = useUI((s) => s.display);
  const off = offsets.get(c.id) ?? [0, 0, 0];
  const drag = useDragFor(c.id);
  const dp = drag ? dragPos(drag, c.id, c.position) : c.position;
  const pos: [number, number, number] = [dp[0] + off[0], dp[1] + off[1], dp[2] + off[2]];
  const rot = dragQuat(drag, c.rotation);
  const mat = useMemo(() => registerClip(new THREE.MeshStandardMaterial({ color: MATERIAL_COLORS[c.material_id] ?? "#a9b2bd", roughness: 0.4, metalness: 0.6 })), [c.material_id]);
  const tim = useMemo(() => registerClip(new THREE.MeshStandardMaterial({ color: "#5b7a8c", transparent: true, opacity: 0.6 })), []);
  const invalidate = useThree((s) => s.invalidate);
  useEffect(() => { mat.emissive.set(selected ? "#1d4ed8" : "#000000"); mat.emissiveIntensity = selected ? 0.35 : 0; invalidate(); }, [selected]);
  if (!visible) return null;
  const [sx, sy, sz] = c.size;
  const loop = c.mode === "liquid";
  return (
    <group position={pos} rotation={rot}>
      <mesh material={mat} onClick={clickSelect(c.id)} {...hover(c.id)}><boxGeometry args={[sx, sy, sz]} /></mesh>
      {c.tim.thickness_m > 0 && <mesh material={tim} position={[0, 0, sz / 2 + c.tim.thickness_m / 2]} raycast={() => null}><boxGeometry args={[sx * 0.98, sy * 0.98, c.tim.thickness_m]} /></mesh>}
      {loop && (
        <>
          <Line points={[[-sx / 2 - 0.015, -sy * 0.3, 0], [-sx / 2, -sy * 0.3, 0]]} color="#38bdf8" lineWidth={3} />
          <Line points={[[sx / 2, sy * 0.3, 0], [sx / 2 + 0.015, sy * 0.3, 0]]} color="#2dd4bf" lineWidth={3} />
          {display === "geometry" && <Label position={[pos[0] - sx / 2 - 0.016, pos[1] - sy * 0.3, pos[2] + 0.004]} text="coolant in (schematic)" />}
        </>
      )}
      {c.mode === "fixed_temperature" && <Label position={[pos[0], pos[1], pos[2] + sz]} text="fixed-T boundary (ideal)" className="rounded border border-line bg-bg-1/80 px-1 text-[10px] text-fg-muted" />}
    </group>
  );
}

export function Fan({ c, design }: { c: FanComponent; design: Design }) {
  const visible = useVisible(c.id);
  const selected = useSelected(c.id);
  const failedAt = useFanFailure(c.id);
  const time = usePlayback((s) => s.time);
  const mode = useUI((s) => s.mode);
  if (!visible) return null;
  const cells = design.components.filter((x) => x.type === "cell") as CellInstance[];
  const ys = cells.map((x) => x.position[1]), zs = cells.map((x) => x.position[2]), xs = cells.map((x) => x.position[0]);
  const ax = c.direction.includes("x") ? 0 : 1;
  const sign = c.direction.startsWith("+") ? 1 : -1;
  const span = ax === 0 ? [Math.min(...ys), Math.max(...ys)] : [Math.min(...xs), Math.max(...xs)];
  const len = ax === 0 ? Math.max(...xs) - Math.min(...xs) + 0.04 : Math.max(...ys) - Math.min(...ys) + 0.04;
  const z = cells.length ? (Math.min(...zs) + Math.max(...zs)) / 2 : c.position[2];
  const start = ax === 0 ? (sign > 0 ? Math.min(...xs) - 0.03 : Math.max(...xs) + 0.03) : (sign > 0 ? Math.min(...ys) - 0.03 : Math.max(...ys) + 0.03);
  const n = 4;
  const off = failedAt !== null && (mode === "results") && time >= failedAt;
  const color = off ? "#6b7482" : selected ? "#4aa3ff" : "#38bdf8";
  const arrows = Array.from({ length: n }, (_, i) => {
    const s = span[0] + ((i + 0.5) / n) * (span[1] - span[0] || 0.02);
    const a = ax === 0 ? [start, s, z] : [s, start, z];
    const b = ax === 0 ? [start + sign * len * 0.35, s, z] : [s, start + sign * len * 0.35, z];
    return [a, b] as [number[], number[]];
  });
  return (
    <group onClick={clickSelect(c.id)} {...hover(c.id)}>
      {arrows.map(([a, b], i) => (
        <group key={i}>
          <Line points={[a as any, b as any]} color={color} lineWidth={2} dashed={off} dashSize={0.004} gapSize={0.003} />
          <mesh position={b as any} rotation={ax === 0 ? [0, 0, sign > 0 ? -Math.PI / 2 : Math.PI / 2] : [0, 0, sign > 0 ? 0 : Math.PI]}>
            <coneGeometry args={[0.003, 0.008, 10]} />
            <meshBasicMaterial color={color} />
          </mesh>
        </group>
      ))}
      <Label position={arrows[0][0]} anchor="above" text={off ? "fan failed (scheduled)" : `forced air · h=${c.h_forced_W_m2K} W/m²K · schematic`} />
    </group>
  );
}

function useFanFailure(id: string): number | null {
  const snapshot = useResults((s) => s.snapshot);
  if (!snapshot) return null;
  const ev = snapshot.scenario.events.find((e) => e.kind === "fan_failure" && (!e.target_id || e.target_id === id));
  return ev ? ev.t_s : null;
}

export function Sensor({ c, design, offsets }: { c: SensorComponent; design: Design; offsets: Off }) {
  const visible = useVisible(c.id);
  const selected = useSelected(c.id);
  const target = design.components.find((x) => x.id === c.attached_to);
  const drag = useDragFor(c.attached_to);
  if (!visible || !target) return null;
  let p: [number, number, number] = [...target.position] as any;
  if (target.type === "cell") {
    const cd = design.cell_definitions.find((d) => d.id === target.cell_def_id);
    if (cd) p = [p[0], p[1], p[2] + cellExtents(cd).dz / 2 + 0.003];
  } else if (target.type === "cooling_plate") p = [p[0] + target.size[0] * 0.4, p[1] + target.size[1] * 0.4, p[2] + target.size[2] / 2 + 0.002];
  const off = offsets.get(c.id) ?? [0, 0, 0];
  if (drag) p = dragPos(drag, c.attached_to, p);
  return (
    <group position={[p[0] + off[0], p[1] + off[1], p[2] + off[2]]} onClick={clickSelect(c.id)} {...hover(c.id)}>
      <mesh><sphereGeometry args={[0.0022, 14, 10]} /><meshStandardMaterial color={selected ? "#ffffff" : "#4aa3ff"} emissive="#1e40af" emissiveIntensity={0.4} /></mesh>
      {c.used_by_bms && <mesh rotation={[0, 0, 0]}><torusGeometry args={[0.0034, 0.0005, 6, 20]} /><meshBasicMaterial color="#2dd4bf" /></mesh>}
    </group>
  );
}

export function Holder({ c, offsets }: { c: HolderComponent; offsets: Off }) {
  const visible = useVisible(c.id);
  const selected = useSelected(c.id);
  const off = offsets.get(c.id) ?? [0, 0, 0];
  const drag = useDragFor(c.id);
  if (!visible) return null;
  const dp = drag ? dragPos(drag, c.id, c.position) : c.position;
  return (
    <mesh position={[dp[0] + off[0], dp[1] + off[1], dp[2] + off[2]]} rotation={dragQuat(drag, c.rotation)} onClick={clickSelect(c.id)} {...hover(c.id)}>
      <boxGeometry args={c.size as any} />
      <meshStandardMaterial color={selected ? "#4aa3ff" : "#56606e"} transparent opacity={0.35} depthWrite={false} />
    </mesh>
  );
}

/** Busbars drawn from the electrical topology only (never from mesh contact). */
export function Busbars({ design, offsets }: { design: Design; offsets: Off }) {
  const show = useUI((s) => s.showBusbars);
  const mode = useUI((s) => s.mode);
  const display = useUI((s) => s.display);
  const lines = useMemo(() => {
    const byId = new Map(design.components.filter((c) => c.type === "cell").map((c) => [c.id, c as CellInstance]));
    const out: { pts: [number, number, number][]; color: string; width: number }[] = [];
    const top = (c: CellInstance, faceUp: boolean) => {
      const cd = design.cell_definitions.find((d) => d.id === c.cell_def_id)!;
      const e = cellExtents(cd, Math.abs(c.rotation[1]) > 0.1 ? "horizontal" : "vertical");
      const o = offsets.get(c.id) ?? [0, 0, 0];
      return [c.position[0] + o[0], c.position[1] + o[1], c.position[2] + o[2] + (faceUp ? 1 : -1) * (e.dz / 2 + 0.0012)] as [number, number, number];
    };
    const groups = design.electrical.groups;
    groups.forEach((g, k) => {
      const cells = g.cell_ids.map((id) => byId.get(id)).filter(Boolean) as CellInstance[];
      if (!cells.length) return;
      const color = mode === "connections" || display === "topology" ? groupColor(k) : "#b9c2cc";
      for (const face of [true, false]) {
        // nearest-neighbour chain for the parallel strip
        const rest = [...cells];
        const chain = [rest.shift()!];
        while (rest.length) {
          const lastP = chain[chain.length - 1].position;
          let bi = 0, bd = Infinity;
          rest.forEach((c, i) => { const dd = Math.hypot(c.position[0] - lastP[0], c.position[1] - lastP[1]); if (dd < bd) { bd = dd; bi = i; } });
          chain.push(rest.splice(bi, 1)[0]);
        }
        if (chain.length > 1) out.push({ pts: chain.map((c) => top(c, face)), color, width: 2.5 });
      }
      const next = groups[k + 1];
      if (next) {
        const nc = next.cell_ids.map((id) => byId.get(id)).filter(Boolean) as CellInstance[];
        if (nc.length) {
          const face = k % 2 === 0;
          const a = cells.map((c) => top(c, face)), b = nc.map((c) => top(c, face));
          let best: [[number, number, number], [number, number, number]] = [a[0], b[0]], bd = Infinity;
          for (const p of a) for (const q of b) { const dd = Math.hypot(p[0] - q[0], p[1] - q[1]); if (dd < bd) { bd = dd; best = [p, q]; } }
          out.push({ pts: best, color: mode === "connections" ? "#e6e9ee" : "#d6a77a", width: 4 });
        }
      }
    });
    return out;
  }, [design, offsets, mode, display]);
  if (!show) return null;
  return <group>{lines.map((l, i) => <Line key={i} points={l.pts} color={l.color} lineWidth={l.width} raycast={() => null} />)}</group>;
}
