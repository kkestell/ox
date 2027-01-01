import { createContext, useContext, useEffect, useMemo } from "react";
import { addressOf, type Files } from "./references";
import type { SessionId } from "./session";
import { store, useStore } from "./store";

/** The session whose agent names the files in what shows, if one does. */
export const NamedBy = createContext<SessionId | null>(null);

/** Those of `paths`, as an agent wrote them, that name a file, and which. */
export function useFiles(paths: readonly string[]): Files {
  const session = useContext(NamedBy);
  const cwd = useStore((state) =>
    session === null ? undefined : state.server?.sessions.get(session)?.cwd,
  );
  useEffect(() => {
    if (cwd !== undefined) store.findFiles(cwd, paths);
  }, [cwd, paths]);
  // One string, so that only a file of these renders them again.
  const found = useStore((state) => {
    const files = cwd === undefined ? undefined : state.files.get(cwd);
    return paths.map((path) => files?.get(path) ?? "").join("\0");
  });
  return useMemo(() => {
    const files = found.split("\0");
    return new Map(
      paths.flatMap((path, index) => {
        const file = files[index];
        return file ? [[path, file] as const] : [];
      }),
    );
  }, [paths, found]);
}

/** `path`, and a link if it names a file. */
export function FileLink({ path }: { path: string }) {
  const paths = useMemo(() => [path], [path]);
  return <FileLinks paths={paths} />;
}

/** Each of `paths` on a line of its own, and a link if it names a file. */
export function FileLinks({ paths }: { paths: readonly string[] }) {
  const files = useFiles(paths);
  return paths.map((path, index) => {
    const file = files.get(path);
    return (
      <span key={path}>
        {index > 0 && "\n"}
        {file === undefined ? path : <a href={addressOf(file, null)}>{path}</a>}
      </span>
    );
  });
}
