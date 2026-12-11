import type { Page } from "@playwright/test";
import { expect } from "./oxd.ts";

export const sessionActions = (page: Page) => page.getByRole("button", { name: "Session Actions" });

export async function openSessionMenu(page: Page) {
  await sessionActions(page).click();
  const menu = page.getByRole("menu", { name: "Session Actions" });
  await expect(menu).toBeVisible();
  return menu;
}

export async function expectProcesses(page: Page, phone: boolean, count: number) {
  const name = /Processes · \d+ running/;
  const control = phone
    ? (await openSessionMenu(page)).getByRole("menuitem", { name })
    : page.getByRole("button", { name });
  if (count) await expect(control).toHaveAccessibleName(`Processes · ${count} running`);
  else if (phone) await expect(control).toHaveCount(0);
  else await expect(page.getByRole("button", { name: "Processes", exact: true })).toBeDisabled();
  if (phone) await page.getByRole("dialog", { name: "Session Actions" }).getByRole("button", { name: "Close" }).click();
}

export async function openProcesses(page: Page, phone: boolean, count: number) {
  const name = `Processes · ${count} running`;
  if (phone) await (await openSessionMenu(page)).getByRole("menuitem", { name }).click();
  else await page.getByRole("button", { name }).click();
}
