import type { JSX } from "@solidjs/web";
import { createMemo, For, Show } from "solid-js";
import { useOx } from "./ox";
import type { ContextUsage, UsageWindow } from "./protocol";
import { contextFraction, contextSummary, reading, windowName } from "./usageWindow";

// StatusLine is the line under the composer, outside its glass. Its content
// sits at its trailing edge, and it keeps one line's height while empty, so
// the composer stays put when content arrives.
export function StatusLine(props: { children?: JSX.Element }) {
  return <div class="status-line">{props.children}</div>;
}

// UsageLine is the session's subscription usage, one entry per limit, such as
// "5h 22% 1h 44m", its percentage colored by how far its use runs from its
// pace.
export function UsageLine(props: { windows: UsageWindow[] }) {
  const ox = useOx();
  return (
    // biome-ignore lint/a11y/useSemanticElements: the entries are a labeled group of readings, not form controls.
    <span class="usage" role="group" aria-label="Usage">
      <For each={props.windows} keyed={(window) => window.interval_seconds}>
        {(window, i) => {
          const current = createMemo(() => {
            const r = reading(window(), ox.clock());
            return r.kind === "current" ? r : undefined;
          });
          return (
            <>
              <Show when={i() > 0}>
                <span class="separator">·</span>
              </Show>
              <span class="window">
                <Show when={current()} fallback={`${windowName(window())} reset`}>
                  {(r) => (
                    <>
                      {windowName(window())} <span class={["percent", r().pace]}>{r().percent}%</span>{" "}
                      <span class="left">{r().left}</span>
                    </>
                  )}
                </Show>
              </span>
            </>
          );
        }}
      </For>
    </span>
  );
}

// ContextRing is the share of the model's context window in use: a ring that
// fills clockwise from the bottom.
export function ContextRing(props: { context: ContextUsage }) {
  const summary = () => contextSummary(props.context);
  // The circle's path starts at 3 o'clock; the turn starts it at 6.
  return (
    <svg class="context-ring" viewBox="0 0 11 11" role="img" aria-label="Context" aria-description={summary()}>
      <title>{summary()}</title>
      <circle class="track" cx="5.5" cy="5.5" r="4.5" />
      <circle
        class="fill"
        cx="5.5"
        cy="5.5"
        r="4.5"
        pathLength="1"
        stroke-dasharray={`${contextFraction(props.context)} 1`}
      />
    </svg>
  );
}
