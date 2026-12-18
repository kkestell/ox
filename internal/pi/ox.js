// Ox's extension for Pi. It registers Ox's MCP server, named and described
// in OX_PI_MCP, and asks oxd about every tool call through an input dialog
// titled ox:tool_call. oxd decides; the extension only forwards its answer.
// An allow's updatedInput replaces the call's input. The extension also
// registers AskUserQuestion, whose result reports the answers an allow's
// updatedInput carries. It forwards each ready status event of the
// pi-subscription-usage package to oxd as the status entry ox:usage.
export default function (pi) {
  // A session's context is stale once Pi replaces the session. This handler
  // runs before the package's, which emits only after its own.
  let ui
  pi.on("session_start", (_event, ctx) => {
    ui = ctx.ui
  })
  pi.events.on("subscription-usage/status/v1", (event) => {
    if (event.status === "ready") {
      ui.setStatus("ox:usage", JSON.stringify(event))
    }
  })
  const mcp = process.env.OX_PI_MCP
  // Tool commands do not inherit the forwarder's description.
  delete process.env.OX_PI_MCP
  if (mcp) {
    const { name, ...server } = JSON.parse(mcp)
    pi.registerMcpServer(name, server)
  }
  pi.registerTool({
    name: "AskUserQuestion",
    label: "AskUserQuestion",
    promptSnippet: "Ask the user questions with options to choose from",
    description: `Use this tool only when you are blocked on a decision that is genuinely the user's to make: one you cannot resolve from the request, the code, or sensible defaults.

Usage notes:
- Users will always be able to select "Other" to provide custom text input
- Use multiSelect: true to allow multiple answers to be selected for a question
- If you recommend a specific option, make that the first option in the list and add "(Recommended)" at the end of the label

Reserve this for decisions where the user's answer changes what you do next — not for choices with a conventional default or facts you can verify in the codebase yourself. In those cases pick the obvious option, mention it in your response, and proceed.

The user may see only the question dialog: tool results and text you wrote earlier in this turn may not be on their screen while it is open. Make each question stand on its own: if it depends on something you found, say so briefly, and name the items you are asking about in the question itself.`,
    parameters: {
      type: "object",
      additionalProperties: false,
      required: ["questions"],
      properties: {
        questions: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          description: "Questions to ask the user (1-4 questions)",
          items: {
            type: "object",
            required: ["question", "header", "options", "multiSelect"],
            properties: {
              question: {
                type: "string",
                description:
                  'The complete question to ask the user. Should be clear, specific, and end with a question mark. Example: "Which library should we use for date formatting?" If multiSelect is true, phrase it accordingly, e.g. "Which features do you want to enable?"',
              },
              header: {
                type: "string",
                maxLength: 12,
                description: 'Very short label displayed as a chip/tag (max 12 chars). Examples: "Auth method", "Library", "Approach".',
              },
              options: {
                type: "array",
                minItems: 2,
                maxItems: 4,
                description:
                  "The available choices for this question. Must have 2-4 options. Each option should be a distinct, mutually exclusive choice (unless multiSelect is enabled). There should be no 'Other' option, that will be provided automatically.",
                items: {
                  type: "object",
                  required: ["label", "description"],
                  properties: {
                    label: {
                      type: "string",
                      description:
                        "The display text for this option that the user will see and select. Should be concise (1-5 words) and clearly describe the choice.",
                    },
                    description: {
                      type: "string",
                      description:
                        "Explanation of what this option means or what will happen if chosen. Useful for providing context about trade-offs or implications.",
                    },
                  },
                },
              },
              multiSelect: {
                type: "boolean",
                default: false,
                description:
                  "Set to true to allow the user to select multiple options instead of just one. Use when choices are not mutually exclusive.",
              },
            },
          },
        },
      },
    },
    async execute(_id, input) {
      return { content: [{ type: "text", text: answered(input) }], details: undefined }
    },
  })
  pi.on("turn_end", async (event, ctx) => {
    if (event.outcome === "completed") await ctx.ui.input("ox:next-input", "", { signal: ctx.signal })
  })
  pi.on("tool_call", async (event, ctx) => {
    // A nested call's ID is its top-level call's ID, a slash, and a number.
    const call = { tool_name: event.toolName, tool_use_id: event.toolCallId.split("/")[0], input: event.input }
    // An abort resolves the dialog, and opens none once set.
    const answer = await ctx.ui.input("ox:tool_call", JSON.stringify(call), { signal: ctx.signal })
    if (answer === undefined) {
      return { block: true, reason: "The turn was stopped" }
    }
    const { behavior, message, updatedInput } = JSON.parse(answer)
    if (behavior === "allow") {
      if (updatedInput) {
        // Pi runs the call with event.input, changed in place.
        for (const key of Object.keys(event.input)) delete event.input[key]
        Object.assign(event.input, updatedInput)
      }
      return undefined
    }
    return { block: true, reason: message ? "The user denied this tool call: " + message : "The user denied this tool call" }
  })
}

// answered is Claude Code's AskUserQuestion result for input's answers; see
// docs/dev/harnesses/claude-code.md.
function answered({ questions, answers = {} }) {
  const given = questions.filter((q) => answers[q.question])
  if (given.length === 0) {
    return "The user did not answer the questions."
  }
  const pairs = given.map((q) => `"${q.question}"="${answers[q.question]}"`).join(", ")
  const labelled = given.every((q) => {
    const isLabel = (a) => q.options.some((o) => o.label === a)
    const a = answers[q.question]
    return q.multiSelect ? a.split(", ").every(isLabel) : isLabel(a)
  })
  if (labelled) {
    return `Your questions have been answered: ${pairs}. You can now continue with these answers in mind.`
  }
  return `The user answered: ${pairs}. Read the answers carefully — they may request clarification, changes, or that you not proceed — and follow what they actually say.`
}
