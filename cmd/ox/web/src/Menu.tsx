import { Portal } from "@solidjs/web";
import { createEffect, createSignal, createUniqueId, For, onSettled, Show } from "solid-js";

// MenuAt is where a menu opens: below the focused element for a keyboard
// request, or at a point for a secondary click or long press.
export type MenuAt = { element: HTMLElement } | { point: { x: number; y: number } };
export type MenuItem = { label: string; disabled?: boolean; disabledBecause?: string; onChoose(): void };

// A touch can generate both a long press and a browser contextmenu event.
// Treat them as one gesture, and leave a moving or canceled touch to scroll.
export function createMenuOpener(open: (at: MenuAt) => void, enabled = () => true) {
  let press: { x: number; y: number; timer: number } | "opened" | "canceled" | undefined;
  const cancel = () => {
    if (press && typeof press === "object") {
      clearTimeout(press.timer);
      press = "canceled";
    }
  };
  onSettled(() => cancel);
  const openPoint = (x: number, y: number) => open({ point: { x, y } });
  return {
    onContextMenu(event: MouseEvent) {
      event.preventDefault();
      if (!enabled() || press === "opened" || press === "canceled") return;
      if (press) {
        clearTimeout(press.timer);
        press = "opened";
      }
      if (event.clientX === 0 && event.clientY === 0 && event.target instanceof HTMLElement) {
        open({ element: event.target });
      } else {
        openPoint(event.clientX, event.clientY);
      }
    },
    onKeyDown(event: KeyboardEvent) {
      if (!enabled() || !(event.key === "ContextMenu" || (event.shiftKey && event.key === "F10"))) return;
      event.preventDefault();
      if (event.target instanceof HTMLElement) open({ element: event.target });
    },
    onPointerDown(event: PointerEvent) {
      cancel();
      press = undefined;
      if (!enabled() || event.pointerType !== "touch" || !event.isPrimary) return;
      const { clientX: x, clientY: y } = event;
      press = {
        x,
        y,
        timer: window.setTimeout(() => {
          press = "opened";
          if (enabled()) openPoint(x, y);
        }, 500),
      };
    },
    onPointerMove(event: PointerEvent) {
      if (press && typeof press === "object" && Math.hypot(event.clientX - press.x, event.clientY - press.y) > 10) {
        cancel();
      }
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
  };
}

// CSS keeps the popover on screen by flipping it about its anchor. Context
// menus can open during a pointer gesture; native light dismiss sees that
// gesture's release as an outside click. Dismiss on the next pointer down
// instead, and consume the click that ends the opening gesture.
export function Menu(props: { at: MenuAt; label: string; items: MenuItem[]; onClose(): void }) {
  const anchor = `--${createUniqueId()}`;
  const at = props.at;
  let menu!: HTMLDivElement;
  let previous: Element | null;
  const items = () => [...menu.querySelectorAll<HTMLButtonElement>("[role=menuitem]:not(:disabled)")];
  const focusMenu = () => ("element" in at ? (items()[0] ?? menu) : menu).focus({ preventScroll: true });
  const close = (restoreFocus: boolean) => {
    menu.hidePopover();
    props.onClose();
    if (restoreFocus && previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  };
  onSettled(() => {
    previous = document.activeElement;
    if ("element" in at) at.element.style.setProperty("anchor-name", anchor);
    menu.showPopover();
    focusMenu();
    let opening = "point" in at;
    const down = (event: PointerEvent) => {
      opening = false;
      if (!event.composedPath().includes(menu)) close(false);
    };
    const click = (event: MouseEvent) => {
      if (!opening || event.detail === 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      focusMenu();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape" && event.key !== "Tab") return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      close(true);
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("click", click, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("keydown", key, true);
      if ("element" in at) at.element.style.removeProperty("anchor-name");
    };
  });
  return (
    <>
      <Show when={"point" in at && at.point}>
        {(point) => (
          // The composer's glass is a containing block for fixed descendants.
          // A pointer's coordinates are relative to the viewport, not that box.
          <Portal>
            <span class="menu-point" style={{ left: `${point().x}px`, top: `${point().y}px`, "anchor-name": anchor }} />
          </Portal>
        )}
      </Show>
      <div
        ref={menu}
        popover="manual"
        role="menu"
        tabindex={-1}
        aria-label={props.label}
        class={["menu", "element" in at ? "below" : "at-point"]}
        style={{ "position-anchor": anchor }}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          event.preventDefault();
          const enabled = items();
          const current = enabled.indexOf(document.activeElement as HTMLButtonElement);
          const step = event.key === "ArrowDown" ? 1 : -1;
          enabled[current < 0 ? 0 : (current + step + enabled.length) % enabled.length]?.focus();
        }}
      >
        <For each={props.items}>
          {(item) => (
            <MenuItemButton
              item={item}
              onChoose={() => {
                close(true);
                item.onChoose();
              }}
            />
          )}
        </For>
      </div>
    </>
  );
}

// MenuItemButton is named by its label and described by its reason.
function MenuItemButton(props: { item: MenuItem; onChoose(): void }) {
  const id = createUniqueId();
  return (
    <button
      type="button"
      role="menuitem"
      disabled={props.item.disabled || props.item.disabledBecause !== undefined}
      aria-labelledby={`${id}-label`}
      aria-describedby={`${id}-reason`}
      onClick={() => props.onChoose()}
    >
      <span id={`${id}-label`}>{props.item.label}</span>
      <Show when={props.item.disabledBecause}>
        {(reason) => (
          <span id={`${id}-reason`} class="reason">
            {reason()}
          </span>
        )}
      </Show>
    </button>
  );
}

export function createContextMenu(label: string, items: () => MenuItem[]) {
  const [at, setAt] = createSignal<MenuAt>();
  const enabled = () => items().length > 0;
  createEffect(enabled, (available) => {
    if (!available) setAt(undefined);
  });
  return {
    opener: createMenuOpener(setAt, enabled),
    view: () => (
      <Show when={enabled() ? at() : undefined} keyed>
        {(point) => <Menu at={point} label={label} items={items()} onClose={() => setAt()} />}
      </Show>
    ),
  };
}
