"""API, persistence and job-lifecycle tests (spec §20 items 13, 15 and result/export paths)."""

from __future__ import annotations

import os
import tempfile
import time

import pytest
from fastapi.testclient import TestClient

from volttwin import data
from volttwin.builders import grid_design, scenario
from volttwin.domain.schemas import SCHEMA_VERSION, Project


@pytest.fixture(scope="module")
def client():
    tmp = tempfile.mkdtemp(prefix="volttwin_test_")
    os.environ["VOLTTWIN_DATA"] = tmp
    from volttwin.api.app import app

    with TestClient(app) as c:
        yield c


def make_project(design=None, scn=None) -> dict:
    d = design or grid_design(series=3, parallel=2, enclosure=True, plate="liquid")
    s = scn or data.scenarios()[0]
    p = Project(id="p-test", name="API test", created="2026-12-02T00:00:00Z", modified="2026-12-02T00:00:00Z",
                designs=[d], active_design_id=d.id, scenarios=[s], active_scenario_id=s.id)
    return p.model_dump(mode="json")


def wait(client, rid, timeout=120):
    t0 = time.time()
    while time.time() - t0 < timeout:
        r = client.get(f"/api/runs/{rid}").json()
        if r["status"] not in ("queued", "running"):
            return r
        time.sleep(0.2)
    raise AssertionError("run did not finish")


def test_health_and_capabilities(client):
    h = client.get("/api/health").json()
    assert h["status"] == "ok" and h["pybamm"]
    caps = client.get("/api/capabilities").json()
    ids = {e["id"] for e in caps["engines"]}
    assert ids == {"pack_network", "pybamm_cell"}
    assert any(x["name"] == "liionpack" for x in caps["extensions_not_available"])


def test_project_roundtrip_preserves_everything(client):
    body = make_project()
    r = client.post("/api/projects", json=body)
    assert r.status_code == 200, r.text
    back = client.get("/api/projects/p-test").json()
    assert back == body  # IDs, geometry, topology, parameters and schema version preserved exactly
    assert back["schema_version"] == SCHEMA_VERSION


def test_import_rejects_unknown_schema(client):
    body = make_project()
    body["schema_version"] = "9.9.9"
    r = client.post("/api/projects/import", json=body)
    assert r.status_code == 422
    body["schema_version"] = SCHEMA_VERSION
    body["designs"][0]["components"][0]["position"] = ["x", 0, 0]
    r = client.post("/api/projects/import", json=body)
    assert r.status_code == 422


def test_preflight_reports_invalid_design(client):
    d = grid_design(series=2, parallel=2)
    d.components[1].position = list(d.components[0].position)  # overlap
    s = scenario([{"id": "r", "kind": "rest", "duration_s": 10}])
    rep = client.post("/api/preflight", json={"design": d.model_dump(mode="json"),
                                              "scenario": s.model_dump(mode="json")}).json()
    assert not rep["ok"]
    assert any(i["code"] == "E_OVERLAP" for i in rep["issues"])
    r = client.post("/api/runs", json={"design": d.model_dump(mode="json"), "scenario": s.model_dump(mode="json")})
    assert r.status_code == 422


def test_run_lifecycle_result_export_report(client):
    d = grid_design(series=3, parallel=2, enclosure=True, plate="liquid")
    s = scenario([{"id": "a", "kind": "cc", "direction": "discharge", "value": 1.0, "unit": "C",
                   "until": {"max_duration_s": 1200}}])
    req = {"project_id": "p-test", "design": d.model_dump(mode="json"), "scenario": s.model_dump(mode="json"),
           "label": "baseline"}
    info = client.post("/api/runs", json=req, params={"use_cache": False}).json()
    assert info["status"] in ("queued", "running")
    done = wait(client, info["id"])
    assert done["status"] == "succeeded", done
    res = client.get(f"/api/runs/{info['id']}/result").json()
    assert res["meta"]["cell_ids"] == [c.id for c in d.components if c.type == "cell"]
    assert len(res["matrices"]["cell_T"][0]) == 6
    assert res["meta"]["design_hash"] == info["design_hash"]
    csv = client.get(f"/api/runs/{info['id']}/export.csv").text
    assert "T_c00_00_C" in csv and "positive = discharge" in csv
    html = client.post(f"/api/runs/{info['id']}/report", json={"notes": "test"}).text
    assert "Assumptions and limitations" in html and "safety certification" in html
    # identical inputs reuse the cached result
    again = client.post("/api/runs", json=req).json()
    assert again["status"] == "succeeded" and again["id"] != info["id"]
    assert "reused result" in (again["progress"]["message"] or "")
    snap = client.get(f"/api/runs/{info['id']}/snapshot").json()
    assert snap["design"]["components"][0]["id"] == d.components[0].id


def test_cancel_stops_computation(client):
    d = grid_design(cell_id="demo-18650-nmc", series=13, parallel=9, enclosure=True, plate="passive")
    s = scenario([{"id": "p", "kind": "pulse", "direction": "discharge", "high_value": 1.0, "low_value": 0.2,
                   "unit": "C", "t_high_s": 7, "t_low_s": 7, "cycles": 2000}], solver={"output_dt_s": 5})
    info = client.post("/api/runs", json={"design": d.model_dump(mode="json"), "scenario": s.model_dump(mode="json")},
                       params={"use_cache": False}).json()
    t0 = time.time()
    while client.get(f"/api/runs/{info['id']}").json()["status"] != "running":
        assert time.time() - t0 < 30
        time.sleep(0.1)
    time.sleep(1.5)
    client.post(f"/api/runs/{info['id']}/cancel")
    t1 = time.time()
    r = wait(client, info["id"], timeout=15)
    assert r["status"] == "cancelled"
    assert time.time() - t1 < 6
    from volttwin.api.app import STATE
    assert info["id"] not in STATE["jobs"].active  # worker process no longer tracked/alive


def test_compare_constraints_and_ranking(client):
    runs = client.get("/api/runs").json()
    ok = [r["id"] for r in runs if r["status"] == "succeeded"][:2]
    bad = [r["id"] for r in runs if r["status"] == "cancelled"][:1]
    res = client.post("/api/compare", json={"run_ids": ok + bad, "weights": {"T_max_C": 1, "delivered_energy_Wh": 1},
                                            "constraints": [{"metric": "T_max_C", "op": "<=", "value": 80}]}).json()
    rows = {r["run_id"]: r for r in res["rows"]}
    for b in bad:
        assert not rows[b]["feasible"] and rows[b]["reasons"]
    assert all(rows[o]["feasible"] for o in ok)


def test_sweep_bounded_and_runs(client):
    d = grid_design(series=2, parallel=2, plate="liquid")
    s = scenario([{"id": "a", "kind": "cc", "direction": "discharge", "value": 1.0, "unit": "C",
                   "until": {"max_duration_s": 600}}])
    body = {"design": d.model_dump(mode="json"), "scenario": s.model_dump(mode="json"), "label": "sw",
            "params": [{"key": "ambient_C", "values": [15, 25, 35]}, {"key": "coolant_flow", "values": [0.005, 0.05]}]}
    sw = client.post("/api/sweeps", json=body).json()
    assert len(sw["points"]) == 6
    t0 = time.time()
    while sw["status"] != "complete":
        assert time.time() - t0 < 180
        time.sleep(0.5)
        sw = client.get(f"/api/sweeps/{sw['id']}").json()
    tmax = {(p["point"]["ambient_C"], p["point"]["coolant_flow"]): p["metrics"]["T_max_C"] for p in sw["points"]}
    assert tmax[(35, 0.005)] > tmax[(15, 0.005)]
    assert tmax[(25, 0.05)] < tmax[(25, 0.005)] + 1e-6
    too_big = {**body, "params": [{"key": "ambient_C", "values": list(range(6))},
                                  {"key": "external_h", "values": list(range(1, 7))}]}
    assert client.post("/api/sweeps", json=too_big).status_code == 422


def test_client_errors_do_not_leak_server_paths():
    from volttwin.jobs.manager import client_message

    msg = client_message("FileNotFoundError: No such file: '/Users/someone/proj/services/api/var/results/r.npz'")
    assert "/Users" not in msg and "<path>" in msg
    assert "<path>" in client_message(r"OSError at C:\Users\x\data\file.db")
    keep = "Cell c01 is outside the enclosure; 1/2 of cells; h in W/m²K"
    assert client_message(keep) == keep
    assert len(client_message("x" * 5000)) == 600
