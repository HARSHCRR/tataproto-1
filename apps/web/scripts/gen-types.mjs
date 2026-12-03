// Generate src/api/schema.d.ts from the backend's Pydantic/OpenAPI schema (single source of truth).
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const api = resolve(here, "../../../services/api");
const out = resolve(here, "../src/api/openapi.json");
const json = execFileSync(resolve(api, ".venv/bin/python"), ["-c",
  "import json; from volttwin.api.app import app; print(json.dumps(app.openapi()))"], { cwd: api });
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, json);
execFileSync("npx", ["openapi-typescript", out, "-o", resolve(here, "../src/api/schema.d.ts")], { stdio: "inherit" });
