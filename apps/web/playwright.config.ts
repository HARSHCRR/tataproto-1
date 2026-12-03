// End-to-end walkthrough (spec §21). Runs against its OWN backend + dev server on separate ports with a
// throw-away data directory, so it never touches a session you have open on 5180/8765.
//   npx playwright install chromium   (once)
//   npm run e2e
import { defineConfig } from "@playwright/test";
import os from "node:os";
import path from "node:path";

const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 5181);
const API_PORT = Number(process.env.E2E_API_PORT ?? 8766);
const DATA = process.env.E2E_DATA ?? path.join(os.tmpdir(), "volttwin-e2e-data");
const API_DIR = path.resolve(import.meta.dirname, "../../services/api");

export default defineConfig({
  testDir: "./e2e",
  timeout: 8 * 60_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${WEB_PORT}`,
    viewport: { width: 1440, height: 900 },
    acceptDownloads: true,
    actionTimeout: 20_000,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: { args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
  },
  webServer: [
    {
      command: `rm -rf "${DATA}" && mkdir -p "${DATA}" && cd "${API_DIR}" && VOLTTWIN_DATA="${DATA}" .venv/bin/uvicorn volttwin.api.app:app --host 127.0.0.1 --port ${API_PORT}`,
      url: `http://127.0.0.1:${API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: `VOLTTWIN_API=http://127.0.0.1:${API_PORT} npx vite --host 127.0.0.1 --port ${WEB_PORT} --strictPort --bypass-lock`,
      url: `http://127.0.0.1:${WEB_PORT}`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
