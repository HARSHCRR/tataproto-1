// Shared clipping plane (presentation only). Materials reference `clipPlanes`; toggling updates them in place.
import * as THREE from "three";
export const clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
export const clipPlanes: THREE.Plane[] = [];
export const clippedMaterials = new Set<THREE.Material>();
export function registerClip<T extends THREE.Material>(m: T): T {
  m.clippingPlanes = clipPlanes;
  clippedMaterials.add(m);
  return m;
}
export function setClipEnabled(enabled: boolean) {
  const had = clipPlanes.length > 0;
  clipPlanes.length = 0;
  if (enabled) clipPlanes.push(clipPlane);
  if (had !== enabled) clippedMaterials.forEach((m) => (m.needsUpdate = true));
}
