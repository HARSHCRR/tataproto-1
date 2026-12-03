// Presentation-only offsets (exploded view). Never written to the design.
import type { Design } from "@/api/types";

export function explodeOffsets(design: Design, factor: number): Map<string, [number, number, number]> {
  const out = new Map<string, [number, number, number]>();
  if (factor <= 0) return out;
  const cells = design.components.filter((c) => c.type === "cell");
  if (!cells.length) return out;
  const pos = new Map(cells.map((c) => [c.id, c.position]));
  const C = [0, 1].map((k) => cells.reduce((a, c) => a + c.position[k], 0) / cells.length);
  const span = Math.max(...[0, 1].map((k) => Math.max(...cells.map((c) => c.position[k])) - Math.min(...cells.map((c) => c.position[k]))), 0.02);
  const grouped = new Set<string>();
  design.electrical.groups.forEach((g) => {
    const ps = g.cell_ids.map((id) => pos.get(id)).filter(Boolean) as number[][];
    if (!ps.length) return;
    const gc = [0, 1].map((k) => ps.reduce((a, p) => a + p[k], 0) / ps.length);
    for (const id of g.cell_ids) {
      grouped.add(id);
      out.set(id, [(gc[0] - C[0]) * factor * 1.2, (gc[1] - C[1]) * factor * 1.2, 0]);
    }
  });
  for (const c of cells) if (!grouped.has(c.id)) out.set(c.id, [(c.position[0] - C[0]) * factor, (c.position[1] - C[1]) * factor, 0]);
  for (const c of design.components) {
    if (c.type === "cooling_plate" || c.type === "holder") out.set(c.id, [0, 0, -factor * span * 0.35]);
    if (c.type === "enclosure") out.set(`${c.id}:lid`, [0, 0, factor * span * 0.6]);
    if (c.type === "sensor") out.set(c.id, out.get(c.attached_to) ?? [0, 0, 0]);
  }
  return out;
}
