"""Loading of curated preset data shared with the frontend (data/presets)."""

from __future__ import annotations

import json
import os
from functools import lru_cache
from pathlib import Path

from .domain.schemas import CellDefinition, Material, Scenario

ROOT = Path(__file__).resolve().parents[3]
PRESETS = Path(os.environ.get("VOLTTWIN_PRESETS", ROOT / "data" / "presets"))


@lru_cache
def materials() -> dict[str, Material]:
    raw = json.loads((PRESETS / "materials.json").read_text())
    return {m["id"]: Material.model_validate(m) for m in raw["materials"]}


@lru_cache
def cells() -> dict[str, CellDefinition]:
    raw = json.loads((PRESETS / "cells.json").read_text())
    return {c["id"]: CellDefinition.model_validate(c) for c in raw["cells"]}


@lru_cache
def scenarios() -> list[Scenario]:
    raw = json.loads((PRESETS / "scenarios.json").read_text())
    return [Scenario.model_validate(s) for s in raw["scenarios"]]


@lru_cache
def templates() -> list[dict]:
    p = PRESETS / "templates.json"
    return json.loads(p.read_text())["templates"] if p.exists() else []
