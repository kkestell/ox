// Standalone capability probe. No Ox spec or app code involved.
import assert from "node:assert/strict";
import { once } from "node:events";
import http from "node:http";
import { resolve } from "node:path";
import { webkit } from "@playwright/test";

const requests = [];
const server = http.createServer(async (request, response) => {
  if (request.url === "/echo") {
    const body = await Array.fromAsync(request);
    const text = Buffer.concat(body).toString();
    requests.push(text);
    response.end(text);
    return;
  }
  response.setHeader("Content-Type", "text/html");
  response.end(`<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
    <script>window.first = [window.early, new Date().getUTCFullYear()];
    window.fired = false; setTimeout(() => window.fired = true, 30000)</script><button>Probe</button>`);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const browser = await webkit.launch({ executablePath: resolve(import.meta.dirname, "browser.py") });
try {
  const page = await browser.newPage({
    viewport: { width: 402, height: 714 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  });
  page.setDefaultTimeout(8000);
  await page.addInitScript(() => {
    window.early = "first";
  });
  await page.clock.install({ time: new Date("2001-01-01T00:00:00Z") });
  let routed = false;
  await page.route("**/echo", async (route) => {
    assert.equal(route.request().postData(), "original");
    routed = true;
    await route.continue({ postData: "rewritten" });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const first = await page.evaluate(() => window.first);
  assert.deepEqual(first, ["first", 2001]);
  await page.clock.fastForward(30000);
  assert.equal(await page.evaluate(() => window.fired), true);
  console.log("First inline script saw", first, "and the 30s timer fired on fastForward");
  const png = await page.screenshot();
  console.log("Page screenshot:", png.readUInt32BE(16), "×", png.readUInt32BE(20));
  // Evaluate with an assertion deadline: a swallowed inspector error must not hang the probe.
  await page.evaluate(() => {
    window.echo = fetch("/echo", { method: "POST", body: "original" }).then((r) => r.text());
  });
  await page.waitForFunction(async () => (await window.echo) === "rewritten", null, { timeout: 6000 });
  assert.equal(routed, true);
  assert.deepEqual(requests, ["rewritten"]);
  console.log("page.route intercepted 'original'; HTTP server and page received 'rewritten'");
  await page.close();
} finally {
  await browser.close();
  server.close();
}
