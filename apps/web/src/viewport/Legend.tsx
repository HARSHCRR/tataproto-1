// Colour legend for result display modes. Range = whole-run min/max of the solver arrays (auto) or user-fixed.
import { useResults } from "@/store/results";
import { useUI } from "@/store/ui";
import { fmt } from "@/domain/units";
import { NumberField, Toggle } from "@/ui/primitives";
import { autoRange, QUANTITIES } from "./scale";
import { groupColor } from "./colors";
import { useViewDesign } from "./viewDesign";

export function Legend() {
  const display = useUI((s) => s.display);
  const legend = useUI((s) => s.legend);
  const mode = useUI((s) => s.mode);
  const active = useResults((s) => s.active);
  const view = useViewDesign();
  const q = QUANTITIES[display];
  if (display === "topology") {
    const gs = view.design.electrical.groups;
    return (
      <div className="absolute bottom-3 left-3 max-h-[40%] overflow-auto rounded border border-line bg-bg-1/90 p-2 text-[11px] scroll-thin" data-testid="legend">
        <div className="mb-1 font-medium text-fg-muted">Series order (parallel groups)</div>
        {gs.map((g, k) => (
          <div key={g.id} className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: groupColor(k) }} />
            <span>{k + 1}. {g.name}</span><span className="text-fg-dim">· {g.cell_ids.length}P</span></div>
        ))}
        {!gs.length && <div className="text-fg-dim">No groups defined.</div>}
      </div>
    );
  }
  if (!q) return null;
  const has = !!active && (mode === "results" || mode === "compare") && !!active.m[q.key];
  if (!has) {
    return (
      <div className="absolute bottom-3 left-3 rounded border border-line bg-bg-1/90 px-2 py-1.5 text-[11px] text-fg-muted" data-testid="legend">
        {q.label}: no result loaded — open a completed run in Results to colour by solver output.
      </div>
    );
  }
  const [lo, hi] = legend.auto ? autoRange(active!, q) : [legend.min, legend.max];
  return (
    <div className="absolute bottom-3 left-3 flex gap-2 rounded border border-line bg-bg-1/90 p-2 text-[11px]" data-testid="legend">
      <div className="h-[132px] w-3 rounded-sm" style={{ background: q.gradient }} />
      <div className="flex flex-col justify-between">
        <span className="num">{fmt(hi, 2)} {q.unit}</span>
        <div className="flex flex-col gap-1">
          <span className="font-medium text-fg-muted">{q.label}</span>
          <Toggle checked={legend.auto} onChange={(v) => useUI.getState().set({ legend: { auto: v, min: lo, max: hi } })} label="auto range (whole run)" />
          {!legend.auto && (
            <span className="flex items-center gap-1">
              <NumberField width="w-[52px]" value={legend.min} onChange={(v) => useUI.getState().set({ legend: { ...legend, min: v ?? lo } })} />
              –
              <NumberField width="w-[52px]" value={legend.max} onChange={(v) => useUI.getState().set({ legend: { ...legend, max: v ?? hi } })} />
            </span>
          )}
          <span className="text-fg-dim">source: run {active!.runId.slice(0, 6)} · {active!.meta.engine}</span>
        </div>
        <span className="num">{fmt(lo, 2)} {q.unit}</span>
      </div>
    </div>
  );
}
