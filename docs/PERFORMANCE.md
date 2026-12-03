# Measured performance

All numbers were measured on one machine on 2026-12-02. They change with hardware, browser, display scaling and load, so treat them as a reference point rather than a guarantee.

**Machine:** Apple M3, 8 GB RAM, macOS 26.5, Python 3.14.4, PyBaMM 26.11.0.1, NumPy 2.5.5, SciPy 1.18.1, Chromium 159 (Playwright).

## Pack Network solver (backend, one process)

Reproduce with `cd services/api && .venv/bin/python scripts/bench.py`. Each case is a single cold run (compile + solve).

| Case | Cells | Thermal nodes | Simulated s | Compile s | Solve s | Status |
|---|---|---|---|---|---|---|
| 4S3P LG M50, liquid plate + enclosure, lab protocol (1C dis · rest · CC-CV 0.5C) | 12 | 20 | 10 881 | 0.003 | 1.79 | succeeded |
| 13S9P illustrative 18650, enclosure, 1C · 1200 s | 117 | 124 | 1200 | 0.017 | 0.25 | succeeded |
| 15S13P illustrative 18650, enclosure, 1C · 1200 s | 195 | 202 | 1200 | 0.030 | 0.38 | succeeded |
| 20S12P illustrative 18650, passive plate + enclosure, 1C · 1200 s | 240 | 248 | 1200 | 0.103 | 0.53 | succeeded |

Defaults: BDF, rtol 1e-5, atol 1e-6, one-node cells. The 3-hour protocol takes longer than the 240-cell case because CC-CV taper and the rest step need many short controller intervals. The two-node cell option doubles the cell thermal states.

## Runs through the UI (worker process + polling)

These are from the e2e walkthrough database. They include process spawn, compile, solve, `.npz` write and the 900 ms polling interval:

| Run | Engine | Solver wall s | Click Run → result open |
|---|---|---|---|
| Sample 4S3P, lab protocol | Pack Network | 2.9 | 3.3–4.8 s |
| Passive-plate clone, lab protocol (BMS cutoff) | Pack Network | 2.0 | ~4 s |
| 5S4P forced air, fan failure, 1C | Pack Network | 0.6 | ~3 s |
| LG M50 hot ambient 1C, SPMe lumped | PyBaMM | 0.46 (model build + solve; the PyBaMM import in the worker comes before this) | ~3 s |

Preflight (compile without solving) is debounced on the client. Its server cost is the compile column above; the HTTP round trip was not measured separately.

## Viewport (Chromium, GPU via ANGLE Metal, 1440×900, DPR 1)

Measured with `perf.mjs` (a Playwright script). "Render" is `renderer.render()` followed by `gl.finish()`, timed over 60 frames after warm-up. The orbit column counts frames actually drawn by the on-demand render loop while an automated middle-button drag moved across the viewport. That figure is bounded by the pointer event rate in headless mode, so it is not a vsync-limited display measurement.

| Scene | Cells | Render mean ms | Render p95 ms | Draw calls | Triangles | Orbit drag | Click → selected |
|---|---|---|---|---|---|---|---|
| Sample 4S3P M50 + plate + enclosure | 12 | 0.39 | 1.20 | 38 | 10k | 180 frames / 1.52 s (119/s) | 81 ms |
| Legacy 15S13P 18650 | 195 | 0.41 | 0.70 | 69 | 133k | 180 frames / 1.51 s (119/s) | 59 ms |
| Wizard 30S20P 18650 | 600 | 0.51 | 1.10 | 116 | 407k | 180 frames / 1.50 s (120/s) | 52 ms |
| Wizard 50S20P 18650 | 1000 | 0.61 | 1.10 | 176 | 677k | 180 frames / 1.52 s (119/s) | 51 ms |

Why this scales well:
- Cells are drawn with one `InstancedMesh` per part (body, + terminal, − terminal, ring) per cell definition.
- Geometry and materials are reused.
- The canvas renders on demand (`frameloop="demand"`), so an idle viewport draws nothing.
- Playback writes instance colours directly, without a React re-render per frame.

Draw calls grow with cell count because each busbar segment and label is drawn separately.

Not measured: a Retina display at DPR 2 (four times the fragment work), discrete or low-end integrated GPUs, Firefox and Safari. The automated tests run on SwiftShader (software WebGL), which is far slower; it is used only for correctness checks.

## Limits that bound runtime

- `max_sim_time_s` is 6 h and `max_wall_time_s` is 300 s by default, both per scenario.
- At most 2 concurrent workers.
- Sweeps are capped at 25 points.
- Results are decimated to at most 4000 points per request, keeping extrema.
- The newest 300 runs are retained.
