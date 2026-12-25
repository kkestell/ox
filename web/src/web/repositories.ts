// Where sessions stand in their Git repositories, and how the page shows what
// changed there. No DOM here, so tests run it under Bun.

import type { Group, SessionNode } from "./groups";
import type { DiffLine } from "./toolView";
import type { Checkout, Comparison, Hunk, Repository } from "../shared/urd";

/** A repository as urd last saw it. */
export type Seen = Repository & {
  /** Grows each time urd looks, as files that had changes may have others. */
  scan: number;
};

export type Repositories = ReadonlyMap<string, Seen>;

/** A checkout and the repository it is of. */
export type Place = { repository: Seen; checkout: Checkout };

/** Whether `path` is `directory` or in it. */
function within(path: string, directory: string) {
  return path === directory || path.startsWith(`${directory}/`);
}

/** The checkout that `path` is in, the innermost if one holds another. */
export function placeOf(
  repositories: Repositories,
  path: string,
): Place | null {
  let found: Place | null = null;
  for (const repository of repositories.values()) {
    for (const checkout of repository.checkouts) {
      const { length } = found?.checkout.path ?? "";
      if (within(path, checkout.path) && checkout.path.length > length) {
        found = { repository, checkout };
      }
    }
  }
  return found;
}

/** Whether a checkout has work that is not in the base branch. */
export function unfinished({ changed, unmerged }: Checkout) {
  return changed || unmerged > 0;
}

/**
 * The checkouts with unfinished work that no group or session shown stands
 * for, by the path of the group to list each in: the one of its repository's
 * main checkout, or else the repository's first.
 */
export function straysOf(
  groups: readonly Group[],
  repositories: Repositories,
): ReadonlyMap<string, readonly Place[]> {
  const shown = new Set<string>();
  const homes = new Map<string, string>();
  const show = (path: string) => {
    const place = placeOf(repositories, path);
    if (place) shown.add(place.checkout.path);
    return place;
  };
  const showAll = ({ session, children }: SessionNode) => {
    show(session.cwd);
    children.forEach(showAll);
  };
  for (const { path, sessions } of groups) {
    const place = show(path);
    if (place) {
      const { repository, checkout } = place;
      if (checkout === repository.checkouts[0] || !homes.has(repository.id)) {
        homes.set(repository.id, path);
      }
    }
    sessions.forEach(showAll);
  }
  const strays = new Map<string, Place[]>();
  for (const [id, home] of homes) {
    const repository = repositories.get(id);
    if (!repository) continue;
    const places = repository.checkouts
      .filter((checkout) => unfinished(checkout) && !shown.has(checkout.path))
      .map((checkout) => ({ repository, checkout }));
    if (places.length > 0) {
      strays.set(home, [...(strays.get(home) ?? []), ...places]);
    }
  }
  return strays;
}

/** How many commits a checkout has that its base branch does not. */
export function unmergedText({ repository, checkout }: Place) {
  const { unmerged } = checkout;
  const commits = unmerged === 1 ? "commit" : "commits";
  return `${unmerged} ${commits} not in ${repository.base}`;
}

/** The comparison to open a checkout's changes with, one that has some. */
export function firstComparison(checkout: Checkout): Comparison {
  return !checkout.changed && checkout.unmerged > 0 ? "branch" : "uncommitted";
}

const kinds = { " ": "same", "-": "removed", "+": "added" } as const;

/** The lines of a hunk, each by its number in the file that has it. */
export function linesOf({ old, new: now, lines }: Hunk): DiffLine[] {
  let [before, after] = [old, now];
  return lines.map((line) => {
    const kind = kinds[line[0] as keyof typeof kinds];
    const number = kind === "removed" ? before : after;
    if (kind !== "added") before += 1;
    if (kind !== "removed") after += 1;
    return { kind, number, text: line.slice(1) };
  });
}
