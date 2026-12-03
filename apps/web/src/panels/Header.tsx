// Top header: project identity, save status, undo/redo, modes, engine, run/cancel, compare, file & export menus.
import * as Menu from "@radix-ui/react-dropdown-menu";
import { ChevronDown, Command, GitCompare, Keyboard, Play, Redo2, SquareStop, Undo2, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { api } from "@/api/client";
import { cloneDesign, newProject } from "@/domain/project";
import { TEMPLATES } from "@/domain/catalog";
import { useBackend } from "@/store/backend";
import { activeDesign, useProject } from "@/store/project";
import { useResults } from "@/store/results";
import { useUI, type Mode } from "@/store/ui";
import { Button, cx, IconButton, Tip } from "@/ui/primitives";
import { saveNow } from "@/app/session";
import { exportProjectJson, importProjectFile, exportReport } from "./exports";

const MODES: { value: Mode; label: string; key: string }[] = [
  { value: "design", label: "Design", key: "Build geometry, cells, cooling hardware" },
  { value: "connections", label: "Connections", key: "Series/parallel topology and interconnects" },
  { value: "environment", label: "Environment", key: "Ambient, boundaries, cooling and scheduled events" },
  { value: "experiments", label: "Experiments", key: "Protocol, BMS, solver and engine" },
  { value: "results", label: "Results", key: "Inspect solver output in 3D and charts" },
  { value: "compare", label: "Compare", key: "Rank runs against constraints; sweeps" },
];

export function MenuItem({ children, onSelect, disabled, testId }: { children: ReactNode; onSelect: () => void; disabled?: boolean; testId?: string }) {
  return (
    <Menu.Item disabled={disabled} onSelect={onSelect} data-testid={testId}
      className="flex h-7 cursor-default select-none items-center gap-2 rounded px-2 text-[12px] outline-none data-[disabled]:opacity-40 data-[highlighted]:bg-bg-3">
      {children}
    </Menu.Item>
  );
}
export function MenuShell({ label, children, testId }: { label: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <Menu.Root modal={false}>
      <Menu.Trigger asChild>
        <button data-testid={testId} className="inline-flex h-7 items-center gap-1 rounded px-2 text-[12px] text-fg-muted hover:bg-bg-3 hover:text-fg data-[state=open]:bg-bg-3">
          {label}<ChevronDown size={12} />
        </button>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Content sideOffset={4} align="start" className="z-50 min-w-[220px] rounded-md border border-line-strong bg-bg-2 p-1 shadow-xl">{children}</Menu.Content>
      </Menu.Portal>
    </Menu.Root>
  );
}
const MenuSep = () => <Menu.Separator className="my-1 h-px bg-line" />;
const MenuLabel = ({ children }: { children: ReactNode }) => <Menu.Label className="px-2 pb-0.5 pt-1.5 text-[10.5px] uppercase tracking-wide text-fg-dim">{children}</Menu.Label>;

export function Header() {
  const project = useProject((s) => s.project);
  const past = useProject((s) => s.past);
  const future = useProject((s) => s.future);
  const saveState = useProject((s) => s.saveState);
  const saveMessage = useProject((s) => s.saveMessage);
  const ui = useUI();
  const online = useBackend((s) => s.online);
  const preflight = useBackend((s) => s.preflight);
  const checking = useBackend((s) => s.checking);
  const runs = useResults((s) => s.runs);
  const active = useResults((s) => s.active);
  const live = runs.filter((r) => (r.status === "queued" || r.status === "running") && !r.sweep_id);
  const errors = preflight?.issues.filter((i) => i.severity === "error") ?? [];
  const canRun = online && preflight && preflight.ok && !checking && preflight.engine === ui.engine;
  const runTip = !online ? "Backend offline — start the API server to simulate." : checking ? "Checking design…" : !preflight ? "Waiting for preflight…"
    : errors.length ? `Fix ${errors.length} blocking issue(s) first (see Validation): ${errors[0].message}` : `Run ${ui.engine === "pack_network" ? "Pack Network (ECM + thermal network)" : "PyBaMM Cell Study"} on the active design & scenario`;

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-line bg-bg-1 px-2" data-testid="header">
      <div className="flex items-center gap-1.5 pr-1">
        <Zap size={16} className="text-accent" />
        <span className="text-[13px] font-semibold tracking-tight">VoltTwin</span>
      </div>
      <MenuShell label="File" testId="menu-file">
        <MenuLabel>New project from template</MenuLabel>
        {TEMPLATES.filter((t) => !t.legacy).map((t) => (
          <MenuItem key={t.id} onSelect={() => { useProject.getState().load(newProject(t.id)); useUI.getState().set({ selection: [], mode: "design" }); }}>{t.name}</MenuItem>
        ))}
        <MenuSep />
        <MenuItem onSelect={() => ui.set({ dialog: "projects" })} testId="menu-open">Open saved project…</MenuItem>
        <MenuItem onSelect={() => void saveNow().then((ok) => ui.notify(ok ? "Project saved." : "Saved locally (backend unavailable).", ok ? "info" : "warn"))}>Save now <span className="ml-auto text-fg-dim">⌘S</span></MenuItem>
        <MenuItem onSelect={() => {
          const p = useProject.getState().project;
          const d = cloneDesign(activeDesign(p));
          useProject.getState().apply("Clone design as variant", (dr) => { dr.designs.push(d); dr.active_design_id = d.id; }, "meta");
          ui.notify(`Created variant "${d.name}". The original is unchanged.`);
        }} testId="menu-clone">Clone design as variant</MenuItem>
        <MenuItem onSelect={() => {
          const p = structuredClone(useProject.getState().project);
          p.id = `proj-${Math.random().toString(36).slice(2, 10)}`; p.name = `${p.name} (copy)`;
          useProject.getState().load(p); ui.notify("Project cloned. Runs stay with the original project.");
        }}>Clone project</MenuItem>
        <MenuSep />
        <MenuItem onSelect={() => exportProjectJson()} testId="menu-export-json">Export project JSON</MenuItem>
        <MenuItem onSelect={() => importProjectFile()} testId="menu-import-json">Import project JSON…</MenuItem>
      </MenuShell>

      <div className="flex min-w-0 items-center gap-1.5">
        <input aria-label="Project name" defaultValue={project.name} key={project.id + project.name}
          onBlur={(e) => e.target.value !== project.name && useProject.getState().apply("Rename project", (p) => { p.name = e.target.value || "Untitled"; }, "meta")}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          className="h-7 w-[180px] min-w-0 truncate rounded border border-transparent bg-transparent px-1.5 text-[12.5px] font-medium hover:border-line focus:border-accent focus:outline-none" />
        <Tip content={saveMessage ?? (saveState === "saved" ? "Saved to the local backend database" : saveState === "local" ? "Saved in this browser; syncing to backend when available" : saveState === "saving" ? "Saving…" : "Save failed")}>
          <span data-testid="save-status" className={cx("text-[11px]", saveState === "error" ? "text-err" : saveState === "saved" ? "text-fg-dim" : "text-fg-muted")}>
            {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : saveState === "local" ? "Saved locally" : "Save error"}
          </span>
        </Tip>
      </div>

      <div className="flex items-center">
        <IconButton label={past.length ? `Undo: ${past[past.length - 1].label} (⌘Z)` : "Nothing to undo"} disabled={!past.length} onClick={() => useProject.getState().undo()} data-testid="undo"><Undo2 size={15} /></IconButton>
        <IconButton label={future.length ? `Redo: ${future[0].label} (⌘⇧Z)` : "Nothing to redo"} disabled={!future.length} onClick={() => useProject.getState().redo()} data-testid="redo"><Redo2 size={15} /></IconButton>
      </div>

      <nav className="mx-auto flex items-center rounded-md border border-line bg-bg-0 p-0.5" role="tablist" aria-label="Workbench mode">
        {MODES.map((m) => (
          <Tip key={m.value} content={m.key} side="bottom">
            <button role="tab" aria-selected={ui.mode === m.value} data-testid={`mode-${m.value}`} onClick={() => ui.set({ mode: m.value })}
              className={cx("h-7 rounded px-2.5 text-[12px] transition-colors", ui.mode === m.value ? "bg-accent-soft text-fg" : "text-fg-muted hover:text-fg")}>
              {m.label}
            </button>
          </Tip>
        ))}
      </nav>

      <div className="flex items-center gap-1.5">
        <select aria-label="Simulation engine" data-testid="engine-select" value={ui.engine} onChange={(e) => ui.set({ engine: e.target.value as any })}
          className="h-7 rounded border border-line bg-bg-0 px-1 text-[12px] outline-none focus:border-accent">
          <option value="pack_network">Pack Network</option>
          <option value="pybamm_cell">PyBaMM Cell Study</option>
        </select>
        {live.length ? (
          <Button variant="danger" onClick={() => live.forEach((r) => void useResults.getState().cancelRun(r.id))} data-testid="cancel-run"
            tip={`${live.length} run(s) in progress — cancel`}>
            <SquareStop size={14} /> Cancel {live[0].progress?.sim_time_s != null ? `(${Math.round(live[0].progress.sim_time_s)} s)` : ""}
          </Button>
        ) : (
          <Button variant="primary" disabled={!canRun} tip={runTip} onClick={() => void useResults.getState().startRun()} data-testid="run">
            <Play size={14} /> Run
          </Button>
        )}
        <Button onClick={() => ui.set({ mode: "compare" })} tip="Compare runs (constraints first, then weighted ranking)"><GitCompare size={14} /> Compare</Button>
        <MenuShell label="Export" testId="menu-export">
          <MenuItem onSelect={() => exportProjectJson()}>Project JSON</MenuItem>
          <MenuSep />
          <MenuLabel>{active ? `Active result · ${active.run.label}` : "Open a result to export it"}</MenuLabel>
          <MenuItem disabled={!active} onSelect={() => active && window.open(api.csvUrl(active.runId), "_blank")} testId="export-csv">Result CSV (time series)</MenuItem>
          <MenuItem disabled={!active} onSelect={() => active && window.open(api.jsonUrl(active.runId), "_blank")}>Result JSON (full)</MenuItem>
          <MenuItem disabled={!active} onSelect={() => active && void exportReport(active.runId)} testId="export-report">Printable HTML report (with viewport image)</MenuItem>
        </MenuShell>
        <IconButton label="Command palette (⌘K)" onClick={() => ui.set({ dialog: "palette" })} data-testid="open-palette"><Command size={15} /></IconButton>
        <IconButton label="Keyboard shortcuts (?)" onClick={() => ui.set({ dialog: "shortcuts" })}><Keyboard size={15} /></IconButton>
        <Tip content={online ? "Backend connected (local FastAPI)" : online === null ? "Connecting to backend…" : "Backend offline — editing works; simulation needs the API server"}>
          <span data-testid="backend-status" className={cx("h-2 w-2 rounded-full", online ? "bg-ok" : online === null ? "bg-fg-dim" : "bg-err")} />
        </Tip>
      </div>
    </header>
  );
}
