// Everything inside the R3F canvas: cameras, navigation, grid, content, gizmo, modal transforms, measure,
// dimensions and clipping. Presentation state only; edits are committed through store/commands.
import { GizmoHelper, GizmoViewport, Line, OrbitControls, OrthographicCamera, PerspectiveCamera, TransformControls } from "@react-three/drei";
import { useThree } from "@react-three/fiber";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import type { OrbitControls as OrbitControlsImpl } from "three-stdlib";
import type { Design } from "@/api/types";
import { centre, componentBounds, expandSelection, moveComponents, rotateComponents } from "@/store/commands";
import { useUI } from "@/store/ui";
import { CellMeshes } from "./CellMeshes";
import { clipPlane, setClipEnabled } from "./clip";
import { explodeOffsets } from "./explode";
import { Busbars, Enclosure, Fan, Holder, Plate, Sensor } from "./Hardware";
import { Label } from "./labels";
import { dragStore, modalStore, pickState, resetDrag, useModal, viewportApi } from "./interaction";

THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

type V3 = [number, number, number];
const orbitTarget = new THREE.Vector3(0, 0, 0.03);

export function SceneContent({ design, readOnly }: { design: Design; readOnly: boolean }) {
  const exploded = useUI((s) => s.exploded);
  const offsets = useMemo(() => explodeOffsets(design, exploded), [design, exploded]);
  return (
    <>
      <color attach="background" args={["#111419"]} />
      <hemisphereLight args={["#e3ebf5", "#1b1f26", 1.0]} />
      <directionalLight position={[1, -1.6, 2.2]} intensity={1.5} />
      <directionalLight position={[-1.2, 1.0, 0.6]} intensity={0.45} />
      <Cameras />
      <Controls />
      <ApiBinder />
      <GroundGrid design={design} />
      <CellMeshes design={design} offsets={offsets} readOnly={readOnly} />
      {design.components.map((c) => {
        switch (c.type) {
          case "enclosure": return <Enclosure key={c.id} c={c} offsets={offsets} />;
          case "cooling_plate": return <Plate key={c.id} c={c} offsets={offsets} />;
          case "fan": return <Fan key={c.id} c={c} design={design} />;
          case "sensor": return <Sensor key={c.id} c={c} design={design} offsets={offsets} />;
          case "holder": return <Holder key={c.id} c={c} offsets={offsets} />;
          default: return null;
        }
      })}
      <Busbars design={design} offsets={offsets} />
      {!readOnly && <SelectionGizmo design={design} />}
      <ModalOps design={design} />
      <MeasureOverlay />
      <Dimensions design={design} />
      <ClipUpdater design={design} />
      <ViewRequests design={design} />
      <GizmoHelper alignment="bottom-right" margin={[62, 62]}>
        <GizmoViewport axisColors={["#e05561", "#6cc070", "#4aa3ff"]} labelColor="#0d0f12" axisHeadScale={0.9} />
      </GizmoHelper>
    </>
  );
}

function ApiBinder() {
  const { camera, gl, scene, invalidate } = useThree();
  useEffect(() => {
    viewportApi.camera = camera; viewportApi.gl = gl; viewportApi.scene = scene; viewportApi.invalidate = invalidate;
    gl.localClippingEnabled = true;
  }, [camera, gl, scene, invalidate]);
  return null;
}

function Cameras() {
  const projection = useUI((s) => s.projection);
  const persp = useRef<THREE.PerspectiveCamera>(null!);
  const ortho = useRef<THREE.OrthographicCamera>(null!);
  const size = useThree((s) => s.size);
  const last = useRef(projection);
  useLayoutEffect(() => {
    if (last.current === projection) return;
    const p = persp.current, o = ortho.current;
    const fov = THREE.MathUtils.degToRad(p.fov);
    if (projection === "ortho") {
      const d = p.position.distanceTo(orbitTarget);
      o.position.copy(p.position);
      o.quaternion.copy(p.quaternion);
      o.zoom = size.height / (2 * d * Math.tan(fov / 2));
      o.updateProjectionMatrix();
    } else {
      const d = size.height / (o.zoom * 2 * Math.tan(fov / 2));
      const dir = new THREE.Vector3().subVectors(o.position, orbitTarget).normalize();
      p.position.copy(orbitTarget).addScaledVector(dir, d);
      p.quaternion.copy(o.quaternion);
      p.updateProjectionMatrix();
    }
    last.current = projection;
  }, [projection]);
  return (
    <>
      <PerspectiveCamera ref={persp} makeDefault={projection === "persp"} fov={35} near={0.002} far={60} position={[0.42, -0.55, 0.36]} />
      <OrthographicCamera ref={ortho} makeDefault={projection === "ortho"} near={-40} far={40} position={[0.42, -0.55, 0.36]} zoom={1400} />
    </>
  );
}

function Controls() {
  const tool = useUI((s) => s.tool);
  const ref = useRef<OrbitControlsImpl>(null!);
  const camera = useThree((s) => s.camera);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    c.target.copy(orbitTarget);
    c.update();
    const save = () => orbitTarget.copy(c.target);
    c.addEventListener("change", save);
    return () => c.removeEventListener("change", save);
  }, [camera]);
  // LMB orbits in navigate tool or while Alt is held (Blender emulate-3-button style); MMB orbits, Shift+MMB / RMB pans.
  useEffect(() => {
    const apply = (alt: boolean) => {
      const c = ref.current;
      if (!c) return;
      c.mouseButtons = { LEFT: tool === "navigate" || alt ? THREE.MOUSE.ROTATE : (-1 as any), MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };
    };
    apply(false);
    const kd = (e: KeyboardEvent) => e.key === "Alt" && apply(true);
    const ku = (e: KeyboardEvent) => e.key === "Alt" && apply(false);
    const blur = () => apply(false);
    window.addEventListener("keydown", kd);
    window.addEventListener("keyup", ku);
    window.addEventListener("blur", blur);
    return () => { window.removeEventListener("keydown", kd); window.removeEventListener("keyup", ku); window.removeEventListener("blur", blur); };
  }, [tool, camera]);
  return <OrbitControls ref={ref as any} makeDefault enableDamping={false} zoomSpeed={1.1} panSpeed={1} rotateSpeed={0.85}
    screenSpacePanning minDistance={0.01} maxDistance={20} zoomToCursor />;
}

function GroundGrid({ design }: { design: Design }) {
  const show = useUI((s) => s.showGrid);
  const b = useMemo(() => componentBounds(design), [design]);
  const z = (b?.min[2] ?? 0) - 0.0005;
  const span = b ? Math.max(b.max[0] - b.min[0], b.max[1] - b.min[1]) : 0.2;
  const size = Math.max(0.6, Math.ceil(span * 4 * 10) / 10);
  const grids = useMemo(() => {
    const minor = new THREE.GridHelper(size, Math.round(size / 0.01), "#232831", "#232831");
    const major = new THREE.GridHelper(size, Math.round(size / 0.1), "#323946", "#323946");
    for (const g of [minor, major]) { g.rotation.x = Math.PI / 2; (g.material as THREE.Material).transparent = true; (g.material as THREE.Material).depthWrite = false; }
    (minor.material as THREE.Material).opacity = 0.55;
    (major.material as THREE.Material).opacity = 0.9;
    return { minor, major };
  }, [size]);
  if (!show) return null;
  return (
    <group position={[0, 0, z]} renderOrder={-1}>
      <primitive object={grids.minor} raycast={() => null} />
      <primitive object={grids.major} raycast={() => null} position={[0, 0, 0.0001]} />
      <Line points={[[-size / 2, 0, 0.0002], [size / 2, 0, 0.0002]]} color="#7a3a42" lineWidth={1.2} raycast={() => null} />
      <Line points={[[0, -size / 2, 0.0002], [0, size / 2, 0.0002]]} color="#3f6b45" lineWidth={1.2} raycast={() => null} />
    </group>
  );
}

// ----------------------------------------------------------------------------------------------- gizmo

function SelectionGizmo({ design }: { design: Design }) {
  const mode = useUI((s) => s.mode);
  const tool = useUI((s) => s.tool);
  const gizmo = useUI((s) => s.gizmo);
  const selection = useUI((s) => s.selection);
  const lock = useUI((s) => s.axisLock);
  const snap = useUI((s) => s.snap);
  const snapMm = useUI((s) => s.snapMm);
  const rotSnap = useUI((s) => s.rotSnapDeg);
  const modal = useModal((s) => s.kind);
  const proxy = useRef<THREE.Group>(null!);
  const tc = useRef<any>(null);
  const ids = useMemo(() => expandSelection(design, selection).filter((id) => design.components.find((c) => c.id === id)?.type !== "sensor"), [design, selection]);
  const pivot = useMemo<V3 | null>(() => { const b = ids.length ? componentBounds(design, ids) : null; return b ? centre(b) : null; }, [design, ids]);
  const dragging = useRef(false);
  useLayoutEffect(() => {
    if (!proxy.current || dragging.current || !pivot) return;
    proxy.current.position.set(...pivot);
    proxy.current.quaternion.identity();
  }, [pivot]);
  useEffect(() => {
    pickState.transformAxisActive = () => !!tc.current?.axis;
    return () => { pickState.transformAxisActive = () => false; };
  }, []);
  const visible = mode === "design" && tool === "select" && !!gizmo && !!pivot && !modal;
  return (
    <>
      <group ref={proxy} />
      {visible && (
        <TransformControls ref={tc} object={proxy} mode={gizmo!} space="world" size={0.8}
          showX={lock.x} showY={lock.y} showZ={lock.z}
          translationSnap={snap ? snapMm / 1000 : null} rotationSnap={snap ? THREE.MathUtils.degToRad(rotSnap) : null}
          onMouseDown={() => {
            dragging.current = true;
            dragStore.setState({ active: true, ids: new Set(ids), offset: [0, 0, 0], quat: [0, 0, 0, 1], pivot: pivot! });
          }}
          onObjectChange={() => {
            if (!dragging.current) return;
            const p = proxy.current.position, q = proxy.current.quaternion;
            dragStore.setState({ offset: [p.x - pivot![0], p.y - pivot![1], p.z - pivot![2]], quat: [q.x, q.y, q.z, q.w] });
          }}
          onMouseUp={() => {
            if (!dragging.current) return;
            dragging.current = false;
            const s = dragStore.getState();
            const moved = s.offset.some((v) => Math.abs(v) > 1e-9);
            const rotated = Math.abs(s.quat[3]) < 1 - 1e-12;
            const finalOffset = s.offset, finalQuat = s.quat, piv = s.pivot;
            resetDrag();
            if (rotated) rotateComponents(ids, finalQuat, piv);
            else if (moved) moveComponents(ids, finalOffset);
            pickState.suppressClick = true;
            setTimeout(() => (pickState.suppressClick = false), 0);
          }} />
      )}
    </>
  );
}

// ------------------------------------------------------------------------------- modal grab / rotate (G / R)

function ModalOps({ design }: { design: Design }) {
  const kind = useModal((s) => s.kind);
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    if (!kind) return;
    const el = gl.domElement;
    const st = modalStore.getState();
    const P = new THREE.Vector3(...st.pivot);
    const plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -P.z);
    const hitAt = (x: number, y: number) => { const r = viewportApi.ray(x, y); const v = new THREE.Vector3(); return r && r.intersectPlane(plane, v) ? v : null; };
    const rect = () => el.getBoundingClientRect();
    const start = { x: st.startX, y: st.startY };
    const startHit = hitAt(start.x, start.y);
    let cur = { x: start.x, y: start.y }, ctrl = false;
    const pivotScreen = viewportApi.project(st.pivot) ?? [start.x, start.y];
    const a0 = Math.atan2(-(start.y - pivotScreen[1]), start.x - pivotScreen[0]);

    const compute = () => {
      const ui = useUI.getState();
      const m = modalStore.getState();
      const lock = ui.axisLock;
      const single = (["x", "y", "z"] as const).filter((k) => lock[k]);
      const snapOn = ui.snap !== ctrl;
      const num = m.numeric && m.numeric !== "-" && m.numeric !== "." ? Number(m.numeric) : null;
      if (m.kind === "grab") {
        const off = new THREE.Vector3();
        if (single.length === 1) {
          const k = "xyz".indexOf(single[0]);
          const ax = new THREE.Vector3(); ax.setComponent(k, 1);
          if (num !== null) off.setComponent(k, num / 1000);
          else {
            const s0 = viewportApi.project(st.pivot), s1 = viewportApi.project([P.x + ax.x * 0.1, P.y + ax.y * 0.1, P.z + ax.z * 0.1]);
            if (s0 && s1) {
              const dx = s1[0] - s0[0], dy = s1[1] - s0[1], L2 = dx * dx + dy * dy || 1;
              off.setComponent(k, (((cur.x - start.x) * dx + (cur.y - start.y) * dy) / L2) * 0.1);
            }
          }
        } else {
          const h = hitAt(cur.x, cur.y);
          if (h && startHit) off.subVectors(h, startHit);
          off.z = 0;
          if (!lock.x) off.x = 0;
          if (!lock.y) off.y = 0;
        }
        if (snapOn && num === null) { const g = ui.snapMm / 1000; off.set(Math.round(off.x / g) * g, Math.round(off.y / g) * g, Math.round(off.z / g) * g); }
        dragStore.setState({ active: true, ids: new Set(m.ids), offset: [off.x, off.y, off.z], quat: [0, 0, 0, 1], pivot: m.pivot });
        const mmS = (v: number) => `${(v * 1000).toFixed(1)} mm`;
        modalStore.setState({ readout: `Move  X ${mmS(off.x)}  Y ${mmS(off.y)}  Z ${mmS(off.z)}${m.numeric ? `  [${m.numeric}]` : ""}  ·  X/Y/Z lock · digits · Enter/click ✓ · Esc ✗` });
      } else {
        const axisKey = single.length === 1 ? single[0] : "z";
        const ax = new THREE.Vector3(); ax.setComponent("xyz".indexOf(axisKey), 1);
        const camDir = new THREE.Vector3(); viewportApi.camera?.getWorldDirection(camDir);
        let ang: number;
        if (num !== null) ang = THREE.MathUtils.degToRad(num);
        else {
          const a1 = Math.atan2(-(cur.y - pivotScreen[1]), cur.x - pivotScreen[0]);
          ang = (a1 - a0) * (camDir.dot(ax) <= 0 ? 1 : -1);
          if (snapOn) { const g = THREE.MathUtils.degToRad(ui.rotSnapDeg); ang = Math.round(ang / g) * g; }
        }
        const q = new THREE.Quaternion().setFromAxisAngle(ax, ang);
        dragStore.setState({ active: true, ids: new Set(m.ids), offset: [0, 0, 0], quat: [q.x, q.y, q.z, q.w], pivot: m.pivot });
        modalStore.setState({ readout: `Rotate ${axisKey.toUpperCase()} ${THREE.MathUtils.radToDeg(ang).toFixed(1)}°${m.numeric ? `  [${m.numeric}]` : ""}  ·  X/Y/Z axis · digits · Enter/click ✓ · Esc ✗` });
      }
      viewportApi.invalidate();
    };
    const finish = (commit: boolean) => {
      const s = dragStore.getState();
      const m = modalStore.getState();
      resetDrag();
      modalStore.setState({ kind: null, numeric: "", readout: "" });
      useUI.getState().set({ axisLock: { x: true, y: true, z: true } });
      if (!commit) return;
      if (m.kind === "grab") moveComponents(m.ids, s.offset);
      else rotateComponents(m.ids, s.quat, m.pivot);
    };
    const onMove = (e: PointerEvent) => { const r = rect(); cur = { x: e.clientX - r.left, y: e.clientY - r.top }; ctrl = e.ctrlKey || e.metaKey; compute(); };
    const onDown = (e: PointerEvent) => {
      e.stopPropagation(); e.preventDefault();
      pickState.suppressClick = true; setTimeout(() => (pickState.suppressClick = false), 0);
      finish(e.button === 0);
    };
    const onCtx = (e: MouseEvent) => e.preventDefault();
    const onKey = (e: KeyboardEvent) => {
      const m = modalStore.getState();
      const k = e.key.toLowerCase();
      e.stopPropagation();
      if (k === "escape") { e.preventDefault(); finish(false); return; }
      if (k === "enter") { e.preventDefault(); finish(true); return; }
      if (k === "x" || k === "y" || k === "z") {
        const ui = useUI.getState(), L = ui.axisLock;
        const only = { x: k === "x", y: k === "y", z: k === "z" };
        const isOnly = L[k] && Object.values(L).filter(Boolean).length === 1;
        ui.set({ axisLock: e.shiftKey ? { x: k !== "x", y: k !== "y", z: k !== "z" } : isOnly ? { x: true, y: true, z: true } : only });
        compute(); return;
      }
      if (/^[0-9.]$/.test(e.key) || (e.key === "-" && !m.numeric)) { modalStore.setState({ numeric: m.numeric + e.key }); compute(); return; }
      if (k === "backspace") { modalStore.setState({ numeric: m.numeric.slice(0, -1) }); compute(); return; }
      if (k === "g" && m.kind !== "grab") { modalStore.setState({ kind: "grab", numeric: "" }); compute(); }
      if (k === "r" && m.kind !== "rotate") { modalStore.setState({ kind: "rotate", numeric: "" }); compute(); }
    };
    window.addEventListener("pointermove", onMove, true);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("contextmenu", onCtx, true);
    window.addEventListener("keydown", onKey, true);
    compute();
    return () => {
      window.removeEventListener("pointermove", onMove, true);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("contextmenu", onCtx, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [kind, gl]);
  // abort if the design is swapped underneath (e.g. undo via menu)
  useEffect(() => { if (modalStore.getState().kind) { resetDrag(); modalStore.setState({ kind: null, numeric: "", readout: "" }); } }, [design.id]);
  return null;
}

/** Start a modal grab/rotate from the hotkey handler (uses the last pointer position over the canvas). */
export function startModal(kind: "grab" | "rotate", design: Design, selection: string[]) {
  const ids = expandSelection(design, selection).filter((id) => design.components.find((c) => c.id === id)?.type !== "sensor");
  if (!ids.length) return false;
  const b = componentBounds(design, ids);
  if (!b) return false;
  modalStore.setState({ kind, ids, pivot: centre(b), startX: lastPointer.x, startY: lastPointer.y, numeric: "", readout: "" });
  return true;
}
export const lastPointer = { x: 0, y: 0, inside: false };

// ----------------------------------------------------------------------------------------- measure & dims

function MeasureOverlay() {
  const pts = useUI((s) => s.measure);
  const tool = useUI((s) => s.tool);
  if (!pts.length || (tool !== "measure" && pts.length < 2)) return null;
  const [a, b] = pts;
  const d = b ? Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) : 0;
  return (
    <group>
      {pts.map((p, i) => <mesh key={i} position={p} raycast={() => null}><sphereGeometry args={[0.0015, 12, 8]} /><meshBasicMaterial color="#facc15" depthTest={false} /></mesh>)}
      {b && (
        <>
          <Line points={[a, b]} color="#facc15" lineWidth={2} depthTest={false} raycast={() => null} />
          <Label position={[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]} testId="measure-label"
            className="num rounded border border-line-strong bg-bg-1/90 px-1.5 py-0.5 text-[11px] text-fg"
            text={`${(d * 1000).toFixed(2)} mm   Δ ${((b[0] - a[0]) * 1000).toFixed(1)}, ${((b[1] - a[1]) * 1000).toFixed(1)}, ${((b[2] - a[2]) * 1000).toFixed(1)} mm`} />
        </>
      )}
    </group>
  );
}

function DimLine({ a, b, label, offset }: { a: V3; b: V3; label: string; offset: V3 }) {
  const A: V3 = [a[0] + offset[0], a[1] + offset[1], a[2] + offset[2]], B: V3 = [b[0] + offset[0], b[1] + offset[1], b[2] + offset[2]];
  return (
    <group>
      <Line points={[a, A]} color="#5b6575" lineWidth={1} raycast={() => null} />
      <Line points={[b, B]} color="#5b6575" lineWidth={1} raycast={() => null} />
      <Line points={[A, B]} color="#9fb4cc" lineWidth={1.4} raycast={() => null} />
      <Label position={[(A[0] + B[0]) / 2, (A[1] + B[1]) / 2, (A[2] + B[2]) / 2]} text={label} testId="dim-label" className="num rounded bg-bg-0/85 px-1 text-[10.5px] text-[#cfe0f5]" />
    </group>
  );
}

function Dimensions({ design }: { design: Design }) {
  const show = useUI((s) => s.showDims);
  const selection = useUI((s) => s.selection);
  const b = useMemo(() => {
    const ids = selection.length ? expandSelection(design, selection) : undefined;
    return componentBounds(design, ids && ids.length ? ids : undefined);
  }, [design, selection]);
  if (!show || !b) return null;
  const { min, max } = b;
  const o = Math.max(max[0] - min[0], max[1] - min[1]) * 0.08 + 0.004;
  const f = (v: number) => `${(v * 1000).toFixed(1)} mm`;
  return (
    <group>
      <DimLine a={[min[0], min[1], min[2]]} b={[max[0], min[1], min[2]]} label={f(max[0] - min[0])} offset={[0, -o, 0]} />
      <DimLine a={[max[0], min[1], min[2]]} b={[max[0], max[1], min[2]]} label={f(max[1] - min[1])} offset={[o, 0, 0]} />
      <DimLine a={[min[0], min[1], min[2]]} b={[min[0], min[1], max[2]]} label={f(max[2] - min[2])} offset={[-o * 0.7, -o * 0.7, 0]} />
    </group>
  );
}

function ClipUpdater({ design }: { design: Design }) {
  const clip = useUI((s) => s.clip);
  const invalidate = useThree((s) => s.invalidate);
  const b = useMemo(() => componentBounds(design), [design]);
  useEffect(() => {
    if (clip.enabled && b) {
      const k = "xyz".indexOf(clip.axis);
      const pos = b.min[k] + clip.offset * (b.max[k] - b.min[k]);
      const n = new THREE.Vector3(); n.setComponent(k, clip.flip ? 1 : -1);
      clipPlane.normal.copy(n);
      clipPlane.constant = clip.flip ? -pos : pos;
    }
    setClipEnabled(clip.enabled && !!b);
    invalidate();
  }, [clip, b]);
  return null;
}

// ------------------------------------------------------------------------------------------- view requests

function ViewRequests({ design }: { design: Design }) {
  const req = useUI((s) => s.viewRequest);
  const camera = useThree((s) => s.camera);
  const controls = useThree((s) => s.controls) as unknown as OrbitControlsImpl | null;
  const size = useThree((s) => s.size);
  const invalidate = useThree((s) => s.invalidate);
  const first = useRef(true);
  useEffect(() => {
    // frame everything once on first mount / design switch
    if (!controls) return;
    if (first.current) { first.current = false; fly("iso", null); }
  }, [controls]);
  useEffect(() => { first.current = true; }, [design.id]);
  useEffect(() => { if (req && controls) fly(req.kind, useUI.getState().selection); }, [req]);

  function fly(kind: string, selection: string[] | null) {
    if (!controls) return;
    const ids = kind === "frame" && selection?.length ? expandSelection(design, selection) : undefined;
    const b = componentBounds(design, ids) ?? { min: [-0.05, -0.05, 0], max: [0.05, 0.05, 0.05] as V3 };
    const c = new THREE.Vector3(...centre(b as any));
    const r = Math.max(0.5 * Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]), 0.03);
    const cur = new THREE.Vector3().subVectors(camera.position, controls.target).normalize();
    const dirs: Record<string, V3> = { front: [0, -1, 0], back: [0, 1, 0], right: [1, 0, 0], left: [-1, 0, 0], top: [0, -0.0001, 1], iso: [0.62, -0.78, 0.55] };
    const dir = kind === "frame" || kind === "frameAll" ? cur : new THREE.Vector3(...(dirs[kind] ?? dirs.iso)).normalize();
    const persp = camera as THREE.PerspectiveCamera;
    const fov = THREE.MathUtils.degToRad(persp.isPerspectiveCamera ? persp.fov : 35);
    const aspect = size.width / Math.max(size.height, 1);
    const fit = (r / Math.sin(fov / 2) / Math.min(1, aspect)) * (kind === "frame" ? 1.6 : 1.15);
    controls.target.copy(c);
    orbitTarget.copy(c);
    camera.position.copy(c).addScaledVector(dir, persp.isPerspectiveCamera ? fit : Math.max(fit, 1));
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      const o = camera as THREE.OrthographicCamera;
      o.zoom = Math.min(size.width, size.height) / (2 * r * 1.15);
      o.updateProjectionMatrix();
    }
    camera.lookAt(c);
    controls.update();
    invalidate();
  }
  return null;
}
