// Floating viewport toolbar: tools, gizmo, snapping, axis locks, views, projection, display mode and view options.
import * as Popover from "@radix-ui/react-dropdown-menu";
import { Box, Camera, Focus, Hand, Maximize, Magnet, MousePointer2, Move3d, Rotate3d, Ruler, Settings2, Square } from "lucide-react";
import type { DisplayMode } from "@/store/ui";
import { useUI } from "@/store/ui";
import { useResults } from "@/store/results";
import { cx, IconButton, NumberField, Select, Toggle } from "@/ui/primitives";
import { U } from "@/domain/units";
import { viewportApi } from "./interaction";

const DISPLAY: { value: DisplayMode; label: string }[] = [
  { value: "geometry", label: "Geometry" },
  { value: "temperature", label: "Temperature" },
  { value: "soc", label: "State of charge" },
  { value: "voltage", label: "Cell voltage" },
  { value: "current", label: "Cell current" },
  { value: "heat", label: "Heat generation" },
  { value: "topology", label: "Electrical topology" },
  { value: "material", label: "Chemistry / material" },
];

const Sep = () => <span className="mx-0.5 h-5 w-px bg-line" />;

export function ViewportToolbar() {
  const ui = useUI();
  const active = useResults((s) => s.active);
  const L = ui.axisLock;
  const toggleAxis = (k: "x" | "y" | "z") => {
    const n = { ...L, [k]: !L[k] };
    if (!n.x && !n.y && !n.z) return;
    ui.set({ axisLock: n });
  };
  return (
    <div className="absolute left-2 right-2 top-2 flex flex-wrap items-center gap-1" data-testid="viewport-toolbar">
      <div className="flex items-center gap-0.5 rounded-md border border-line bg-bg-1/90 p-0.5">
        <IconButton label="Select / box select (LMB drag)" active={ui.tool === "select"} onClick={() => ui.set({ tool: "select" })}><MousePointer2 size={15} /></IconButton>
        <IconButton label="Navigate (LMB orbit). Any tool: MMB orbit, Shift+MMB / RMB pan, wheel zoom, Alt+LMB orbit" active={ui.tool === "navigate"} onClick={() => ui.set({ tool: "navigate" })}><Hand size={15} /></IconButton>
        <IconButton label="Measure (M): click two surface points" active={ui.tool === "measure"} onClick={() => ui.set({ tool: ui.tool === "measure" ? "select" : "measure", measure: [] })} data-testid="tool-measure"><Ruler size={15} /></IconButton>
        <Sep />
        <IconButton label="Move gizmo (G = modal grab)" active={ui.gizmo === "translate"} onClick={() => ui.set({ gizmo: ui.gizmo === "translate" ? null : "translate", tool: "select" })}><Move3d size={15} /></IconButton>
        <IconButton label="Rotate gizmo (R = modal rotate)" active={ui.gizmo === "rotate"} onClick={() => ui.set({ gizmo: ui.gizmo === "rotate" ? null : "rotate", tool: "select" })}><Rotate3d size={15} /></IconButton>
        <IconButton label={`Snapping ${ui.snap ? "on" : "off"} (${ui.snapMm} mm / ${ui.rotSnapDeg}°). Hold Ctrl during G/R to invert.`} active={ui.snap} onClick={() => ui.set({ snap: !ui.snap })}><Magnet size={15} /></IconButton>
        {(["x", "y", "z"] as const).map((k) => (
          <button key={k} onClick={() => toggleAxis(k)} aria-pressed={L[k]} title={`Allow ${k.toUpperCase()} axis`}
            className={cx("h-7 w-6 rounded text-[11px] font-semibold", L[k] ? (k === "x" ? "text-[#e05561]" : k === "y" ? "text-[#6cc070]" : "text-accent") : "text-fg-dim line-through")}>
            {k.toUpperCase()}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-0.5 rounded-md border border-line bg-bg-1/90 p-0.5">
        {([["front", "Front (1)"], ["right", "Right (3)"], ["top", "Top (7)"], ["iso", "Isometric (0)"]] as const).map(([k, l]) => (
          <button key={k} onClick={() => ui.requestView(k)} className="h-7 rounded px-1.5 text-[11px] text-fg-muted hover:bg-bg-3 hover:text-fg" title={l}>{l.split(" ")[0]}</button>
        ))}
        <IconButton label="Frame selection (F)" onClick={() => ui.requestView("frame")}><Focus size={15} /></IconButton>
        <IconButton label="Frame all (Home)" onClick={() => ui.requestView("frameAll")}><Maximize size={15} /></IconButton>
        <IconButton label={ui.projection === "persp" ? "Perspective — switch to orthographic (5)" : "Orthographic — switch to perspective (5)"} onClick={() => ui.set({ projection: ui.projection === "persp" ? "ortho" : "persp" })} data-testid="toggle-projection">
          {ui.projection === "persp" ? <Box size={15} /> : <Square size={15} />}
        </IconButton>
      </div>
      <div className="flex items-center gap-1 rounded-md border border-line bg-bg-1/90 p-0.5 pl-1.5">
        <span className="text-[11px] text-fg-dim">Display</span>
        <Select testId="display-mode" value={ui.display} onChange={(v) => ui.set({ display: v })}
          options={DISPLAY.map((d) => ({ ...d, label: d.label + (["temperature", "soc", "voltage", "current", "heat"].includes(d.value) && !active ? " (needs result)" : "") }))} />
        <ViewOptions />
        <IconButton label="Save viewport as PNG" onClick={() => {
          const url = viewportApi.capture();
          if (!url) return ui.notify("Viewport capture failed.", "error");
          const a = document.createElement("a"); a.href = url; a.download = "volttwin-viewport.png"; a.click();
        }} data-testid="capture-png"><Camera size={15} /></IconButton>
      </div>
    </div>
  );
}

function ViewOptions() {
  const ui = useUI();
  return (
    <Popover.Root modal={false}>
      <Popover.Trigger asChild>
        <button className="inline-flex h-7 w-7 items-center justify-center rounded text-fg-muted hover:bg-bg-3 hover:text-fg" aria-label="View options" data-testid="view-options"><Settings2 size={15} /></button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content sideOffset={6} align="end" className="z-50 w-[260px] rounded-md border border-line-strong bg-bg-2 p-3 text-[12px] shadow-xl"
          onKeyDown={(e) => e.stopPropagation()}>
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">View (presentation only)</div>
          <label className="flex items-center justify-between gap-2 py-1">Exploded
            <input type="range" min={0} max={1} step={0.02} value={ui.exploded} onChange={(e) => ui.set({ exploded: +e.target.value })} data-testid="explode-slider" className="w-32 accent-[var(--color-accent)]" /></label>
          <label className="flex items-center justify-between gap-2 py-1">Enclosure opacity
            <input type="range" min={0} max={1} step={0.02} value={ui.enclosureOpacity} onChange={(e) => ui.set({ enclosureOpacity: +e.target.value })} className="w-32 accent-[var(--color-accent)]" /></label>
          <div className="flex flex-col gap-1.5 py-1">
            <Toggle checked={ui.wireframe} onChange={(v) => ui.set({ wireframe: v })} label="Wireframe" />
            <Toggle checked={ui.showDims} onChange={(v) => ui.set({ showDims: v })} label="Dimensions (selection or all)" testId="toggle-dims" />
            <Toggle checked={ui.showBusbars} onChange={(v) => ui.set({ showBusbars: v })} label="Busbars (from topology)" />
            <Toggle checked={ui.showGrid} onChange={(v) => ui.set({ showGrid: v })} label="Ground grid (10 / 100 mm)" />
            <Toggle checked={ui.clip.enabled} onChange={(v) => ui.set({ clip: { ...ui.clip, enabled: v } })} label="Section / clipping plane" testId="toggle-clip" />
          </div>
          {ui.clip.enabled && (
            <div className="mt-1 flex flex-col gap-1.5 rounded border border-line p-2">
              <div className="flex items-center gap-2">Axis
                <Select value={ui.clip.axis} onChange={(v) => ui.set({ clip: { ...ui.clip, axis: v } })} options={[{ value: "x", label: "X" }, { value: "y", label: "Y" }, { value: "z", label: "Z" }]} />
                <Toggle checked={ui.clip.flip} onChange={(v) => ui.set({ clip: { ...ui.clip, flip: v } })} label="flip" />
              </div>
              <input type="range" min={0} max={1} step={0.01} value={ui.clip.offset} onChange={(e) => ui.set({ clip: { ...ui.clip, offset: +e.target.value } })} className="accent-[var(--color-accent)]" />
            </div>
          )}
          <div className="mt-2 flex items-center justify-between">Snap step
            <span className="flex gap-1"><NumberField width="w-[44px]" value={ui.snapMm / 1000} unit={U.mm} min={0.0001} onChange={(v) => v && ui.set({ snapMm: v * 1000 })} />
              <NumberField width="w-[40px]" value={(ui.rotSnapDeg * Math.PI) / 180} unit={U.deg} min={0.001} onChange={(v) => v && ui.set({ rotSnapDeg: (v * 180) / Math.PI })} /></span>
          </div>
          <p className="mt-2 text-[10.5px] leading-snug text-fg-dim">None of these settings change the physics or invalidate results.</p>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
