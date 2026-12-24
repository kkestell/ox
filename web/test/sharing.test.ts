import { expect, jest, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { serve } from "bun";
import { Sharer } from "../src/server/sharing";

test("a page shared over a VPN opens once the VPN connects", () => {
  const directory = mkdtempSync(join(os.tmpdir(), "ur-sharing-"));
  const file = join(directory, "shared-address");
  writeFileSync(file, "100.64.0.1");
  const interfaces = spyOn(os, "networkInterfaces").mockReturnValue({});
  jest.useFakeTimers();
  // Stands in for the VPN's address, which this computer does not have.
  const sharer = new Sharer(file, () =>
    serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() }),
  );
  try {
    jest.advanceTimersByTime(60_000);
    expect(sharer.sharing).toEqual({
      address: "100.64.0.1",
      url: null,
      networks: [],
    });
    interfaces.mockReturnValue({
      utun4: [
        {
          address: "100.64.0.1",
          netmask: "255.255.255.255",
          family: "IPv4",
          mac: "00:00:00:00:00:00",
          internal: false,
          cidr: "100.64.0.1/32",
        },
      ],
    });
    jest.advanceTimersByTime(60_000);
    expect(sharer.sharing.url).toStartWith("http://");
    expect(sharer.sharing.networks).toEqual([
      { address: "100.64.0.1", vpn: true },
    ]);
  } finally {
    sharer.stop();
    jest.useRealTimers();
    interfaces.mockRestore();
    rmSync(directory, { recursive: true });
  }
});
