// Session wiring: autosave (local + backend), job polling, health polling, preflight on edits.
import { api } from "@/api/client";
import type { Project } from "@/api/types";
import { SCHEMA_VERSION } from "@/domain/project";
import { pollHealth, schedulePreflight, useBackend } from "@/store/backend";
import { useProject } from "@/store/project";
import { useResults } from "@/store/results";
import { useUI } from "@/store/ui";

const LS_KEY = "volttwin:project";

export function restoreLocal(): Project | null {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Project;
    if (p?.schema_version !== SCHEMA_VERSION || !Array.isArray(p.designs) || !p.designs.length) return null;
    return p;
  } catch { return null; }
}

let saveTimer: ReturnType<typeof setTimeout> | null = null;
let remoteTimer: ReturnType<typeof setTimeout> | null = null;

export async function saveNow(): Promise<boolean> {
  const st = useProject.getState();
  try { localStorage.setItem(LS_KEY, JSON.stringify(st.project)); } catch { /* quota */ }
  if (!useBackend.getState().online) { st.setSaveState("local", "Saved in this browser (backend offline)."); return false; }
  st.setSaveState("saving");
  try {
    await api.saveProject(st.project);
    useProject.getState().setSaveState("saved");
    return true;
  } catch (e: any) {
    useProject.getState().setSaveState("error", e.message);
    return false;
  }
}

export function startSession() {
  // autosave + preflight on every project change
  useProject.subscribe((s, p) => {
    if (s.project === p.project) return;
    if (s.project.id !== p.project.id) useResults.getState().set({ active: null, snapshot: null, runs: [], compareIds: [] });
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { try { localStorage.setItem(LS_KEY, JSON.stringify(useProject.getState().project)); } catch { /* ignore */ } }, 400);
    if (remoteTimer) clearTimeout(remoteTimer);
    useProject.getState().saveState !== "saving" && useProject.setState({ saveState: "local" as const });
    remoteTimer = setTimeout(() => void saveNow(), 1500);
    schedulePreflight();
    if (s.project.id !== p.project.id) void useResults.getState().refreshRuns();
  });
  // engine selection changes preflight too
  useUI.subscribe((s, p) => { if (s.engine !== p.engine || s.pybammCellDefId !== p.pybammCellDefId) schedulePreflight(0); });
  // health
  void pollHealth().then(() => { if (useBackend.getState().online) { void useResults.getState().refreshRuns(); void saveNow(); } });
  setInterval(() => void pollHealth(), 5000);
  useBackend.subscribe((s, p) => { if (s.online && !p.online) void useResults.getState().refreshRuns(); });
  // job polling
  setInterval(pollJobs, 900);
}

const notified = new Set<string>();
async function pollJobs() {
  const R = useResults.getState();
  const live = R.runs.filter((r) => r.status === "queued" || r.status === "running");
  if (!live.length || !useBackend.getState().online) return;
  const updated = await Promise.all(live.map((r) => api.getRun(r.id).catch(() => r)));
  const map = new Map(updated.map((r) => [r.id, r]));
  useResults.getState().set({ runs: useResults.getState().runs.map((r) => map.get(r.id) ?? r) });
  for (const r of updated) {
    if (r.status === "queued" || r.status === "running" || notified.has(r.id)) continue;
    notified.add(r.id);
    const ui = useUI.getState();
    if (r.status === "succeeded" || r.status === "terminated_by_limit") {
      ui.notify(`Run "${r.label}" ${r.status === "succeeded" ? "completed" : "stopped at a limit"} — opening results.`, r.status === "succeeded" ? "info" : "warn");
      if (!r.sweep_id) void useResults.getState().openRun(r.id);
    } else if (r.status === "failed") ui.notify(`Run "${r.label}" failed: ${r.error ?? "see Jobs"}`, "error");
    else if (r.status === "cancelled") ui.notify(`Run "${r.label}" cancelled.`, "info");
  }
}
