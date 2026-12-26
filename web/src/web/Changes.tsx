import {
  ChevronRight,
  Diff as DiffIcon,
  LoaderCircle,
  SquareDot,
  SquareMinus,
  SquarePlus,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { SessionId } from "./session";
import styles from "./Changes.module.css";
import { EmptyState } from "./EmptyState";
import type { Answer } from "./model";
import {
  firstComparison,
  linesOf,
  type Place,
  unmergedText,
} from "./repositories";
import { store, usePlace, useStore } from "./store";
import { Diff } from "./ToolBodies";
import type { ChangedFile, Comparison } from "../shared/urd";

/**
 * What `ask` last answered, or null before it has. It asks again for each
 * `scan`, and shows each answer that is newer than the one shown.
 */
function useAnswer<T>(ask: () => Promise<Answer<T>>, scan: number) {
  const [answer, setAnswer] = useState<Answer<T> | null>(null);
  const latest = useRef(ask);
  latest.current = ask;
  const shown = useRef(0);
  useEffect(() => {
    void latest.current().then((next) => {
      if (scan < shown.current) return;
      shown.current = scan;
      setAnswer(next);
    });
  }, [scan]);
  return answer;
}

/** The marks of a checkout with unfinished work: a dot, and its commits. */
export function CheckoutMarks({ place }: { place: Place }) {
  const { changed, unmerged } = place.checkout;
  return (
    <>
      {changed && (
        <span
          role="img"
          aria-label="Uncommitted changes"
          title="Uncommitted changes"
          className={styles.changed}
        />
      )}
      {unmerged > 0 && (
        <span
          role="img"
          aria-label={unmergedText(place)}
          title={unmergedText(place)}
          className={styles.unmerged}
        >
          ↑{unmerged}
        </span>
      )}
    </>
  );
}

/** The header's button for what changed in session `id`'s checkout. */
export function ChangesToggle({ id }: { id: SessionId }) {
  const shown = useStore((state) => state.panel === "changes");
  return (
    <button
      type="button"
      className={styles.toggle}
      aria-label="Changes"
      title="Changes"
      aria-pressed={shown}
      onClick={() => store.togglePanel(id, "changes")}
    >
      <DiffIcon aria-hidden />
    </button>
  );
}

/** What changed in the checkout that session `id` works in. */
export function ChangesPanel({ id }: { id: SessionId }) {
  const cwd = useStore((state) => state.server?.sessions.get(id)?.cwd);
  return cwd === undefined ? null : <Changes path={cwd} />;
}

/** What changed in the checkout that `path` is in. */
export function Changes({ path }: { path: string }) {
  const place = usePlace(path);
  const surveyed = useStore((state) => state.server?.surveyed);
  if (place) return <CheckoutChanges key={place.checkout.path} place={place} />;
  return surveyed ? (
    <EmptyState
      icon={DiffIcon}
      title="No Git Repository"
      description={`${path} is not in one.`}
    />
  ) : null;
}

const names = { uncommitted: "Uncommitted", branch: "Branch" } as const;

function CheckoutChanges({ place }: { place: Place }) {
  const { repository, checkout } = place;
  const [comparison, setComparison] = useState(() => firstComparison(checkout));
  return (
    <div className={styles.changes}>
      <div className={styles.comparisons}>
        {(["uncommitted", "branch"] as const).map((each) => (
          <button
            key={each}
            type="button"
            aria-pressed={each === comparison}
            onClick={() => setComparison(each)}
          >
            {names[each]}
          </button>
        ))}
      </div>
      {comparison === "branch" && checkout.unmerged > 0 && (
        <p className={styles.note}>{unmergedText(place)}</p>
      )}
      <Files
        key={comparison}
        checkout={checkout.path}
        comparison={comparison}
        scan={repository.scan}
        none={
          comparison === "uncommitted"
            ? "No Uncommitted Changes"
            : repository.base === null
              ? "No Base Branch"
              : `Nothing to Merge into ${repository.base}`
        }
      />
    </div>
  );
}

/** The files that differ, each of which opens to its diff. */
function Files({
  checkout,
  comparison,
  scan,
  none,
}: {
  checkout: string;
  comparison: Comparison;
  scan: number;
  /** What to say if there are none. */
  none: string;
}) {
  const files = useAnswer(() => store.listChanges(checkout, comparison), scan);
  if (files === null) {
    return (
      <p role="status" className={styles.loading}>
        <LoaderCircle aria-label="Loading" className="spin" />
      </p>
    );
  }
  if ("error" in files) return <p className={styles.note}>{files.error}</p>;
  if (files.value.length === 0) {
    return <EmptyState icon={DiffIcon} title={none} />;
  }
  return (
    <ul className={styles.list}>
      {files.value.map((file) => (
        <FileItem
          key={file.path}
          checkout={checkout}
          comparison={comparison}
          file={file}
          scan={scan}
        />
      ))}
    </ul>
  );
}

const icons = {
  added: SquarePlus,
  deleted: SquareMinus,
  modified: SquareDot,
};

function FileItem({
  checkout,
  comparison,
  file,
  scan,
}: {
  checkout: string;
  comparison: Comparison;
  file: ChangedFile;
  scan: number;
}) {
  const [open, setOpen] = useState(false);
  const body = useId();
  const { path, from, change, lines } = file;
  const Icon = icons[change];
  const name = path.slice(path.lastIndexOf("/") + 1);
  return (
    <li>
      <button
        type="button"
        className={styles.file}
        aria-expanded={open}
        aria-controls={body}
        title={from === null ? path : `${from} → ${path}`}
        onClick={() => setOpen(!open)}
      >
        <Icon role="img" aria-label={change} className={styles[change]} />
        <span className={styles.name}>
          {name}
          <span className={styles.folder}>
            {path.slice(0, -name.length - 1)}
          </span>
        </span>
        {lines && (
          <span className={styles.counts}>
            {lines.added > 0 && (
              <span className={styles.added}>+{lines.added}</span>
            )}
            {lines.removed > 0 && (
              <span className={styles.deleted}>−{lines.removed}</span>
            )}
          </span>
        )}
        <ChevronRight aria-hidden className={styles.chevron} />
      </button>
      <div id={body}>
        {open && (
          <FileBody
            checkout={checkout}
            comparison={comparison}
            file={file}
            scan={scan}
          />
        )}
      </div>
    </li>
  );
}

function FileBody({
  checkout,
  comparison,
  file,
  scan,
}: {
  checkout: string;
  comparison: Comparison;
  file: ChangedFile;
  scan: number;
}) {
  const diff = useAnswer(
    () => store.readDiff(checkout, comparison, file),
    scan,
  );
  if (diff === null) return null;
  if ("error" in diff) return <p className={styles.note}>{diff.error}</p>;
  const { hunks, cut } = diff.value;
  return (
    <>
      {file.from !== null && (
        <p className={styles.note}>Moved from {file.from}</p>
      )}
      {hunks.length > 0 ? (
        <Diff hunks={hunks.map(linesOf)} whole />
      ) : (
        file.from === null && (
          <p className={styles.note}>
            {file.lines === null ? "Binary file" : "No lines differ"}
          </p>
        )
      )}
      {cut && <p className={styles.note}>The rest is too long to show.</p>}
    </>
  );
}
