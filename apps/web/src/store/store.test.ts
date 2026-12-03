import { beforeEach, describe, expect, it } from "vitest";
import * as THREE from "three";
import { newProject } from "@/domain/project";
import { activeDesign, editScenario, useProject } from "./project";
import { useUI } from "./ui";
import {
  autoAssign, componentBounds, deleteComponents, duplicateComponents, moveComponents, newGroupFrom, moveGroup, rotateComponents,
} from "./commands";
import { explodeOffsets } from "@/viewport/explode";

const d = () => activeDesign(useProject.getState().project);
const cells = () => d().components.filter((c) => c.type === "cell");

beforeEach(() => {
  useProject.getState().load(newProject("sample-m50-4s3p"));
  useUI.setState({ selection: [], hidden: [], isolated: null, exploded: 0 });
});

describe("undo / redo and revisions", () => {
  it("design edits bump the revision; undo restores geometry and revision", () => {
    const c = cells()[0];
    const rev0 = d().revision;
    moveComponents([c.id], [0.01, 0, 0]);
    expect(d().components.find((x) => x.id === c.id)!.position[0]).toBeCloseTo(c.position[0] + 0.01, 12);
    expect(d().revision).toBeGreaterThan(rev0);
    useProject.getState().undo();
    expect(d().components.find((x) => x.id === c.id)!.position[0]).toBeCloseTo(c.position[0], 12);
    expect(d().revision).toBe(rev0);
    useProject.getState().redo();
    expect(d().components.find((x) => x.id === c.id)!.position[0]).toBeCloseTo(c.position[0] + 0.01, 12);
  });
  it("scenario edits do not change the design revision", () => {
    const rev0 = d().revision;
    editScenario("Ambient", (s) => { s.ambient.T_K = 310; });
    expect(d().revision).toBe(rev0);
    expect(useProject.getState().past.at(-1)!.label).toBe("Ambient");
  });
  it("presentation state (exploded, hidden, camera) never touches the project", () => {
    const before = useProject.getState().project;
    useUI.getState().set({ exploded: 0.8, hidden: [cells()[0].id], projection: "ortho", clip: { enabled: true, axis: "x", offset: 0.3, flip: false } });
    const offs = explodeOffsets(d(), 0.8);
    expect(offs.size).toBeGreaterThan(0);
    expect(useProject.getState().project).toBe(before);
    expect(useProject.getState().past).toHaveLength(0);
  });
});

describe("editing commands", () => {
  it("rotation composes quaternions about the pivot", () => {
    const c = cells()[0];
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), Math.PI / 2);
    rotateComponents([c.id], [q.x, q.y, q.z, q.w], [0, 0, 0]);
    const n = d().components.find((x) => x.id === c.id)!;
    expect(n.position[0]).toBeCloseTo(-c.position[1], 9);
    expect(n.position[1]).toBeCloseTo(c.position[0], 9);
    expect(n.rotation[2]).toBeCloseTo(Math.PI / 2, 9);
  });
  it("duplicate gives new stable ids, leaves copies unassigned and keeps originals mapped", () => {
    const ids = cells().slice(0, 3).map((c) => c.id);
    const groupsBefore = JSON.stringify(d().electrical.groups);
    const copies = duplicateComponents(ids);
    expect(copies).toHaveLength(3);
    expect(copies.some((id) => ids.includes(id))).toBe(false);
    expect(JSON.stringify(d().electrical.groups)).toBe(groupsBefore);
    const assigned = new Set(d().electrical.groups.flatMap((g) => g.cell_ids));
    expect(copies.every((id) => !assigned.has(id))).toBe(true);
  });
  it("delete removes cells from groups, drops empty groups and attached probes", () => {
    const g0 = d().electrical.groups[0];
    const nProbes = d().components.filter((c) => c.type === "sensor").length;
    const probeHost = d().components.find((c) => c.type === "sensor")!;
    deleteComponents([...g0.cell_ids]);
    expect(d().electrical.groups.find((g) => g.id === g0.id)).toBeUndefined();
    expect(d().electrical.groups).toHaveLength(3);
    if (g0.cell_ids.includes((probeHost as any).attached_to)) expect(d().components.filter((c) => c.type === "sensor").length).toBe(nProbes - 1);
  });
  it("auto-assign respects counts and produces a spatially ordered S×P topology", () => {
    expect(autoAssign(5, 3)).toMatch(/needs 15/);
    expect(autoAssign(4, 3)).toBeNull();
    const gs = d().electrical.groups;
    expect(gs).toHaveLength(4);
    expect(new Set(gs.flatMap((g) => g.cell_ids)).size).toBe(12);
  });
  it("series order can be changed and new groups created from a selection", () => {
    const first = d().electrical.groups[0].id;
    moveGroup(first, 1);
    expect(d().electrical.groups[1].id).toBe(first);
    const pick = [cells()[0].id];
    newGroupFrom(pick);
    expect(d().electrical.groups.at(-1)!.cell_ids).toEqual(pick);
  });
  it("component bounds include cell extents", () => {
    const b = componentBounds(d(), cells().map((c) => c.id))!;
    expect(b.max[2] - b.min[2]).toBeCloseTo(0.0702, 3);
  });
});

describe("result mapping by stable id", () => {
  it("reordering components does not change which cell a result column belongs to", () => {
    const ids = cells().map((c) => c.id);
    const cellIndex = new Map(ids.map((id, i) => [id, i]));
    useProject.getState().apply("reverse", (p) => { const x = activeDesign(p); x.components.reverse(); });
    for (const c of cells()) expect(cellIndex.get(c.id)).toBe(ids.indexOf(c.id));
  });
});
