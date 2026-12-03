"""Result serialisation: extremum-preserving downsampling, CSV export and the printable HTML report."""

from __future__ import annotations

import csv
import html
import io
import json
import math

import numpy as np

PACK_SERIES = ["t", "I_req", "I_act", "V_pack", "P_pack", "soc_mean", "soc_min", "soc_max", "T_cell_max", "T_cell_min",
               "T_cell_mean", "V_cell_min", "V_cell_max", "Q_gen", "Q_coolant", "Q_air", "T_ambient", "bms_state",
               "derate", "step_index", "E_delivered_Wh", "E_net_Wh", "charge_Ah", "Q_ohmic", "Q_irreversible",
               "Q_reversible"]
MATRIX_SERIES = ["cell_T", "cell_soc", "cell_I", "cell_V", "cell_Q", "node_T", "group_V", "probe_true", "probe_meas",
                 "loop_outlet_T", "fan_outlet_T"]
GUARDS = [("T_cell_max", "max"), ("T_cell_min", "min"), ("V_cell_min", "min"), ("V_cell_max", "max"),
          ("I_act", "both"), ("bms_state", "max")]


def select_indices(arrays: dict, max_points: int, t0: float | None = None, t1: float | None = None,
                   must_times: list[float] | None = None) -> np.ndarray:
    """Indices to send. Never drops: first/last, step boundaries, event times, or per-bucket extrema of guard series."""
    t = arrays["t"]
    m = np.ones(len(t), bool)
    if t0 is not None:
        m &= t >= t0
    if t1 is not None:
        m &= t <= t1
    idx = np.where(m)[0]
    if len(idx) <= max_points:
        return idx
    keep = {int(idx[0]), int(idx[-1])}
    si = arrays.get("step_index")
    if si is not None:
        ch = np.where(np.diff(si[idx]) != 0)[0]
        keep.update(int(idx[c]) for c in ch)
        keep.update(int(idx[c + 1]) for c in ch)
    for tm in must_times or []:
        keep.add(int(idx[np.argmin(np.abs(t[idx] - tm))]))
    nb = max(max_points // 6, 1)
    buckets = np.array_split(idx, nb)
    for b in buckets:
        if len(b) == 0:
            continue
        keep.add(int(b[0]))
        for name, mode in GUARDS:
            a = arrays.get(name)
            if a is None:
                continue
            seg = a[b]
            if not np.any(np.isfinite(seg)):
                continue
            if mode in ("max", "both"):
                keep.add(int(b[np.nanargmax(seg)]))
            if mode in ("min", "both"):
                keep.add(int(b[np.nanargmin(seg)]))
    return np.array(sorted(keep))


def _clean(a: np.ndarray, digits: int | None = None) -> list:
    a = np.asarray(a, float)
    if digits is not None:
        a = np.round(a, digits)
    out = a.tolist()
    if not np.all(np.isfinite(a)):
        def fix(v):
            if isinstance(v, list):
                return [fix(x) for x in v]
            return None if (v is None or not math.isfinite(v)) else v
        out = fix(out)
    return out


def result_payload(meta: dict, arrays: dict, max_points: int = 4000, t0=None, t1=None) -> dict:
    ev_times = [e["t_s"] for e in meta.get("events", []) if e.get("severity") in ("warning", "error")]
    idx = select_indices(arrays, max_points, t0, t1, ev_times)
    decimated = len(idx) < len(arrays["t"]) if t0 is None and t1 is None else None
    series = {k: _clean(arrays[k][idx], 6) for k in PACK_SERIES if k in arrays}
    mats = {k: _clean(arrays[k][idx], 5) for k in MATRIX_SERIES if k in arrays}
    return {"meta": meta, "series": series, "matrices": mats, "n_total_samples": int(len(arrays["t"])),
            "n_sent": int(len(idx)), "decimated": decimated,
            "decimation_note": "Downsampled for transfer; per-bucket extrema of temperature, voltage, current and "
                               "BMS state, step boundaries and warning/error event times are always retained."
                               if decimated else None}


def to_csv(meta: dict, arrays: dict) -> str:
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow([f"# VoltTwin result export — engine {meta.get('engine')} {meta.get('engine_version')}"])
    w.writerow([f"# status: {meta.get('status')} — {meta.get('message')}"])
    w.writerow([f"# design_hash {meta.get('design_hash')} scenario_hash {meta.get('scenario_hash')}"])
    w.writerow(["# units: time s; current A (positive = discharge); voltage V; power W; temperature degC; "
                "heat W; energy Wh; SOC fraction"])
    w.writerow(["# Values are model estimates under the stated assumptions; not measured data."])
    cols = [k for k in PACK_SERIES if k in arrays]
    cell_ids = meta.get("cell_ids", [])
    temp_cols = {"T_cell_max", "T_cell_min", "T_cell_mean", "T_ambient"}
    header = cols + [f"T_{cid}_C" for cid in cell_ids] + [f"SOC_{cid}" for cid in cell_ids] + \
        [f"I_{cid}_A" for cid in cell_ids] + [f"probe_{sid}_meas_C" for sid in meta.get("sensor_ids", [])]
    w.writerow(header)
    n = len(arrays["t"])
    for i in range(n):
        row = []
        for k in cols:
            v = float(arrays[k][i])
            row.append("" if not math.isfinite(v) else (f"{v - 273.15:.4f}" if k in temp_cols else f"{v:.6g}"))
        row += [f"{float(v) - 273.15:.4f}" for v in arrays["cell_T"][i]]
        row += [f"{float(v):.5f}" for v in arrays["cell_soc"][i]]
        row += [f"{float(v):.5f}" for v in arrays["cell_I"][i]]
        if "probe_meas" in arrays and arrays["probe_meas"].shape[1]:
            row += [f"{float(v) - 273.15:.4f}" for v in arrays["probe_meas"][i]]
        w.writerow(row)
    return buf.getvalue()


def _fmt(v, unit="", digits=2):
    if v is None or (isinstance(v, float) and not math.isfinite(v)):
        return "—"
    if isinstance(v, (int, float)):
        return f"{v:.{digits}f}{(' ' + unit) if unit else ''}"
    return html.escape(str(v))


def html_report(run: dict, meta: dict, request: dict, image_data_url: str | None = None, notes: str = "") -> str:
    e = html.escape
    m = meta.get("metrics", {})
    design = request["design"]
    scn = request["scenario"]
    amb = scn["ambient"]
    amb_txt = f"{amb['T_K'] - 273.15:.1f} °C constant" if amb["mode"] == "constant" else \
        "time series: " + ", ".join(f"{p[0]:.0f} s → {p[1] - 273.15:.1f} °C" for p in amb["series"][:8])
    proto = "".join(f"<li><code>{e(json.dumps(s, separators=(', ', ': ')))}</code></li>" for s in scn["protocol"])
    events = [ev for ev in meta.get("events", []) if ev["severity"] in ("warning", "error")]
    ev_rows = "".join(f"<tr><td>{ev['t_s']:.0f}</td><td>{e(ev['severity'])}</td><td>{e(ev['message'])}</td></tr>"
                      for ev in events[:200]) or "<tr><td colspan=3>No warnings or protection events.</td></tr>"
    step_rows = "".join(
        f"<tr><td>{s['index'] + 1}</td><td>{e(s.get('label', s['kind']))}</td><td>{s['t_start_s']:.0f}</td>"
        f"<td>{s['t_end_s'] - s['t_start_s']:.0f}</td><td>{e(str(s['end_reason']))}</td><td>{s['charge_Ah']:.3f}</td>"
        f"<td>{s['energy_Wh']:.2f}</td><td>{s['T_max_K'] - 273.15:.2f}</td></tr>" for s in meta.get("steps", []))
    assumptions = "".join(f"<li>{e(a)}</li>" for a in meta.get("assumptions", []))
    not_mod = "".join(f"<li>{e(a)}</li>" for a in meta.get("not_modelled", []))
    warns = "".join(f"<li>[{e(w['severity'])}] {e(w['message'])}</li>" for w in meta.get("warnings", []))
    sources = ""
    for did, ps in meta.get("parameter_sources", {}).items():
        srcs = "".join(f"<li>{e(s.get('title', ''))}{(' — ' + e(s['url'])) if s.get('url') else ''}"
                       f"{(' (rev. ' + e(s['revision']) + ')') if s.get('revision') else ''}</li>"
                       for s in ps.get("sources", []))
        prov = "".join(f"<tr><td>{e(k)}</td><td>{e(v.get('status', ''))}</td><td>{e(v.get('source') or '')}</td></tr>"
                       for k, v in ps.get("provenance", {}).items())
        sources += f"<h3>{e(ps['name'])} — data status: {e(ps['data_status'])}</h3><ul>{srcs}</ul>" \
                   f"<table><tr><th>Parameter</th><th>Status</th><th>Source</th></tr>{prov}</table>"
    model = meta.get("model", {})
    status = meta.get("status", run.get("status"))
    banner = "" if status == "succeeded" else \
        f"<div class='warn'>Run status: <b>{e(status)}</b> — {e(meta.get('message', ''))}</div>"
    img = f"<img src='{image_data_url}' alt='Design viewport capture'/>" if image_data_url and \
        image_data_url.startswith("data:image/png;base64,") else "<p><i>No viewport image supplied.</i></p>"
    cells = [c for c in design["components"] if c["type"] == "cell"]
    groups = design["electrical"]["groups"]
    solver = meta.get("solver", {})
    return f"""<!DOCTYPE html><html><head><meta charset='utf-8'><title>VoltTwin report — {e(design['name'])}</title>
<style>
body{{font:13px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;color:#111;max-width:980px;margin:24px auto;padding:0 16px}}
h1{{font-size:22px;margin:0 0 4px}} h2{{font-size:16px;border-bottom:1px solid #ccc;padding-bottom:3px;margin-top:26px}}
h3{{font-size:13px;margin:14px 0 4px}} table{{border-collapse:collapse;width:100%;margin:6px 0}}
td,th{{border:1px solid #ddd;padding:3px 6px;text-align:left;vertical-align:top}} th{{background:#f3f4f6}}
.kv td:first-child{{width:38%;color:#444}} img{{max-width:100%;border:1px solid #ccc}}
.warn{{background:#fff4e5;border:1px solid #f0a020;padding:8px;margin:10px 0}}
.note{{color:#555;font-size:12px}} code{{font-size:11px}}
@media print{{.noprint{{display:none}} body{{margin:0}}}}
</style></head><body>
<button class='noprint' onclick='window.print()'>Print / Save as PDF</button>
<h1>VoltTwin Studio — simulation report</h1>
<div class='note'>Design “{e(design['name'])}” rev {design.get('revision', 0)} · Scenario “{e(scn['name'])}” · Run {e(run['id'])}
 · Created {e(run.get('created') or '')}</div>
<p class='note'>Results are estimates under the displayed model and assumptions. Passing configured checks is not
safety certification. Numerical verification is not experimental validation; physical validation against measured
data is pending.</p>
{banner}
<h2>Design</h2>{img}
<table class='kv'>
<tr><td>Cells</td><td>{len(cells)} · {len(groups)}S × {', '.join(str(len(g['cell_ids'])) for g in groups[:6])}{'…' if len(groups) > 6 else ''}P</td></tr>
<tr><td>Cell definitions</td><td>{e(', '.join(cd['name'] + ' (' + cd['data_status'] + ')' for cd in design['cell_definitions']))}</td></tr>
<tr><td>Thermal cell model</td><td>{e(design['thermal']['cell_node_model'])}; interstitial medium {e(design['thermal']['interstitial_material_id'])}</td></tr>
<tr><td>Mass (modelled items)</td><td>{_fmt(m.get('mass_kg'), 'kg', 3)}</td></tr>
<tr><td>BOM estimate</td><td>{_fmt(m.get('bom_cost'), m.get('currency') or '', 2)} (transparent BOM assumption, not a manufacturing cost)</td></tr>
<tr><td>Design / scenario hash</td><td><code>{e(meta.get('design_hash', ''))}</code> / <code>{e(meta.get('scenario_hash', ''))}</code></td></tr>
</table>
<h2>Conditions</h2>
<table class='kv'>
<tr><td>Ambient</td><td>{e(amb_txt)}</td></tr>
<tr><td>Initial cell temperature</td><td>{scn['initial_temperature_K'] - 273.15:.1f} °C</td></tr>
<tr><td>Initial SOC</td><td>{scn['initial_soc']:.2f}</td></tr>
<tr><td>External h</td><td>{scn['external_h_W_m2K']:g} W/m²K</td></tr>
<tr><td>Solar / radiation</td><td>{scn['solar']['irradiance_W_m2']:g} W/m² (α={scn['solar']['absorptivity']:g}) / {'on' if scn['radiation']['enabled'] else 'off'}</td></tr>
<tr><td>Scheduled events</td><td>{e(', '.join(f"{ev['kind']} @ {ev['t_s']:.0f} s" for ev in scn['events']) or 'none')}</td></tr>
</table>
<h3>Protocol</h3><ol>{proto}</ol>
<h2>Model</h2>
<table class='kv'>
<tr><td>Engine</td><td>{e(str(meta.get('engine')))} {e(str(meta.get('engine_version')))}</td></tr>
<tr><td>Model</td><td><code>{e(json.dumps(model))}</code></td></tr>
<tr><td>Solver settings</td><td><code>{e(json.dumps({k: solver[k] for k in solver if k not in ('intervals',)}, default=str))}</code></td></tr>
<tr><td>Seed</td><td>{e(str(meta.get('seed')))}</td></tr>
</table>
<h2>Key results</h2>
<table class='kv'>
<tr><td>Status</td><td>{e(str(status))} — {e(meta.get('message', ''))}</td></tr>
<tr><td>Simulated duration</td><td>{_fmt(m.get('duration_s'), 's', 0)}</td></tr>
<tr><td>Delivered energy (∫V·I dt, discharge)</td><td>{_fmt(m.get('delivered_energy_Wh'), 'Wh', 2)}</td></tr>
<tr><td>Accepted energy (charge)</td><td>{_fmt(m.get('accepted_energy_Wh'), 'Wh', 2)}</td></tr>
<tr><td>Nominal energy (V_nom × Ah)</td><td>{_fmt(m.get('nominal_energy_Wh'), 'Wh', 1)}</td></tr>
<tr><td>Peak modelled cell temperature</td><td>{_fmt(m.get('T_max_C'), '°C', 2)}</td></tr>
<tr><td>Max cell-to-cell spread</td><td>{_fmt(m.get('T_spread_max_K'), 'K', 2)}</td></tr>
<tr><td>Cell voltage range</td><td>{_fmt(m.get('V_cell_min'), 'V', 3)} – {_fmt(m.get('V_cell_max'), 'V', 3)}</td></tr>
<tr><td>Charge duration (criterion)</td><td>{_fmt(m.get('charge_duration_s'), 's', 0)} {e(m.get('charge_criterion') or '')}</td></tr>
<tr><td>Cell heat / interconnect loss</td><td>{_fmt(m.get('cell_heat_Wh'), 'Wh', 2)} / {_fmt(m.get('interconnect_loss_Wh'), 'Wh', 3)}</td></tr>
<tr><td>Heat to coolant / forced air / ambient</td><td>{_fmt(m.get('coolant_heat_Wh'), 'Wh', 2)} / {_fmt(m.get('forced_air_heat_Wh'), 'Wh', 2)} / {_fmt(m.get('ambient_heat_Wh'), 'Wh', 2)}</td></tr>
<tr><td>Auxiliary (fan/pump) energy</td><td>{e(m.get('auxiliary_energy_note') or 'not modelled')}</td></tr>
<tr><td>Thermal energy-balance residual</td><td>{_fmt(m.get('energy_balance_relative'), '', 9)} (relative)</td></tr>
</table>
<h3>Per-step summary</h3>
<table><tr><th>#</th><th>Step</th><th>Start s</th><th>Duration s</th><th>End reason</th><th>Ah (+dis)</th><th>Wh (+del)</th><th>T max °C</th></tr>{step_rows}</table>
<h2>Warnings and protection events</h2>
<table><tr><th>t (s)</th><th>Severity</th><th>Message</th></tr>{ev_rows}</table>
<h3>Design warnings</h3><ul>{warns or '<li>None</li>'}</ul>
<h2>Assumptions and limitations</h2><ul>{assumptions}</ul>
<h3>Not modelled in this run</h3><ul>{not_mod}</ul>
<h2>Sources and parameter provenance</h2>{sources}
{('<h2>Notes</h2><p>' + e(notes) + '</p>') if notes else ''}
</body></html>"""
