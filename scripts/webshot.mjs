// Captures the web client in headless Playwright for scripts/compare.py. It
// reads a job as JSON on stdin and writes one PNG per color scheme:
//
//   {"web": "<cmd/ox/web>", "url": "...", "browser": "chromium" | "webkit",
//    "viewport": {"width": 1440, "height": 900}, "scale": 2, "mobile": false,
//    "settle": 2, "storage": {"key": "value"}, "files": {"name": "/path.png"},
//    "actions": [...], "out": {"light": "/path.png", "dark": "/path.png"}}
//
// Playwright comes from the web client's own node_modules.

import { createRequire } from "node:module";
import { join } from "node:path";

const job = JSON.parse(await new Promise((resolve) => {
  let text = "";
  process.stdin.on("data", (chunk) => (text += chunk));
  process.stdin.on("end", () => resolve(text));
}));
const playwright = createRequire(join(job.web, "package.json"))("playwright");

const sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

// target is the element an action names by ARIA role and accessible name,
// the index-th match when given.
function target(page, role, name, index) {
  const all = page.getByRole(role, { name, exact: true });
  return index === undefined ? all.first() : all.nth(index);
}

// act runs one scene action. Each is a list: its kind, then its arguments.
async function act(page, [kind, ...args]) {
  switch (kind) {
    case "click":
      return target(page, args[0], args[1], args[2]).click();
    case "click-text":
      return page.getByText(args[0], { exact: true }).first().click();
    case "hover":
      return target(page, args[0], args[1], args[2]).hover();
    case "fill":
      return target(page, args[0], args[1]).fill(args[2]);
    case "type":
      await target(page, args[0], args[1]).click();
      return page.keyboard.type(args[2]);
    case "press":
      return page.keyboard.press(args[0]);
    case "scroll": {
      // As ax scroll does on the Mac: at the window's middle, positive scrolls up.
      const { width, height } = page.viewportSize();
      await page.mouse.move(width * 0.6, height * 0.5);
      return page.mouse.wheel(0, -args[0]);
    }
    case "attach":
      return page.locator("input[type=file]").first().setInputFiles(args.map((name) => job.files[name]));
    case "sleep":
      return sleep(args[0]);
    default:
      throw new Error(`unknown web action: ${kind}`);
  }
}

const browser = await playwright[job.browser].launch({ headless: true });
try {
  for (const [scheme, out] of Object.entries(job.out)) {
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
    page.on("pageerror", (error) => console.error(`page error: ${error.message}`));
    await page.goto(job.url);
    await page.evaluate(() => document.fonts.ready);
    await sleep(job.settle);
    page.setDefaultTimeout(5000);
    for (const action of job.actions) {
      try {
        await act(page, action);
      } catch (error) {
        console.error(`web action ${JSON.stringify(action)} failed: ${error.message.split("\n")[0]}`);
      }
      await sleep(0.35);
    }
    await sleep(0.5);
    await page.screenshot({ path: out, animations: "disabled", caret: "hide" });
    console.log(out);
    await context.close();
  }
} finally {
  await browser.close();
}
