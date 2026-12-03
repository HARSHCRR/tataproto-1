"""SQLite persistence for projects, runs and sweeps, plus compressed .npz result files."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
from datetime import datetime, timezone
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
DATA_DIR = Path(os.environ.get("VOLTTWIN_DATA", ROOT / "var"))
MAX_RUNS_RETAINED = int(os.environ.get("VOLTTWIN_MAX_RUNS", "300"))


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Store:
    def __init__(self, data_dir: Path | None = None):
        self.dir = Path(data_dir or os.environ.get("VOLTTWIN_DATA", DATA_DIR))
        self.results = self.dir / "results"
        self.results.mkdir(parents=True, exist_ok=True)
        self.path = self.dir / "volttwin.db"
        self.lock = threading.RLock()
        self.conn = sqlite3.connect(self.path, check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        with self.lock:
            self.conn.executescript(
                """
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS projects (
                    id TEXT PRIMARY KEY, name TEXT, schema_version TEXT, json TEXT, created TEXT, modified TEXT);
                CREATE TABLE IF NOT EXISTS runs (
                    id TEXT PRIMARY KEY, project_id TEXT, sweep_id TEXT, label TEXT, engine TEXT, status TEXT,
                    design_id TEXT, design_name TEXT, design_revision INTEGER, design_hash TEXT,
                    scenario_id TEXT, scenario_name TEXT, scenario_hash TEXT, cell_def_id TEXT,
                    created TEXT, started TEXT, finished TEXT, progress TEXT, error TEXT, summary TEXT,
                    request TEXT, meta TEXT, result_file TEXT);
                CREATE INDEX IF NOT EXISTS runs_project ON runs(project_id);
                CREATE INDEX IF NOT EXISTS runs_hash ON runs(design_hash, scenario_hash, engine);
                CREATE TABLE IF NOT EXISTS sweeps (
                    id TEXT PRIMARY KEY, project_id TEXT, label TEXT, definition TEXT, status TEXT,
                    run_ids TEXT, points TEXT, created TEXT);
                """
            )
            self.conn.commit()

    # ------------------------------------------------------------------ projects
    def save_project(self, pid: str, name: str, schema_version: str, body: dict, created: str):
        with self.lock:
            self.conn.execute(
                "INSERT INTO projects(id,name,schema_version,json,created,modified) VALUES(?,?,?,?,?,?) "
                "ON CONFLICT(id) DO UPDATE SET name=excluded.name, schema_version=excluded.schema_version, "
                "json=excluded.json, modified=excluded.modified",
                (pid, name, schema_version, json.dumps(body), created, now()))
            self.conn.commit()

    def list_projects(self) -> list[dict]:
        with self.lock:
            rows = self.conn.execute("SELECT id,name,schema_version,created,modified FROM projects "
                                     "ORDER BY modified DESC").fetchall()
        return [dict(r) for r in rows]

    def get_project(self, pid: str) -> dict | None:
        with self.lock:
            r = self.conn.execute("SELECT json FROM projects WHERE id=?", (pid,)).fetchone()
        return json.loads(r["json"]) if r else None

    def delete_project(self, pid: str):
        with self.lock:
            self.conn.execute("DELETE FROM projects WHERE id=?", (pid,))
            self.conn.commit()

    # ------------------------------------------------------------------ runs
    def insert_run(self, row: dict):
        cols = ",".join(row.keys())
        q = ",".join("?" for _ in row)
        with self.lock:
            self.conn.execute(f"INSERT INTO runs({cols}) VALUES({q})", tuple(row.values()))
            self.conn.commit()

    def update_run(self, rid: str, **fields):
        if not fields:
            return
        sets = ",".join(f"{k}=?" for k in fields)
        with self.lock:
            self.conn.execute(f"UPDATE runs SET {sets} WHERE id=?", (*fields.values(), rid))
            self.conn.commit()

    def get_run(self, rid: str) -> dict | None:
        with self.lock:
            r = self.conn.execute("SELECT * FROM runs WHERE id=?", (rid,)).fetchone()
        return dict(r) if r else None

    def list_runs(self, project_id: str | None = None, sweep_id: str | None = None, limit: int = 200) -> list[dict]:
        q = "SELECT id,project_id,sweep_id,label,engine,status,design_id,design_name,design_revision,design_hash," \
            "scenario_id,scenario_name,scenario_hash,cell_def_id,created,started,finished,progress,error,summary " \
            "FROM runs"
        args: list = []
        conds = []
        if project_id:
            conds.append("project_id=?")
            args.append(project_id)
        if sweep_id:
            conds.append("sweep_id=?")
            args.append(sweep_id)
        if conds:
            q += " WHERE " + " AND ".join(conds)
        q += " ORDER BY created DESC LIMIT ?"
        args.append(limit)
        with self.lock:
            rows = self.conn.execute(q, args).fetchall()
        return [dict(r) for r in rows]

    def find_cached(self, design_hash: str, scenario_hash: str, engine: str, cell_def_id: str | None) -> dict | None:
        with self.lock:
            r = self.conn.execute(
                "SELECT * FROM runs WHERE design_hash=? AND scenario_hash=? AND engine=? AND "
                "IFNULL(cell_def_id,'')=IFNULL(?, '') AND status IN ('succeeded','terminated_by_limit') AND "
                "result_file IS NOT NULL ORDER BY created DESC LIMIT 1",
                (design_hash, scenario_hash, engine, cell_def_id)).fetchone()
        return dict(r) if r else None

    def mark_interrupted(self) -> int:
        with self.lock:
            cur = self.conn.execute(
                "UPDATE runs SET status='interrupted', error='Backend restarted while this job was queued or "
                "running; no result was produced.', finished=? WHERE status IN ('queued','running')", (now(),))
            self.conn.commit()
            return cur.rowcount

    def delete_run(self, rid: str):
        r = self.get_run(rid)
        with self.lock:
            self.conn.execute("DELETE FROM runs WHERE id=?", (rid,))
            self.conn.commit()
        if r and r.get("result_file"):
            self._maybe_delete_file(r["result_file"])

    def _maybe_delete_file(self, fname: str):
        with self.lock:
            n = self.conn.execute("SELECT COUNT(*) AS n FROM runs WHERE result_file=?", (fname,)).fetchone()["n"]
        if n == 0:
            p = self.results / fname
            if p.exists():
                p.unlink()

    def enforce_retention(self):
        with self.lock:
            rows = self.conn.execute("SELECT id FROM runs ORDER BY created DESC").fetchall()
        for r in rows[MAX_RUNS_RETAINED:]:
            self.delete_run(r["id"])

    # ------------------------------------------------------------------ sweeps
    def insert_sweep(self, sid: str, project_id: str | None, label: str, definition: dict, run_ids: list[str],
                     points: list[dict]):
        with self.lock:
            self.conn.execute("INSERT INTO sweeps(id,project_id,label,definition,status,run_ids,points,created) "
                              "VALUES(?,?,?,?,?,?,?,?)", (sid, project_id, label, json.dumps(definition), "running",
                                                          json.dumps(run_ids), json.dumps(points), now()))
            self.conn.commit()

    def get_sweep(self, sid: str) -> dict | None:
        with self.lock:
            r = self.conn.execute("SELECT * FROM sweeps WHERE id=?", (sid,)).fetchone()
        if not r:
            return None
        d = dict(r)
        d["definition"] = json.loads(d["definition"])
        d["run_ids"] = json.loads(d["run_ids"])
        d["points"] = json.loads(d["points"])
        return d

    def list_sweeps(self, project_id: str | None) -> list[dict]:
        with self.lock:
            rows = self.conn.execute("SELECT id,label,status,created FROM sweeps WHERE IFNULL(project_id,'')="
                                     "IFNULL(?, '') ORDER BY created DESC", (project_id,)).fetchall()
        return [dict(r) for r in rows]

    def update_sweep(self, sid: str, **fields):
        sets = ",".join(f"{k}=?" for k in fields)
        with self.lock:
            self.conn.execute(f"UPDATE sweeps SET {sets} WHERE id=?", (*fields.values(), sid))
            self.conn.commit()


def save_result(path: Path, arrays: dict[str, np.ndarray]):
    np.savez_compressed(path, **arrays)


def load_result(path: Path) -> dict[str, np.ndarray]:
    with np.load(path, allow_pickle=False) as z:
        return {k: z[k] for k in z.files}
