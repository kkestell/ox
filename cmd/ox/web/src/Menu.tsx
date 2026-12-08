import { createSignal, createUniqueId, For, onSettled, Show } from "solid-js";

export type MenuAt = { x: number; y: number };
export type MenuItem = { label: string; disabledBecause?: string; onChoose(): void };

// MenuButton opens a menu below its bottom-right corner.
export function MenuButton(props: { label: string; onMenu(at: MenuAt): void }) {
  return (
    <button
      type="button"
      class="icon ellipsis"
      aria-label={props.label}
      title={props.label}
      onClick={(event) => {
        const box = event.currentTarget.getBoundingClientRect();
        props.onMenu({ x: box.right, y: box.bottom });
      }}
    />
  );
}

// Menu is a popover at the request's coordinates. Light dismiss and Escape
// close it, as does choosing an item. A disabled item gives its reason.
export function Menu(props: { at: MenuAt; label: string; items: MenuItem[]; onClose(): void }) {
  let menu!: HTMLDivElement;
  onSettled(() => {
    menu.showPopover();
    // Keep the whole menu on screen, as near the request's point as it fits,
    // as its size changes.
    const place = () => {
      const { width, height } = menu.getBoundingClientRect();
      menu.style.left = `${Math.max(0, Math.min(props.at.x, innerWidth - width))}px`;
      menu.style.top = `${Math.max(0, Math.min(props.at.y, innerHeight - height))}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    menu.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus();
    return () => observer.disconnect();
  });
  return (
    <div
      ref={menu}
      popover="auto"
      role="menu"
      aria-label={props.label}
      class="menu"
      onToggle={(event) => {
        if (event.newState !== "open") props.onClose();
      }}
    >
      <For each={props.items}>
        {(item) => (
          <MenuItemButton
            item={item}
            onChoose={() => {
              menu.hidePopover();
              item.onChoose();
            }}
          />
        )}
      </For>
    </div>
  );
}

// MenuItemButton is named by its label and described by its reason.
function MenuItemButton(props: { item: MenuItem; onChoose(): void }) {
  const id = createUniqueId();
  return (
    <button
      type="button"
      role="menuitem"
      disabled={props.item.disabledBecause !== undefined}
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

// createContextMenu gives an element a context menu: open is its contextmenu
// handler, which shows the items at the pointer, and view renders the menu
// while it is open.
export function createContextMenu(label: string, items: () => MenuItem[]) {
  const [at, setAt] = createSignal<MenuAt>();
  return {
    open(event: MouseEvent) {
      event.preventDefault();
      setAt({ x: event.clientX, y: event.clientY });
    },
    view: () => (
      <Show when={at()}>{(point) => <Menu at={point()} label={label} items={items()} onClose={() => setAt()} />}</Show>
    ),
  };
}
