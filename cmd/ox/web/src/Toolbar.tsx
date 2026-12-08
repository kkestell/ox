import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import { Disconnected } from "./connection";
import { Icon, type SymbolName } from "./Icon";
import { useOx } from "./ox";
import { Spinner } from "./Spinner";

// ToolbarButton is an icon-only toolbar item named by its label, which shows
// as its tooltip, like SwiftUI's Label in a toolbar. A toggle reports
// whether it is on.
export function ToolbarButton(props: {
  label: string;
  symbol: SymbolName;
  pressed?: boolean;
  disabled?: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      class="toolbar-button"
      aria-label={props.label}
      title={props.label}
      aria-pressed={props.pressed === undefined ? undefined : props.pressed ? "true" : "false"}
      disabled={props.disabled}
      onClick={() => props.onClick()}
    >
      <Icon name={props.symbol} />
    </button>
  );
}

// ToolbarGroup is toolbar items sharing one glass capsule, as SwiftUI groups
// neighbouring items.
export function ToolbarGroup(props: { children: JSX.Element }) {
  return <div class="toolbar-group glass">{props.children}</div>;
}

// connection is what the window shows of the link to oxd: whether oxd's
// session list has arrived, and whether the link is down since.
export function useConnection() {
  const ox = useOx();
  const reconnecting = () => {
    const error = ox.error();
    return ox.listed() && !ox.ready() && !(error instanceof Disconnected && error.closed);
  };
  return { reconnecting };
}

// ReconnectingLabel says the link to oxd is down, once the session list has
// arrived.
export function ReconnectingLabel() {
  const ox = useOx();
  const { reconnecting } = useConnection();
  return (
    <Show when={reconnecting()}>
      <p class="reconnecting" role="status" aria-description={ox.error()?.message}>
        <Icon name="bolt.horizontal.circle" />
        Reconnecting to oxd…
      </p>
    </Show>
  );
}

// Unavailable is SwiftUI's ContentUnavailableView: a symbol over a title and
// its description, centered in the space it fills.
export function Unavailable(props: { title: string; symbol?: SymbolName; description?: string }) {
  return (
    <section class="unavailable" aria-label={props.title}>
      <Show when={props.symbol}>{(symbol) => <Icon name={symbol()} />}</Show>
      <h2>{props.title}</h2>
      <Show when={props.description}>{(description) => <p>{description()}</p>}</Show>
    </section>
  );
}

// NoListing stands in for the session list oxd has not sent: why the link is
// down, or a spinner while it connects.
export function NoListing(props: { title: string }) {
  const ox = useOx();
  return (
    <Show
      when={ox.error()}
      fallback={
        <div class="unavailable">
          <Spinner label="Connecting" />
        </div>
      }
    >
      {(error) => <Unavailable title={props.title} symbol="bolt.horizontal.circle" description={error().message} />}
    </Show>
  );
}
