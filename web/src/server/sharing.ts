// Serves the page at one more address of this computer, which the user chose
// for their other devices, and remembers it.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import type { Server } from "bun";
import type { Network, Sharing } from "../shared/api";

/** How long to wait before looking again for an address this computer lacks. */
const retryMs = 5000;

/** The addresses this computer has now. */
function addresses() {
  return Object.values(os.networkInterfaces()).flatMap((found) => found ?? []);
}

/** The networks this computer is on now. */
function networks(): Network[] {
  return addresses()
    .filter(({ family, internal }) => family === "IPv4" && !internal)
    .map(({ address, mac }) => ({
      address,
      // A VPN's interface is no hardware, so it has no hardware address.
      vpn: mac === "00:00:00:00:00:00",
    }));
}

export class Sharer {
  private address: string | null;
  private server: Server<unknown> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    /** Has the address between runs. */
    private readonly file: string,
    private readonly serve: (address: string) => Server<unknown>,
  ) {
    this.address = (existsSync(file) && readFileSync(file, "utf8")) || null;
    this.open();
  }

  get sharing(): Sharing {
    return {
      address: this.address,
      url: this.server?.url.href ?? null,
      networks: networks(),
    };
  }

  /** Serves the page at `address` in place of the last one, or at none. */
  share(address: string | null) {
    this.stop();
    this.address = address;
    writeFileSync(this.file, address ?? "");
    this.open();
  }

  /** Disconnects whoever is on the address, until the next run. */
  stop() {
    clearTimeout(this.timer);
    void this.server?.stop(true);
    this.server = null;
  }

  /** Serves the page at the address once this computer has it, as when a VPN connects. */
  private open() {
    const { address } = this;
    if (address === null) return;
    if (addresses().some((had) => had.address === address)) {
      this.server = this.serve(address);
    } else {
      this.timer = setTimeout(() => this.open(), retryMs);
    }
  }
}
