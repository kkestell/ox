// Ox's extension for Pi. It registers Ox's MCP server, named and described
// in OX_PI_MCP, and asks oxd about every tool call through an input dialog
// titled ox:tool_call. oxd decides; the extension only forwards its answer.
export default function (pi) {
  const mcp = process.env.OX_PI_MCP
  // Tool commands do not inherit the forwarder's description.
  delete process.env.OX_PI_MCP
  if (mcp) {
    const { name, ...server } = JSON.parse(mcp)
    pi.registerMcpServer(name, server)
  }
  pi.on("tool_call", async (event, ctx) => {
    // A nested call's ID is its top-level call's ID, a slash, and a number.
    const call = { tool_name: event.toolName, tool_use_id: event.toolCallId.split("/")[0], input: event.input }
    // An abort resolves the dialog, and opens none once set.
    const answer = await ctx.ui.input("ox:tool_call", JSON.stringify(call), { signal: ctx.signal })
    if (answer === undefined) {
      return { block: true, reason: "The turn was stopped" }
    }
    const { behavior, message } = JSON.parse(answer)
    if (behavior === "allow") {
      return undefined
    }
    return { block: true, reason: message ? "The user denied this tool call: " + message : "The user denied this tool call" }
  })
}
