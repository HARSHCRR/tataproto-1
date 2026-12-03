import { describe, expect, it } from "vitest";
import { area, ccw, polygonProblems, type Pt } from "./polygon";
import { generateAssembly, layoutSlots, lShapeFootprint, populatePolygon } from "./layout";
import { allCells, buildDesign, deriveCustomCell, newProject } from "./project";
import { parseNumericCsv } from "@/panels/csv";
import { fmtDuration } from "./units";
import { sampleAt, matrixRowAt } from "@/store/results";

const m50 = allCells().find((c) => c.id === "lg-m50-ref")!;
const pris = allCells().find((c) => c.geometry.shape === "prismatic")!;

describe("polygon validation", () => {
  it("accepts a simple L and rejects a bow-tie", () => {
    expect(polygonProblems(lShapeFootprint(0, 0, 0.2, 0.1, 0.4))).toEqual([]);
    const bow: Pt[] = [[0, 0], [1, 1], [1, 0], [0, 1]];
    expect(polygonProblems(bow).some((p) => p.includes("intersect"))).toBe(true);
  });
  it("ccw orients clockwise input", () => {
    const cw: Pt[] = [[0, 0], [0, 1], [1, 1], [1, 0]];
    expect(area(cw)).toBeLessThan(0);
    expect(area(ccw(cw))).toBeGreaterThan(0);
  });
});

describe("assembly generation", () => {
  it("creates S×P cells in S groups with stable unique ids", () => {
    const a = generateAssembly({ kind: "rect", series: 4, parallel: 3, gap_mm: 2, orientation: "vertical", alternate_polarity: true, layers: 1 }, m50, 0);
    expect(a.cells).toHaveLength(12);
    expect(a.groups).toHaveLength(4);
    expect(a.groups.every((g) => g.cell_ids.length === 3)).toBe(true);
    expect(new Set(a.cells.map((c) => c.id)).size).toBe(12);
    expect(a.cells.filter((c) => c.polarity === "down")).toHaveLength(6);
  });
  it("hex packing is denser than rectangular for cylinders", () => {
    const spec = { series: 6, parallel: 6, gap_mm: 1, orientation: "vertical" as const, alternate_polarity: false, layers: 1 };
    const span = (k: "rect" | "hex") => { const s = layoutSlots({ ...spec, kind: k }, m50, 0); const ys = s.map((p) => p.y); return Math.max(...ys) - Math.min(...ys); };
    expect(span("hex")).toBeLessThan(span("rect"));
  });
  it("reports explicit empty slots when rows×cols exceeds S×P", () => {
    const a = generateAssembly({ kind: "rect", series: 3, parallel: 2, gap_mm: 2, orientation: "vertical", alternate_polarity: false, layers: 1, rows: 3, cols: 3 }, m50, 0);
    expect(a.cells).toHaveLength(6);
    expect(a.emptySlots).toHaveLength(3);
  });
  it("populates a polygon lattice with every cell fully inside", () => {
    const poly = lShapeFootprint(-0.1, -0.08, 0.1, 0.08, 0.4);
    const { slots, problems } = populatePolygon(poly, 0.003, m50, { kind: "hex", series: 1, parallel: 1, gap_mm: 1, orientation: "vertical", alternate_polarity: false, layers: 1 }, 0);
    expect(problems).toEqual([]);
    expect(slots.length).toBeGreaterThan(10);
    // none in the notch (x > xm and y > ym)
    const xm = 0.1 - 0.2 * 0.4, ym = 0.08 - 0.16 * 0.4;
    expect(slots.some((s) => s.x > xm && s.y > ym)).toBe(false);
  });
  it("refuses to populate a self-intersecting polygon", () => {
    const { slots, problems } = populatePolygon([[0, 0], [1, 1], [1, 0], [0, 1]], 0.003, m50, { kind: "rect", series: 1, parallel: 1, gap_mm: 1, orientation: "vertical", alternate_polarity: false, layers: 1 }, 0);
    expect(slots).toEqual([]);
    expect(problems.length).toBeGreaterThan(0);
  });
  it("stacks prismatic cells face to face", () => {
    const a = generateAssembly({ kind: "stack", series: 4, parallel: 1, gap_mm: 1, orientation: "vertical", alternate_polarity: false, layers: 1 }, pris, 0);
    const ys = a.cells.map((c) => c.position[1]).sort((p, q) => p - q);
    const g: any = pris.geometry;
    expect(ys[1] - ys[0]).toBeCloseTo(g.depth + 0.001, 9);
  });
});

describe("designs and cells", () => {
  it("builds every non-legacy template into a complete design", () => {
    const p = newProject();
    expect(p.designs[0].electrical.groups.length).toBeGreaterThan(0);
    expect(p.scenarios.length).toBeGreaterThan(3);
  });
  it("custom derivative of a locked cell is unlocked, unvalidated and loses its PyBaMM set", () => {
    expect(m50.locked).toBe(true);
    const d = deriveCustomCell(m50, "geometry.height");
    expect(d.id).not.toBe(m50.id);
    expect(d.locked).toBe(false);
    expect(d.data_status).toBe("custom_unvalidated");
    expect(d.pybamm.parameter_set).toBeNull();
    expect(d.derived_from).toBe(m50.id);
  });
  it("buildDesign with a custom cell definition uses it", () => {
    const d = deriveCustomCell(m50, "geometry.height");
    const { design } = buildDesign({ cell: d.id, cellDef: d, name: "x", layout: { kind: "rect", series: 2, parallel: 2, gap_mm: 2, orientation: "vertical", alternate_polarity: false, layers: 1 }, enclosure: null, plate: null, fan: false, sensors: "none" });
    expect(design.cell_definitions[0].id).toBe(d.id);
  });
});

describe("profile CSV parsing (data only)", () => {
  it("skips a header and parses numbers", () => {
    const r = parseNumericCsv("t,I\n0,1\n10,2.5e0\n20,-3\n");
    expect(r.error).toBeNull();
    expect(r.rows).toEqual([[0, 1], [10, 2.5], [20, -3]]);
  });
  it("rejects formulas / non-numeric cells and non-increasing time", () => {
    expect(parseNumericCsv("0,1\n10,=CMD()\n").error).toMatch(/non-numeric/);
    expect(parseNumericCsv("0,1\n0,2\n").error).toMatch(/increase/);
  });
});

describe("playback sampling never extrapolates", () => {
  const t = Float64Array.from([0, 10, 20]);
  it("clamps outside the horizon and interpolates inside", () => {
    expect(sampleAt(t, -5)).toMatchObject({ i: 0, interpolated: false });
    expect(sampleAt(t, 25)).toMatchObject({ i: 2, interpolated: false });
    const s = sampleAt(t, 15);
    expect(s.i).toBe(1); expect(s.f).toBeCloseTo(0.5); expect(s.interpolated).toBe(true);
    const row = matrixRowAt({ data: Float32Array.from([0, 100, 10, 110, 20, 120]), cols: 2 }, t, 15);
    expect(Array.from(row)).toEqual([15, 115]);
  });
});

describe("duration formatting", () => {
  it("rounds before splitting units", () => {
    expect(fmtDuration(3599.6)).toBe("1 h 00 min");
    expect(fmtDuration(119.7)).toBe("2 min 00 s");
    expect(fmtDuration(10880)).toBe("3 h 01 min");
    expect(fmtDuration(42.2)).toBe("42 s");
  });
});
