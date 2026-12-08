import { createSignal, createUniqueId, For, onSettled, Show } from "solid-js";

// MenuAt is where a menu opens: below an element, or at a point, as a
// secondary click's.
export type MenuAt = { element: HTMLElement } | { point: { x: number; y: number } };
export type MenuItem = { label: string; disabled?: boolean; disabledBecause?: string; onChoose(): void };

// MenuButton opens a menu below itself.
export function MenuButton(props: { label: string; onMenu(at: MenuAt): void }) {
  return (
    <button
      type="button"
      class="icon ellipsis"
      aria-label={props.label}
      title={props.label}
      onClick={(event) => props.onMenu({ element: event.currentTarget })}
    />
  );
}

// Menu is a popover anchored to the request's element or point, which CSS
// keeps on screen by flipping it about its anchor. Light dismiss and Escape
// close it, as does choosing an item. A disabled item gives its reason.
export function Menu(props: { at: MenuAt; label: string; items: MenuItem[]; onClose(): void }) {
  const anchor = `--${createUniqueId()}`;
  const at = props.at;
  let menu!: HTMLDivElement;
  onSettled(() => {
    if ("element" in at) at.element.style.setProperty("anchor-name", anchor);
    menu.showPopover();
    menu.querySelector<HTMLButtonElement>("[role=menuitem]:not(:disabled)")?.focus();
    return () => {
      if ("element" in at) at.element.style.removeProperty("anchor-name");
    };
  });
  return (
    <>
      <Show when={"point" in at && at.point}>
        {(point) => (
          <span class="menu-point" style={{ left: `${point().x}px`, top: `${point().y}px`, "anchor-name": anchor }} />
        )}
      </Show>
      <div
        ref={menu}
        popover="auto"
        role="menu"
        aria-label={props.label}
        class={["menu", "element" in at ? "below" : "at-point"]}
        style={{ "position-anchor": anchor }}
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

// createContextMenu gives an element a context menu: open is its contextmenu
// handler, which shows the items at the pointer, and view renders the menu
// while it is open.
export function createContextMenu(label: string, items: () => MenuItem[]) {
  const [at, setAt] = createSignal<MenuAt>();
  return {
    open(event: MouseEvent) {
      event.preventDefault();
      setAt({ point: { x: event.clientX, y: event.clientY } });
    },
    view: () => (
      <Show when={at()}>{(point) => <Menu at={point()} label={label} items={items()} onClose={() => setAt()} />}</Show>
    ),
  };
}
