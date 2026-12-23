// Loaded into a real Pi, answers for the providers that tell how much of a subscription is used and
// for the one that renews an `openai-codex` login. Pi reaches nothing else but this machine.

const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "fixture" } };
const renewed = `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.e30`;

// When the month resets, at each reading.
const months = ["2027-01-09T00:00:00.000Z", "2027-02-28T13:00:00.000Z"];

const answers = {
  "https://opencode.ai/zen/go/v1/usage": (request) =>
    request.headers.get("authorization") === "Bearer go" && {
      usage: {
        rolling: { percent: 0, resetsAt: "2026-12-23T22:00:00.000Z" },
        weekly: { percent: 64, resetsAt: "2026-12-28T00:00:00.000Z" },
        monthly: { percent: 48, resetsAt: months.shift() },
      },
    },
  "https://auth.openai.com/oauth/token": async (request) =>
    new URLSearchParams(await request.text()).get("refresh_token") === "old" && {
      access_token: renewed,
      refresh_token: "new",
      expires_in: 864_000,
    },
  "https://chatgpt.com/backend-api/wham/usage": (request) =>
    request.headers.get("authorization") === `Bearer ${renewed}` && {
      rate_limit: {
        primary_window: {
          used_percent: 65,
          limit_window_seconds: 604_800,
          reset_at: 1_798_323_588,
        },
        secondary_window: null,
      },
    },
};

let real = globalThis.fetch;

async function answer(input, init) {
  const { href, hostname } = new URL(input.url ?? input);
  if (hostname === "127.0.0.1") return real(input, init);
  const body = await answers[href]?.(new Request(input, init));
  return body ? Response.json(body) : new Response(null, { status: 401 });
}

// Pi replaces `fetch` as it starts.
Object.defineProperty(globalThis, "fetch", {
  get: () => answer,
  set: (replacement) => {
    real = replacement;
  },
});
