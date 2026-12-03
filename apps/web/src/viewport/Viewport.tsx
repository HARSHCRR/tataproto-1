// Viewport container: the canvas plus DOM overlays (toolbar, legend, hover readout, box select, banners).
import { Canvas } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState } from "react";
import { TriangleExclamationPoint, RotateCcw } from "lucide-react";
import type { Design } from "@/api/types";
import { usePlayback, useResults, matrixRowAt, sampleAt } from "@/store/results";
import { useUI } from "@/store/ui";
import { fmt } from "@/domain/units";
import { cellExtents } from "@/domain/layout";
import { Button } from "@/ui/primitives";
import { explodeOffsets } from "./explode";
import { hoverStore, pickState, useHover, useModal, viewportApi } from "./interaction";
import { lastPointer, SceneContent } from "./Scene";
import { Legend } from "./Legend";
import { LabelLayer } from "./labels";
import { ViewportToolbar } from "./Toolbar";
import { useViewDesign } from "./viewDesign";

export function Viewport() {
  const view = useViewDesign();
  const [lost, setLost] = useState(false);
  const [key, setKey] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const box = useBoxSelect(wrap, view.design, view.readOnly);
  const modalReadout = useModal((s) => s.readout);
  const tool = useUI((s) => s.tool);

  return (
    <div ref={wrap} data-testid="viewport" className="relative h-full w-full overflow-hidden bg-viewport select-none"
      style={{ cursor: tool === "measure" ? "crosshair" : tool === "navigate" ? "grab" : "default" }}
      onPointerMove={(e) => { const r = wrap.current!.getBoundingClientRect(); lastPointer.x = e.clientX - r.left; lastPointer.y = e.clientY - r.top; lastPointer.inside = true; }}
      onPointerLeave={() => { lastPointer.inside = false; hoverStore.setState({ id: null }); }}
      onContextMenu={(e) => e.preventDefault()}
      {...box.handlers}>
      {!lost && (
        <Canvas key={key} frameloop="demand" dpr={[1, 2]} gl={{ antialias: true, preserveDrawingBuffer: true, powerPreference: "high-performance" }}
          onCreated={({ gl }) => {
            gl.localClippingEnabled = true;
            gl.domElement.addEventListener("webglcontextlost", (e) => { e.preventDefault(); setLost(true); }, { once: true });
          }}
          onPointerMissed={(e) => {
            if (pickState.suppressClick || e.button !== 0) return;
            const ui = useUI.getState();
            if (ui.tool === "select" && !(e.shiftKey || e.ctrlKey || e.metaKey)) ui.set({ selection: [] });
          }}>
          <SceneContent design={view.design} readOnly={view.readOnly} />
        </Canvas>
      )}
      {lost && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-fg-muted">
          <TriangleExclamationPoint className="text-warn" />
          <div>The 3D graphics context was lost (GPU reset or memory pressure). Your project is unaffected.</div>
          <Button variant="primary" onClick={() => { setLost(false); setKey((k) => k + 1); }}><RotateCcw size={14} /> Restore viewport</Button>
        </div>
      )}
      <LabelLayer />
      <ViewportToolbar />
      <Legend />
      <HoverReadout design={view.design} />
      {box.rect && <div className="pointer-events-none absolute border border-accent bg-accent/10" style={box.rect} data-testid="box-select" />}
      <div className="pointer-events-none absolute left-1/2 top-12 flex -translate-x-1/2 flex-col items-center gap-1.5">
        {view.note && (
          <div data-testid="viewport-banner" className={"pointer-events-auto max-w-[620px] rounded border px-2.5 py-1 text-[11.5px] " + (view.stale ? "border-warn/50 bg-[#2a2113]/90 text-[#f6d39b]" : "border-accent/40 bg-bg-1/90 text-fg-muted")}>
            {view.note}
          </div>
        )}
        {modalReadout && <div data-testid="modal-readout" className="num rounded border border-accent/50 bg-bg-1/95 px-2.5 py-1 text-[11.5px] text-fg">{modalReadout}</div>}
        <ResultTimeBadge />
      </div>
    </div>
  );
}

function ResultTimeBadge() {
  const active = useResults((s) => s.active);
  const mode = useUI((s) => s.mode);
  const display = useUI((s) => s.display);
  const time = usePlayback((s) => s.time);
  if (!active || (mode !== "results" && mode !== "compare") || display === "geometry" || display === "topology" || display === "material") return null;
  const { interpolated } = sampleAt(active.t, time);
  return (
    <div className="num rounded border border-line bg-bg-1/85 px-2 py-0.5 text-[11px] text-fg-muted" data-testid="viewport-time">
      t = {fmt(time, 0)} s {interpolated ? "· linearly interpolated between solver outputs" : "· solver output sample"}
    </div>
  );
}

/** Rectangle selection with LMB drag on the canvas (select tool). Shift adds, Ctrl/Cmd removes. */
function useBoxSelect(wrap: React.RefObject<HTMLDivElement | null>, design: Design, readOnly: boolean) {
  const [rect, setRect] = useState<React.CSSProperties | null>(null);
  const st = useRef<{ x: number; y: number; active: boolean; mod: "replace" | "add" | "remove" } | null>(null);
  const exploded = useUI((s) => s.exploded);
  const offsets = useMemo(() => explodeOffsets(design, exploded), [design, exploded]);
  const handlers = {
    onPointerDownCapture: (e: React.PointerEvent) => {
      const ui = useUI.getState();
      if (e.button !== 0 || e.altKey || ui.tool !== "select" || pickState.transformAxisActive()) return;
      if ((e.target as HTMLElement).tagName !== "CANVAS") return;
      const r = wrap.current!.getBoundingClientRect();
      st.current = { x: e.clientX - r.left, y: e.clientY - r.top, active: false, mod: e.shiftKey ? "add" : e.ctrlKey || e.metaKey ? "remove" : "replace" };
    },
    onPointerMoveCapture: (e: React.PointerEvent) => {
      const s = st.current;
      if (!s) return;
      const r = wrap.current!.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      if (!s.active && Math.hypot(x - s.x, y - s.y) > 5) s.active = true;
      if (s.active) setRect({ left: Math.min(x, s.x), top: Math.min(y, s.y), width: Math.abs(x - s.x), height: Math.abs(y - s.y) });
    },
    onPointerUpCapture: (e: React.PointerEvent) => {
      const s = st.current;
      st.current = null;
      if (!s || !s.active) return;
      setRect(null);
      const r = wrap.current!.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      const x0 = Math.min(x, s.x), x1 = Math.max(x, s.x), y0 = Math.min(y, s.y), y1 = Math.max(y, s.y);
      const ui = useUI.getState();
      const hid = new Set(ui.hidden), iso = ui.isolated ? new Set(ui.isolated) : null;
      const hits: string[] = [];
      for (const c of design.components) {
        if (hid.has(c.id) || (iso && !iso.has(c.id))) continue;
        let p: number[] = c.position;
        if (c.type === "enclosure") continue; // enclosures are selected by click / tree (they would swallow every box)
        if (c.type === "sensor") { const h = design.components.find((x) => x.id === c.attached_to); if (!h) continue; p = h.position; }
        const o = offsets.get(c.id) ?? [0, 0, 0];
        const sp = viewportApi.project([p[0] + o[0], p[1] + o[1], p[2] + o[2]]);
        if (sp && sp[0] >= x0 && sp[0] <= x1 && sp[1] >= y0 && sp[1] <= y1) hits.push(c.id);
      }
      if (readOnly) ui.select(hits);
      else ui.select(hits, s.mod === "replace" ? "replace" : s.mod);
      pickState.suppressClick = true;
      setTimeout(() => (pickState.suppressClick = false), 0);
    },
  };
  useEffect(() => { const up = () => { if (st.current && !st.current.active) st.current = null; }; window.addEventListener("pointerup", up); return () => window.removeEventListener("pointerup", up); }, []);
  return { rect, handlers };
}

/** Hover readout: identity plus — for result display modes — the value at the playback time from the solver arrays. */
function HoverReadout({ design }: { design: Design }) {
  const h = useHover((s) => s);
  const active = useResults((s) => s.active);
  const mode = useUI((s) => s.mode);
  const time = usePlayback((s) => s.time);
  const modal = useModal((s) => s.kind);
  if (!h.id || modal) return null;
  const c = design.components.find((x) => x.id === h.id);
  if (!c) return null;
  const rows: [string, string][] = [];
  const showRes = active && (mode === "results" || mode === "compare");
  if (c.type === "cell") {
    const cd = design.cell_definitions.find((d) => d.id === c.cell_def_id);
    const g = design.electrical.groups.findIndex((x) => x.cell_ids.includes(c.id));
    rows.push(["cell", cd?.name ?? c.cell_def_id], ["group", g >= 0 ? `${design.electrical.groups[g].name} (series #${g + 1})` : "unassigned"]);
    if (cd) { const e = cellExtents(cd); rows.push(["size", `${(e.dx * 1000).toFixed(1)}×${(e.dy * 1000).toFixed(1)}×${(e.dz * 1000).toFixed(1)} mm`]); }
    if (showRes) {
      const k = active!.cellIndex.get(c.id);
      if (k !== undefined) {
        const v = (key: string) => { const mx = active!.m[key]; return mx ? matrixRowAt(mx, active!.t, time)[k] : NaN; };
        rows.push(["T", `${fmt(v("cell_T") - 273.15, 2)} °C`], ["SOC", `${fmt(v("cell_soc") * 100, 1)} %`], ["V", `${fmt(v("cell_V"), 3)} V`],
          ["I", `${fmt(v("cell_I"), 2)} A`], ["Q", `${fmt(v("cell_Q"), 3)} W`]);
      } else rows.push(["result", "no data for this cell id"]);
    }
  } else if (c.type === "sensor") {
    rows.push(["attached to", design.components.find((x) => x.id === c.attached_to)?.name ?? c.attached_to], ["node", c.node], ["used by BMS", c.used_by_bms ? "yes" : "no"]);
    if (showRes) {
      const j = active!.meta.sensor_ids.indexOf(c.id);
      const mx = active!.m.probe_meas;
      if (j >= 0 && mx) rows.push(["measured", `${fmt(matrixRowAt(mx, active!.t, time)[j] - 273.15, 2)} °C`]);
    }
  } else if (c.type === "cooling_plate") {
    rows.push(["mode", c.mode], ["size", c.size.map((s) => (s * 1000).toFixed(1)).join("×") + " mm"]);
    if (showRes) {
      const j = active!.meta.node_ids.indexOf(c.id);
      const mx = active!.m.node_T;
      if (j >= 0 && mx) rows.push(["plate T", `${fmt(matrixRowAt(mx, active!.t, time)[j] - 273.15, 2)} °C`]);
    }
  } else if (c.type === "fan") rows.push(["boundary", `prescribed h = ${c.h_forced_W_m2K} W/m²K`], ["direction", c.direction]);
  else if (c.type === "enclosure") rows.push(["shape", c.shape], ["wall", `${(c.wall_thickness * 1000).toFixed(1)} mm`]);
  const sel = useUI.getState().selection.includes(c.id);
  return (
    <div data-testid="hover-readout" className="pointer-events-none fixed z-30 min-w-[160px] rounded border border-line-strong bg-bg-1/95 px-2 py-1.5 text-[11px] shadow-lg"
      style={{ left: h.x + 14, top: h.y + 12 }}>
      <div className="mb-0.5 font-medium text-fg">{c.name}{sel && <span className="ml-1 text-accent">●</span>}</div>
      {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-3"><span className="text-fg-dim">{k}</span><span className="num text-fg">{v}</span></div>)}
    </div>
  );
}

