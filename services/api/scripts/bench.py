"""Measure compile + Pack Network solve wall time on this machine.

    cd services/api && .venv/bin/python scripts/bench.py

Uses the programmatic builders (same canonical schema as the editor). Numbers are wall-clock seconds for one
run each; they vary with CPU load. Nothing here is cached between cases.
"""

from __future__ import annotations

import platform
import time

from volttwin import data
from volttwin.builders import grid_design, scenario
from volttwin.compiler.compile import compile_design
from volttwin.solvers.pack_network import run_pack_network


def case(label, design, scn):
    t0 = time.perf_counter()
    cm = compile_design(design, scn)
    t1 = time.perf_counter()
    res = run_pack_network(cm)
    t2 = time.perf_counter()
    n_cells = sum(1 for c in design.components if c.type == "cell")
    print(f"| {label} | {n_cells} | {len(cm.nodes)} | {float(res.arrays['t'][-1]):.0f} | "
          f"{t1 - t0:.3f} | {t2 - t1:.2f} | {res.status} |")


def main():
    print(f"Machine: {platform.machine()} · {platform.platform()} · Python {platform.python_version()}\n")
    print("| Case | Cells | Thermal nodes | Simulated s | Compile s | Solve s | Status |")
    print("|---|---|---|---|---|---|---|")
    lab = next(s for s in data.scenarios() if s.id == "lab-ambient")
    case("4S3P LG M50, liquid plate + enclosure, lab protocol (1C dis · rest · CC-CV 0.5C)",
         grid_design("lg-m50-ref", 4, 3, enclosure=True, plate="liquid"), lab)
    dis = scenario([{"id": "d", "kind": "cc", "direction": "discharge", "unit": "C", "value": 1.0, "until": {"max_duration_s": 1200}}])
    case("13S9P illustrative 18650, enclosure, 1C · 1200 s",
         grid_design("demo-18650-nmc", 13, 9, enclosure=True), dis)
    case("15S13P illustrative 18650, enclosure, 1C · 1200 s",
         grid_design("demo-18650-nmc", 15, 13, enclosure=True), dis)
    case("20S12P illustrative 18650, passive plate + enclosure, 1C · 1200 s",
         grid_design("demo-18650-nmc", 20, 12, enclosure=True, plate="passive"), dis)


if __name__ == "__main__":
    main()
