// File exports/imports. Imported JSON is parsed as data only (JSON.parse) and validated by the backend schema.
import { api } from "@/api/client";
import type { Project } from "@/api/types";
import { SCHEMA_VERSION } from "@/domain/project";
import { useBackend } from "@/store/backend";
import { useProject } from "@/store/project";
import { useUI } from "@/store/ui";
import { viewportApi } from "@/viewport/interaction";

export function download(name: string, content: string | Blob, type = "application/json") {
  const blob = typeof content === "string" ? new Blob([content], { type }) : content;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
const safe = (s: string) => s.replace(/[^a-z0-9-_]+/gi, "_").slice(0, 60);

export function exportProjectJson() {
  const p = useProject.getState().project;
  download(`${safe(p.name)}.volttwin.json`, JSON.stringify(p, null, 2));
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((res) => {
    const inp = document.createElement("input");
    inp.type = "file"; inp.accept = accept;
    inp.onchange = () => res(inp.files?.[0] ?? null);
    inp.click();
  });
}

export async function importProjectFile() {
  const ui = useUI.getState();
  const f = await pickFile(".json,application/json");
  if (!f) return;
  if (f.size > 20e6) return ui.notify("File too large (limit 20 MB).", "error");
  let raw: unknown;
  try { raw = JSON.parse(await f.text()); } catch { return ui.notify("Not valid JSON.", "error"); }
  const sv = (raw as any)?.schema_version;
  if (sv !== SCHEMA_VERSION) return ui.notify(`Unsupported schema version "${sv ?? "missing"}" (this build reads ${SCHEMA_VERSION}). Nothing was imported.`, "error");
  if (!useBackend.getState().online) return ui.notify("Import needs the backend for full schema validation — start the API server.", "warn");
  try {
    const p: Project = await api.importProject(raw);
    useProject.getState().load(p);
    ui.set({ selection: [], mode: "design" });
    ui.notify(`Imported "${p.name}" (validated against schema ${SCHEMA_VERSION}).`);
  } catch (e: any) {
    ui.notify(`Import rejected: ${e.message}`, "error");
  }
}

export async function exportReport(runId: string, notes = "") {
  const ui = useUI.getState();
  const png = useUI.getState().mode === "results" ? viewportApi.capture() : null;
  try {
    const html = await api.report(runId, png, notes);
    download(`volttwin-report-${runId.slice(0, 8)}.html`, html, "text/html");
  } catch (e: any) {
    ui.notify(`Report failed: ${e.message}`, "error");
  }
}
