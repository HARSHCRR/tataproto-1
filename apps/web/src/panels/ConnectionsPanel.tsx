// Connections mode: series-of-parallel topology editing and interconnect parameters.
import { ArrowDown, ArrowUp, Plus } from "lucide-react";
import { useState } from "react";
import type { CellInstance } from "@/api/types";
import { MATERIALS } from "@/domain/catalog";
import { fmt, U } from "@/domain/units";
import { useBackend } from "@/store/backend";
import { assignToGroup, autoAssign, moveGroup, newGroupFrom, renameGroups, unassignCells } from "@/store/commands";
import { activeDesign, editDesign, useProject } from "@/store/project";
import { useUI } from "@/store/ui";
import { Button, cx, Empty, KV, NumberField, Row, Section, Select } from "@/ui/primitives";
import { groupColor } from "@/viewport/colors";

export function ConnectionsPanel() {
  const d = useProject((s) => activeDesign(s.project));
  const selection = useUI((s) => s.selection);
  const pf = useBackend((s) => s.preflight);
  const cells = d.components.filter((c): c is CellInstance => c.type === "cell");
  const selCells = selection.filter((id) => cells.some((c) => c.id === id));
  const assigned = new Set(d.electrical.groups.flatMap((g) => g.cell_ids));
  const unassigned = cells.filter((c) => !assigned.has(c.id));
  const [S, setS] = useState(Math.max(1, d.electrical.groups.length));
  const [P, setP] = useState(Math.max(1, d.electrical.groups[0]?.cell_ids.length ?? 1));
  const [axis, setAxis] = useState<"x" | "y">("y");
  const ic = d.electrical.interconnect;
  const elecIssues = pf?.issues.filter((i) => /GROUP|CELL|POLARITY|CHEM|PARALLEL|UNASSIGNED|SERIES|DUPLICATE|TOPOLOGY/.test(i.code)) ?? [];
  const s = pf?.summary;

  return (
    <div className="scroll-thin h-full overflow-auto" data-testid="connections-panel">
      <Section title="Pack topology">
        <KV k="Architecture" v="series of parallel groups" tip="List order = series order (group 1 at pack negative)." />
        {s && <>
          <KV k="Configuration" v={`${s.n_series}S ${[...new Set(s.n_parallel)].join("/")}P`} />
          <KV k="Nominal" v={`${fmt(s.nominal_voltage_V, 1, "V")} · ${fmt(s.nominal_capacity_Ah, 2, "Ah")}`} />
          <KV k="DC resistance" v={fmt(s.pack_resistance_ohm != null ? s.pack_resistance_ohm * 1000 : null, 1, "mΩ")} />
        </>}
        {elecIssues.map((i, k) => (
          <div key={k} className={cx("mt-1 rounded border px-2 py-1 text-[11px]", i.severity === "error" ? "border-err/50 text-err" : "border-warn/50 text-warn")}
            onClick={() => i.component_ids.length && useUI.getState().select(i.component_ids)}>{i.message}</div>
        ))}
      </Section>
      <Section title="Selection">
        <div className="mb-1.5 text-[11.5px] text-fg-muted">{selCells.length ? `${selCells.length} cell(s) selected` : "Select cells in the viewport (box select) or tree."}</div>
        <div className="flex flex-wrap gap-1.5">
          <Button disabled={!selCells.length} onClick={() => newGroupFrom(selCells)} data-testid="new-group"><Plus size={12} /> New group from selection</Button>
          <Button disabled={!selCells.length} onClick={() => unassignCells(selCells)}>Unassign</Button>
        </div>
      </Section>
      <Section title={`Parallel groups (series order) · ${d.electrical.groups.length}`} right={<button className="text-[11px] text-accent" onClick={renameGroups}>renumber</button>}>
        <div className="flex flex-col gap-1" data-testid="group-list">
          {d.electrical.groups.map((g, k) => (
            <div key={g.id} className="flex items-center gap-1.5 rounded border border-line bg-bg-0 px-1.5 py-1">
              <span className="h-3 w-3 shrink-0 rounded-sm" style={{ background: groupColor(k) }} />
              <button className="min-w-0 flex-1 truncate text-left text-[12px] hover:text-accent" onClick={() => useUI.getState().select(g.cell_ids)} title="Select group cells">
                {k + 1}. {g.name} <span className="text-fg-dim">· {g.cell_ids.length}P</span>
              </button>
              <Button size="sm" variant="ghost" disabled={!selCells.length} onClick={() => assignToGroup(selCells, g.id)} tip="Move selected cells into this group">assign</Button>
              <button className="text-fg-dim hover:text-fg disabled:opacity-30" disabled={k === 0} onClick={() => moveGroup(g.id, -1)} aria-label="Move up"><ArrowUp size={13} /></button>
              <button className="text-fg-dim hover:text-fg disabled:opacity-30" disabled={k === d.electrical.groups.length - 1} onClick={() => moveGroup(g.id, 1)} aria-label="Move down"><ArrowDown size={13} /></button>
            </div>
          ))}
          {!d.electrical.groups.length && <Empty>No groups yet.</Empty>}
          {unassigned.length > 0 && (
            <button className="rounded border border-warn/50 px-2 py-1 text-left text-[11.5px] text-warn" onClick={() => useUI.getState().select(unassigned.map((c) => c.id))}>
              {unassigned.length} unassigned cell(s) — click to select
            </button>
          )}
        </div>
      </Section>
      <Section title="Auto-assign">
        <div className="flex items-center gap-1.5">
          <NumberField width="w-[40px]" value={S} min={1} onChange={(v) => v && setS(Math.round(v))} /> S
          <NumberField width="w-[40px]" value={P} min={1} onChange={(v) => v && setP(Math.round(v))} /> P
          <span className="text-fg-dim">rows along</span>
          <Select value={axis} onChange={setAxis} options={[{ value: "y", label: "Y" }, { value: "x", label: "X" }]} />
        </div>
        <div className="mt-1.5 flex items-center gap-2">
          <Button onClick={() => { const err = autoAssign(S, P, axis); if (err) useUI.getState().notify(err, "warn"); }} data-testid="auto-assign">Assign {S * P} cells</Button>
          <span className="text-[11px] text-fg-dim">{cells.length} cells in design</span>
        </div>
        <p className="mt-1 text-[10.5px] text-fg-dim">Spatial serpentine order; replaces all groups (undoable).</p>
      </Section>
      <Section title="Interconnect">
        <Row label="Busbar material"><Select value={ic.busbar_material_id} onChange={(v) => editDesign("Busbar material", (x) => { x.electrical.interconnect.busbar_material_id = v; })}
          options={MATERIALS.filter((m) => m.electrical_resistivity_ohm_m).map((m) => ({ value: m.id, label: m.name }))} /></Row>
        <Row label="Busbar width"><NumberField value={ic.busbar_width_m} unit={U.mm} min={0.0005} onChange={(v) => v && editDesign("Busbar width", (x) => { x.electrical.interconnect.busbar_width_m = v; })} /></Row>
        <Row label="Busbar thickness"><NumberField value={ic.busbar_thickness_m} unit={U.mm} min={0.00005} onChange={(v) => v && editDesign("Busbar thickness", (x) => { x.electrical.interconnect.busbar_thickness_m = v; })} /></Row>
        <Row label="Tab/weld R per cell" tip="In each cell's branch inside its parallel group."><NumberField value={ic.cell_tab_resistance_ohm} unit={U.mOhm} min={0} onChange={(v) => v !== null && editDesign("Tab resistance", (x) => { x.electrical.interconnect.cell_tab_resistance_ohm = v; })} /></Row>
        <Row label="Pack lead R (total)"><NumberField value={ic.lead_resistance_ohm} unit={U.mOhm} min={0} onChange={(v) => v !== null && editDesign("Lead resistance", (x) => { x.electrical.interconnect.lead_resistance_ohm = v; })} /></Row>
        <p className="mt-1 text-[10.5px] leading-snug text-fg-dim">Series links: R = ρ·L/A with L = distance between adjacent group centroids. Joule heat in links is deposited into the cells of the two groups. Busbars in the viewport are drawn from this topology, not from geometry contact.</p>
      </Section>
      <Section title="Cell-to-cell variation" defaultOpen={false}>
        <Row label="Enabled"><input type="checkbox" checked={d.variation.enabled} onChange={(e) => editDesign("Variation", (x) => { x.variation.enabled = e.target.checked; })} /></Row>
        <Row label="Capacity σ"><NumberField value={d.variation.capacity_sigma_frac} unit={U.pct} min={0} max={0.2} onChange={(v) => v !== null && editDesign("Capacity σ", (x) => { x.variation.capacity_sigma_frac = v; })} /></Row>
        <Row label="R0 σ"><NumberField value={d.variation.r0_sigma_frac} unit={U.pct} min={0} max={0.5} onChange={(v) => v !== null && editDesign("R0 σ", (x) => { x.variation.r0_sigma_frac = v; })} /></Row>
        <Row label="Seed"><NumberField value={d.variation.seed} onChange={(v) => v !== null && editDesign("Variation seed", (x) => { x.variation.seed = Math.round(v); })} /></Row>
        <p className="text-[10.5px] text-fg-dim">Deterministic (seeded) Gaussian scatter, assigned by stable cell id.</p>
      </Section>
    </div>
  );
}
