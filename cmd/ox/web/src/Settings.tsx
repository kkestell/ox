import type { JSX } from "@solidjs/web";
import { createEffect, createSignal, createUniqueId, Match, Show, Switch } from "solid-js";
import { ConfirmationDialog } from "./Dialogs";
import { Icon, type SymbolName } from "./Icon";
import { useOx } from "./ox";
import { Spinner } from "./Spinner";
import { pairingAddress } from "./window";

// Loaded is a reply a tab shows: its value, or why oxd refused it.
type Loaded<T> = { kind: "value"; value: T } | { kind: "failed"; message: string };

// OpenRouterKey is whether oxd has an OpenRouter API key stored, or the
// change to it in flight: saving starts only from absent and removing only
// from present.
type OpenRouterKey = "absent" | "present" | "saving" | "removing";

type Tab = "iphone" | "openrouter";
const tabs: { id: Tab; title: string; symbol: SymbolName }[] = [
  { id: "iphone", title: "iPhone", symbol: "iphone" },
  { id: "openrouter", title: "OpenRouter", symbol: "key" },
];

// Settings is Ox.app's Settings window: the iPhone tab shows the code Ox on
// iPhone scans to pair with this Mac and unpairs every iPhone, and the
// OpenRouter tab saves or removes the OpenRouter API key Ur uses. Each tab
// asks oxd for what it shows whenever the link comes up while it is open.
// Escape closes it.
export function Settings(props: { open: boolean; onClose(): void }) {
  const [tab, setTab] = createSignal<Tab>("iphone");
  const id = createUniqueId();
  let dialog!: HTMLDialogElement;
  createEffect(
    () => props.open,
    (open) => {
      if (open && !dialog.open) dialog.showModal();
      else if (!open && dialog.open) dialog.close();
    },
  );
  const current = () => tabs.find((t) => t.id === tab()) ?? tabs[0];
  return (
    <dialog ref={dialog} class="settings" aria-labelledby={`${id}-title`} onClose={() => props.onClose()}>
      <header>
        <button type="button" class="close" aria-label="Close" onClick={() => dialog.close()}>
          <Icon name="xmark.circle.fill" />
        </button>
        <h2 id={`${id}-title`}>{current().title}</h2>
        <div role="tablist" aria-label="Settings">
          {tabs.map((t) => (
            <button
              type="button"
              role="tab"
              id={`${id}-${t.id}`}
              aria-selected={tab() === t.id ? "true" : "false"}
              aria-controls={`${id}-panel`}
              onClick={() => setTab(t.id)}
            >
              <Icon name={t.symbol} />
              <span>{t.title}</span>
            </button>
          ))}
        </div>
      </header>
      <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab()}`} class="form">
        <div hidden={tab() !== "iphone"}>
          <IPhoneTab active={props.open && tab() === "iphone"} />
        </div>
        <div hidden={tab() !== "openrouter"}>
          <OpenRouterTab active={props.open && tab() === "openrouter"} />
        </div>
      </div>
    </dialog>
  );
}

// Reply is what a tab shows of oxd's reply: a note while oxd is not
// connected or has refused, a spinner until the reply arrives, and then its
// value.
function Reply<T>(props: { loaded: Loaded<T> | undefined; children: (value: () => T) => JSX.Element }) {
  const ox = useOx();
  return (
    <Switch>
      <Match when={!ox.ready()}>
        <Note headline="Not connected to oxd." />
      </Match>
      <Match when={props.loaded?.kind === "failed" && props.loaded}>
        {(failed) => <Note headline={failed().message} />}
      </Match>
      <Match when={props.loaded?.kind === "value" && props.loaded}>
        {(loaded) => props.children(() => loaded().value)}
      </Match>
      <Match when={true}>
        <div class="row center">
          <Spinner label="Loading" />
        </div>
      </Match>
    </Switch>
  );
}

// Note is a headline over its secondary explanation.
function Note(props: { headline: string; detail?: JSX.Element }) {
  return (
    <div class="row note">
      <p>{props.headline}</p>
      <Show when={props.detail}>
        <p class="detail">{props.detail}</p>
      </Show>
    </div>
  );
}

// createReply asks oxd with request each time the link comes up, at most one
// request at a time.
function createReply<T>(request: () => Promise<T>, active: () => boolean) {
  const ox = useOx();
  const [loaded, setLoaded] = createSignal<Loaded<T>>();
  const [busy, setBusy] = createSignal(false);
  const load = () => {
    if (busy()) return;
    setBusy(true);
    request()
      .then(
        (value) => setLoaded({ kind: "value", value }),
        (e: Error) => setLoaded({ kind: "failed", message: e.message }),
      )
      .finally(() => setBusy(false));
  };
  createEffect(
    () => ox.ready() && active(),
    (up) => {
      if (up) load();
    },
  );
  return { loaded, setLoaded, busy, setBusy };
}

function IPhoneTab(props: { active: boolean }) {
  const ox = useOx();
  const pairing = createReply(ox.iphonePairing, () => props.active);
  const unpair = () => {
    if (pairing.busy()) return;
    pairing.setBusy(true);
    ox.unpairIPhones()
      .then(
        (value) => pairing.setLoaded({ kind: "value", value }),
        (e: Error) => pairing.setLoaded({ kind: "failed", message: e.message }),
      )
      .finally(() => pairing.setBusy(false));
  };
  return (
    <Reply loaded={pairing.loaded()}>
      {(value) => (
        <Show
          when={value().code}
          fallback={
            <Note
              headline="iPhone connections are off."
              detail={
                <>
                  Set <code>iphone_port</code> in Ox’s configuration, then restart oxd.
                </>
              }
            />
          }
        >
          {(code) => <PairingCode code={code()} busy={pairing.busy()} onUnpair={unpair} />}
        </Show>
      )}
    </Reply>
  );
}

// PairingCode is the code that pairs an iPhone with this Mac, the address it
// sends the iPhone to, how to scan it, and the button that replaces it.
function PairingCode(props: { code: string; busy: boolean; onUnpair(): void }) {
  const [confirming, setConfirming] = createSignal(false);
  const address = () => pairingAddress(props.code) ?? "";
  return (
    <>
      <div class="row center">
        <QRCode text={props.code} label={`QR code for ${address()}`} />
      </div>
      <div class="row labeled">
        <span>Address</span>
        <span class="value">{address()}</span>
      </div>
      <p class="row footnote">Scan this code with Ox on your iPhone. Anyone who scans it can use Ox on this Mac.</p>
      <div class="row">
        <button
          type="button"
          class="bordered destructive-role"
          disabled={props.busy}
          onClick={() => setConfirming(true)}
        >
          Unpair All iPhones…
        </button>
      </div>
      <Show when={confirming()}>
        <ConfirmationDialog
          title="Unpair all iPhones?"
          message="Every iPhone is disconnected and stays out until it scans the new code."
          button="Unpair"
          destructive
          onConfirm={props.onUnpair}
          onClose={() => setConfirming(false)}
        />
      </Show>
    </>
  );
}

// QRCode draws text as a QR code with error correction level M, one square
// per dark module, scaled without smoothing. The encoder loads with it.
function QRCode(props: { text: string; label: string }) {
  const [path, setPath] = createSignal<{ d: string; size: number }>();
  createEffect(
    () => props.text,
    (text) => {
      void import("uqr").then(({ encode }) => {
        const { data, size } = encode(text, { ecc: "M", border: 1 });
        let d = "";
        data.forEach((row, y) => {
          row.forEach((dark, x) => {
            if (dark) d += `M${x} ${y}h1v1h-1z`;
          });
        });
        setPath({ d, size });
      });
    },
  );
  return (
    <Show when={path()}>
      {(qr) => (
        <svg
          class="qr"
          role="img"
          aria-label={props.label}
          viewBox={`0 0 ${qr().size} ${qr().size}`}
          shape-rendering="crispEdges"
        >
          <rect width="100%" height="100%" class="light" />
          <path d={qr().d} class="dark" />
        </svg>
      )}
    </Show>
  );
}

// OpenRouterTab saves or removes oxd's OpenRouter API key. A saved key is
// never shown again. The typed key stays in the field after a refused save,
// and is cleared once the key is stored.
function OpenRouterTab(props: { active: boolean }) {
  const ox = useOx();
  const reply = createReply<OpenRouterKey>(
    () => ox.openRouterKey().then(({ key_set }) => (key_set ? "present" : "absent")),
    () => props.active,
  );
  const key = reply.loaded;
  const id = createUniqueId();
  const [error, setError] = createSignal<string>();
  const [typed, setTyped] = createSignal("");
  const trimmed = () => typed().trim();
  const canSave = () => trimmed() !== "" && !reply.busy();
  // change shows to at once and sends request; done keeps it, and a refusal
  // returns the key to from.
  const change = (from: OpenRouterKey, to: OpenRouterKey, done: OpenRouterKey, request: () => Promise<unknown>) => {
    const loaded = key();
    if (reply.busy() || loaded?.kind !== "value" || loaded.value !== from || !ox.ready()) return;
    setError(undefined);
    reply.setLoaded({ kind: "value", value: to });
    reply.setBusy(true);
    request()
      .then(
        () => {
          reply.setLoaded({ kind: "value", value: done });
          if (done === "present") setTyped("");
        },
        (e: Error) => {
          reply.setLoaded({ kind: "value", value: from });
          setError(e.message);
        },
      )
      .finally(() => reply.setBusy(false));
  };
  const save = () => {
    if (canSave()) change("absent", "saving", "present", () => ox.setOpenRouterKey(trimmed()));
  };
  const remove = () => change("present", "removing", "absent", ox.clearOpenRouterKey);
  return (
    <Reply loaded={key()}>
      {(state) => (
        <>
          <Show
            when={state() === "present" || state() === "saving"}
            fallback={
              <form
                class="row labeled"
                onSubmit={(event) => {
                  event.preventDefault();
                  save();
                }}
              >
                <label for={`${id}-key`}>API Key</label>
                <input
                  id={`${id}-key`}
                  type="password"
                  placeholder="sk-or-v1-…"
                  value={typed()}
                  onInput={(event) => setTyped(event.currentTarget.value)}
                  autocomplete="off"
                />
                <Show when={state() !== "removing"} fallback={<Spinner label="Removing" />}>
                  <button type="submit" class="bordered" disabled={!canSave()}>
                    Save
                  </button>
                </Show>
              </form>
            }
          >
            <div class="row labeled">
              <span>API Key</span>
              <span class="value">••••••••••••</span>
              <Show when={state() !== "saving"} fallback={<Spinner label="Saving" />}>
                <button type="button" class="bordered" disabled={reply.busy()} onClick={remove}>
                  Remove
                </button>
              </Show>
            </div>
          </Show>
          <Show when={error()}>{(message) => <p class="row footnote">{message()}</p>}</Show>
        </>
      )}
    </Reply>
  );
}
