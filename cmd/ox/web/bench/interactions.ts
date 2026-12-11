import type { Rendered, Scenario } from "./scripts.ts";

// These functions execute in the page, unchanged in both drivers. All clocks are page-local.
export function install() {
  const errors: string[] = [];
  if (document.hidden) errors.push("page initially hidden");
  document.addEventListener("visibilitychange", () => errors.push(`visibility changed to ${document.visibilityState}`));
  window.addEventListener("error", (event) => errors.push(event.message));
  window.addEventListener("unhandledrejection", (event) => errors.push(String(event.reason)));
  const frame = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
  async function paints() {
    await frame();
    await frame();
  }
  async function until<T>(label: string, read: () => T | null | undefined | false): Promise<T> {
    const deadline = performance.now() + 12_000;
    for (;;) {
      const value = read();
      if (value) return value;
      if (performance.now() > deadline) throw Error(`did not observe ${label}`);
      await frame();
    }
  }
  const region = (name: string) => document.querySelector<HTMLElement>(`[aria-label="${name}"]`);
  const button = (scope: Element | null, name: string) => text(scope, "button", name);
  function text(scope: Element | null, tag: string, name: string) {
    return (
      scope &&
      (document.evaluate(`.//${tag}[string(.)="${name}"]`, scope, null, XPathResult.FIRST_ORDERED_NODE_TYPE)
        .singleNodeValue as HTMLElement | null)
    );
  }
  function visible(el: Element | null, root: Element | null) {
    if (!el || !root) return false;
    const a = el.getBoundingClientRect(),
      b = root.getBoundingClientRect();
    return (
      a.height > 0 &&
      a.width > 0 &&
      a.bottom > Math.max(0, b.top) &&
      a.top < Math.min(innerHeight, b.bottom) &&
      a.right > Math.max(0, b.left) &&
      a.left < Math.min(innerWidth, b.right)
    );
  }
  function measure() {
    const frames: number[] = [];
    let last: number | undefined;
    return {
      tick(t: number) {
        if (last !== undefined) frames.push(t - last);
        last = t;
      },
      async finish() {
        await paints();
        return frames;
      },
    };
  }
  window.profile = { errors, until, frame, paints, region, button, text, visible, measure };
}
declare global {
  interface Window {
    profile: {
      measure(): { tick(t: number): void; finish(): Promise<number[]> };
      errors: string[];
      until<T>(label: string, read: () => T | null | undefined | false): Promise<T>;
      frame(): Promise<number>;
      paints(): Promise<void>;
      region(name: string): HTMLElement | null;
      button(scope: Element | null, name: string): HTMLElement | null;
      text(scope: Element | null, tag: string, name: string): HTMLElement | null;
      visible(el: Element | null, root: Element | null): boolean;
    };
    streamDone: Promise<{ frames: number[]; shown: { text: string; frame: number }[] }>;
  }
}

// Run on an empty document so a failing cadence cannot be attributed to the app.
export async function controlFrames() {
  const { frame, paints, errors } = window.profile;
  await paints();
  const frames: number[] = [];
  let last = await frame();
  for (let i = 0; i < 120; i++) {
    const t = await frame();
    frames.push(t - last);
    last = t;
  }
  return { frames, errors, width: innerWidth, height: innerHeight, dpr: devicePixelRatio };
}

export async function arrange({ scenario, tail }: { scenario: Scenario; tail: string }) {
  const { until, region, text, button, paints, visible } = window.profile;
  await until("loaded sessions", () => document.querySelector('nav[aria-label="Sessions"][aria-busy="false"]'));
  if (scenario === "sidebar") {
    region("Archived")!.click();
    await until("empty Archived", () => text(region("Sessions"), "p", "No Archived Sessions"));
  } else if (scenario === "files") {
    await until("closed src with Git status", () =>
      button(region("File tree"), "src")?.matches('[aria-expanded="false"][aria-description="modified"]'),
    );
  } else {
    const passage = scenario === "session" ? "Short chat ready." : tail;
    await until(passage, () => visible(text(region("Transcript"), "p", passage), region("Transcript")));
  }
  await document.fonts.ready;
  await paints();
  return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, userAgent: navigator.userAgent };
}

type Activation = "session" | "sidebar" | "files";
export async function activate({ scenario, tail }: { scenario: Activation; tail: string }) {
  const { region, button, text, paints } = window.profile;
  const scope =
    scenario === "session" ? document.querySelector("main")! : region(scenario === "files" ? "File tree" : "Sessions")!;
  const control =
    scenario === "session"
      ? button(region("Sessions"), "Transcript profile")
      : scenario === "sidebar"
        ? region("Workspaces")
        : button(scope, "src");
  const content = () =>
    scenario === "session"
      ? text(region("Transcript"), "p", tail)
      : button(scope, scenario === "sidebar" ? "Session 0" : "module-000.ts");
  if (!control || content()) throw Error("activation lacks a control or its content is already present");
  let observer: MutationObserver;
  const committed = new Promise<HTMLElement>((resolve) => {
    observer = new MutationObserver(() => {
      const el = content();
      if (el) {
        observer.disconnect();
        resolve(el);
      }
    });
    observer.observe(scope, { subtree: true, childList: true, characterData: true });
  });
  const start = performance.now();
  control.click();
  await committed;
  const commit = performance.now() - start;
  await paints();
  return { elapsed: performance.now() - start, commit };
}

export async function verifyActivation({ scenario, tail }: { scenario: Activation; tail: string }) {
  const { region, button, text, visible, until } = window.profile;
  const scope =
    scenario === "session" ? region("Transcript")! : region(scenario === "files" ? "File tree" : "Sessions")!;
  const control =
    scenario === "session"
      ? button(region("Sessions"), "Transcript profile")
      : scenario === "sidebar"
        ? region("Workspaces")
        : button(scope, "src");
  const first =
    scenario === "session"
      ? text(scope, "p", tail)
      : button(scope, scenario === "sidebar" ? "Session 0" : "module-000.ts");
  if (!control || !first || !visible(first, scope)) throw Error("committed content not visible");
  if (scenario === "session") {
    if (control.getAttribute("aria-current") !== "page") throw Error("wrong session selected");
  } else {
    if (
      scenario === "files" &&
      (control.getAttribute("aria-expanded") !== "true" || first.getAttribute("aria-description") !== "modified")
    )
      throw Error("wrong expanded folder or child Git status");
    if (scenario === "sidebar" && (!(control as HTMLInputElement).checked || !button(scope, "workspace-0")))
      throw Error("wrong sidebar section");
    const distant = scenario === "sidebar" ? "Session 999" : "module-999.ts";
    scope.scrollTop = scope.scrollHeight;
    await until(distant, () => visible(button(scope, distant), scope));
    if (scenario === "sidebar" && !button(scope, "workspace-9")) throw Error("missing final workspace");
  }
  return first.textContent;
}

export async function scrollTranscript(steps: number) {
  const { region, frame, measure } = window.profile;
  const transcript = region("Transcript")!;
  const initial = Array.from(transcript.querySelectorAll("p"), (p) => p.textContent).filter((p) =>
    /^History passage \d+ complete\.$/.test(p),
  );
  const start = transcript.scrollTop;
  if (Math.abs(start) > 1) throw Error("transcript did not start at bottom");
  const first = await frame();
  const capture = measure();
  capture.tick(first);
  for (let i = 0; i < steps; i++) {
    transcript.scrollTop -= 120;
    capture.tick(await frame());
  }
  const frames = await capture.finish();
  return { frames, start, initial };
}

export async function verifyScroll({ start, initial }: { start: number; initial: string[] }) {
  const { region, visible } = window.profile;
  const transcript = region("Transcript")!;
  const end = transcript.scrollTop;
  const revealed = Array.from(transcript.querySelectorAll("p")).find(
    (p) =>
      /^History passage \d+ complete\.$/.test(p.textContent) &&
      !initial.includes(p.textContent) &&
      visible(p, transcript),
  );
  const jump = region("Scroll to Bottom");
  if (end > start - 12_000 || !revealed || !visible(jump, jump?.parentElement ?? null))
    throw Error(
      `scroll ended at ${end}; revealed ${revealed?.textContent}; jump ${jump?.getBoundingClientRect().toJSON().height}`,
    );
  return { end, revealed: revealed.textContent };
}

export async function armStream({ prompt, markers }: { prompt: string; markers: string[] }) {
  const { region, until, text, paints, visible } = window.profile;
  const transcript = region("Transcript")!;
  await until(prompt, () => visible(text(transcript, "p", prompt), transcript));
  await paints();
  const capture = window.profile.measure();
  const shown: { text: string; frame: number }[] = [];
  const remaining = new Set(markers);
  let frameIndex = 0;
  let raf: number;
  const tick = (t: number) => {
    capture.tick(t);
    frameIndex++;
    raf = requestAnimationFrame(tick);
  };
  window.streamDone = new Promise((resolve) => {
    function inspect(el: Element) {
      const marker = el.textContent;
      if (!remaining.delete(marker)) return;
      shown.push({ text: marker, frame: frameIndex });
      if (marker === markers.at(-1)) {
        observer.disconnect();
        void capture.finish().then((frames) => {
          cancelAnimationFrame(raf);
          resolve({ frames, shown });
        });
      }
    }
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        for (const node of record.type === "characterData" ? [record.target] : record.addedNodes) {
          const el = node instanceof Element ? node : node.parentElement;
          if (!el) continue;
          const p = el.closest("p");
          if (p) inspect(p);
          else for (const p of el.querySelectorAll("p")) inspect(p);
        }
      }
    });
    observer.observe(transcript, { childList: true, characterData: true, subtree: true });
    raf = requestAnimationFrame(tick);
  });
}
export async function replyContent({ heading, marker }: { heading: string; marker: string }) {
  const { region, text, visible, paints } = window.profile;
  await paints();
  const transcript = region("Transcript")!;
  if (
    !visible(text(transcript, "p", marker), transcript) ||
    region("Scroll to Bottom") ||
    Math.abs(transcript.scrollTop) > 1
  )
    throw Error("reply not followed to bottom");
  const els = Array.from(transcript.querySelectorAll("h2,p,li,code"));
  const first = els.findIndex((el) => el.tagName === "H2" && el.textContent === heading);
  return els.slice(first).map((el) => ({ tag: el.tagName.toLowerCase(), text: el.textContent }) as Rendered);
}
