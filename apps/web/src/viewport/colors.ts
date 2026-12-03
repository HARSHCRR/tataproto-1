// Colour maps. Heat colours are computed from actual temperatures; red/orange appear only at the hot end.
import * as THREE from "three";

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
function ramp(stops: [number, string][]) {
  const cs = stops.map(([p, c]) => [p, new THREE.Color(c)] as const);
  return (t: number, out = new THREE.Color()) => {
    if (!Number.isFinite(t)) return out.set("#3a3f47");
    const x = Math.min(1, Math.max(0, t));
    for (let i = 1; i < cs.length; i++) {
      if (x <= cs[i][0]) {
        const [p0, c0] = cs[i - 1], [p1, c1] = cs[i];
        const f = (x - p0) / (p1 - p0 || 1);
        return out.setRGB(lerp(c0.r, c1.r, f), lerp(c0.g, c1.g, f), lerp(c0.b, c1.b, f));
      }
    }
    return out.copy(cs[cs.length - 1][1]);
  };
}

export const heatMap = ramp([[0, "#1e3a8a"], [0.25, "#2563eb"], [0.45, "#14b8a6"], [0.65, "#facc15"], [0.82, "#f97316"], [1, "#dc2626"]]);
export const seqMap = ramp([[0, "#2c1e5c"], [0.35, "#2f5f9e"], [0.65, "#2a9d8f"], [1, "#b8e070"]]);
export const divMap = ramp([[0, "#2563eb"], [0.5, "#4b5563"], [1, "#2dd4bf"]]);
export const CSS_GRADIENT = {
  heat: "linear-gradient(to top,#1e3a8a,#2563eb 25%,#14b8a6 45%,#facc15 65%,#f97316 82%,#dc2626)",
  seq: "linear-gradient(to top,#2c1e5c,#2f5f9e 35%,#2a9d8f 65%,#b8e070)",
  div: "linear-gradient(to top,#2563eb,#4b5563 50%,#2dd4bf)",
};

const GROUP_COLORS = ["#4aa3ff", "#2dd4bf", "#a78bfa", "#60a5fa", "#34d399", "#c084fc", "#38bdf8", "#22d3ee", "#818cf8", "#4ade80"];
export const groupColor = (k: number) => GROUP_COLORS[((k % GROUP_COLORS.length) + GROUP_COLORS.length) % GROUP_COLORS.length];

export const MATERIAL_COLORS: Record<string, string> = {
  aluminium_6061: "#a9b2bd", aluminium_anodized: "#6b7785", copper: "#b87a52", nickel: "#9ca3a8", steel_304: "#8b929a",
  abs: "#4b5563", polycarbonate: "#7c8794", gap_pad: "#5b7a8c", potting_silicone: "#6b7a6b", pu_foam: "#8a7f68",
};
export const CHEM_COLORS: Record<string, string> = { NMC: "#3b6ea5", NCA: "#4a5fa8", LFP: "#2f7d74", LMO: "#5a6f8f", LTO: "#6d5a8f", other: "#566070" };
