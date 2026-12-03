"""VoltTwin HTTP API (FastAPI). Run: uvicorn volttwin.api.app:app --port 8765"""

from __future__ import annotations

import json
import os
import uuid
from contextlib import asynccontextmanager
from typing import Literal

from fastapi import Body, FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import HTMLResponse, PlainTextResponse, Response
from pydantic import BaseModel, Field, ValidationError

from .. import __version__, data
from ..compare import compare
from ..compiler.compile import compile_design, design_hash, scenario_hash
from ..domain.schemas import (
    SCHEMA_VERSION,
    CellDefinition,
    Design,
    Material,
    PreflightReport,
    Project,
    RunInfo,
    RunProgress,
    RunRequest,
    Scenario,
)
from ..jobs.manager import JobManager
from ..reporting import html_report, result_payload, to_csv
from ..solvers.pybamm_cell import preflight_pybamm, pybamm_available
from ..storage.db import Store, load_result, now
from ..sweeps import MAX_POINTS, PARAMS, apply_param, grid

STATE: dict = {}


@asynccontextmanager
async def lifespan(app: FastAPI):
    store = Store()
    n = store.mark_interrupted()
    STATE["store"] = store
    STATE["jobs"] = JobManager(store, max_workers=int(os.environ.get("VOLTTWIN_WORKERS", "2")))
    STATE["interrupted_on_start"] = n
    yield
    STATE["jobs"].shutdown()


app = FastAPI(title="VoltTwin Studio API", version=__version__, lifespan=lifespan, separate_input_output_schemas=False)
app.add_middleware(CORSMiddleware, allow_origins=["http://localhost:5173", "http://127.0.0.1:5173",
                                                  "http://localhost:4173", "http://127.0.0.1:4173"],
                   allow_methods=["*"], allow_headers=["*"])


def store() -> Store:
    return STATE["store"]


def jobs() -> JobManager:
    return STATE["jobs"]


# ---------------------------------------------------------------------------------------- meta
@app.get("/api/health")
def health():
    ok, ver = pybamm_available()
    return {"status": "ok", "version": __version__, "schema_version": SCHEMA_VERSION,
            "pybamm": ver if ok else None, "workers": jobs().max_workers,
            "interrupted_on_start": STATE.get("interrupted_on_start", 0)}


@app.get("/api/capabilities")
def capabilities():
    ok, ver = pybamm_available()
    cells = data.cells()
    return {
        "schema_version": SCHEMA_VERSION,
        "engines": [
            {"id": "pack_network", "name": "Pack Network", "available": True, "version": __version__,
             "description": "Equivalent-circuit pack model (Rint / 1-RC) with KCL parallel sharing, coupled to a "
                            "transient lumped thermal network, BMS state machine and probes.",
             "electrical_models": ["Rint", "1-RC Thevenin"], "thermal_models": ["one_node", "two_node"]},
            {"id": "pybamm_cell", "name": "PyBaMM Cell Study", "available": ok, "version": ver if ok else None,
             "description": "Cell-level electrochemical simulation with an installed PyBaMM model and a validated "
                            "parameter set.", "models": ["SPM", "SPMe", "DFN"], "thermal": ["isothermal", "lumped"],
             "supported_cells": [{"id": c.id, "name": c.name, "parameter_set": c.pybamm.parameter_set}
                                 for c in cells.values() if c.pybamm.parameter_set]},
        ],
        "extensions_not_available": [
            {"name": "liionpack", "reason": "Not integrated: version compatibility with PyBaMM 26.11 not verified. "
                                            "No substitute engine is labelled as liionpack."},
            {"name": "CFD / solved airflow", "reason": "Out of scope; forced air uses a prescribed h and flow."},
            {"name": "Structural FEA, thermal runaway propagation", "reason": "Out of scope for the core build."},
            {"name": "Arbitrary CAD meshing / GLB-STL simulation", "reason": "Not implemented; no import path."},
            {"name": "Humidity, altitude, weather", "reason": "No implemented model uses them."},
        ],
        "sweep": {"max_points": MAX_POINTS, "parameters": PARAMS},
    }


# ---------------------------------------------------------------------------------------- catalogue
@app.get("/api/catalog/cells", response_model=list[CellDefinition])
def catalog_cells():
    return list(data.cells().values())


@app.get("/api/catalog/materials", response_model=list[Material])
def catalog_materials():
    return list(data.materials().values())


@app.get("/api/catalog/scenarios", response_model=list[Scenario])
def catalog_scenarios():
    return data.scenarios()


@app.get("/api/catalog/templates")
def catalog_templates():
    return data.templates()


# ---------------------------------------------------------------------------------------- projects
@app.get("/api/projects")
def list_projects():
    return store().list_projects()


@app.post("/api/projects", response_model=Project)
def save_project(project: Project):
    if project.schema_version != SCHEMA_VERSION:
        raise HTTPException(409, f"Project schema {project.schema_version} differs from server {SCHEMA_VERSION}.")
    store().save_project(project.id, project.name, project.schema_version, project.model_dump(mode="json"),
                         project.created)
    return project


@app.get("/api/projects/{pid}", response_model=Project)
def get_project(pid: str):
    p = store().get_project(pid)
    if p is None:
        raise HTTPException(404, "Project not found.")
    return Project.model_validate(p)


@app.delete("/api/projects/{pid}")
def delete_project(pid: str):
    store().delete_project(pid)
    return {"ok": True}


def migrate_project(raw: dict) -> dict:
    """Schema migrations. Only 1.0.0 exists; unknown future versions are rejected rather than guessed."""
    v = raw.get("schema_version")
    if v == SCHEMA_VERSION:
        return raw
    raise HTTPException(422, f"Unsupported project schema version '{v}'. This build reads {SCHEMA_VERSION}.")


@app.post("/api/projects/import", response_model=Project)
def import_project(raw: dict = Body(...)):
    raw = migrate_project(raw)
    try:
        return Project.model_validate(raw)
    except ValidationError as exc:
        raise HTTPException(422, f"Invalid project file: {exc.error_count()} validation error(s); first: "
                                 f"{exc.errors()[0]['loc']}: {exc.errors()[0]['msg']}")


# ---------------------------------------------------------------------------------------- preflight
class PreflightRequest(BaseModel):
    design: Design
    scenario: Scenario
    engine: Literal["pack_network", "pybamm_cell"] = "pack_network"
    cell_def_id: str | None = None


@app.post("/api/preflight", response_model=PreflightReport)
def preflight(req: PreflightRequest):
    if req.engine == "pybamm_cell":
        rep, _ = preflight_pybamm(req.design, req.scenario, req.cell_def_id)
        return rep
    return compile_design(req.design, req.scenario).report()


# ---------------------------------------------------------------------------------------- runs
def run_info(r: dict) -> RunInfo:
    prog = json.loads(r["progress"]) if r.get("progress") else {}
    pos = jobs().queue_position(r["id"]) if r["status"] == "queued" else None
    if pos is not None:
        prog["message"] = f"queued (position {pos + 1})"
    return RunInfo(id=r["id"], project_id=r["project_id"], sweep_id=r["sweep_id"], label=r["label"], engine=r["engine"],
                   status=r["status"], design_id=r["design_id"], design_name=r["design_name"],
                   design_revision=r["design_revision"], design_hash=r["design_hash"], scenario_id=r["scenario_id"],
                   scenario_name=r["scenario_name"], scenario_hash=r["scenario_hash"], created=r["created"],
                   started=r["started"], finished=r["finished"], progress=RunProgress(**{
                       k: v for k, v in prog.items() if k in RunProgress.model_fields}),
                   error=r["error"], summary=json.loads(r["summary"]) if r.get("summary") else None)


def create_run(req: RunRequest, use_cache: bool = True) -> RunInfo:
    if req.engine == "pack_network":
        cm = compile_design(req.design, req.scenario)
        if not cm.ok:
            raise HTTPException(422, "Design failed preflight: " + "; ".join(i.message for i in cm.issues
                                                                              if i.severity == "error")[:2000])
        if len(cm.cell_ids) > 2000:
            raise HTTPException(422, "Designs above 2000 cells are outside this build's tested limits.")
    else:
        rep, _ = preflight_pybamm(req.design, req.scenario, req.cell_def_id)
        if not rep.ok:
            raise HTTPException(422, "; ".join(i.message for i in rep.issues if i.severity == "error"))
    dh, sh = design_hash(req.design), scenario_hash(req.scenario)
    rid = uuid.uuid4().hex[:12]
    row = {"id": rid, "project_id": req.project_id, "sweep_id": req.sweep_id, "label": req.label,
           "engine": req.engine, "status": "queued", "design_id": req.design.id, "design_name": req.design.name,
           "design_revision": req.design.revision, "design_hash": dh, "scenario_id": req.scenario.id,
           "scenario_name": req.scenario.name, "scenario_hash": sh, "cell_def_id": req.cell_def_id,
           "created": now(), "request": req.model_dump_json(), "result_file": f"{rid}.npz"}
    cached = store().find_cached(dh, sh, req.engine, req.cell_def_id) if use_cache else None
    if cached:
        row.update(status=cached["status"], started=cached["started"], finished=now(), meta=cached["meta"],
                   summary=cached["summary"], result_file=cached["result_file"], error=cached["error"],
                   progress=json.dumps({"message": f"identical inputs: reused result of run {cached['id']}"}))
        store().insert_run(row)
    else:
        store().insert_run(row)
        jobs().submit(rid, row["request"])
    return run_info(store().get_run(rid))


@app.post("/api/runs", response_model=RunInfo)
def post_run(req: RunRequest, use_cache: bool = Query(True)):
    return create_run(req, use_cache)


@app.get("/api/runs", response_model=list[RunInfo])
def list_runs(project_id: str | None = None, sweep_id: str | None = None):
    return [run_info(r) for r in store().list_runs(project_id, sweep_id)]


def _run_or_404(rid: str) -> dict:
    r = store().get_run(rid)
    if r is None:
        raise HTTPException(404, "Run not found.")
    return r


@app.get("/api/runs/{rid}", response_model=RunInfo)
def get_run(rid: str):
    return run_info(_run_or_404(rid))


@app.post("/api/runs/{rid}/cancel", response_model=RunInfo)
def cancel_run(rid: str):
    r = _run_or_404(rid)
    if r["status"] in ("queued", "running"):
        jobs().cancel(rid)
    return run_info(store().get_run(rid))


@app.delete("/api/runs/{rid}")
def delete_run(rid: str):
    r = _run_or_404(rid)
    if r["status"] in ("queued", "running"):
        raise HTTPException(409, "Cancel the run before deleting it.")
    store().delete_run(rid)
    return {"ok": True}


def _load(r: dict):
    if not r.get("meta"):
        raise HTTPException(409, f"Run has no result (status: {r['status']}).")
    meta = json.loads(r["meta"])
    if not r.get("result_file") or not (store().results / r["result_file"]).exists():
        raise HTTPException(410, "Result arrays are no longer retained.")
    return meta, load_result(store().results / r["result_file"])


@app.get("/api/runs/{rid}/result")
def get_result(rid: str, max_points: int = Query(4000, ge=50, le=50000), t0: float | None = None,
               t1: float | None = None):
    meta, arrays = _load(_run_or_404(rid))
    payload = result_payload(meta, arrays, max_points, t0, t1)
    payload["run"] = run_info(store().get_run(rid)).model_dump()
    return payload


@app.get("/api/runs/{rid}/snapshot")
def get_snapshot(rid: str):
    r = _run_or_404(rid)
    req = json.loads(r["request"])
    return {"design": req["design"], "scenario": req["scenario"], "engine": req["engine"],
            "cell_def_id": req.get("cell_def_id")}


@app.get("/api/runs/{rid}/export.csv", response_class=PlainTextResponse)
def export_csv(rid: str):
    meta, arrays = _load(_run_or_404(rid))
    return Response(to_csv(meta, arrays), media_type="text/csv",
                    headers={"Content-Disposition": f'attachment; filename="volttwin_{rid}.csv"'})


@app.get("/api/runs/{rid}/export.json")
def export_json(rid: str):
    r = _run_or_404(rid)
    meta, arrays = _load(r)
    payload = result_payload(meta, arrays, max_points=10**9)
    payload["inputs"] = json.loads(r["request"])
    return Response(json.dumps(payload), media_type="application/json",
                    headers={"Content-Disposition": f'attachment; filename="volttwin_{rid}.json"'})


class ReportRequest(BaseModel):
    image_png: str | None = Field(default=None, max_length=12_000_000)
    notes: str = Field(default="", max_length=5000)


@app.post("/api/runs/{rid}/report", response_class=HTMLResponse)
def report(rid: str, body: ReportRequest):
    r = _run_or_404(rid)
    meta, _ = _load(r)
    return HTMLResponse(html_report(r, meta, json.loads(r["request"]), body.image_png, body.notes))


# ---------------------------------------------------------------------------------------- compare
class Constraint(BaseModel):
    metric: str
    op: Literal["<=", ">="]
    value: float


class CompareRequest(BaseModel):
    run_ids: list[str] = Field(min_length=1, max_length=12)
    constraints: list[Constraint] = []
    weights: dict[str, float] = {}


@app.post("/api/compare")
def post_compare(req: CompareRequest):
    runs = []
    for rid in req.run_ids:
        r = _run_or_404(rid)
        meta = json.loads(r["meta"]) if r.get("meta") else {}
        runs.append({"id": rid, "label": r["label"], "design_name": r["design_name"], "status": r["status"],
                     "metrics": meta.get("metrics")})
    return compare(runs, [c.model_dump() for c in req.constraints], req.weights)


# ---------------------------------------------------------------------------------------- sweeps
class SweepParam(BaseModel):
    key: str
    values: list[float] = Field(min_length=1, max_length=MAX_POINTS)


class SweepRequest(BaseModel):
    project_id: str | None = None
    label: str = "sweep"
    engine: Literal["pack_network"] = "pack_network"
    design: Design
    scenario: Scenario
    params: list[SweepParam] = Field(min_length=1, max_length=2)


@app.post("/api/sweeps")
def post_sweep(req: SweepRequest):
    try:
        points = grid([p.model_dump() for p in req.params])
    except ValueError as exc:
        raise HTTPException(422, str(exc))
    sid = uuid.uuid4().hex[:12]
    run_ids, pts = [], []
    for pt in points:
        d, s = req.design, req.scenario
        for k, v in pt.items():
            d, s = apply_param(d, s, k, v)
        label = f"{req.label}: " + ", ".join(f"{k}={v:g}" for k, v in pt.items())
        rr = RunRequest(project_id=req.project_id, engine=req.engine, design=d, scenario=s, label=label, sweep_id=sid)
        cm = compile_design(d, s)
        if not cm.ok:
            pts.append({"point": pt, "run_id": None, "infeasible": [i.message for i in cm.issues
                                                                     if i.severity == "error"][:3]})
            continue
        info = create_run(rr)
        run_ids.append(info.id)
        pts.append({"point": pt, "run_id": info.id, "infeasible": None})
    store().insert_sweep(sid, req.project_id, req.label, req.model_dump(mode="json", include={"params", "label"}),
                         run_ids, pts)
    return get_sweep(sid)


@app.get("/api/sweeps")
def list_sweeps(project_id: str | None = None):
    return store().list_sweeps(project_id)


@app.get("/api/sweeps/{sid}")
def get_sweep(sid: str):
    sw = store().get_sweep(sid)
    if sw is None:
        raise HTTPException(404, "Sweep not found.")
    runs = {rid: store().get_run(rid) for rid in sw["run_ids"]}
    out_pts = []
    for p in sw["points"]:
        r = runs.get(p["run_id"]) if p["run_id"] else None
        metrics = json.loads(r["summary"])["metrics"] if r and r.get("summary") else None
        out_pts.append({**p, "status": r["status"] if r else "infeasible_design", "metrics": metrics})
    statuses = [p["status"] for p in out_pts]
    status = "running" if any(s in ("queued", "running") for s in statuses) else "complete"
    if status != sw["status"]:
        store().update_sweep(sid, status=status)
    return {"id": sid, "label": sw["label"], "definition": sw["definition"], "status": status, "points": out_pts,
            "note": "Coarse grid: trends and sensitivities only; no optimum is implied between grid points."}


@app.post("/api/sweeps/{sid}/cancel")
def cancel_sweep(sid: str):
    sw = store().get_sweep(sid)
    if sw is None:
        raise HTTPException(404, "Sweep not found.")
    for rid in sw["run_ids"]:
        r = store().get_run(rid)
        if r and r["status"] in ("queued", "running"):
            jobs().cancel(rid)
    return get_sweep(sid)
