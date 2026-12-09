// Bounded, serial Simulator load. No probe-level retries; Playwright may dispatch more than one tap per click.
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { resolve } from "node:path";
import { webkit } from "@playwright/test";

const html = `<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <script>
    window.first = [window.token, sessionStorage.getItem('last')];
    sessionStorage.setItem('last', window.token);
    window.samples = [];
    addEventListener('click', e => samples.push({id:e.target.id, trusted:e.isTrusted, x:e.clientX, y:e.clientY}), true);
  </script>
  <style>body { height: 300vh } section { position:fixed; display:flex } button { width:42px;height:32px }
    .upper {top:4px;left:4px} .lower {bottom:4px;right:4px}</style>
  <section class=upper><button id=A>A</button><button id=B>B</button></section>
  <section class=lower><button id=C>C</button><button id=D>D</button></section>`;
const arrivals = [];
const server = http.createServer(async (req, res) => {
  if (req.method === "POST") {
    const value = Buffer.concat(await Array.fromAsync(req)).toString();
    arrivals.push(value);
    res.end(value);
  } else {
    res.setHeader("Content-Type", "text/html");
    res.end(html);
  }
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await webkit.launch({ executablePath: resolve(import.meta.dirname, "browser.py") });
const failures = [];
const counts = {};
async function check(cycle, name, fn) {
  counts[name] = (counts[name] ?? 0) + 1;
  try {
    await fn();
  } catch (e) {
    const detail = { cycle, name, error: e.message };
    failures.push(detail);
    console.error(JSON.stringify(detail));
  }
}
try {
  for (let cycle = 1; cycle <= 6; cycle++) {
    const page = await browser.newPage({
      viewport: { width: 402, height: 714 },
      deviceScaleFactor: 3,
      isMobile: true,
      hasTouch: true,
    });
    page.setDefaultTimeout(5000);
    try {
      await page.addInitScript((token) => {
        window.token = token;
      }, cycle);
      await page.goto(url);
      await check(cycle, "fresh document", async () => {
        assert.deepEqual(await page.evaluate(() => window.first), [cycle, null]);
      });
      await check(cycle, "out-of-order POST pair", async () => {
        const gate = Promise.withResolvers();
        const start = arrivals.length;
        await page.route("**/pair/*", async (route) => {
          if (route.request().url().endsWith("/1")) await gate.promise;
          await route.continue({ postData: `${cycle}:${route.request().postData()}` });
        });
        try {
          await page.evaluate(() => {
            window.replies = [];
            for (const n of [1, 2])
              fetch(`/pair/${n}`, { method: "POST", body: String(n) })
                .then((r) => r.text())
                .then((text) => window.replies.push(text));
          });
          await page.waitForFunction(() => window.replies.length > 0);
          assert.deepEqual(arrivals.slice(start), [`${cycle}:2`]);
          gate.resolve();
          await page.waitForFunction(() => window.replies.length === 2);
          assert.deepEqual(await page.evaluate(() => window.replies), [`${cycle}:2`, `${cycle}:1`]);
          assert.deepEqual(arrivals.slice(start), [`${cycle}:2`, `${cycle}:1`]);
        } finally {
          gate.resolve();
        }
      });
      for (const [phase, order] of [
        ["initial", "ABDC"],
        ["scrolled", "CDAB"],
      ]) {
        if (phase === "scrolled") await page.evaluate(() => window.scrollTo(0, window.innerHeight));
        for (const id of order) {
          await check(cycle, `${phase} tap ${id}`, async () => {
            const button = page.getByRole("button", { name: id, exact: true });
            const before = await page.evaluate(() => window.samples.length);
            const rect = await button.boundingBox();
            await button.click();
            await page.waitForFunction((n) => window.samples.length > n, before, { timeout: 1000 });
            const [event] = await page.evaluate((n) => window.samples.slice(n), before);
            assert.equal(event.id, id, JSON.stringify({ rect, event }));
            assert.equal(event.trusted, true);
          });
        }
      }
    } finally {
      await page.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}
console.log(JSON.stringify({ counts, failures }, null, 2));
process.exitCode = failures.length ? 1 : 0;
