// Scenario selector shared by Environment and Experiments.
import { Copy, Trash } from "lucide-react";
import { uid } from "@/domain/ids";
import { useProject } from "@/store/project";
import { IconButton, TextField } from "@/ui/primitives";

export function ScenarioBar() {
  const project = useProject((s) => s.project);
  const s = project.scenarios.find((x) => x.id === project.active_scenario_id) ?? project.scenarios[0];
  return (
    <div className="border-b border-line px-2 py-1.5">
      <div className="flex items-center gap-1">
        <select aria-label="Active scenario" data-testid="scenario-select" value={s.id} className="h-7 min-w-0 flex-1 rounded border border-line bg-bg-0 px-1 text-[12px]"
          onChange={(e) => useProject.getState().apply("Switch scenario", (p) => { p.active_scenario_id = e.target.value; }, "meta")}>
          {project.scenarios.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>
        <IconButton label="Duplicate scenario" onClick={() => {
          const c = structuredClone(s);
          c.id = uid("scn"); c.name = `${s.name} (copy)`;
          useProject.getState().apply("Duplicate scenario", (p) => { p.scenarios.push(c); p.active_scenario_id = c.id; }, "meta");
        }}><Copy size={14} /></IconButton>
        <IconButton label="Delete scenario" disabled={project.scenarios.length < 2} onClick={() => {
          if (!confirm(`Delete scenario "${s.name}"?`)) return;
          useProject.getState().apply("Delete scenario", (p) => { p.scenarios = p.scenarios.filter((x) => x.id !== s.id); p.active_scenario_id = p.scenarios[0].id; }, "meta");
        }}><Trash size={14} /></IconButton>
      </div>
      <TextField value={s.name} className="mt-1 w-full" onChange={(v) => useProject.getState().apply("Rename scenario", (p) => { const x = p.scenarios.find((y) => y.id === s.id)!; x.name = v || x.name; }, "scenario")} />
      {s.description && <p className="mt-1 text-[11px] leading-snug text-fg-dim">{s.description}</p>}
    </div>
  );
}
