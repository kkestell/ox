// Tells Ur how much of the model's subscription is used: when Pi starts, when its model changes
// and after each run.

import { homedir } from "node:os";
import { join } from "node:path";
import { ModelRuntime } from "@earendil-works/pi-coding-agent";

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

// The logins of the user's own Pi. Pi renews one under a lock that every Pi shares.
let logins;

async function ask(url, token) {
  const reply = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (!reply.ok) throw new Error(`${url} answered ${reply.status}`);
  return reply.json();
}

// How long the billing month that ends at `end` lasts. It begins on the same day of the month
// before, or from the last day of a month, on the last day of the one before.
function monthBefore(end) {
  const start = new Date(end);
  start.setUTCDate(0);
  const next = new Date(end);
  next.setUTCDate(end.getUTCDate() + 1);
  if (next.getUTCDate() !== 1) {
    start.setUTCDate(Math.min(start.getUTCDate(), end.getUTCDate()));
  }
  return (end - start) / 1000;
}

// How to read the limits of each provider's subscription, or null without one.
const readers = {
  async "opencode-go"({ modelRegistry }) {
    const key = await modelRegistry.getApiKeyForProvider("opencode-go");
    const { usage } = await ask("https://opencode.ai/zen/go/v1/usage", key);
    return [
      [usage.rolling, 5 * HOUR],
      [usage.weekly, 7 * DAY],
      [usage.monthly, usage.monthly && monthBefore(new Date(usage.monthly.resetsAt))],
    ]
      .filter(([limit]) => limit)
      .map(([{ percent, resetsAt }, seconds]) => ({
        seconds,
        used: Math.round(percent),
        resets: Date.parse(resetsAt),
      }));
  },
  async openai({ model, modelRegistry }) {
    if (!modelRegistry.isUsingOAuth(model)) return null;
    // OpenAI refuses to tell the login the models run on, but tells this one of the same account.
    logins ??= ModelRuntime.create({
      authPath: join(homedir(), ".pi/agent/auth.json"),
      modelsPath: null,
      refreshOnCreate: false,
    });
    const login = await (await logins).getAuth("openai-codex");
    if (!login) throw new Error("the user’s own Pi has no openai-codex login");
    const url = "https://chatgpt.com/backend-api/wham/usage";
    const { rate_limit } = await ask(url, login.auth.apiKey);
    return [rate_limit.primary_window, rate_limit.secondary_window]
      .filter((limit) => limit)
      .map(({ limit_window_seconds, used_percent, reset_at }) => ({
        seconds: limit_window_seconds,
        used: Math.round(used_percent),
        resets: reset_at * 1000,
      }));
  },
};

async function report(ctx) {
  const provider = ctx.model?.provider;
  // Pi takes `ctx` back as it exits, which can come before the answer.
  const { ui } = ctx;
  const tell = (status) => ui.setStatus("ur:usage", JSON.stringify(status));
  try {
    const limits = await readers[provider]?.(ctx);
    if (limits) tell({ models: `${provider}/`, limits });
  } catch (error) {
    tell({ error: `${provider}: ${error.message}` });
  }
}

function reportUsage(pi) {
  for (const event of ["session_start", "model_select", "agent_settled"]) {
    // Not awaited, so Pi doesn't wait for the answer.
    pi.on(event, (_event, ctx) => void report(ctx));
  }
  // A login renewed but not saved would be lost.
  pi.on("session_shutdown", async () => {
    await (await logins)?.settleCredentialWrites();
  });
}
