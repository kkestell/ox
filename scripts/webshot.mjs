// Captures the web client in headless Playwright for scripts/capture.py. It
// takes a job as JSON in its first argument, reports each step to capture.py
// as a JSON line on stdout, and waits for capture.py's answer on stdin, so
// each step waits until the stand-in oxd has answered what it set off. Any
// failed step or uncaught page error fails the capture. The steps a scene's
// desktop_actions and phone_actions take are listed in
// docs/dev/documentation.md.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { createInterface } from "node:readline";

const job = JSON.parse(process.argv[2]);
const playwright = createRequire(join(job.web, "package.json"))("@playwright/test");
const input = createInterface({ input: process.stdin });
const answers = input[Symbol.asyncIterator]();

// report tells capture.py a step and waits until it answers ok.
async function report(step, fields = {}) {
  process.stdout.write(`${JSON.stringify({ step, ...fields })}\n`);
  const { value, done } = await answers.next();
  if (done || value !== "ok") throw new Error(`${step}: ${done ? "capture.py stopped" : value}`);
}

// target is the element an action names by ARIA role and accessible name,
// the index-th match when given.
function target(page, role, name, index) {
  const all = page.getByRole(role, { name, exact: true });
  return index === undefined ? all.first() : all.nth(index);
}

const text = (page, value) => page.getByText(value, { exact: true }).first();

// act runs one scene action. Each is a list: its kind, then its arguments.
async function act(page, [kind, ...args]) {
  switch (kind) {
    case "click":
      return target(page, args[0], args[1], args[2]).click();
    case "click-text":
      return text(page, args[0]).click();
    case "context-menu":
      return target(page, args[0], args[1]).dispatchEvent("contextmenu");
    case "type":
    case "type-label": {
      const [locator, value] = kind === "type"
        ? [target(page, args[0], args[1]), args[2]]
        : [page.getByLabel(args[0], { exact: true }), args[1]];
      await locator.click();
      const lines = value.split("\n");
      for (const [i, line] of lines.entries()) {
        if (i > 0) await page.keyboard.press("Shift+Enter");
        await page.keyboard.type(line);
      }
      return;
    }
    case "scroll": {
      // At the window's middle; positive scrolls up.
      const { width, height } = page.viewportSize();
      if (job.mobile) {
        // Mobile WebKit has no mouse wheel. Scroll the scrollable ancestor
        // under the same point, as a swipe would, and let its scroll event run.
        return page.evaluate(({ x, y, points }) => {
          for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
            if (el.scrollHeight > el.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) {
              el.scrollBy({ top: -points, behavior: "instant" });
              return;
            }
          }
          throw new Error("no scrollable element at the window's middle");
        }, { x: width * 0.6, y: height * 0.5, points: args[0] });
      }
      await page.mouse.move(width * 0.6, height * 0.5);
      return page.mouse.wheel(0, -args[0]);
    }
    case "attach":
      return page.locator("input[type=file]").first().setInputFiles(args.map((name) => job.files[name]));
    case "wait":
      return target(page, args[0], args[1]).waitFor();
    case "wait-text":
      return text(page, args[0]).waitFor();
    default:
      throw new Error(`unknown action ${kind}`);
  }
}

// painted waits until the page has drawn its latest changes.
const painted = (page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });

// FRAME is how a documentation capture is framed, in CSS pixels: rounded
// like the window or screen it shows, with a hairline edge and a drop shadow
// on a transparent margin.
const FRAME = {
  margin: 48,
  radius: job.mobile ? 40 : 12,
  shadow: {
    light: "0 0 0 0.5px rgb(0 0 0 / 0.15), 0 20px 48px rgb(0 0 0 / 0.25)",
    dark: "0 0 0 0.5px rgb(255 255 255 / 0.18), 0 20px 48px rgb(0 0 0 / 0.6)",
  },
};

// frame redraws the capture at path inside FRAME, in place.
async function frame(path, scheme) {
  const png = readFileSync(path);
  const image = `data:image/png;base64,${png.toString("base64")}`;
  // A PNG's header holds its pixel width and height at bytes 16 and 20.
  const width = png.readUInt32BE(16) / job.scale;
  const height = png.readUInt32BE(20) / job.scale;
  const context = await browser.newContext({
    viewport: { width: width + 2 * FRAME.margin, height: height + 2 * FRAME.margin },
    deviceScaleFactor: job.scale,
  });
  const page = await context.newPage();
  await page.setContent(
    `<body style="margin:0;background:transparent"><img src="${image}" style="display:block;` +
      `margin:${FRAME.margin}px;width:${width}px;height:${height}px;border-radius:${FRAME.radius}px;` +
      `box-shadow:${FRAME.shadow[scheme]}"></body>`,
  );
  await page.locator("img").evaluate((img) => img.decode());
  await page.screenshot({ path, omitBackground: true });
  await context.close();
}

const browser = await playwright[job.browser].launch({ headless: true });
try {
  for (const [scheme, out] of Object.entries(job.out)) {
    await report("begin", { scheme });
    const context = await browser.newContext({
      viewport: job.viewport,
      deviceScaleFactor: job.scale,
      colorScheme: scheme,
      isMobile: job.mobile,
      hasTouch: job.mobile,
    });
    await context.addInitScript((storage) => {
      for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
    }, job.storage);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const check = () => {
      if (errors.length) throw new Error(`page error: ${errors.join("; ")}`);
    };
    await page.goto(job.url, { waitUntil: "load" });
    await report("loaded");
    await painted(page);
    check();
    for (const action of job.actions) {
      try {
        await act(page, action);
      } catch (error) {
        throw new Error(`${JSON.stringify(action)}: ${error.message.split("\n")[0]}`);
      }
      await report("settled");
      await painted(page);
      check();
    }
    // The pointer returns to where a page without actions has it, so the
    // control an action clicked is captured without its hover style.
    await page.mouse.move(0, 0);
    await painted(page);
    // Animations on the document timeline stop at a fixed frame: finite ones
    // at their end, infinite ones before they start. Scroll-driven ones, such
    // as a cut title's fade, are how the page looks at rest and stay.
    await page.evaluate(() => {
      for (const animation of document.getAnimations()) {
        if (animation.timeline !== document.timeline) continue;
        if (animation.effect.getComputedTiming().iterations === Infinity) animation.cancel();
        else animation.finish();
      }
    });
    const shot = { path: out, caret: "hide" };
    if (job.capture) await target(page, ...job.capture).screenshot(shot);
    else await page.screenshot(shot);
    check();
    if (job.frame) await frame(out, scheme);
    await context.close();
  }
} catch (error) {
  process.stdout.write(`${JSON.stringify({ step: "failed", error: error.message })}\n`);
  process.exitCode = 1;
} finally {
  input.close();
  process.stdin.pause();
  await browser.close();
}
