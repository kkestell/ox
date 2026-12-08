import archive from "lucide-static/icons/archive.svg?raw";
import brain from "lucide-static/icons/brain.svg?raw";
import check from "lucide-static/icons/check.svg?raw";
import chevronLeft from "lucide-static/icons/chevron-left.svg?raw";
import chevronRight from "lucide-static/icons/chevron-right.svg?raw";
import chevronsUpDown from "lucide-static/icons/chevrons-up-down.svg?raw";
import circleAlert from "lucide-static/icons/circle-alert.svg?raw";
import circleArrowDown from "lucide-static/icons/circle-arrow-down.svg?raw";
import circleArrowUp from "lucide-static/icons/circle-arrow-up.svg?raw";
import circleStop from "lucide-static/icons/circle-stop.svg?raw";
import circleX from "lucide-static/icons/circle-x.svg?raw";
import clock from "lucide-static/icons/clock.svg?raw";
import file from "lucide-static/icons/file.svg?raw";
import fileText from "lucide-static/icons/file-text.svg?raw";
import folder from "lucide-static/icons/folder.svg?raw";
import folderPlus from "lucide-static/icons/folder-plus.svg?raw";
import gitBranch from "lucide-static/icons/git-branch.svg?raw";
import globe from "lucide-static/icons/globe.svg?raw";
import image from "lucide-static/icons/image.svg?raw";
import key from "lucide-static/icons/key.svg?raw";
import laptop from "lucide-static/icons/laptop.svg?raw";
import list from "lucide-static/icons/list.svg?raw";
import listChecks from "lucide-static/icons/list-checks.svg?raw";
import mail from "lucide-static/icons/mail.svg?raw";
import messageCircleQuestion from "lucide-static/icons/message-circle-question.svg?raw";
import messageSquare from "lucide-static/icons/message-square.svg?raw";
import messageSquarePlus from "lucide-static/icons/message-square-plus.svg?raw";
import messageSquareText from "lucide-static/icons/message-square-text.svg?raw";
import messagesSquare from "lucide-static/icons/messages-square.svg?raw";
import panelLeft from "lucide-static/icons/panel-left.svg?raw";
import pencil from "lucide-static/icons/pencil.svg?raw";
import plus from "lucide-static/icons/plus.svg?raw";
import search from "lucide-static/icons/search.svg?raw";
import send from "lucide-static/icons/send.svg?raw";
import settings from "lucide-static/icons/settings.svg?raw";
import smartphone from "lucide-static/icons/smartphone.svg?raw";
import sparkles from "lucide-static/icons/sparkles.svg?raw";
import squarePen from "lucide-static/icons/square-pen.svg?raw";
import terminal from "lucide-static/icons/terminal.svg?raw";
import triangleAlert from "lucide-static/icons/triangle-alert.svg?raw";
import unplug from "lucide-static/icons/unplug.svg?raw";
import wrench from "lucide-static/icons/wrench.svg?raw";
import zap from "lucide-static/icons/zap.svg?raw";
import { Show } from "solid-js";

// symbols maps the SF Symbols Ox.app draws to the Lucide icons that stand in
// for them. A name ending in ".fill" draws its Lucide icon filled.
const symbols = {
  terminal: terminal,
  "doc.text": fileText,
  doc: file,
  pencil: pencil,
  "square.and.pencil": squarePen,
  magnifyingglass: search,
  folder: folder,
  "folder.badge.plus": folderPlus,
  photo: image,
  globe: globe,
  sparkles: sparkles,
  "questionmark.bubble": messageCircleQuestion,
  checklist: listChecks,
  paperplane: send,
  "text.bubble": messageSquareText,
  "list.bullet": list,
  "plus.bubble": messageSquarePlus,
  archivebox: archive,
  "wrench.and.screwdriver": wrench,
  brain: brain,
  envelope: mail,
  "exclamationmark.triangle": triangleAlert,
  "exclamationmark.triangle.fill": triangleAlert,
  "exclamationmark.circle.fill": circleAlert,
  "bubble.left.fill": messageSquare,
  clock: clock,
  bolt: zap,
  "chevron.right": chevronRight,
  "chevron.left": chevronLeft,
  "chevron.up.chevron.down": chevronsUpDown,
  "arrow.down.circle.fill": circleArrowDown,
  "arrow.up.circle.fill": circleArrowUp,
  "stop.circle.fill": circleStop,
  "arrow.triangle.branch": gitBranch,
  laptopcomputer: laptop,
  gearshape: settings,
  "xmark.circle.fill": circleX,
  checkmark: check,
  "bubble.left.and.bubble.right": messagesSquare,
  key: key,
  iphone: smartphone,
  "sidebar.left": panelLeft,
  plus: plus,
  "exclamationmark.triangle": triangleAlert,
  "bolt.horizontal.circle": unplug,
};

export type SymbolName = keyof typeof symbols;

// Icon draws a symbol at the size of the text around it, in its color. With a
// label it is an image by that name; without one, assistive technology skips it.
export function Icon(props: { name: SymbolName; label?: string }) {
  const classes = () => ["symbol", { filled: props.name.endsWith(".fill") }];
  return (
    <Show when={props.label} fallback={<span class={classes()} aria-hidden="true" innerHTML={symbols[props.name]} />}>
      {(label) => <span class={classes()} role="img" aria-label={label()} innerHTML={symbols[props.name]} />}
    </Show>
  );
}
