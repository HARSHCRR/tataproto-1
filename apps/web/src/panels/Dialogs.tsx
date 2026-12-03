// Projects browser, command palette, shortcuts help and toasts.
import { Command } from "cmdk";
import { useEffect, useState } from "react";
import { api } from "@/api/client";
import { TEMPLATES } from "@/domain/catalog";
import { cloneDesign, newProject } from "@/domain/project";
import { useBackend } from "@/store/backend";
import { addEnclosure, addFan, addPlate, autoAssign, deleteComponents, duplicateComponents, groupComponents } from "@/store/commands";
import { activeDesign, useProject } from "@/store/project";
import { useResults } from "@/store/results";
import { useUI, type DisplayMode, type Mode } from "@/store/ui";
import { Button, cx, Dialog, Empty } from "@/ui/primitives";
import { SHORTCUTS } from "@/app/hotkeys";
import { saveNow } from "@/app/session";
import { exportProjectJson, importProjectFile, exportReport } from "./exports";

export function ProjectsDialog() {
  const open = useUI((s) => s.dialog === "projects");
  const online = useBackend((s) => s.online);
  const [list, setList] = useState<{ id: string; name: string; modified: string }[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const cur = useProject((s) => s.project.id);
  const refresh = () => api.listProjects().then(setList).catch((e) => setErr(e.message));
  useEffect(() => { if (open && online) void refresh(); }, [open, online]);
  return (
    <Dialog open={open} onOpenChange={(o) => useUI.getState().set({ dialog: o ? "projects" : null })} title="Open project" testId="projects-dialog">
      <div className="p-3">
        {!online ? <Empty>Backend offline — only the project autosaved in this browser is available.</Empty> : err ? <Empty><span className="text-err">{err}</span></Empty> : !list ? <Empty>Loading…</Empty> : (
          <div className="flex flex-col gap-1">
            {list.map((p) => (
              <div key={p.id} className={cx("flex items-center gap-2 rounded border px-2 py-1.5", p.id === cur ? "border-accent" : "border-line")}>
                <div className="min-w-0 flex-1"><div className="truncate text-[12.5px]">{p.name}</div><div className="text-[10.5px] text-fg-dim">modified {new Date(p.modified).toLocaleString()} · {p.id}</div></div>
                <Button size="sm" disabled={p.id === cur} onClick={async () => {
                  await saveNow();
                  try { const pr = await api.getProject(p.id); useProject.getState().load(pr); useUI.getState().set({ dialog: null, selection: [], mode: "design" }); useUI.getState().notify(`Opened "${pr.name}".`); }
                  catch (e: any) { useUI.getState().notify(e.message, "error"); }
                }} data-testid={`open-${p.id}`}>Open</Button>
                <Button size="sm" variant="ghost" disabled={p.id === cur} onClick={async () => { if (confirm(`Delete project "${p.name}" from the local database?`)) { await api.deleteProject(p.id).catch(() => {}); void refresh(); } }}>Delete</Button>
              </div>
            ))}
            {!list.length && <Empty>No saved projects.</Empty>}
          </div>
        )}
      </div>
    </Dialog>
  );
}

export function ShortcutsDialog() {
  const open = useUI((s) => s.dialog === "shortcuts");
  return (
    <Dialog open={open} onOpenChange={(o) => useUI.getState().set({ dialog: o ? "shortcuts" : null })} title="Keyboard & mouse" testId="shortcuts-dialog">
      <table className="m-3 text-[12px]">
        <tbody>{SHORTCUTS.map(([k, v]) => <tr key={k}><td className="num whitespace-nowrap py-0.5 pr-4 text-accent">{k}</td><td className="text-fg-muted">{v}</td></tr>)}</tbody>
      </table>
      <p className="mx-3 mb-3 text-[11px] text-fg-dim">Shortcuts are ignored while typing in a field.</p>
    </Dialog>
  );
}

export function CommandPalette() {
  const open = useUI((s) => s.dialog === "palette");
  const close = () => useUI.getState().set({ dialog: null });
  const run = (fn: () => void) => () => { close(); setTimeout(fn, 0); };
  const ui = useUI.getState;
  const sel = () => useUI.getState().selection;
  const items: { group: string; label: string; fn: () => void; hint?: string }[] = [
    ...(["design", "connections", "environment", "experiments", "results", "compare"] as Mode[]).map((m) => ({ group: "Mode", label: `Go to ${m}`, fn: () => ui().set({ mode: m }) })),
    { group: "Simulation", label: "Run simulation", fn: () => void useResults.getState().startRun(), hint: "▶" },
    { group: "Simulation", label: "Engine: Pack Network", fn: () => ui().set({ engine: "pack_network" }) },
    { group: "Simulation", label: "Engine: PyBaMM Cell Study", fn: () => ui().set({ engine: "pybamm_cell" }) },
    ...(["geometry", "temperature", "soc", "voltage", "current", "heat", "topology", "material"] as DisplayMode[]).map((d) => ({ group: "Display", label: `Display: ${d}`, fn: () => ui().set({ display: d }) })),
    { group: "View", label: "Frame all", fn: () => ui().requestView("frameAll"), hint: "Home" },
    { group: "View", label: "Top view", fn: () => ui().requestView("top"), hint: "7" },
    { group: "View", label: "Front view", fn: () => ui().requestView("front"), hint: "1" },
    { group: "View", label: "Toggle orthographic", fn: () => ui().set({ projection: ui().projection === "persp" ? "ortho" : "persp" }), hint: "5" },
    { group: "View", label: "Toggle exploded view", fn: () => ui().set({ exploded: ui().exploded > 0 ? 0 : 0.5 }) },
    { group: "View", label: "Toggle dimensions", fn: () => ui().set({ showDims: !ui().showDims }) },
    { group: "View", label: "Toggle clipping plane", fn: () => ui().set({ clip: { ...ui().clip, enabled: !ui().clip.enabled } }) },
    { group: "View", label: "Measure tool", fn: () => ui().set({ tool: "measure", measure: [] }), hint: "M" },
    { group: "Edit", label: "Undo", fn: () => useProject.getState().undo(), hint: "⌘Z" },
    { group: "Edit", label: "Redo", fn: () => useProject.getState().redo(), hint: "⌘⇧Z" },
    { group: "Edit", label: "Duplicate selection", fn: () => duplicateComponents(sel()), hint: "⇧D" },
    { group: "Edit", label: "Delete selection", fn: () => deleteComponents(sel()), hint: "Del" },
    { group: "Edit", label: "Group selection as module", fn: () => groupComponents(sel()), hint: "⌘G" },
    { group: "Edit", label: "Select all", fn: () => ui().select(activeDesign(useProject.getState().project).components.map((c) => c.id)), hint: "A" },
    { group: "Build", label: "Assembly wizard…", fn: () => ui().set({ dialog: "wizard" }) },
    { group: "Build", label: "Polygon enclosure editor…", fn: () => ui().set({ dialog: "polygon" }) },
    { group: "Build", label: "Add box enclosure", fn: addEnclosure },
    { group: "Build", label: "Add liquid cooling plate", fn: () => addPlate("liquid") },
    { group: "Build", label: "Add forced-air boundary", fn: addFan },
    { group: "Build", label: "Auto-assign groups (current S×P)", fn: () => { const d = activeDesign(useProject.getState().project); const S = d.electrical.groups.length, P = d.electrical.groups[0]?.cell_ids.length ?? 1; const e = autoAssign(S, P); if (e) ui().notify(e, "warn"); } },
    { group: "Project", label: "Save now", fn: () => void saveNow(), hint: "⌘S" },
    { group: "Project", label: "Open project…", fn: () => ui().set({ dialog: "projects" }) },
    { group: "Project", label: "Clone design as variant", fn: () => { const d = cloneDesign(activeDesign(useProject.getState().project)); useProject.getState().apply("Clone design", (p) => { p.designs.push(d); p.active_design_id = d.id; }, "meta"); } },
    { group: "Project", label: "Export project JSON", fn: exportProjectJson },
    { group: "Project", label: "Import project JSON…", fn: () => void importProjectFile() },
    { group: "Project", label: "Export report for active result", fn: () => { const a = useResults.getState().active; if (a) void exportReport(a.runId); else ui().notify("Open a result first.", "warn"); } },
    ...TEMPLATES.filter((t) => !t.legacy).map((t) => ({ group: "New project", label: `New project: ${t.name}`, fn: () => { useProject.getState().load(newProject(t.id)); ui().set({ selection: [], mode: "design" }); } })),
    { group: "Help", label: "Keyboard shortcuts", fn: () => ui().set({ dialog: "shortcuts" }), hint: "?" },
  ];
  const groups = [...new Set(items.map((i) => i.group))];
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 pt-[12vh]" onMouseDown={close} data-testid="palette">
      <Command label="Command palette" className="w-[560px] overflow-hidden rounded-lg border border-line-strong bg-bg-1 shadow-2xl" onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => { if (e.key === "Escape") close(); }}>
        <Command.Input autoFocus placeholder="Type a command…" className="h-11 w-full border-b border-line bg-transparent px-3 text-[13px] outline-none" />
        <Command.List className="scroll-thin max-h-[52vh] overflow-auto p-1">
          <Command.Empty className="p-3 text-[12px] text-fg-dim">No matching command.</Command.Empty>
          {groups.map((g) => (
            <Command.Group key={g} heading={g} className="[&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:pb-0.5 [&_[cmdk-group-heading]]:pt-2 [&_[cmdk-group-heading]]:text-[10.5px] [&_[cmdk-group-heading]]:uppercase [&_[cmdk-group-heading]]:text-fg-dim">
              {items.filter((i) => i.group === g).map((i) => (
                <Command.Item key={i.label} value={`${g} ${i.label}`} onSelect={run(i.fn)} className="flex h-8 cursor-default items-center rounded px-2 text-[12.5px] data-[selected=true]:bg-accent-soft">
                  <span className="flex-1">{i.label}</span>{i.hint && <span className="num text-fg-dim">{i.hint}</span>}
                </Command.Item>
              ))}
            </Command.Group>
          ))}
        </Command.List>
      </Command>
    </div>
  );
}

export function Toasts() {
  const toast = useUI((s) => s.toast);
  const [shown, setShown] = useState<typeof toast>(null);
  useEffect(() => {
    if (!toast) return;
    setShown(toast);
    const t = setTimeout(() => setShown((s) => (s?.nonce === toast.nonce ? null : s)), toast.kind === "error" ? 9000 : 5000);
    return () => clearTimeout(t);
  }, [toast?.nonce]);
  if (!shown) return null;
  return (
    <div role="status" data-testid="toast" className={cx("fixed bottom-4 left-1/2 z-50 max-w-[640px] -translate-x-1/2 rounded-md border px-3 py-2 text-[12px] shadow-xl",
      shown.kind === "error" ? "border-err/60 bg-[#2a1416] text-[#fecaca]" : shown.kind === "warn" ? "border-warn/60 bg-[#2a2113] text-[#f6d39b]" : "border-line-strong bg-bg-2 text-fg")}
      onClick={() => setShown(null)}>
      {shown.text}
    </div>
  );
}
