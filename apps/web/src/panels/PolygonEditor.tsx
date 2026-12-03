// Polygon enclosure editor: drag/insert/delete vertices, numeric table, self-intersection rejection,
// apply to the enclosure or populate a cell lattice inside the footprint.
import { Plus, Trash } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { EnclosureComponent } from "@/api/types";
import { allCells, buildDesign } from "@/domain/project";
import { area, ccw, polygonProblems, type Pt } from "@/domain/polygon";
import { lShapeFootprint, makeEnclosure } from "@/domain/layout";
import { U } from "@/domain/units";
import { componentBounds } from "@/store/commands";
import { activeDesign, editDesign, useProject } from "@/store/project";
import { useUI } from "@/store/ui";
import { Button, Dialog, NumberField, Row, Select } from "@/ui/primitives";

const W = 420, H = 320;

export function PolygonEditor() {
  const open = useUI((s) => s.dialog === "polygon");
  const d = useProject((s) => activeDesign(s.project));
  const enc = d.components.find((c): c is EnclosureComponent => c.type === "enclosure");
  const [poly, setPoly] = useState<Pt[]>([]);
  const [snapMm, setSnapMm] = useState(1);
  const [wall, setWall] = useState(0.003);
  const [cellId, setCellId] = useState("demo-18650-nmc");
  const [S, setS] = useState(6);
  const [P, setP] = useState(4);
  const [gap, setGap] = useState(0.002);
  const [kind, setKind] = useState<"rect" | "hex">("hex");
  const cells = useMemo(() => allCells(), []);
  useEffect(() => {
    if (!open) return;
    if (enc) { setPoly(enc.footprint.map(([x, y]) => [x, y] as Pt)); setWall(enc.wall_thickness); }
    else {
      const b = componentBounds(d);
      const m = 0.01;
      setPoly(b ? [[b.min[0] - m, b.min[1] - m], [b.max[0] + m, b.min[1] - m], [b.max[0] + m, b.max[1] + m], [b.min[0] - m, b.max[1] + m]] : [[-0.1, -0.075], [0.1, -0.075], [0.1, 0.075], [-0.1, 0.075]]);
    }
  }, [open]);
  const problems = polygonProblems(poly);
  const xs = poly.map((p) => p[0]), ys = poly.map((p) => p[1]);
  const span = Math.max(Math.max(...xs, 0.05) - Math.min(...xs, -0.05), Math.max(...ys, 0.05) - Math.min(...ys, -0.05)) * 1.3;
  const cx0 = (Math.max(...xs, 0) + Math.min(...xs, 0)) / 2, cy0 = (Math.max(...ys, 0) + Math.min(...ys, 0)) / 2;
  const view = useRef({ cx: cx0, cy: cy0, span });
  if (!dragging.current) view.current = { cx: cx0, cy: cy0, span };
  const v = view.current;
  const sc = Math.min(W, H) / v.span;
  const toS = (p: Pt): [number, number] => [W / 2 + (p[0] - v.cx) * sc, H / 2 - (p[1] - v.cy) * sc];
  const fromS = (x: number, y: number): Pt => {
    const g = snapMm / 1000;
    const wx = v.cx + (x - W / 2) / sc, wy = v.cy - (y - H / 2) / sc;
    return [Math.round(wx / g) * g, Math.round(wy / g) * g];
  };
  const svg = useRef<SVGSVGElement>(null);
  const drag = (i: number) => (e: React.PointerEvent) => {
    e.preventDefault();
    (e.target as Element).setPointerCapture(e.pointerId);
    dragging.current = true;
    const move = (ev: PointerEvent) => {
      const r = svg.current!.getBoundingClientRect();
      const p = fromS(((ev.clientX - r.left) / r.width) * W, ((ev.clientY - r.top) / r.height) * H);
      setPoly((cur) => cur.map((q, j) => (j === i ? p : q)));
    };
    const up = () => { dragging.current = false; window.removeEventListener("pointermove", move); window.removeEventListener("pointerup", up); };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  const cellPts = d.components.filter((c) => c.type === "cell").map((c) => c.position);

  const applyToEnclosure = () => {
    const fp = ccw(poly);
    if (enc) editDesign("Edit enclosure footprint", (dd) => { const e = dd.components.find((c) => c.id === enc.id) as EnclosureComponent; e.footprint = fp; e.shape = "polygon"; e.wall_thickness = wall; e.shape_params = {}; });
    else {
      const b = componentBounds(d);
      const zb = (b?.min[2] ?? 0) - wall, h = (b ? b.max[2] - b.min[2] : 0.07) + 0.012 + 2 * wall;
      editDesign("Add polygon enclosure", (dd) => { dd.components.push(makeEnclosure(fp, "polygon", zb, h, wall, "aluminium_6061")); });
    }
    useUI.getState().set({ dialog: null });
    useUI.getState().notify("Footprint applied. Containment is re-checked by preflight (see Validation).");
  };
  const populate = () => {
    const cd = cells.find((c) => c.id === cellId);
    if (!cd) return;
    try {
      const { design, problems: pr } = buildDesign({
        cell: cd.id, name: `${cd.name.split(" (")[0]} ${S}S${P}P polygon`, polygon: ccw(poly),
        layout: { kind, series: S, parallel: P, gap_mm: gap * 1000, orientation: "vertical", alternate_polarity: false, layers: 1 },
        enclosure: { shape: "polygon", margin_mm: 1, wall_mm: wall * 1000, material: "aluminium_6061", headroom_mm: 10 },
        plate: null, fan: false, sensors: "corners",
      });
      if (pr.length) { useUI.getState().notify(`Cannot populate: ${pr.join(" ")}`, "error"); return; }
      useProject.getState().apply("Populate polygon enclosure", (p) => { p.designs.push(design); p.active_design_id = design.id; }, "meta");
      useUI.getState().set({ dialog: null, selection: [] });
      setTimeout(() => useUI.getState().requestView("frameAll"), 60);
      useUI.getState().notify(`Created ${design.name} with ${S * P} cells inside the polygon (new variant).`);
    } catch (e: any) { useUI.getState().notify(e.message, "error"); }
  };
  const preset = (k: string) => {
    const s = 0.1;
    if (k === "rect") setPoly([[-s, -0.07], [s, -0.07], [s, 0.07], [-s, 0.07]]);
    if (k === "l") setPoly(lShapeFootprint(-s, -0.08, s, 0.08, 0.4));
    if (k === "t") setPoly([[-0.12, 0.02], [-0.04, 0.02], [-0.04, -0.09], [0.04, -0.09], [0.04, 0.02], [0.12, 0.02], [0.12, 0.08], [-0.12, 0.08]]);
    if (k === "hex") setPoly(Array.from({ length: 6 }, (_, i) => [0.09 * Math.cos((i * Math.PI) / 3), 0.09 * Math.sin((i * Math.PI) / 3)] as Pt));
  };
  return (
    <Dialog open={open} onOpenChange={(o) => useUI.getState().set({ dialog: o ? "polygon" : null })} title="Polygon enclosure editor" width="w-[860px]" testId="polygon-editor">
      <div className="grid grid-cols-[440px_1fr] gap-4 p-4">
        <div>
          <svg ref={svg} viewBox={`0 0 ${W} ${H}`} className="w-full touch-none select-none rounded border border-line bg-bg-0" data-testid="polygon-canvas">
            {Array.from({ length: 41 }, (_, i) => { const g = Math.round(v.span / 0.01 / 4) * 0.01 || 0.01; const x = Math.floor((v.cx - v.span) / g) * g + i * g; const [sx] = toS([x, 0]); return <line key={`x${i}`} x1={sx} x2={sx} y1={0} y2={H} stroke="#1b1f26" />; })}
            {Array.from({ length: 41 }, (_, i) => { const g = Math.round(v.span / 0.01 / 4) * 0.01 || 0.01; const y = Math.floor((v.cy - v.span) / g) * g + i * g; const [, sy] = toS([0, y]); return <line key={`y${i}`} y1={sy} y2={sy} x1={0} x2={W} stroke="#1b1f26" />; })}
            {cellPts.map((p, i) => { const [x, y] = toS([p[0], p[1]]); return <circle key={i} cx={x} cy={y} r={2} fill="#4b5563" />; })}
            <polygon points={poly.map((p) => toS(p).join(",")).join(" ")} fill={problems.length ? "rgba(239,68,68,.12)" : "rgba(74,163,255,.12)"} stroke={problems.length ? "#ef4444" : "#4aa3ff"} strokeWidth={1.5} />
            {poly.map((p, i) => {
              const q = poly[(i + 1) % poly.length];
              const [mx, my] = toS([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]);
              return <g key={`m${i}`} className="cursor-copy" onClick={() => setPoly([...poly.slice(0, i + 1), [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], ...poly.slice(i + 1)])}>
                <circle cx={mx} cy={my} r={4} fill="#14171c" stroke="#6b7482" /><text x={mx} y={my + 3} textAnchor="middle" fontSize={8} fill="#9aa3b0">+</text></g>;
            })}
            {poly.map((p, i) => { const [x, y] = toS(p); return <circle key={i} cx={x} cy={y} r={5.5} fill="#e6e9ee" stroke="#0d0f12" className="cursor-move" onPointerDown={drag(i)} onContextMenu={(e) => { e.preventDefault(); if (poly.length > 3) setPoly(poly.filter((_, j) => j !== i)); }} data-testid={`vertex-${i}`} />; })}
          </svg>
          <div className="mt-1 text-[11px] text-fg-dim">Drag vertices · click “+” to insert · right-click a vertex to delete · grey dots = current cells.</div>
          <div className="mt-1 flex items-center gap-1.5 text-[11px]">
            Presets: {[["rect", "rectangle"], ["l", "L"], ["t", "T"], ["hex", "hexagon"]].map(([k, l]) => <Button key={k} size="sm" variant="ghost" onClick={() => preset(k)}>{l}</Button>)}
            <span className="ml-auto">snap</span>
            <Select value={String(snapMm)} onChange={(x) => setSnapMm(+x)} options={[{ value: "0.5", label: "0.5 mm" }, { value: "1", label: "1 mm" }, { value: "5", label: "5 mm" }]} />
          </div>
        </div>
        <div className="flex flex-col">
          <div className="scroll-thin max-h-[200px] overflow-auto rounded border border-line">
            <table className="w-full text-[11.5px]">
              <thead className="sticky top-0 bg-bg-1 text-left text-fg-dim"><tr><th className="px-1.5 font-normal">#</th><th className="font-normal">x</th><th className="font-normal">y</th><th /></tr></thead>
              <tbody>
                {poly.map((p, i) => (
                  <tr key={i}>
                    <td className="num px-1.5 text-fg-dim">{i}</td>
                    <td><NumberField width="w-[64px]" value={p[0]} unit={U.mm} onChange={(x) => x !== null && setPoly(poly.map((q, j) => (j === i ? [x, q[1]] : q)))} /></td>
                    <td><NumberField width="w-[64px]" value={p[1]} unit={U.mm} onChange={(y) => y !== null && setPoly(poly.map((q, j) => (j === i ? [q[0], y] : q)))} /></td>
                    <td><button className="text-fg-dim hover:text-err disabled:opacity-30" disabled={poly.length <= 3} onClick={() => setPoly(poly.filter((_, j) => j !== i))} aria-label="Delete vertex"><Trash size={12} /></button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Button className="mt-1 self-start" size="sm" onClick={() => { const a = poly[poly.length - 1], b = poly[0]; setPoly([...poly, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]]); }}><Plus size={12} /> vertex</Button>
          <div className="mt-2 text-[11.5px]" data-testid="polygon-status">
            {problems.length ? problems.map((p, i) => <div key={i} className="text-err">✗ {p}</div>) : <div className="text-ok">✓ valid simple polygon · area {(Math.abs(area(poly)) * 1e4).toFixed(1)} cm² · {poly.length} vertices</div>}
          </div>
          <Row label="Wall thickness"><NumberField value={wall} unit={U.mm} min={0.0005} max={0.05} onChange={(x) => x && setWall(x)} /></Row>
          <Button variant="primary" className="mt-1" disabled={!!problems.length} onClick={applyToEnclosure} data-testid="polygon-apply">{enc ? "Apply footprint to enclosure" : "Add polygon enclosure"}</Button>
          <div className="mt-3 rounded border border-line p-2">
            <div className="mb-1 text-[11.5px] font-medium">Populate a cell lattice inside (new variant)</div>
            <Row label="Cell"><Select value={cellId} onChange={setCellId} options={cells.map((c) => ({ value: c.id, label: c.name }))} className="max-w-[200px]" /></Row>
            <Row label="S × P"><NumberField width="w-[40px]" value={S} min={1} onChange={(x) => x && setS(Math.round(x))} />×<NumberField width="w-[40px]" value={P} min={1} onChange={(x) => x && setP(Math.round(x))} /></Row>
            <Row label="Packing / gap"><Select value={kind} onChange={setKind} options={[{ value: "hex", label: "hex" }, { value: "rect", label: "rect" }]} /><NumberField width="w-[48px]" value={gap} unit={U.mm} min={0} onChange={(x) => x !== null && setGap(x)} /></Row>
            <Button className="mt-1" disabled={!!problems.length} onClick={populate} data-testid="polygon-populate">Populate {S * P} cells</Button>
            <p className="mt-1 text-[10.5px] text-fg-dim">Slots must clear the inner wall by 1 mm; if the footprint is too small, nothing is created and the shortfall is reported.</p>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
const dragging = { current: false };
