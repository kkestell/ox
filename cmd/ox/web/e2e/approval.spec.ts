// Approvals against real Claude with Haiku. They run only with OX_LIVE=1, as
// make live does.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { haikuConfig } from "./services";
import { allow, expect, expectSetting, isRequest, newDraft, prompt, stop, test, toolCall, waiting } from "./ui";

test.skip(!process.env.OX_LIVE, "set OX_LIVE=1 to run against real Claude with Haiku");
test.setTimeout(180_000);
test.use({ config: haikuConfig });

test("Allow runs the tool", async ({ ox: page, services }) => {
  await newDraft(page);
  await expectSetting(page, "Permission Mode", "Manual");
  const approval = waiting(page).getByRole("article", { name: "Allow Bash?" });
  await prompt(page).fill("Run the Bash command `touch allowed.txt`, then reply with just the word done.");
  await prompt(page).press("Enter");
  await expect(approval).toContainText("touch allowed.txt", { timeout: 120_000 });
  await allow(approval);
  await expect(approval).toHaveCount(0);
  await expect(stop(page)).toHaveCount(0, { timeout: 120_000 });
  expect(existsSync(join(services.workspace, "allowed.txt"))).toBe(true);
});

test("a typed reply denies with that message", async ({ ox: page, services }) => {
  await newDraft(page);
  await expectSetting(page, "Permission Mode", "Manual");
  const approval = waiting(page).getByRole("article", { name: "Allow Bash?" });
  await prompt(page).fill(
    "Run the Bash command `touch denied.txt`. If it is denied, reply with just the word stopped.",
  );
  await prompt(page).press("Enter");
  await expect(approval).toContainText("touch denied.txt", { timeout: 120_000 });
  await approval.getByRole("textbox", { name: "Reply" }).fill("Do not create files.");
  await approval.getByRole("button", { name: "Deny" }).click();
  await expect(approval).toHaveCount(0);
  await expect(stop(page)).toHaveCount(0, { timeout: 120_000 });
  const shell = toolCall(page, "Bash");
  await shell.getByRole("button").click();
  await expect(shell).toContainText("Do not create files.");
  expect(existsSync(join(services.workspace, "denied.txt"))).toBe(false);
});

test("an AskUserQuestion is answered from its form", async ({ ox: page }) => {
  await newDraft(page);
  await expectSetting(page, "Permission Mode", "Manual");
  const approval = waiting(page).getByRole("article", { name: "Which color?" });
  await prompt(page).fill(
    'Load and call the AskUserQuestion tool now with one single-select question, "Which color?", with the options Red and Blue. Then reply with just the chosen color.',
  );
  await prompt(page).press("Enter");
  await expect(approval.getByRole("group", { name: /Which color\?/ })).toBeVisible({ timeout: 120_000 });
  await approval.getByRole("button", { name: "Red" }).click();
  const answer = page.waitForRequest(isRequest("session/approve"));
  await approval.getByRole("button", { name: "Submit" }).click();
  await expect(approval).toHaveCount(0);
  await expect(stop(page)).toHaveCount(0, { timeout: 120_000 });
  expect((await answer).postDataJSON().params.response.updatedInput.answers).toEqual({ "Which color?": "Red" });
});
