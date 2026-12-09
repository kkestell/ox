import { chromium } from "@playwright/test";
import { Builder } from "selenium-webdriver";
import { chromiumCounters } from "./page.ts";
import type { Engine } from "./report.ts";

type ProfilePage = {
  version: string;
  goto(url: string): Promise<unknown>;
  evaluate<A, T>(fn: (arg: A) => T | Promise<T>, arg: A): Promise<T>;
  close(): Promise<void>;
} & ({ engine: "chromium"; work: Awaited<ReturnType<typeof chromiumCounters>> } | { engine: "safari" });

export type { ProfilePage };

const viewport = { width: 1200, height: 660 };

export async function openPage(engine: Engine): Promise<ProfilePage> {
  if (engine === "chromium") {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage({ viewport });
      return {
        engine,
        work: await chromiumCounters(page, "threadTicks"),
        version: browser.version(),
        goto: (url) => page.goto(url),
        evaluate: (fn, arg) => page.evaluate(`(${fn})(${JSON.stringify(arg)})`),
        close: () => browser.close(),
      };
    } catch (error) {
      await browser.close();
      throw error;
    }
  }
  // SafariDriver owns a new automation window, separate from personal browsing.
  const driver = await new Builder().forBrowser("safari").build();
  try {
    const chrome = await driver.executeScript<number>("return outerHeight - innerHeight");
    await driver
      .manage()
      .window()
      .setRect({ width: viewport.width, height: viewport.height + chrome });
    await driver.manage().setTimeouts({ script: 25_000 });
    const version = (await driver.getCapabilities()).getBrowserVersion();
    if (!version) throw Error("safaridriver returned no browser version");
    return {
      engine,
      version,
      goto: (url) => driver.get(url),
      // WebDriver Execute Script awaits returned promises in the page realm.
      evaluate: (fn, arg) => driver.executeScript(`return (${fn})(arguments[0])`, arg),
      close: () => driver.quit(),
    };
  } catch (error) {
    await driver.quit();
    throw error;
  }
}
