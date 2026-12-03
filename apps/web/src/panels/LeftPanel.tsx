// Left panel: design variants, scene tree (synced selection, hide/isolate) and component/cell/template library.
import { Battery, Box, ChevronDown, ChevronRight, Copy, Crosshair, Eye, EyeOff, Fan, Layers, Pentagon, Plus, Thermometer, Trash, WandSparkles } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { CellDefinition, Component, Design } from "@/api/types";
import { allCells, cloneDesign, designFromTemplate } from "@/domain/project";
import { TEMPLATES } from "@/domain/catalog";
import { addCell, addEnclosure, addFan, addHolder, addPlate, addSensor } from "@/store/commands";
import { activeDesign, useProject } from "@/store/project";
import { useUI } from "@/store/ui";
import { Badge, Button, cx, IconButton, Section, StatusBadge, Tabs, Tip } from "@/ui/primitives";
import { groupColor } from "@/viewport/colors";
import { useViewDesign } from "@/viewport/viewDesign";

export function LeftPanel() {
  const [tab, setTab] = useState<"scene" | "library">("scene");
  return (
    <div className="flex h-full flex-col bg-bg-1" data-testid="left-panel">
      <DesignSwitcher />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: "scene", label: "Scene" }, { value: "library", label: "Library" }]} />
      <div className="scroll-thin min-h-0 flex-1 overflow-auto">{tab === "scene" ? <SceneTree /> : <Library />}</div>
    </div>
  );
}

function DesignSwitcher() {
  const project = useProject((s) => s.project);
  const d = activeDesign(project);
  return (
    <div className="flex items-center gap-1 border-b border-line px-2 py-1.5">
      <select aria-label="Active design" data-testid="design-select" value={d.id} className="h-7 min-w-0 flex-1 rounded border border-line bg-bg-0 px-1 text-[12px]"
        onChange={(e) => useProject.getState().apply("Switch design", (p) => { p.active_design_id = e.target.value; }, "meta")}>
        {project.designs.map((x) => <option key={x.id} value={x.id}>{x.name}{project.baseline_design_id === x.id ? " (baseline)" : ""} · rev {x.revision}</option>)}
      </select>
      <IconButton label="Clone as variant" onClick={() => {
        const c = cloneDesign(d);
        useProject.getState().apply("Clone design", (p) => { p.designs.push(c); p.active_design_id = c.id; }, "meta");
      }}><Copy size={14} /></IconButton>
      <IconButton label="Delete this design" disabled={project.designs.length < 2} onClick={() => {
        if (!confirm(`Delete design "${d.name}"? Runs already made keep their own snapshots.`)) return;
        useProject.getState().apply("Delete design", (p) => {
          p.designs = p.designs.filter((x) => x.id !== d.id);
          p.active_design_id = p.designs[0].id;
          if (p.baseline_design_id === d.id) p.baseline_design_id = null;
        }, "meta");
      }}><Trash size={14} /></IconButton>
    </div>
  );
}

const TYPE_ICON: Record<string, ReactNode> = {
  cell: <Battery size={13} />, enclosure: <Box size={13} />, cooling_plate: <Layers size={13} />, fan: <Fan size={13} />,
  sensor: <Thermometer size={13} />, holder: <Layers size={13} />,
};

function TreeRow({ c, depth = 0, color, design, readOnly }: { c: Component; depth?: number; color?: string; design: Design; readOnly: boolean }) {
  const selected = useUI((s) => s.selection.includes(c.id));
  const hidden = useUI((s) => s.hidden.includes(c.id));
  const isolated = useUI((s) => s.isolated);
  const dim = isolated && !isolated.includes(c.id);
  return (
    <div data-testid={`tree-${c.id}`} data-selected={selected}
      className={cx("group flex h-6 cursor-default items-center gap-1.5 pr-1 text-[12px]", selected ? "bg-accent-soft text-fg" : "hover:bg-bg-3", (hidden || dim) && "opacity-45")}
      style={{ paddingLeft: 8 + depth * 14 }}
      onClick={(e) => useUI.getState().select([c.id], readOnly ? "replace" : e.shiftKey ? "add" : e.ctrlKey || e.metaKey ? "toggle" : "replace")}
      onDoubleClick={() => { useUI.getState().select([c.id]); useUI.getState().requestView("frame"); }}>
      <span className="text-fg-dim" style={color ? { color } : undefined}>{TYPE_ICON[c.type]}</span>
      <span className="min-w-0 flex-1 truncate">{c.name}</span>
      {c.type === "cell" && c.polarity === "down" && <span className="text-[10px] text-fg-dim">↓</span>}
      <button className="invisible text-fg-dim hover:text-fg group-hover:visible" aria-label="Isolate" title="Isolate (/)"
        onClick={(e) => { e.stopPropagation(); const ui = useUI.getState(); ui.set({ isolated: ui.isolated?.length === 1 && ui.isolated[0] === c.id ? null : [c.id] }); }}><Crosshair size={12} /></button>
      <button className={cx("text-fg-dim hover:text-fg", !hidden && "invisible group-hover:visible")} aria-label={hidden ? "Show" : "Hide"} title="Hide (H) / Alt+H unhide all"
        onClick={(e) => { e.stopPropagation(); const ui = useUI.getState(); ui.set({ hidden: hidden ? ui.hidden.filter((x) => x !== c.id) : [...ui.hidden, c.id] }); }}>
        {hidden ? <EyeOff size={12} /> : <Eye size={12} />}
      </button>
    </div>
  );
}

function Folder({ label, count, children, defaultOpen = true, color, onSelectAll, right }: { label: ReactNode; count: number; children: ReactNode; defaultOpen?: boolean; color?: string; onSelectAll?: () => void; right?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div>
      <div className="flex h-6 items-center gap-1 px-1.5 text-[11.5px] text-fg-muted hover:bg-bg-2">
        <button onClick={() => setOpen(!open)} className="flex items-center" aria-expanded={open}>{open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</button>
        {color && <span className="h-2 w-2 rounded-sm" style={{ background: color }} />}
        <button className="min-w-0 flex-1 truncate text-left hover:text-fg" onClick={onSelectAll} title="Select all in folder">{label}</button>
        {right}
        <span className="text-fg-dim">{count}</span>
      </div>
      {open && children}
    </div>
  );
}

export function SceneTree() {
  const view = useViewDesign();
  const d = view.design;
  const hiddenCount = useUI((s) => s.hidden.length);
  const isolated = useUI((s) => s.isolated);
  const cells = d.components.filter((c) => c.type === "cell");
  const assigned = new Set(d.electrical.groups.flatMap((g) => g.cell_ids));
  const unassigned = cells.filter((c) => !assigned.has(c.id));
  const byId = new Map(d.components.map((c) => [c.id, c]));
  const others = (t: string) => d.components.filter((c) => c.type === t);
  const big = cells.length > 40;
  const sel = (ids: string[]) => useUI.getState().select(ids);
  return (
    <div className="py-1" data-testid="scene-tree">
      {(hiddenCount > 0 || isolated) && (
        <div className="mx-2 mb-1 flex items-center justify-between rounded border border-line px-2 py-1 text-[11px] text-fg-muted">
          <span>{hiddenCount ? `${hiddenCount} hidden` : ""}{isolated ? `${hiddenCount ? " · " : ""}isolated view` : ""}</span>
          <button className="text-accent" onClick={() => useUI.getState().set({ hidden: [], isolated: null })}>show all</button>
        </div>
      )}
      {view.readOnly && <div className="mx-2 mb-1 rounded border border-warn/40 px-2 py-1 text-[11px] text-warn">Viewing the result's design snapshot (read-only).</div>}
      {d.groups.length > 0 && (
        <Folder label="Modules" count={d.groups.length}>
          {d.groups.map((g) => {
            const members = d.components.filter((c) => c.parent_id === g.id);
            return (
              <Folder key={g.id} label={g.name} count={members.length} defaultOpen={false} onSelectAll={() => sel([g.id])}>
                {members.map((c) => <TreeRow key={c.id} c={c} depth={2} design={d} readOnly={view.readOnly} />)}
              </Folder>
            );
          })}
        </Folder>
      )}
      <Folder label={`Cells · ${d.electrical.groups.length}S`} count={cells.length} onSelectAll={() => sel(cells.map((c) => c.id))}>
        {d.electrical.groups.map((g, k) => (
          <Folder key={g.id} label={`${k + 1}. ${g.name}`} count={g.cell_ids.length} color={groupColor(k)} defaultOpen={!big} onSelectAll={() => sel(g.cell_ids)}>
            {g.cell_ids.map((id) => byId.get(id)).filter(Boolean).map((c) => <TreeRow key={c!.id} c={c!} depth={2} color={groupColor(k)} design={d} readOnly={view.readOnly} />)}
          </Folder>
        ))}
        {unassigned.length > 0 && (
          <Folder label={<span className="text-warn">Unassigned</span>} count={unassigned.length} onSelectAll={() => sel(unassigned.map((c) => c.id))}>
            {unassigned.map((c) => <TreeRow key={c.id} c={c} depth={2} design={d} readOnly={view.readOnly} />)}
          </Folder>
        )}
      </Folder>
      {([["enclosure", "Enclosure"], ["cooling_plate", "Cooling plates"], ["fan", "Forced-air boundaries"], ["sensor", "Temperature probes"], ["holder", "Holders (mass only)"]] as const).map(([t, l]) =>
        others(t).length ? (
          <Folder key={t} label={l} count={others(t).length} onSelectAll={() => sel(others(t).map((c) => c.id))}>
            {others(t).map((c) => <TreeRow key={c.id} c={c} depth={1} design={d} readOnly={view.readOnly} />)}
          </Folder>
        ) : null)}
      {!d.components.length && <div className="p-4 text-center text-[12px] text-fg-dim">Empty design. Use the Library or the Assembly Wizard.</div>}
    </div>
  );
}

function Library() {
  const project = useProject((s) => s.project);
  const d = activeDesign(project);
  const selection = useUI((s) => s.selection);
  const catalog = useMemo(() => allCells(), []);
  const projectCells = d.cell_definitions.filter((c) => !catalog.some((x) => x.id === c.id));
  const cells: CellDefinition[] = [...catalog, ...projectCells];
  const host = selection.length === 1 ? d.components.find((c) => c.id === selection[0]) : null;
  return (
    <div data-testid="library">
      <Section title="Build">
        <div className="grid grid-cols-2 gap-1.5">
          <Button onClick={() => useUI.getState().set({ dialog: "wizard" })} data-testid="open-wizard"><WandSparkles size={13} /> Assembly wizard</Button>
          <Button onClick={() => useUI.getState().set({ dialog: "polygon" })} data-testid="open-polygon"><Pentagon size={13} /> Polygon enclosure</Button>
        </div>
      </Section>
      <Section title="Components">
        <div className="grid grid-cols-2 gap-1.5">
          <Button onClick={addEnclosure}><Plus size={12} /> Box enclosure</Button>
          <Button onClick={() => addPlate("passive")}><Plus size={12} /> Passive plate</Button>
          <Button onClick={() => addPlate("liquid")}><Plus size={12} /> Liquid plate</Button>
          <Button onClick={() => addPlate("fixed_temperature")}><Plus size={12} /> Fixed-T plate</Button>
          <Button onClick={addFan}><Plus size={12} /> Forced air</Button>
          <Button onClick={addHolder}><Plus size={12} /> Holder</Button>
          <Tip content={host && (host.type === "cell" || host.type === "cooling_plate") ? `Attach to ${host.name}` : "Select one cell or plate first"}>
            <span><Button className="w-full" disabled={!host || (host.type !== "cell" && host.type !== "cooling_plate")} onClick={() => host && addSensor(host.id)}><Plus size={12} /> Probe</Button></span>
          </Tip>
        </div>
        <p className="mt-2 text-[10.5px] leading-snug text-fg-dim">Fans are prescribed forced-convection boundaries (h, flow); arrows are schematic, not CFD.</p>
      </Section>
      <Section title="Cells">
        <div className="flex flex-col gap-1.5">
          {cells.map((c) => (
            <div key={c.id} className="rounded border border-line bg-bg-0 p-2" data-testid={`lib-cell-${c.id}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="truncate text-[12px] font-medium">{c.name}</div>
                  <div className="text-[10.5px] text-fg-dim">{c.chemistry} · {c.form_factor} · {c.nominal_capacity_Ah} Ah · {c.nominal_voltage_V} V · {(c.mass_kg * 1000).toFixed(0)} g</div>
                </div>
                <Button size="sm" variant="ghost" onClick={() => addCell(c)} tip="Place one cell (unassigned)"><Plus size={13} /></Button>
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1">
                <StatusBadge status={c.data_status} />
                {c.locked && <Badge>locked spec</Badge>}
                {c.pybamm?.parameter_set && <Badge tone="accent">PyBaMM {c.pybamm.parameter_set}</Badge>}
                <Badge>{c.electrical.model === "rint" ? "Rint" : "1-RC"}</Badge>
              </div>
            </div>
          ))}
        </div>
      </Section>
      <Section title="Templates" defaultOpen={false}>
        <div className="flex flex-col gap-1">
          {TEMPLATES.map((t) => (
            <button key={t.id} className="rounded border border-line bg-bg-0 p-2 text-left hover:border-accent" data-testid={`template-${t.id}`}
              onClick={() => {
                const nd = designFromTemplate(t.id);
                useProject.getState().apply(`Add design from template ${t.name}`, (p) => { p.designs.push(nd); p.active_design_id = nd.id; }, "meta");
                useUI.getState().set({ selection: [] });
                setTimeout(() => useUI.getState().requestView("frameAll"), 50);
              }}>
              <div className="text-[12px] font-medium">{t.name}{t.legacy && <span className="ml-1 text-[10.5px] text-fg-dim">(legacy)</span>}</div>
              <div className="text-[10.5px] leading-snug text-fg-dim">{t.description}</div>
            </button>
          ))}
        </div>
      </Section>
    </div>
  );
}

