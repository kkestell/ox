// Capture both themes in one browser. Each page has its own relay and daemon.

import { createRequire } from "node:module";
import { join } from "node:path";

const job = JSON.parse(process.argv[2]);
const playwright = createRequire(join(job.web, "package.json"))("@playwright/test");

// target is the element an action names by ARIA role and accessible name,
// the index-th match when given.
function target(page, role, name, index) {
  const all = page.getByRole(role, { name, exact: true });
  return index === undefined ? all.first() : all.nth(index);
}

const text = (page, value) => page.getByText(value, { exact: true }).first();

// act runs one scene action. Each is a list: its kind, then its arguments.
async function act(page, [kind, ...args], files) {
  switch (kind) {
    case "click":
      return target(page, args[0], args[1], args[2]).click();
    case "click-text":
      return text(page, args[0]).click();
    case "context-menu":
      return target(page, args[0], args[1]).click({ button: "right" });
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
      const point = { x: width * 0.6, y: height * 0.5 };
      const scrollable = await page.waitForFunction(({ x, y }) => {
        for (let el = document.elementFromPoint(x, y); el; el = el.parentElement) {
          if (el.scrollHeight > el.clientHeight && /^(auto|scroll)$/.test(getComputedStyle(el).overflowY)) return el;
        }
      }, point);
      // Mobile WebKit has no mouse wheel. Scroll the same element as a swipe.
      if (job.mobile) return scrollable.evaluate((el, points) => el.scrollBy({ top: -points, behavior: "instant" }), args[0]);
      await page.mouse.move(point.x, point.y);
      return page.mouse.wheel(0, -args[0]);
    }
    case "attach":
      return page.locator("input[type=file]").first().setInputFiles(args.map((name) => files[name]));
    case "disconnect":
      // Every request for the event stream fails from here on, and the page
      // reopens its stream as it does on returning to the front.
      await page.route("**/events", (route) => route.abort());
      return page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    case "wait":
      return target(page, args[0], args[1]).waitFor();
    case "wait-text":
      return text(page, args[0]).waitFor();
    default:
      throw new Error(`unknown action ${kind}`);
  }
}

// painted waits until the page has drawn its latest changes: its view
// transitions have finished, and a frame has passed with no frame work pending.
const painted = (page) =>
  page.evaluate(async () => {
    await document.fonts.ready;
    const frame = () => new Promise((resolve) => window.shotFrame(resolve));
    do {
      await Promise.all(window.shotTransitions);
      await frame();
      await frame();
    } while (window.shotFramesPending());
  });

const browser = await playwright[job.browser].launch({ headless: true });
try {
  for (const { scheme, out, url, files } of job.jobs) {
    const context = await browser.newContext({
      viewport: job.viewport,
      deviceScaleFactor: job.scale,
      colorScheme: scheme,
      isMobile: job.mobile,
      hasTouch: job.mobile,
    });
    // The page's clock stands at the time the scene's ages count back from.
    await context.clock.setFixedTime(job.now);
    await context.addInitScript((storage) => {
      for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
      // POST /rpc acknowledges forwarding, not completion. Observe the real
      // replies on this capture page's event stream without waiting for EOF.
      window.shotReplies = {};
      // The page applies what oxd sends over several animation frames, so the
      // page counts the frame callbacks it has pending for painted to wait on.
      const requestFrame = window.requestAnimationFrame.bind(window);
      const cancelFrame = window.cancelAnimationFrame.bind(window);
      const frames = new Set();
      window.shotFrame = requestFrame;
      window.shotFramesPending = () => frames.size;
      window.requestAnimationFrame = (callback) => {
        const id = requestFrame((time) => {
          frames.delete(id);
          callback(time);
        });
        frames.add(id);
        return id;
      };
      window.cancelAnimationFrame = (id) => {
        frames.delete(id);
        cancelFrame(id);
      };
      // A view transition's animations start a frame after it does, so the
      // page records each one for painted to wait on.
      window.shotTransitions = [];
      const startViewTransition = document.startViewTransition?.bind(document);
      if (startViewTransition) {
        document.startViewTransition = (...args) => {
          const transition = startViewTransition(...args);
          window.shotTransitions.push(transition.finished.catch(() => {}));
          return transition;
        };
      }
      window.EventSource = class extends EventSource {
        constructor(...args) {
          super(...args);
          this.addEventListener("message", ({ data }) => {
            const { id, error } = JSON.parse(data);
            if (id !== undefined) window.shotReplies[id] = error?.message ?? null;
          });
        }
      };
    }, job.storage);
    const page = await context.newPage();
    page.setDefaultTimeout(10_000);
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const check = () => {
      if (errors.length) throw new Error(`page error: ${errors.join("; ")}`);
    };
    const calls = [];
    const rpc = (request) => new URL(request.url()).pathname === "/rpc";
    page.on("request", (request) => { if (rpc(request)) calls.push(request.postDataJSON().id); });
    let completed = 0;
    const settle = async () => {
      do {
        const ids = calls.slice(completed);
        completed = calls.length;
        if (ids.length) await page.waitForFunction((ids) => ids.every((id) => id in window.shotReplies), ids);
        await painted(page);
      } while (completed < calls.length);
      check();
    };
    const selected = new URL(url).hash.slice(1);
    const methods = ["workspace/list", "harness/list", ...(selected ? ["session/get"] : [])];
    const [responses] = await Promise.all([Promise.all(methods.map((method) => page.waitForResponse((r) => {
      if (!rpc(r.request())) return false;
      const body = r.request().postDataJSON();
      return body.method === method && (method !== "session/get" || body.params.session_id === selected);
    }).catch((error) => {
      if (!calls.length) process.exitCode = 2;
      throw new Error(`bootstrap ${method} at ${url}: ${error.message.split("\n")[0]}`);
    }))), page.goto(url)]);
    for (const r of responses) {
      if (!r.ok() || await r.finished()) throw new Error(`bootstrap POST failed: ${r.status()}`);
    }
    await settle();
    for (const r of responses) {
      const { id, method } = r.request().postDataJSON();
      const error = await page.evaluate((id) => window.shotReplies[id], id);
      if (error) throw new Error(`${method}: ${error}`);
    }
    for (const action of job.actions) {
      try {
        await act(page, action, files);
      } catch (error) {
        throw new Error(`${JSON.stringify(action)}: ${error.message.split("\n")[0]}`);
      }
      await settle();
    }
    // The pointer returns to where a page without actions has it, so the
    // control an action clicked is captured without its hover style.
    await page.mouse.move(0, 0);
    await page.evaluate(() => Promise.all(Array.from(document.images, (image) => image.decode().catch(() => {}))));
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
    await context.close();
  }
} catch (error) {
  console.error(error.message);
  process.exitCode ||= 1;
} finally {
  await browser.close();
}
