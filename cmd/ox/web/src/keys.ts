// keys maps key presses to the window's commands, Ox.app's menu shortcuts
// with ⌘ as Control off the Mac. Where a browser keeps a shortcut for itself
// the page takes a substitute: New Session is ⇧⌘O, as in ChatGPT, and
// Previous and Next Session are ⌥↑ and ⌥↓, as in Slack. Back is the
// browser's own ⌘[, since a file's route is a history entry.

export type Command =
  | "newSession"
  | "settings"
  | "toggleSidebar"
  | "send"
  | "stop"
  | "archive"
  | "allow"
  | "deny"
  | "previousSession"
  | "nextSession";

export type Press = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
};

type Shortcut = { key: string; command?: true; control?: true; shift?: true; option?: true };

const shortcuts: [Shortcut, Command][] = [
  [{ key: "o", command: true, shift: true }, "newSession"],
  [{ key: ",", command: true }, "settings"],
  [{ key: "s", command: true, control: true }, "toggleSidebar"],
  [{ key: "d", command: true, shift: true }, "send"],
  [{ key: ".", command: true }, "stop"],
  [{ key: "a", command: true, control: true }, "archive"],
  [{ key: "Enter", command: true }, "allow"],
  [{ key: "Enter", command: true, shift: true }, "deny"],
  [{ key: "ArrowUp", option: true }, "previousSession"],
  [{ key: "ArrowDown", option: true }, "nextSession"],
];

// commandOf is the command a press gives, on the Mac when mac is set. A
// letter's case follows Shift, so keys compare without case.
export function commandOf(press: Press, mac: boolean): Command | undefined {
  // Off the Mac, ⌘ is Control, so ⌃⌘ has no counterpart there and takes
  // the Windows key with Control.
  const command = mac ? press.metaKey : press.ctrlKey;
  const control = mac ? press.ctrlKey : press.metaKey;
  for (const [shortcut, name] of shortcuts) {
    if (
      shortcut.key.toLowerCase() === press.key.toLowerCase() &&
      !!shortcut.command === command &&
      !!shortcut.control === control &&
      !!shortcut.shift === press.shiftKey &&
      !!shortcut.option === press.altKey
    )
      return name;
  }
  return undefined;
}
