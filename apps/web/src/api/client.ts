// Thin typed client for the VoltTwin backend. Errors carry user-facing messages only (no server internals).
import type { Design, Engine, PreflightReport, Project, ResultPayload, RunInfo, Scenario } from "./types";

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

async function req<T>(path: string, init: RequestInit = {}, timeoutMs = 20000): Promise<T> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`/api${path}`, { ...init, signal: ctl.signal,
      headers: init.body ? { "Content-Type": "application/json", ...(init.headers ?? {}) } : init.headers });
    if (!r.ok) {
      let msg = `${r.status} ${r.statusText}`;
      try {
        const j = await r.json();
        msg = typeof j.detail === "string" ? j.detail : Array.isArray(j.detail)
          ? j.detail.slice(0, 3).map((d: any) => `${(d.loc ?? []).slice(1).join(".")}: ${d.msg}`).join("; ") : msg;
      } catch { /* not json */ }
      throw new ApiError(r.status, msg);
    }
    const ct = r.headers.get("content-type") ?? "";
    return (ct.includes("json") ? r.json() : r.text()) as Promise<T>;
  } catch (e: any) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(0, e?.name === "AbortError" ? "Backend request timed out." : "Backend unreachable.");
  } finally {
    clearTimeout(timer);
  }
}

const post = <T>(p: string, body: unknown, t?: number) => req<T>(p, { method: "POST", body: JSON.stringify(body) }, t);

export const api = {
  health: () => req<any>("/health", {}, 4000),
  capabilities: () => req<any>("/capabilities"),
  preflight: (design: Design, scenario: Scenario, engine: Engine, cell_def_id: string | null) =>
    post<PreflightReport>("/preflight", { design, scenario, engine, cell_def_id }),
  saveProject: (p: Project) => post<Project>("/projects", p),
  listProjects: () => req<{ id: string; name: string; modified: string }[]>("/projects"),
  getProject: (id: string) => req<Project>(`/projects/${id}`),
  deleteProject: (id: string) => req<any>(`/projects/${id}`, { method: "DELETE" }),
  importProject: (raw: unknown) => post<Project>("/projects/import", raw),
  createRun: (body: { project_id: string | null; engine: Engine; design: Design; scenario: Scenario; label: string | null; sweep_id: null; cell_def_id: string | null }, useCache = true) =>
    post<RunInfo>(`/runs?use_cache=${useCache}`, body, 60000),
  listRuns: (projectId: string) => req<RunInfo[]>(`/runs?project_id=${encodeURIComponent(projectId)}`),
  getRun: (id: string) => req<RunInfo>(`/runs/${id}`),
  cancelRun: (id: string) => req<RunInfo>(`/runs/${id}/cancel`, { method: "POST" }),
  deleteRun: (id: string) => req<any>(`/runs/${id}`, { method: "DELETE" }),
  result: (id: string, maxPoints = 4000) => req<ResultPayload>(`/runs/${id}/result?max_points=${maxPoints}`, {}, 60000),
  snapshot: (id: string) => req<{ design: Design; scenario: Scenario; engine: Engine; cell_def_id: string | null }>(`/runs/${id}/snapshot`),
  report: (id: string, image_png: string | null, notes = "") => post<string>(`/runs/${id}/report`, { image_png, notes }, 60000),
  compare: (body: unknown) => post<any>("/compare", body),
  sweep: (body: unknown) => post<any>("/sweeps", body, 120000),
  getSweep: (id: string) => req<any>(`/sweeps/${id}`),
  listSweeps: (projectId: string) => req<any[]>(`/sweeps?project_id=${encodeURIComponent(projectId)}`),
  cancelSweep: (id: string) => req<any>(`/sweeps/${id}/cancel`, { method: "POST" }),
  csvUrl: (id: string) => `/api/runs/${id}/export.csv`,
  jsonUrl: (id: string) => `/api/runs/${id}/export.json`,
};
