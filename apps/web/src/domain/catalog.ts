// Curated presets bundled into the client so the editor works even when the backend is offline.
import cellsJson from "@presets/cells.json";
import materialsJson from "@presets/materials.json";
import scenariosJson from "@presets/scenarios.json";
import templatesJson from "@presets/templates.json";
import type { CellDefinition, Material } from "@/api/types";

export const CELLS: CellDefinition[] = (cellsJson as any).cells;
export const MATERIALS: Material[] = (materialsJson as any).materials;
export const RAW_SCENARIOS: any[] = (scenariosJson as any).scenarios;
export const TEMPLATES: TemplateSpec[] = (templatesJson as any).templates;

export const cellById = (id: string) => CELLS.find((c) => c.id === id);
export const materialById = (id: string) => MATERIALS.find((m) => m.id === id);

export interface TemplateSpec {
  id: string;
  name: string;
  description: string;
  cell: string;
  layout: AssemblySpec;
  enclosure: { shape: "box" | "l_shape" | "polygon"; margin_mm: number; wall_mm: number; material: string; headroom_mm: number; notch_frac?: number } | null;
  plate: { mode: "passive" | "liquid" | "fixed_temperature" } | null;
  fan: boolean;
  sensors: "corners" | "none";
  fill_enclosure?: boolean;
  legacy?: boolean;
}
export interface AssemblySpec {
  kind: "rect" | "hex" | "stack";
  series: number;
  parallel: number;
  gap_mm: number;
  orientation: "vertical" | "horizontal";
  alternate_polarity: boolean;
  layers: number;
  rows?: number;
  cols?: number;
}
