// Spec §21 end-to-end walkthrough, driven through the real UI against the real backend/solvers.
// Every assertion on a result reads what the solver returned (via the UI or the dev-only window.__vt hook);
// nothing here injects or fabricates results. Screenshots go to docs/screenshots/.
import { expect, test, type Download, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const SHOTS = path.resolve(import.meta.dirname, "../../../docs/screenshots");
fs.mkdirSync(SHOTS, { recursive: true });
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });

const FINAL = ["succeeded", "terminated_by_limit", "failed", "cancelled", "interrupted"];

async function viewportBox(page: Page) {
  const b = await page.getByTestId("viewport").boundingBox();
  if (!b) throw new Error("viewport not visible");
  return b;
}

/** screen point of the cell whose projected centre is nearest the viewport centre */
async function centreCell(page: Page) {
  const vp = await viewportBox(page);
  return page.evaluate(([w, h]) => {
    const vt = (window as any).__vt;
    const p = vt.useProject.getState().project;
    const d = p.designs.find((x: any) => x.id === p.active_design_id);
    let best: any = null;
    for (const c of d.components) {
      if (c.type !== "cell") continue;
      const [x, y] = vt.viewportApi.project(c.position);
      const dist = Math.hypot(x - w / 2, y - h / 2);
      if (!best || dist < best.dist) best = { id: c.id, x, y, dist };
    }
    return best as { id: string; x: number; y: number };
  }, [vp.width, vp.height]).then((c) => ({ ...c, sx: vp.x + c.x, sy: vp.y + c.y }));
}

/** click near the viewport centre and return the single cell the viewport picked (occlusion decides which) */
async function clickCell(page: Page) {
  const c = await centreCell(page);
  await page.mouse.move(c.sx, c.sy);
  await page.mouse.click(c.sx, c.sy);
  await expect.poll(async () => (await selection(page)).length).toBe(1);
  const id = (await selection(page))[0];
  const d = await design(page);
  expect(d.components.find((x: any) => x.id === id)?.type).toBe("cell");
  return { ...c, id };
}

const design = (page: Page) => page.evaluate(() => {
  const p = (window as any).__vt.useProject.getState().project;
  return p.designs.find((x: any) => x.id === p.active_design_id);
});
const project = (page: Page) => page.evaluate(() => (window as any).__vt.useProject.getState().project);
const selection = (page: Page) => page.evaluate(() => (window as any).__vt.useUI.getState().selection as string[]);
const posX = async (page: Page) => parseFloat(await page.getByTestId("pos-x").inputValue());

async function leftTab(page: Page, name: "Scene" | "Library") {
  await page.getByTestId("left-panel").getByRole("tab", { name }).click();
}

async function addTemplate(page: Page, id: string) {
  await leftTab(page, "Library");
  const btn = page.getByTestId(`template-${id}`);
  if (!(await btn.isVisible())) await page.getByTestId("library").locator("button[aria-expanded]", { hasText: "Templates" }).click();
  await btn.click();
}

async function bottomTab(page: Page, name: RegExp) {
  await page.getByTestId("bottom-panel").getByRole("tab", { name }).click();
}

/** click Run and wait until a NEW run reaches a final state and has been opened in the UI */
async function runAndOpen(page: Page, timeout = 120_000) {
  const before: string[] = await page.evaluate(() => (window as any).__vt.useResults.getState().runs.map((r: any) => r.id));
  await expect(page.getByTestId("run")).toBeEnabled({ timeout: 20_000 });
  await page.getByTestId("run").click();
  const handle = await page.waitForFunction(([prev, fin]) => {
    const R = (window as any).__vt.useResults.getState();
    const r = R.runs.find((x: any) => !(prev as string[]).includes(x.id) && !x.sweep_id);
    return r && (fin as string[]).includes(r.status) && R.active?.runId === r.id ? r : null;
  }, [before, FINAL], { timeout, polling: 250 });
  return (await handle.jsonValue()) as { id: string; status: string; engine: string; error: string | null; summary: any };
}

/** test.step that also prints its wall time (used for docs/VERIFICATION.md) */
async function step(name: string, fn: () => Promise<void>) {
  const t0 = Date.now();
  await test.step(name, fn);
  console.log(`  ${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${name}`);
}

async function nextDownload(page: Page, trigger: () => Promise<void>): Promise<Download> {
  const dl = new Promise<Download>((res) => {
    page.once("download", res);
    page.context().once("page", (p) => p.once("download", res));
  });
  await trigger();
  return dl;
}

test("§21 walkthrough: design → environment → simulate → inspect → compare → save/export", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));

  await step("1 · start locally and open a module", async () => {
    await page.goto("/");
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    await expect(page.getByTestId("backend-status")).toBeVisible();
    await expect(page.getByTestId("design-summary")).toContainText("4S", { timeout: 20_000 });
    await expect(page.getByTestId("design-summary")).toContainText("3P");
    await shot(page, "e2e-01-module");
  });

  await step("2 · cylindrical module: select and edit a cell in 3D (G + X + 10 mm), undo", async () => {
    const d = await design(page);
    expect(d.cell_definitions[0].geometry.shape).toBe("cylindrical");
    const c = await clickCell(page);
    const x0 = await posX(page);
    await page.keyboard.press("g");
    await page.mouse.move(c.sx + 40, c.sy);
    await page.keyboard.press("x");
    await page.keyboard.type("10");
    await expect(page.getByTestId("modal-readout")).toContainText("[10]");
    await page.keyboard.press("Enter");
    await expect.poll(() => posX(page)).toBeCloseTo(x0 + 10, 1);
    await page.keyboard.press("Control+z");
    await expect.poll(() => posX(page)).toBeCloseTo(x0, 1);
    // rotate 90° about Z with the modal R operator, then undo
    await page.keyboard.press("r");
    await page.keyboard.press("z");
    await page.keyboard.type("90");
    await page.keyboard.press("Enter");
    await expect.poll(async () => (await design(page)).components.find((x: any) => x.id === c.id).rotation[2]).toBeCloseTo(Math.PI / 2, 3);
    await page.keyboard.press("Control+z");
    await page.keyboard.press("Escape");
  });

  await step("3 · switch to prismatic and pouch templates", async () => {
    await addTemplate(page, "prismatic-lfp-4s1p");
    await expect.poll(async () => (await design(page)).cell_definitions[0].geometry.shape).toBe("prismatic");
    await page.waitForTimeout(500);
    await shot(page, "e2e-03-prismatic");
    await addTemplate(page, "pouch-nmc-6s2p");
    await expect.poll(async () => (await design(page)).cell_definitions[0].geometry.shape).toBe("pouch");
    await page.waitForTimeout(500);
    await shot(page, "e2e-03-pouch");
  });

  await step("4 · L-shaped polygon enclosure: validate, populate and check the fit", async () => {
    await addTemplate(page, "l-shape-26650-lfp");
    const d = await design(page);
    const enc = d.components.find((x: any) => x.type === "enclosure");
    expect(enc.footprint.length).toBeGreaterThanOrEqual(6);
    await page.getByTestId("open-polygon").click();
    await expect(page.getByTestId("polygon-status")).toContainText("valid simple polygon");
    await shot(page, "e2e-04-polygon-editor");
    const nDesigns = (await project(page)).designs.length;
    await page.getByTestId("polygon-populate").click();
    await expect.poll(async () => (await project(page)).designs.length).toBe(nDesigns + 1);
    const pd = await design(page);
    expect(pd.components.filter((x: any) => x.type === "cell").length).toBe(24);
    // fit check from the backend preflight: no cell may be outside the enclosure
    await bottomTab(page, /Validation/);
    await page.waitForTimeout(1500);
    const issues = await page.getByTestId("issue").allTextContents();
    expect(issues.join(" | ")).not.toMatch(/outside|intersect|overlap/i);
    await shot(page, "e2e-04-populated-L");
  });

  await step("5 · S/P groups: create a validation error, see it block the run, resolve it", async () => {
    const p = await project(page);
    await page.getByTestId("design-select").selectOption(p.designs[0].id);
    await page.getByTestId("mode-connections").click();
    await page.waitForTimeout(600);
    const c = await clickCell(page);
    await page.keyboard.press("Shift+D");
    await page.keyboard.press("y");
    await page.keyboard.type("-60");
    await page.keyboard.press("Enter");
    await bottomTab(page, /Validation/);
    await expect(page.getByTestId("issue").filter({ hasText: /error/i }).first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId("run")).toBeDisabled();
    await shot(page, "e2e-05-validation-error");
    await page.keyboard.press("Delete");
    await expect(page.getByTestId("run")).toBeEnabled({ timeout: 10_000 });
    await page.getByTestId("auto-assign").click();
    await expect.poll(async () => (await design(page)).electrical.groups.length).toBe(4);
    await expect(page.getByTestId("group-list")).toBeVisible();
  });

  await step("6 · ambient + initial temperatures, cooling and protocol", async () => {
    await page.getByTestId("mode-environment").click();
    await page.getByTestId("scenario-select").selectOption("lab-ambient");
    await page.getByTestId("ambient-T").fill("30");
    await page.getByTestId("ambient-T").press("Enter");
    await page.getByTestId("initial-T").fill("30");
    await page.getByTestId("initial-T").press("Enter");
    await expect.poll(() => page.evaluate(() => {
      const p = (window as any).__vt.useProject.getState().project;
      const s = p.scenarios.find((x: any) => x.id === p.active_scenario_id);
      return [Math.round(s.ambient.T_K * 100) / 100, Math.round(s.initial_temperature_K * 100) / 100];
    })).toEqual([303.15, 303.15]);
    await expect(page.getByTestId("environment-panel")).toContainText(/plate|coolant/i);
    await page.getByTestId("mode-experiments").click();
    await expect(page.getByTestId("step-0")).toBeVisible();
    await expect(page.getByTestId("step-2")).toBeVisible();
    await shot(page, "e2e-06-experiment");
  });

  let baseline = "";
  await step("7 · run the pack solver", async () => {
    const r = await runAndOpen(page);
    baseline = r.id;
    expect(r.engine).toBe("pack_network");
    expect(["succeeded", "terminated_by_limit"]).toContain(r.status);
    await expect(page.getByTestId("metrics")).toBeVisible();
    await expect(page.getByTestId("viewport-time")).toBeVisible();
  });

  await step("8 · play / scrub, inspect a cell chart and the probes", async () => {
    const scr = page.getByTestId("scrubber");
    await scr.focus();
    await page.keyboard.press("End");
    const tEnd = await page.evaluate(() => (window as any).__vt.usePlayback.getState().time);
    await page.keyboard.press("Home");
    const tStart = await page.evaluate(() => (window as any).__vt.usePlayback.getState().time);
    expect(tEnd).toBeGreaterThan(tStart + 60);
    await page.getByTestId("play").click();
    await page.waitForTimeout(1200);
    await page.getByTestId("play").click();
    expect(await page.evaluate(() => (window as any).__vt.usePlayback.getState().time)).toBeGreaterThan(tStart);
    await page.getByTestId("hottest-now").click();
    await expect(page.getByTestId("cell-readout")).toBeVisible();
    await expect(page.getByTestId("cell-readout")).toContainText("°C");
    await bottomTab(page, /Timeline/);
    await page.getByTestId("chart-thermal").click();
    await expect(page.getByTestId("bottom-panel")).toContainText(/probe/);
    await page.getByTestId("chart-electrical").click();
    await expect(page.getByTestId("bottom-panel").locator("canvas").first()).toBeVisible();
    await page.getByTestId("chart-thermal").click();
    await scr.focus();
    await page.keyboard.press("End");
    await page.waitForTimeout(300);
    await shot(page, "e2e-08-results");
  });

  await step("9 · clone the design, change cooling, rerun and compare", async () => {
    await page.getByTestId("mode-design").click();
    const n = (await project(page)).designs.length;
    await page.getByTestId("menu-file").click();
    await page.getByTestId("menu-clone").click();
    await expect.poll(async () => (await project(page)).designs.length).toBe(n + 1);
    await leftTab(page, "Scene");
    await page.getByTestId("scene-tree").getByText("Cooling plate").first().click();
    await page.getByTestId("inspector").getByRole("tab", { name: "Thermal" }).click();
    await page.getByTestId("plate-mode").selectOption("passive");
    await expect.poll(async () => (await design(page)).components.find((x: any) => x.type === "cooling_plate")?.mode).toBe("passive");
    const r = await runAndOpen(page);
    expect(["succeeded", "terminated_by_limit"]).toContain(r.status);
    await page.getByTestId("mode-compare").click();
    await page.getByTestId(`cmp-${baseline}`).check();
    await page.getByTestId(`cmp-${r.id}`).check();
    await expect(page.getByTestId("ranking")).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId("ranking").locator("tbody tr")).toHaveCount(2);
    await page.waitForTimeout(1500);
    await shot(page, "e2e-09-compare");
  });

  await step("10 · fan failure: observe the scheduled event", async () => {
    await page.getByTestId("mode-design").click();
    await addTemplate(page, "cyl-hex-18650-5s4p");
    expect((await design(page)).components.some((x: any) => x.type === "fan")).toBe(true);
    await page.getByTestId("mode-environment").click();
    await page.getByTestId("scenario-select").selectOption("fan-failure");
    const r = await runAndOpen(page);
    expect(["succeeded", "terminated_by_limit"]).toContain(r.status);
    const kinds: string[] = await page.evaluate(() => (window as any).__vt.useResults.getState().active.meta.events.map((e: any) => e.kind));
    expect(kinds).toContain("fan_failure");
    await bottomTab(page, /Events/);
    await expect(page.getByTestId("event-log")).toContainText(/fan failure/i);
    await shot(page, "e2e-10-fan-failure");
  });

  await step("11 · PyBaMM single-cell study", async () => {
    const p = await project(page);
    await page.getByTestId("mode-design").click();
    await page.getByTestId("design-select").selectOption(p.designs[0].id);
    await page.getByTestId("mode-environment").click();
    await page.getByTestId("scenario-select").selectOption("hot-ambient");
    await page.getByTestId("engine-select").selectOption("pybamm_cell");
    const r = await runAndOpen(page, 300_000);
    expect(r.engine).toBe("pybamm_cell");
    expect(["succeeded", "terminated_by_limit"]).toContain(r.status);
    await page.getByTestId("results-panel").getByRole("button", { name: /Provenance/ }).click();
    await expect(page.getByTestId("provenance")).toContainText(/PyBaMM/i);
    await shot(page, "e2e-11-pybamm");
    await page.getByTestId("engine-select").selectOption("pack_network");
  });

  await step("12 · save, reload, export JSON/CSV/report, re-import", async () => {
    const before = await project(page);
    await page.keyboard.press("Escape");
    await page.getByTestId("viewport").click({ position: { x: 5, y: 5 } }).catch(() => {});
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("save-status")).toHaveText("Saved", { timeout: 15_000 });
    await page.reload();
    await expect(page.getByTestId("design-summary")).toBeVisible({ timeout: 20_000 });
    const after = await project(page);
    expect(after.id).toBe(before.id);
    expect(after.designs.length).toBe(before.designs.length);
    // saved on the backend too
    await page.getByTestId("menu-file").click();
    await page.getByTestId("menu-open").click();
    await expect(page.getByTestId("projects-dialog")).toContainText(before.name);
    await page.keyboard.press("Escape");

    const dj = await nextDownload(page, async () => { await page.getByTestId("menu-file").click(); await page.getByTestId("menu-export-json").click(); });
    const jsonPath = await dj.path();
    const exported = JSON.parse(fs.readFileSync(jsonPath!, "utf8"));
    expect(exported.schema_version).toBeTruthy();
    expect(exported.designs.length).toBe(before.designs.length);

    await page.getByTestId("mode-results").click();
    await page.getByTestId(`run-${baseline}`).locator("button").first().click();
    await expect.poll(() => page.evaluate(() => (window as any).__vt.useResults.getState().active?.runId)).toBe(baseline);
    const dc = await nextDownload(page, () => page.getByTestId("results-csv").click());
    const csv = fs.readFileSync((await dc.path())!, "utf8");
    expect(csv.split("\n")[0]).toMatch(/VoltTwin result export/);
    expect(csv).toMatch(/^t,|\nt,|t_s/m);
    expect(csv.split("\n").length).toBeGreaterThan(10);
    const dr = await nextDownload(page, () => page.getByTestId("results-report").click());
    const html = fs.readFileSync((await dr.path())!, "utf8");
    expect(html).toContain("<html");
    expect(html).toContain("data:image/png;base64");
    await shot(page, "e2e-12-results-reloaded");

    const chooser = page.waitForEvent("filechooser");
    await page.getByTestId("menu-file").click();
    await page.getByTestId("menu-import-json").click();
    await (await chooser).setFiles(jsonPath!);
    await expect.poll(async () => (await project(page)).designs.length).toBe(before.designs.length);
  });

  expect(errors, `page errors: ${errors.join("\n")}`).toEqual([]);
});
