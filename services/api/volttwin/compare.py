"""Design comparison: mandatory constraints first, then transparent weighted ranking of feasible runs only."""

from __future__ import annotations

import math

METRICS = {
    # key: (label, unit, better)
    "delivered_energy_Wh": ("Delivered energy", "Wh", "higher"),
    "T_max_C": ("Peak cell temperature", "°C", "lower"),
    "T_spread_max_K": ("Max cell-to-cell spread", "K", "lower"),
    "charge_duration_s": ("Charge duration", "s", "lower"),
    "mass_kg": ("Mass (modelled items)", "kg", "lower"),
    "bom_cost": ("BOM estimate", "USD", "lower"),
    "cell_heat_Wh": ("Cell heat generated", "Wh", "lower"),
    "interconnect_loss_Wh": ("Interconnect loss", "Wh", "lower"),
    "duration_s": ("Experiment duration", "s", "higher"),
    "nominal_energy_Wh": ("Nominal energy", "Wh", "higher"),
}


def compare(runs: list[dict], constraints: list[dict], weights: dict[str, float]) -> dict:
    rows = []
    for r in runs:
        m = (r.get("metrics") or {})
        reasons = []
        status = r.get("status")
        if status != "succeeded":
            reasons.append(f"run status is '{status}' (incomplete runs cannot pass)")
        if m.get("bms_cutoff"):
            reasons.append("a protection limit was crossed")
        for c in constraints:
            v = m.get(c["metric"])
            if v is None or (isinstance(v, float) and not math.isfinite(v)):
                reasons.append(f"{c['metric']} missing (cannot verify constraint)")
                continue
            ok = v <= c["value"] if c["op"] == "<=" else v >= c["value"]
            if not ok:
                reasons.append(f"{c['metric']} = {v:.4g} violates {c['op']} {c['value']:g}")
        rows.append({"run_id": r["id"], "label": r.get("label") or r.get("design_name"), "status": status,
                     "metrics": {k: m.get(k) for k in METRICS}, "feasible": not reasons, "reasons": reasons})
    feasible = [x for x in rows if x["feasible"]]
    active = {k: w for k, w in weights.items() if w > 0 and k in METRICS}
    norm = {}
    for k in active:
        vals = [x["metrics"][k] for x in feasible if x["metrics"][k] is not None]
        if vals:
            norm[k] = {"min": min(vals), "max": max(vals), "better": METRICS[k][2]}
    for x in feasible:
        missing = [k for k in active if x["metrics"][k] is None]
        if missing:
            x["score"] = None
            x["score_note"] = "not ranked: missing " + ", ".join(missing)
            continue
        if not active:
            x["score"] = None
            x["score_note"] = "no preference weights selected"
            continue
        s, wsum, parts = 0.0, 0.0, {}
        for k, w in active.items():
            n = norm[k]
            span = n["max"] - n["min"]
            u = 1.0 if span == 0 else (x["metrics"][k] - n["min"]) / span
            if n["better"] == "lower":
                u = 1.0 - u if span else 1.0
            parts[k] = u
            s += w * u
            wsum += w
        x["score"] = s / wsum
        x["score_parts"] = parts
    ranked = sorted([x for x in feasible if x.get("score") is not None], key=lambda x: -x["score"])
    for i, x in enumerate(ranked):
        x["rank"] = i + 1
    return {
        "rows": rows,
        "metric_info": {k: {"label": v[0], "unit": v[1], "better": v[2]} for k, v in METRICS.items()},
        "normalisation": norm,
        "weights": active,
        "n_feasible": len(feasible),
        "message": None if feasible else "No design passes the mandatory constraints.",
        "method": "Mandatory constraints (completed run, no protection trip, user limits) filter candidates. "
                  "Feasible candidates are scored by min–max normalisation of each weighted metric across the "
                  "feasible set (1 = best), combined as a weighted mean. Scores are relative to this set only.",
    }
