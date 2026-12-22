// Browser hot reloading is off because Bun's dev server drops CSS module
// imports while it is on (https://github.com/oven-sh/bun/issues/18258). This
// test pins that bug. When a Bun upgrade fixes it, the test fails: turn
// `hmr` back on in src/server/index.ts and
// delete this test and test/fixtures/css-module.

import { expect, test } from "bun:test";
import { serve } from "bun";
import page from "./fixtures/css-module/index.html";

/** The page's script as the dev server sends it, with or without HMR. */
async function script(hmr: boolean) {
  const server = serve({
    hostname: "127.0.0.1",
    port: 0,
    routes: { "/": page },
    development: { hmr, console: false },
  });
  try {
    const html = await (await fetch(server.url)).text();
    const src = /<script[^>]*src="([^"]+)"/.exec(html)?.[1];
    if (src === undefined) throw new Error(`no script in ${html}`);
    return await (await fetch(new URL(src, server.url))).text();
  } finally {
    await server.stop(true);
  }
}

/** Whether the script carries the module's class map, `box: "box_…"`. */
const keepsClasses = (code: string) => /\bbox\s*:\s*"box_/.test(code);

test("Bun's dev server still drops CSS module imports under HMR (oven-sh/bun#18258)", async () => {
  expect(keepsClasses(await script(false))).toBeTrue();
  expect(
    keepsClasses(await script(true)),
    "Bun now keeps CSS module imports under HMR. Turn hmr back on in src/server/index.ts and delete this test.",
  ).toBeFalse();
});
