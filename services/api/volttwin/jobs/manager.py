"""Bounded worker-process job manager with real cancellation.

Simulations never run in the web request/event loop. Each job runs in its own spawned process; at most
`max_workers` run concurrently. Cancellation first sets a cooperative flag (checked by the pack solver
between controller intervals, and by the PyBaMM adapter between steps) and terminates the process if it
has not stopped within a grace period, so computation actually stops.
"""

from __future__ import annotations

import json
import multiprocessing as mp
import queue
import re
import sys
import threading
import time
import traceback
from collections import deque
from pathlib import Path

from ..storage.db import Store, now

CANCEL_GRACE_S = 3.0

_PATH_RE = re.compile(r"""(?:[A-Za-z]:\\|/)(?:[^\s'"():,;]+[/\\]){2,}[^\s'"():,;]*""")


def client_message(msg: str | None, limit: int = 600) -> str | None:
    """Error text that is safe to show in the client: absolute file-system paths are redacted, length bounded.
    Full tracebacks are only written to the server log."""
    if msg is None:
        return None
    return _PATH_RE.sub("<path>", msg)[:limit]


def _worker(run_id: str, request_json: str, result_path: str, msgq, cancel_evt):  # pragma: no cover - subprocess
    """Executed in a spawned process."""
    import warnings

    warnings.filterwarnings("ignore")
    try:
        from ..compiler.compile import compile_design
        from ..domain.schemas import RunRequest
        from ..solvers.pack_network import run_pack_network
        from ..storage.db import save_result

        req = RunRequest.model_validate_json(request_json)
        last = [0.0]

        def progress(**kw):
            t = time.monotonic()
            if t - last[0] > 0.25 or kw.get("steps_done") == kw.get("steps_total"):
                last[0] = t
                msgq.put(("progress", run_id, kw))

        cancel = cancel_evt.is_set
        if req.engine == "pack_network":
            cm = compile_design(req.design, req.scenario)
            if not cm.ok:
                msgq.put(("failed", run_id, "Design failed preflight validation: " +
                          "; ".join(i.message for i in cm.issues if i.severity == "error")))
                return
            res = run_pack_network(cm, progress=progress, cancel_check=cancel)
        else:
            from ..solvers.pybamm_cell import run_pybamm

            res = run_pybamm(req.design, req.scenario, req.cell_def_id, progress=progress, cancel_check=cancel)
        if res.arrays:
            save_result(Path(result_path), res.arrays)
        msgq.put(("done", run_id, res.status, res.message, json.dumps(res.meta, default=float),
                  bool(res.arrays)))
    except ValueError as exc:
        msgq.put(("failed", run_id, str(exc)))
    except Exception as exc:
        msgq.put(("failed", run_id, f"{type(exc).__name__}: {exc}", traceback.format_exc(limit=3)))


class JobManager:
    def __init__(self, store: Store, max_workers: int = 2):
        self.store = store
        self.max_workers = max_workers
        self.ctx = mp.get_context("spawn")
        self.msgq = self.ctx.Queue()
        self.pending: deque[str] = deque()
        self.requests: dict[str, str] = {}
        self.active: dict[str, tuple] = {}  # run_id -> (process, cancel_event, cancel_requested_at)
        self.lock = threading.RLock()
        self.stop = threading.Event()
        self.listeners: list = []
        self._threads = [threading.Thread(target=self._dispatch_loop, daemon=True),
                         threading.Thread(target=self._monitor_loop, daemon=True)]
        for t in self._threads:
            t.start()

    def submit(self, run_id: str, request_json: str):
        with self.lock:
            self.requests[run_id] = request_json
            self.pending.append(run_id)

    def cancel(self, run_id: str) -> bool:
        with self.lock:
            if run_id in self.pending:
                self.pending.remove(run_id)
                self.requests.pop(run_id, None)
                self.store.update_run(run_id, status="cancelled", finished=now(),
                                      error="Cancelled before it started.")
                return True
            if run_id in self.active:
                p, evt, _ = self.active[run_id]
                evt.set()
                self.active[run_id] = (p, evt, time.monotonic())
                return True
        return False

    def queue_position(self, run_id: str) -> int | None:
        with self.lock:
            return list(self.pending).index(run_id) if run_id in self.pending else None

    def _dispatch_loop(self):
        while not self.stop.is_set():
            with self.lock:
                while self.pending and len(self.active) < self.max_workers:
                    rid = self.pending.popleft()
                    req = self.requests.pop(rid)
                    evt = self.ctx.Event()
                    r = self.store.get_run(rid)
                    path = str(self.store.results / r["result_file"])
                    p = self.ctx.Process(target=_worker, args=(rid, req, path, self.msgq, evt), daemon=True)
                    p.start()
                    self.active[rid] = (p, evt, None)
                    self.store.update_run(rid, status="running", started=now(),
                                          progress=json.dumps({"message": "worker started"}))
                # grace-period termination for cancellations and dead workers
                for rid, (p, evt, t_cancel) in list(self.active.items()):
                    if t_cancel is not None and p.is_alive() and time.monotonic() - t_cancel > CANCEL_GRACE_S:
                        p.terminate()
                        p.join(1)
                        self._finish(rid, "cancelled", "Cancelled by user (worker terminated).", None, False)
                    elif not p.is_alive() and p.exitcode not in (0, None) and t_cancel is None:
                        # crashed without reporting
                        time.sleep(0.2)
                        if rid in self.active:
                            self._finish(rid, "failed", f"Worker exited unexpectedly (code {p.exitcode}).", None,
                                         False)
            time.sleep(0.1)

    def _monitor_loop(self):
        while not self.stop.is_set():
            try:
                msg = self.msgq.get(timeout=0.2)
            except queue.Empty:
                continue
            except Exception:
                continue
            kind, rid = msg[0], msg[1]
            if kind == "progress":
                self.store.update_run(rid, progress=json.dumps(msg[2]))
            elif kind == "done":
                _, _, status, message, meta_json, has_arrays = msg
                with self.lock:
                    entry = self.active.get(rid)
                if entry and entry[2] is not None and status != "cancelled":
                    pass  # finished before cancellation took effect; keep the honest solver status
                self._finish(rid, status, message, meta_json, has_arrays)
            elif kind == "failed":
                if len(msg) > 3 and msg[3]:
                    print(f"[volttwin] run {rid} failed:\n{msg[3]}", file=sys.stderr, flush=True)
                self._finish(rid, "failed", msg[2], None, False)

    def _finish(self, rid: str, status: str, message: str, meta_json: str | None, has_arrays: bool):
        with self.lock:
            entry = self.active.pop(rid, None)
        if entry:
            p = entry[0]
            p.join(2)
        r = self.store.get_run(rid)
        if r is None or r["status"] in ("succeeded", "failed", "cancelled", "terminated_by_limit"):
            return
        fields = {"status": status, "finished": now(), "error": None if status == "succeeded" else client_message(message)}
        if meta_json:
            meta = json.loads(meta_json)
            fields["meta"] = meta_json
            fields["summary"] = json.dumps({"metrics": meta.get("metrics"), "message": message,
                                            "n_events": len(meta.get("events", []))})
        if not has_arrays:
            fields["result_file"] = None
        self.store.update_run(rid, **fields)
        for fn in self.listeners:
            try:
                fn(rid, status)
            except Exception:
                pass
        self.store.enforce_retention()

    def shutdown(self):
        self.stop.set()
        with self.lock:
            for p, evt, _ in self.active.values():
                evt.set()
                p.terminate()
