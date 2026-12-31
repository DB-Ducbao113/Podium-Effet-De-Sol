#!/usr/bin/env node
/**
 * Accessibility + responsive regression audit for the built Worker.
 *
 * Runs axe-core (WCAG 2.0/2.1/2.2 A + AA) plus keyboard, text-zoom, touch
 * target and overflow checks against the local Cloudflare Worker.
 *
 * Usage:
 *   npm run build && npm run test:a11y
 *
 * Environment overrides:
 *   A11Y_BASE_URL  Audit an already-running server instead of spawning wrangler.
 *   A11Y_PORT      Local port for the spawned Worker (default: 8791).
 *   CHROMIUM_PATH  Override the Chromium executable.
 */
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";

const root = fileURLToPath(new URL("../..", import.meta.url));
const require = createRequire(import.meta.url);
const axeSource = readFileSync(require.resolve("axe-core/axe.min.js"), "utf8");

const EXTERNAL_BASE = process.env.A11Y_BASE_URL;
const PORT = Number(process.env.A11Y_PORT ?? 8791);
const BASE = EXTERNAL_BASE ?? `http://127.0.0.1:${PORT}`;

const ROUTES = [
  "/",
  "/season/2026?tab=standings",
  "/drivers",
  "/showroom",
  "/engineering",
  "/about",
];
const VIEWPORTS = [
  { name: "desktop", width: 1440, height: 900 },
  { name: "mobile", width: 390, height: 844 },
];
const AXE_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
  "wcag22a",
  "wcag22aa",
];

let serverProcess = null;
let serverLog = "";

function stopServer() {
  if (!serverProcess) return;
  const proc = serverProcess;
  serverProcess = null;
  try {
    process.kill(-proc.pid, "SIGTERM");
  } catch {
    proc.kill("SIGTERM");
  }
}

function startServer() {
  if (!existsSync(path.join(root, "apps/web/dist/client/index.html"))) {
    throw new Error("Missing apps/web/dist/client — run `npm run build` first.");
  }
  serverProcess = spawn(
    "npx",
    ["wrangler", "dev", "--local", "--port", String(PORT), "--ip", "127.0.0.1"],
    {
      cwd: root,
      detached: process.platform !== "win32",
      env: { ...process.env, WRANGLER_HIDE_BANNER: "true", CI: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const collect = (chunk) => {
    serverLog = (serverLog + String(chunk)).slice(-4000);
  };
  serverProcess.stdout.on("data", collect);
  serverProcess.stderr.on("data", collect);
}

async function waitForServer(timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (serverProcess && serverProcess.exitCode !== null) {
      throw new Error(`wrangler dev exited early (${serverProcess.exitCode}):\n${serverLog}`);
    }
    try {
      const response = await fetch(BASE, { signal: AbortSignal.timeout(3_000) });
      if (response.ok) return;
    } catch {
      // Server still booting.
    }
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  throw new Error(`Timed out waiting for ${BASE}:\n${serverLog}`);
}

async function launchBrowser() {
  const base = { headless: true };
  if (process.env.CHROMIUM_PATH) {
    return chromium.launch({ ...base, executablePath: process.env.CHROMIUM_PATH });
  }
  try {
    return await chromium.launch({ ...base, channel: "chromium" });
  } catch {
    return chromium.launch(base);
  }
}

function formatAxeViolation(violation) {
  const nodes = violation.nodes
    .slice(0, 3)
    .map((node) => `${node.target.join(" ")} — ${(node.failureSummary ?? "").replace(/\s+/g, " ").slice(0, 160)}`)
    .join(" ; ");
  return `${violation.id} (${violation.impact}, ${violation.nodes.length} nodes): ${nodes}`;
}

async function runAxe(page) {
  await page.addScriptTag({ content: axeSource });
  return page.evaluate(async (tags) => {
    const result = await window.axe.run(document, {
      runOnly: { type: "tag", values: tags },
      resultTypes: ["violations"],
    });
    return result.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      nodes: violation.nodes.map((node) => ({
        target: node.target,
        failureSummary: node.failureSummary,
      })),
    }));
  }, AXE_TAGS);
}

async function auditRoute(browser, viewport, route) {
  const failures = [];
  const notes = [];
  const context = await browser.newContext({
    viewport: { width: viewport.width, height: viewport.height },
    bypassCSP: true,
    reducedMotion: "no-preference",
  });
  const page = await context.newPage();
  const pageErrors = [];
  const consoleErrors = [];
  const assetFailures = [];
  const apiFailures = [];

  page.on("pageerror", (error) => pageErrors.push(String(error).slice(0, 160)));
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text().slice(0, 160));
  });
  page.on("response", (response) => {
    if (response.status() < 400) return;
    const pathname = new URL(response.url()).pathname;
    if (pathname.startsWith("/api/")) apiFailures.push(`${response.status()} ${pathname}`);
    else if (!pathname.includes("favicon")) assetFailures.push(`${response.status()} ${pathname}`);
  });

  try {
    await page.goto(BASE + route, { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector("h1", { timeout: 15_000 });
    await page.waitForTimeout(1400);

    const violations = await runAxe(page);
    for (const violation of violations) failures.push(`axe ${formatAxeViolation(violation)}`);

    const dom = await page.evaluate(() => {
      const rootEl = document.documentElement;
      const h1s = [...document.querySelectorAll("h1")];
      const interactive = [
        ...document.querySelectorAll(
          "a[href], button, [role='button'], [role='tab'], [role='link'], input:not([type=hidden]), select, textarea",
        ),
      ];
      const tinyTargets = [];
      for (const el of interactive) {
        const rect = el.getBoundingClientRect();
        const styles = getComputedStyle(el);
        if (rect.width === 0 || rect.height === 0) continue;
        if (styles.visibility === "hidden" || el.closest("[aria-hidden='true']")) continue;
        if (rect.width < 24 || rect.height < 24) {
          tinyTargets.push(
            `${el.tagName.toLowerCase()}.${String(el.className || "").split(" ")[0]} ${Math.round(rect.width)}x${Math.round(rect.height)}`,
          );
        }
      }
      const ids = new Map();
      for (const el of document.querySelectorAll("[id]")) {
        ids.set(el.id, (ids.get(el.id) ?? 0) + 1);
      }
      const duplicateIds = [...ids.entries()].filter(([, count]) => count > 1).map(([id]) => id);
      const visibleImages = [...document.querySelectorAll("img")].filter(
        (img) => img.getBoundingClientRect().width > 0,
      );
      const missingAlt = visibleImages.filter((img) => !img.hasAttribute("alt")).length;
      const brokenImages = visibleImages.filter((img) => img.complete && img.naturalWidth === 0).length;
      return {
        h1Count: h1s.length,
        h1Text: (h1s[0]?.innerText ?? "").replace(/\s+/g, " ").trim(),
        overflowPx: rootEl.scrollWidth - rootEl.clientWidth,
        tinyTargets,
        duplicateIds,
        missingAlt,
        brokenImages,
      };
    });

    if (dom.h1Count !== 1) failures.push(`expected exactly one <h1>, found ${dom.h1Count}`);
    if (!dom.h1Text) failures.push("<h1> has an empty accessible text");
    if (dom.overflowPx > 1) failures.push(`horizontal overflow ${dom.overflowPx}px at ${viewport.width}px viewport`);
    if (dom.tinyTargets.length) {
      failures.push(`touch targets under 24px: ${dom.tinyTargets.slice(0, 5).join(", ")}`);
    }
    if (dom.duplicateIds.length) failures.push(`duplicate ids: ${dom.duplicateIds.slice(0, 5).join(", ")}`);
    if (dom.missingAlt) failures.push(`${dom.missingAlt} visible <img> without alt attribute`);
    if (dom.brokenImages) failures.push(`${dom.brokenImages} broken visible <img>`);

    // Text-only zoom: inject a 200% then 400% root font-size and confirm the
    // useTextZoomAttribute hook classifies it and the page still reflows.
    const zoomStyle = await page.addStyleTag({ content: "html { font-size: 16px !important; }" });
    for (const [factor, expected] of [
      [2, "200"],
      [4, "400"],
    ]) {
      await zoomStyle.evaluate((el, px) => {
        el.textContent = `html { font-size: ${px}px !important; }`;
      }, 16 * factor);
      await page.waitForTimeout(300);
      const zoomState = await page.evaluate(() => ({
        level: document.documentElement.dataset.textZoom ?? "none",
        overflowPx: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }));
      if (zoomState.level !== expected) {
        failures.push(`text zoom ${factor * 100}% reported as ${zoomState.level} (expected ${expected})`);
      }
      if (zoomState.overflowPx > 1) {
        failures.push(`text zoom ${factor * 100}% causes ${zoomState.overflowPx}px horizontal overflow`);
      }
    }
    await zoomStyle.evaluate((el) => el.remove());
    await page.waitForTimeout(200);

    if (pageErrors.length) failures.push(`page errors: ${pageErrors.join(" | ")}`);
    if (assetFailures.length) failures.push(`failed assets: ${assetFailures.join(" | ")}`);
    const unexpectedConsole = consoleErrors.filter(
      (message) => !/Failed to load resource/i.test(message),
    );
    if (unexpectedConsole.length) failures.push(`console errors: ${unexpectedConsole.join(" | ")}`);
    if (apiFailures.length) notes.push(`upstream API status: ${apiFailures.slice(0, 3).join(", ")}`);

    notes.unshift(`h1="${dom.h1Text.slice(0, 48)}"`);
  } catch (error) {
    failures.push(`audit error: ${String(error).slice(0, 200)}`);
  } finally {
    await context.close();
  }

  return { route: `${viewport.name} ${route}`, failures, notes };
}

async function testKeyboardAndMotion(browser) {
  const failures = [];
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(BASE + "/", { waitUntil: "domcontentloaded", timeout: 45_000 });
    await page.waitForSelector("h1", { timeout: 15_000 });
    await page.waitForTimeout(1400);

    // Default visit: the cinematic intro overlay must never block the hero.
    const introVisibleByDefault = await page.evaluate(() =>
      [...document.querySelectorAll("button")].some(
        (button) =>
          /skip intro/i.test(button.textContent ?? "") &&
          button.getBoundingClientRect().width > 0,
      ),
    );
    if (introVisibleByDefault) failures.push("intro overlay is visible on a default Homepage visit");

    // First Tab must reveal a visible skip link that moves focus to <main>.
    await page.keyboard.press("Tab");
    await page.waitForTimeout(350);
    const skipLink = await page.evaluate(() => {
      const el = document.activeElement;
      const rect = el?.getBoundingClientRect();
      return {
        className: el?.className ?? "",
        href: el?.getAttribute("href") ?? "",
        y: Math.round(rect?.top ?? -999),
        height: Math.round(rect?.height ?? 0),
        focusVisible: Boolean(el?.matches(":focus-visible")),
      };
    });
    if (
      !String(skipLink.className).includes("sp-skip-link") ||
      skipLink.href !== "#main-content" ||
      skipLink.y < 0 ||
      skipLink.height < 24 ||
      !skipLink.focusVisible
    ) {
      failures.push(`skip link is not the first visible focus stop: ${JSON.stringify(skipLink)}`);
    }
    await page.keyboard.press("Enter");
    await page.waitForTimeout(250);
    const afterEnter = await page.evaluate(() => ({
      hash: window.location.hash,
      activeId: document.activeElement?.id ?? "",
      mainTop: Math.round(document.getElementById("main-content")?.getBoundingClientRect().top ?? -999),
    }));
    if (afterEnter.hash !== "#main-content" || afterEnter.activeId !== "main-content") {
      failures.push(`skip link does not move focus to <main>: ${JSON.stringify(afterEnter)}`);
    }

    // Language toggle: accessible name starts with visible code, hero follows.
    const viButton = page.getByRole("button", { name: /^VI\b/ }).first();
    if ((await viButton.count()) === 0) {
      failures.push("Vietnamese language button not found by visible label prefix");
    } else {
      await viButton.click();
      await page.waitForTimeout(350);
      const viState = await page.evaluate(() => ({
        lang: document.querySelector(".sp-root")?.getAttribute("lang") ?? "",
        h1: (document.querySelector("h1")?.innerText ?? "").replace(/\s+/g, " ").trim(),
      }));
      if (viState.lang !== "vi" || viState.h1 !== "GIẢI MÃ BIÊN ĐỘ CHIẾN THẮNG.") {
        failures.push(`language toggle did not localize hero: ${JSON.stringify(viState)}`);
      }
      await page.getByRole("button", { name: /^EN\b/ }).first().click();
      await page.waitForTimeout(350);
    }

    // Explicit replay remains opt-in available.
    const replay = await context.newPage();
    await replay.goto(BASE + "/?intro=replay", { waitUntil: "domcontentloaded", timeout: 45_000 });
    await replay.waitForTimeout(900);
    const replayVisible = await replay.evaluate(() =>
      [...document.querySelectorAll("button")].some(
        (button) =>
          /skip intro/i.test(button.textContent ?? "") &&
          button.getBoundingClientRect().width > 0,
      ),
    );
    if (!replayVisible) failures.push("?intro=replay did not show the cinematic intro");
    await replay.close();
  } catch (error) {
    failures.push(`keyboard test error: ${String(error).slice(0, 200)}`);
  } finally {
    await context.close();
  }
  return { route: "keyboard + language + intro", failures, notes: [] };
}

async function main() {
  if (!EXTERNAL_BASE) {
    startServer();
    await waitForServer();
  }
  const browser = await launchBrowser();
  const results = [];
  try {
    for (const viewport of VIEWPORTS) {
      for (const route of ROUTES) {
        results.push(await auditRoute(browser, viewport, route));
      }
    }
    results.push(await testKeyboardAndMotion(browser));
  } finally {
    await browser.close();
    stopServer();
  }

  let failed = 0;
  for (const result of results) {
    const status = result.failures.length ? "FAIL" : "PASS";
    if (result.failures.length) failed += 1;
    console.log(
      `[${status}] ${result.route}${result.notes.length ? ` — ${result.notes.join("; ")}` : ""}`,
    );
    for (const failure of result.failures) console.log(`       - ${failure}`);
  }

  if (failed > 0) {
    console.error(`\nAccessibility audit: FAIL (${failed}/${results.length} checks failed)`);
    process.exitCode = 1;
  } else {
    console.log(
      `\nAccessibility audit: PASS (${results.length} checks, axe-core WCAG 2.0/2.1/2.2 A+AA)`,
    );
  }
}

process.on("SIGINT", () => {
  stopServer();
  process.exit(130);
});
process.on("SIGTERM", () => {
  stopServer();
  process.exit(143);
});

await main().catch((error) => {
  stopServer();
  console.error(error);
  process.exitCode = 1;
});
