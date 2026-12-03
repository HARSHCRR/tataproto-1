// Transient interaction state shared by the viewport pieces (not undoable, never persisted).
import * as THREE from "three";
import { createStore, useStore } from "zustand";

/** Stable id lookup for instanced meshes and the gizmo hover test used by box-select. */
export const pickState = {
  meshIds: new Map<THREE.Object3D, string[]>(),
  suppressClick: false,
  transformAxisActive: () => false as boolean,
};

export const hoverStore = createStore<{ id: string | null; x: number; y: number; point: [number, number, number] | null }>(
  () => ({ id: null, x: 0, y: 0, point: null }),
);
export const useHover = <T,>(sel: (s: ReturnType<typeof hoverStore.getState>) => T) => useStore(hoverStore, sel);

/**
 * Live transform preview during gizmo drags and modal G/R operations. Components listed in `ids` are drawn at
 * pivot + q·(p − pivot) + offset with orientation q·r. Nothing is written to the design until commit.
 */
export interface DragState {
  active: boolean;
  ids: Set<string>;
  offset: [number, number, number];
  quat: [number, number, number, number];
  pivot: [number, number, number];
}
export const dragStore = createStore<DragState>(() => ({ active: false, ids: new Set(), offset: [0, 0, 0], quat: [0, 0, 0, 1], pivot: [0, 0, 0] }));
export const useDrag = <T,>(sel: (s: DragState) => T) => useStore(dragStore, sel);
export const resetDrag = () => dragStore.setState({ active: false, ids: new Set(), offset: [0, 0, 0], quat: [0, 0, 0, 1], pivot: [0, 0, 0] });

const _q = new THREE.Quaternion(), _p = new THREE.Vector3();
/** Apply the drag preview to a world position (and optionally an orientation) in place. */
export function applyDrag(s: DragState, id: string, pos: THREE.Vector3, quat?: THREE.Quaternion): boolean {
  if (!s.active || !s.ids.has(id)) return false;
  _q.set(...s.quat);
  _p.set(...s.pivot);
  pos.sub(_p).applyQuaternion(_q).add(_p);
  pos.x += s.offset[0]; pos.y += s.offset[1]; pos.z += s.offset[2];
  if (quat) quat.premultiply(_q);
  return true;
}
export function dragPos(s: DragState, id: string, p: readonly number[]): [number, number, number] {
  const v = new THREE.Vector3(p[0], p[1], p[2]);
  applyDrag(s, id, v);
  return [v.x, v.y, v.z];
}

/** Blender-style modal operation (G = grab, R = rotate) driven by the pointer; Enter/click commit, Esc/RMB cancel. */
export interface ModalState {
  kind: "grab" | "rotate" | null;
  ids: string[];
  pivot: [number, number, number];
  startX: number; startY: number;
  startHit: [number, number, number] | null;
  numeric: string; // typed numeric value (mm or degrees)
  readout: string;
}
export const modalStore = createStore<ModalState>(() => ({ kind: null, ids: [], pivot: [0, 0, 0], startX: 0, startY: 0, startHit: null, numeric: "", readout: "" }));
export const useModal = <T,>(sel: (s: ModalState) => T) => useStore(modalStore, sel);

/** Handles set by the scene so DOM overlays can project, capture and invalidate without React plumbing. */
export const viewportApi = {
  camera: null as THREE.Camera | null,
  gl: null as THREE.WebGLRenderer | null,
  scene: null as THREE.Scene | null,
  invalidate: () => {},
  /** Screen-space (CSS px, relative to canvas) position of a world point; null if behind the camera. */
  project(p: readonly number[]): [number, number] | null {
    if (!this.camera || !this.gl) return null;
    const v = new THREE.Vector3(p[0], p[1], p[2]).project(this.camera);
    if (v.z > 1) return null;
    const el = this.gl.domElement;
    return [((v.x + 1) / 2) * el.clientWidth, ((1 - v.y) / 2) * el.clientHeight];
  },
  /** Ray from a canvas-relative pointer position. */
  ray(x: number, y: number): THREE.Ray | null {
    if (!this.camera || !this.gl) return null;
    const el = this.gl.domElement;
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2((x / el.clientWidth) * 2 - 1, -(y / el.clientHeight) * 2 + 1), this.camera);
    return rc.ray;
  },
  /** PNG of the current viewport (renders a fresh frame first). */
  capture(): string | null {
    if (!this.gl || !this.scene || !this.camera) return null;
    this.gl.render(this.scene, this.camera);
    try { return this.gl.domElement.toDataURL("image/png"); } catch { return null; }
  },
};
