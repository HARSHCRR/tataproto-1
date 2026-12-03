// Instanced cell rendering. One InstancedMesh per cell definition; stable id <-> instance maps.
import { useThree, type ThreeEvent } from "@react-three/fiber";
import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { CellDefinition, CellInstance, Design } from "@/api/types";
import { useResults, usePlayback, matrixRowAt, type ParsedResult } from "@/store/results";
import { useUI } from "@/store/ui";
import { useBackend } from "@/store/backend";
import { CHEM_COLORS, groupColor, MATERIAL_COLORS } from "./colors";
import { registerClip } from "./clip";
import { autoRange, QUANTITIES } from "./scale";
import { pickState, hoverStore, dragStore, applyDrag } from "./interaction";

const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpE = new THREE.Euler(), tmpV = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
const zero = new THREE.Vector3(0, 0, 0);
const flip = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI);
const tmpC = new THREE.Color(), selC = new THREE.Color("#b9dcff"), white = new THREE.Color("#ffffff"), errC = new THREE.Color("#ef4444"), warnC = new THREE.Color("#f59e0b"), ringC = new THREE.Color("#2dd4bf");

function bodyGeometry(cd: CellDefinition) {
  const g: any = cd.geometry;
  if (g.shape === "cylindrical") return new THREE.CylinderGeometry(g.diameter / 2, g.diameter / 2, g.height, 28).rotateX(Math.PI / 2);
  if (g.shape === "prismatic") return new THREE.BoxGeometry(g.width, g.depth, g.height);
  return new THREE.BoxGeometry(g.width, g.thickness, g.height);
}
/** Terminal geometry pieces in local coordinates: positive (+) and negative (−). */
function terminalGeometries(cd: CellDefinition) {
  const g: any = cd.geometry;
  if (g.shape === "cylindrical") {
    const t = g.terminal;
    const pos = new THREE.CylinderGeometry(t.diameter / 2, t.diameter / 2, Math.max(t.height, 0.0006), 18).rotateX(Math.PI / 2)
      .translate(0, 0, g.height / 2 + Math.max(t.height, 0.0006) / 2);
    const neg = new THREE.CylinderGeometry(g.diameter * 0.42, g.diameter * 0.42, 0.0004, 24).rotateX(Math.PI / 2).translate(0, 0, -g.height / 2 - 0.0002);
    const ring = new THREE.TorusGeometry(g.diameter / 2 * 0.98, 0.00045, 6, 32).translate(0, 0, g.height / 2 - 0.002);
    return { pos, neg, ring };
  }
  const t = g.shape === "pouch" ? g.tab : g.terminal;
  const off = t.offset || (g.width * 0.3);
  const h = Math.max(t.height, 0.001);
  const pos = new THREE.BoxGeometry(t.width, t.depth, h).translate(off, 0, g.height / 2 + h / 2);
  const neg = new THREE.BoxGeometry(t.width, t.depth, h).translate(-off, 0, g.height / 2 + h / 2);
  const ring = new THREE.BoxGeometry(t.width * 0.5, Math.max(t.depth, 0.002) * 1.2, 0.0012).translate(off, 0, g.height / 2 + h + 0.0006);
  return { pos, neg, ring };
}

export interface CellLayer { def: CellDefinition; cells: CellInstance[] }

export function CellMeshes({ design, offsets, readOnly }: { design: Design; offsets: Map<string, [number, number, number]>; readOnly: boolean }) {
  const layers = useMemo(() => {
    const byDef = new Map<string, CellInstance[]>();
    for (const c of design.components) if (c.type === "cell") (byDef.get(c.cell_def_id) ?? byDef.set(c.cell_def_id, []).get(c.cell_def_id)!).push(c);
    return [...byDef.entries()].map(([id, cells]) => ({ def: design.cell_definitions.find((d) => d.id === id)!, cells })).filter((l) => l.def);
  }, [design]);
  const groupOf = useMemo(() => {
    const m = new Map<string, number>();
    design.electrical.groups.forEach((g, k) => g.cell_ids.forEach((id) => m.set(id, k)));
    return m;
  }, [design]);
  return <>{layers.map((l) => <CellLayerMesh key={l.def.id} layer={l} offsets={offsets} groupOf={groupOf} readOnly={readOnly} />)}</>;
}

function CellLayerMesh({ layer, offsets, groupOf, readOnly }: { layer: CellLayer; offsets: Map<string, [number, number, number]>; groupOf: Map<string, number>; readOnly: boolean }) {
  const { def, cells } = layer;
  const body = useRef<THREE.InstancedMesh>(null!);
  const tPos = useRef<THREE.InstancedMesh>(null!);
  const tNeg = useRef<THREE.InstancedMesh>(null!);
  const tRing = useRef<THREE.InstancedMesh>(null!);
  const invalidate = useThree((s) => s.invalidate);
  const geo = useMemo(() => ({ body: bodyGeometry(def), ...terminalGeometries(def) }), [def]);
  const mats = useMemo(() => ({
    body: registerClip(new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.15 })),
    pos: registerClip(new THREE.MeshStandardMaterial({ color: "#d9dee5", roughness: 0.35, metalness: 0.7 })),
    neg: registerClip(new THREE.MeshStandardMaterial({ color: "#2a2f36", roughness: 0.6, metalness: 0.3 })),
    ring: registerClip(new THREE.MeshBasicMaterial({ color: "#ffffff" })),
  }), []);
  const ids = useMemo(() => cells.map((c) => c.id), [cells]);
  const hidden = useUI((s) => s.hidden);
  const isolated = useUI((s) => s.isolated);
  const selection = useUI((s) => s.selection);
  const display = useUI((s) => s.display);
  const legend = useUI((s) => s.legend);
  const wireframe = useUI((s) => s.wireframe);
  const active = useResults((s) => s.active);
  const mode = useUI((s) => s.mode);
  const preflight = useBackend((s) => s.preflight);
  const issueLevel = useMemo(() => {
    const m = new Map<string, "error" | "warning">();
    if (readOnly || !preflight) return m;
    for (const is of preflight.issues) for (const id of is.component_ids)
      if (is.severity === "error") m.set(id, "error"); else if (is.severity === "warning" && !m.has(id)) m.set(id, "warning");
    return m;
  }, [preflight, readOnly]);

  // register for picking (stable ids)
  useEffect(() => {
    pickState.meshIds.set(body.current, ids);
    return () => { pickState.meshIds.delete(body.current); };
  }, [ids]);

  const writeMatrices = () => {
    const hid = new Set(hidden);
    const iso = isolated ? new Set(isolated) : null;
    const drag = dragStore.getState();
    cells.forEach((c, i) => {
      const off = offsets.get(c.id);
      tmpV.set(c.position[0] + (off?.[0] ?? 0), c.position[1] + (off?.[1] ?? 0), c.position[2] + (off?.[2] ?? 0));
      tmpQ.setFromEuler(tmpE.set(c.rotation[0], c.rotation[1], c.rotation[2], "XYZ"));
      applyDrag(drag, c.id, tmpV, tmpQ);
      if (c.polarity === "down") tmpQ.multiply(flip);
      const visible = !hid.has(c.id) && (!iso || iso.has(c.id));
      tmpM.compose(tmpV, tmpQ, visible ? one : zero);
      body.current.setMatrixAt(i, tmpM);
      tPos.current.setMatrixAt(i, tmpM);
      tNeg.current.setMatrixAt(i, tmpM);
      tRing.current.setMatrixAt(i, tmpM);
    });
    for (const m of [body.current, tPos.current, tNeg.current, tRing.current]) {
      m.count = cells.length;
      m.instanceMatrix.needsUpdate = true;
      m.computeBoundingSphere();
    }
    invalidate();
  };
  useEffect(writeMatrices, [cells, offsets, hidden, isolated]);
  useEffect(() => dragStore.subscribe((s, p) => { if (s.active || p.active) writeMatrices(); }), [cells, offsets, hidden, isolated]);

  const rowBuf = useRef<Float32Array | null>(null);
  const writeColors = (time: number) => {
    const sel = new Set(selection);
    const q = QUANTITIES[display];
    const r: ParsedResult | null = active && (mode === "results" || mode === "compare") ? active : null;
    let row: Float32Array | null = null;
    let lo = 0, hi = 1;
    if (q && r && r.m[q.key]) {
      const mx = r.m[q.key];
      if (!rowBuf.current || rowBuf.current.length !== mx.cols) rowBuf.current = new Float32Array(mx.cols);
      row = matrixRowAt(mx, r.t, time, rowBuf.current);
      [lo, hi] = legend.auto ? autoRange(r, q) : [legend.min, legend.max];
    }
    const base = new THREE.Color(CHEM_COLORS[def.chemistry] ?? "#566070");
    cells.forEach((c, i) => {
      if (q && row && r) {
        const k = r.cellIndex.get(c.id);
        if (k === undefined) tmpC.set("#30353d");
        else q.map((q.toDisplay(row[k]) - lo) / (hi - lo || 1), tmpC);
      } else if (display === "topology") {
        const g = groupOf.get(c.id);
        tmpC.set(g === undefined ? "#5b6270" : groupColor(g));
      } else if (display === "material") {
        tmpC.set(MATERIAL_COLORS[def.chemistry] ?? base);
      } else tmpC.copy(base);
      if (sel.has(c.id)) tmpC.lerp(selC, q && row ? 0.0 : 0.6);
      body.current.setColorAt(i, tmpC);
      // selection ring highlights selected cells even in data modes; otherwise ring marks the + end
      const lvl = issueLevel.get(c.id);
      tRing.current.setColorAt(i, sel.has(c.id) ? white : lvl === "error" ? errC : lvl === "warning" ? warnC : ringC);
    });
    if (body.current.instanceColor) body.current.instanceColor.needsUpdate = true;
    if (tRing.current.instanceColor) tRing.current.instanceColor.needsUpdate = true;
    invalidate();
  };
  useEffect(() => writeColors(usePlayback.getState().time), [cells, selection, display, legend, active, mode, groupOf, issueLevel]);
  useEffect(() => usePlayback.subscribe((s, p) => { if (s.time !== p.time) writeColors(s.time); }), [cells, selection, display, legend, active, mode, groupOf, issueLevel]);
  useEffect(() => { mats.body.wireframe = wireframe; invalidate(); }, [wireframe]);

  const onClick = (e: ThreeEvent<MouseEvent>) => {
    if (pickState.suppressClick) return;
    e.stopPropagation();
    const id = e.instanceId !== undefined ? ids[e.instanceId] : null;
    if (!id) return;
    const ui = useUI.getState();
    if (ui.tool === "measure") { ui.set({ measure: [...ui.measure.slice(-1), [e.point.x, e.point.y, e.point.z]] }); return; }
    if (readOnly) { ui.select([id]); return; }
    const m = e.nativeEvent;
    ui.select([id], m.shiftKey ? "add" : m.ctrlKey || m.metaKey ? "toggle" : "replace");
  };
  const onMove = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    const id = e.instanceId !== undefined ? ids[e.instanceId] : null;
    hoverStore.setState({ id, x: e.nativeEvent.clientX, y: e.nativeEvent.clientY, point: [e.point.x, e.point.y, e.point.z] });
  };
  const n = Math.max(cells.length, 1);
  return (
    <group>
      <instancedMesh ref={body} args={[geo.body, mats.body, n]} onClick={onClick} onPointerMove={onMove}
        onPointerOut={() => hoverStore.setState({ id: null })} castShadow={false} receiveShadow={false} userData={{ kind: "cells" }} />
      <instancedMesh ref={tPos} args={[geo.pos, mats.pos, n]} raycast={() => null} />
      <instancedMesh ref={tNeg} args={[geo.neg, mats.neg, n]} raycast={() => null} />
      <instancedMesh ref={tRing} args={[geo.ring, mats.ring, n]} raycast={() => null} />
    </group>
  );
}
