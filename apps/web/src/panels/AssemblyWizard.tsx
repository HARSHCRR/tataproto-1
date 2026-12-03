// Assembly wizard: S/P layout (rect / hex / stacked), gap, orientation, empty slots, enclosure, cooling, probes.
import { useMemo, useState } from "react";
import type { CellDefinition } from "@/api/types";
import type { AssemblySpec, TemplateSpec } from "@/domain/catalog";
import { cellExtents, layoutSlots } from "@/domain/layout";
import { allCells, buildDesign } from "@/domain/project";
import { activeDesign, useProject } from "@/store/project";
import { useUI } from "@/store/ui";
import { Button, Dialog, NumberField, Row, Select, Toggle } from "@/ui/primitives";

export function AssemblyWizard() {
  const open = useUI((s) => s.dialog === "wizard");
  const d = useProject((s) => activeDesign(s.project));
  const cells = useMemo(() => {
    const cat = allCells();
    return [...cat, ...d.cell_definitions.filter((c) => !cat.some((x) => x.id === c.id))];
  }, [d.cell_definitions]);
  const [cellId, setCellId] = useState(cells[0]?.id ?? "");
  const cd: CellDefinition | undefined = cells.find((c) => c.id === cellId) ?? cells[0];
  const [spec, setSpec] = useState<AssemblySpec>({ kind: "rect", series: 4, parallel: 3, gap_mm: 2, orientation: "vertical", alternate_polarity: false, layers: 1 });
  const [custom, setCustom] = useState(false);
  const [enc, setEnc] = useState<"none" | "box" | "l_shape">("box");
  const [plate, setPlate] = useState<"none" | "passive" | "liquid" | "fixed_temperature">("liquid");
  const [fan, setFan] = useState(false);
  const [sensors, setSensors] = useState(true);
  const [name, setName] = useState("");
  const S = (p: Partial<AssemblySpec>) => setSpec({ ...spec, ...p });
  const n = spec.series * spec.parallel;
  const slots = useMemo(() => (cd ? layoutSlots({ ...spec, rows: custom ? spec.rows : undefined, cols: custom ? spec.cols : undefined }, cd, 0) : []), [cd, spec, custom]);
  const e = cd ? cellExtents(cd, spec.orientation) : null;
  const problems: string[] = [];
  if (slots.length < n) problems.push(`Layout has ${slots.length} slots; ${spec.series}S${spec.parallel}P needs ${n}. Increase rows/columns.`);
  if (spec.kind === "hex" && cd?.geometry.shape !== "cylindrical") problems.push("Hex packing applies to cylindrical cells only (falls back to rectangular).");
  if (spec.orientation === "horizontal" && cd?.geometry.shape !== "cylindrical") problems.push("Horizontal orientation applies to cylindrical cells only.");

  const create = (replace: boolean) => {
    if (!cd) return;
    const t: Pick<TemplateSpec, "cell" | "layout"> & any = {
      cell: cd.id, cellDef: cd, layout: { ...spec, rows: custom ? spec.rows : undefined, cols: custom ? spec.cols : undefined },
      name: name || `${cd.name.split(" (")[0]} ${spec.series}S${spec.parallel}P`,
      enclosure: enc === "none" ? null : { shape: enc, margin_mm: 4, wall_mm: 3, material: "aluminium_6061", headroom_mm: 10, notch_frac: 0.4 },
      plate: plate === "none" ? null : { mode: plate }, fan, sensors: sensors ? "corners" : "none",
    };
    const { design, problems: pr } = buildDesign(t);
    if (replace) {
      const old = activeDesign(useProject.getState().project);
      design.id = old.id; design.revision = old.revision; design.parent_design_id = old.parent_design_id;
      useProject.getState().apply("Replace design via wizard", (p) => { p.designs = p.designs.map((x) => (x.id === old.id ? design : x)); });
    } else {
      useProject.getState().apply("New design via wizard", (p) => { p.designs.push(design); p.active_design_id = design.id; }, "meta");
    }
    useUI.getState().set({ dialog: null, selection: [], mode: "design" });
    setTimeout(() => useUI.getState().requestView("frameAll"), 60);
    if (pr.length) useUI.getState().notify(pr.join(" "), "warn");
    else useUI.getState().notify(`Created ${design.name}: ${n} cells${slots.length > n ? `, ${slots.length - n} empty slot(s) left` : ""}.`);
  };

  // preview (top view)
  const xs = slots.map((s) => s.x), ys = slots.map((s) => s.y);
  const pad = e ? Math.max(e.dx, e.dy) : 0.02;
  const x0 = Math.min(...xs, 0) - pad, x1 = Math.max(...xs, 0) + pad, y0 = Math.min(...ys, 0) - pad, y1 = Math.max(...ys, 0) + pad;
  const W = 300, H = Math.max(90, Math.min(260, (W * (y1 - y0)) / (x1 - x0 || 1)));
  const sc = W / (x1 - x0 || 1);
  return (
    <Dialog open={open} onOpenChange={(o) => useUI.getState().set({ dialog: o ? "wizard" : null })} title="Assembly wizard" width="w-[760px]" testId="wizard">
      <div className="grid grid-cols-[1fr_320px] gap-4 p-4">
        <div>
          <Row label="Cell"><Select testId="wizard-cell" value={cd?.id ?? ""} onChange={setCellId} options={cells.map((c) => ({ value: c.id, label: `${c.name} (${c.form_factor})` }))} className="max-w-[260px]" /></Row>
          <Row label="Layout"><Select testId="wizard-kind" value={spec.kind} onChange={(v) => S({ kind: v })} options={[{ value: "rect", label: "rectangular grid" }, { value: "hex", label: "hexagonal (cylindrical)" }, { value: "stack", label: "stacked (prismatic/pouch)" }]} /></Row>
          <Row label="Series × parallel">
            <NumberField testId="wizard-series" width="w-[44px]" value={spec.series} min={1} max={200} onChange={(v) => v && S({ series: Math.round(v) })} />S
            <NumberField testId="wizard-parallel" width="w-[44px]" value={spec.parallel} min={1} max={100} onChange={(v) => v && S({ parallel: Math.round(v) })} />P
          </Row>
          <Row label="Cell gap"><NumberField value={spec.gap_mm / 1000} unit={{ unit: "mm", toDisplay: (m) => m * 1000, fromDisplay: (x) => x / 1000, step: 0.5, digits: 2 }} min={0} onChange={(v) => v !== null && S({ gap_mm: v * 1000 })} /></Row>
          <Row label="Orientation"><Select value={spec.orientation} onChange={(v) => S({ orientation: v })} options={[{ value: "vertical", label: "vertical (axis Z)" }, { value: "horizontal", label: "horizontal (axis X)" }]} /></Row>
          <Row label="Layers"><NumberField width="w-[44px]" value={spec.layers} min={1} max={6} onChange={(v) => v && S({ layers: Math.round(v) })} /></Row>
          <Row label="Alternate group polarity" tip="Flip every other parallel group so series links are short (common in cylindrical packs)."><Toggle checked={spec.alternate_polarity} onChange={(v) => S({ alternate_polarity: v })} /></Row>
          <Row label="Custom rows × columns" tip="Leave extra slots empty (explicit empty slots).">
            <Toggle checked={custom} onChange={(v) => { setCustom(v); if (v) S({ rows: Math.ceil(spec.series / spec.layers), cols: spec.parallel }); }} />
            {custom && <><NumberField width="w-[40px]" value={spec.rows ?? 1} min={1} onChange={(v) => v && S({ rows: Math.round(v) })} />×<NumberField width="w-[40px]" value={spec.cols ?? 1} min={1} onChange={(v) => v && S({ cols: Math.round(v) })} /></>}
          </Row>
          <div className="my-2 h-px bg-line" />
          <Row label="Enclosure"><Select value={enc} onChange={setEnc} options={[{ value: "none", label: "none" }, { value: "box", label: "box (aluminium, 3 mm)" }, { value: "l_shape", label: "L-shaped" }]} /></Row>
          <Row label="Cooling plate"><Select value={plate} onChange={setPlate} options={[{ value: "none", label: "none" }, { value: "passive", label: "passive spreader" }, { value: "liquid", label: "liquid loop" }, { value: "fixed_temperature", label: "fixed temperature" }]} /></Row>
          <Row label="Forced-air boundary"><Toggle checked={fan} onChange={setFan} /></Row>
          <Row label="Probes (first / middle / last)"><Toggle checked={sensors} onChange={setSensors} /></Row>
          <Row label="Design name"><input value={name} placeholder="auto" onChange={(ev) => setName(ev.target.value)} className="h-6 w-[200px] rounded border border-line bg-bg-0 px-1.5" /></Row>
        </div>
        <div>
          <div className="mb-1 text-[11px] text-fg-muted">Preview (top view) · {n} cells · {Math.max(slots.length - n, 0)} empty slot(s)</div>
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full rounded border border-line bg-bg-0" data-testid="wizard-preview">
            {e && slots.map((s, i) => {
              const filled = i < n;
              const g = Math.floor(i / spec.parallel);
              const cx = ((s.x - x0) / (x1 - x0)) * W, cy = H - ((s.y - y0) / (y1 - y0)) * H;
              const fill = filled ? (g % 2 ? "#2dd4bf" : "#4aa3ff") : "none";
              return cd?.geometry.shape === "cylindrical" && spec.orientation === "vertical"
                ? <circle key={i} cx={cx} cy={cy} r={(e.dx / 2) * sc} fill={fill} fillOpacity={0.75} stroke={filled ? "none" : "#6b7482"} strokeDasharray="2 2" />
                : <rect key={i} x={cx - (e.dx / 2) * sc} y={cy - (e.dy / 2) * sc} width={e.dx * sc} height={e.dy * sc} fill={fill} fillOpacity={0.75} stroke={filled ? "none" : "#6b7482"} strokeDasharray="2 2" />;
            })}
          </svg>
          {e && <div className="mt-1 text-[11px] text-fg-dim">Cell footprint {(e.dx * 1000).toFixed(1)} × {(e.dy * 1000).toFixed(1)} mm, height {(e.dz * 1000).toFixed(1)} mm. Colours alternate per parallel group.</div>}
          {problems.map((p, i) => <div key={i} className="mt-1 text-[11px] text-warn">{p}</div>)}
          <div className="mt-3 flex flex-col gap-1.5">
            <Button variant="primary" disabled={slots.length < n} onClick={() => create(false)} data-testid="wizard-create">Create as new design variant</Button>
            <Button disabled={slots.length < n} onClick={() => create(true)} data-testid="wizard-replace">Replace current design (undoable)</Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
