import { ChevronsUpDown, Folder, GitBranch } from "lucide-react";
import { useCallback, useState } from "react";
import { Button } from "./Button.tsx";
import { Composer } from "./Composer.tsx";
import { createSession } from "./calls.ts";
import type { Draft } from "./drafts.ts";
import type { Layout } from "./layout.ts";
import { Menu } from "./Menu.tsx";
import type { Point } from "./menu.ts";
import styles from "./NewSessionDetail.module.css";
import { attachmentActions } from "./promptStorage.ts";
import { efforts, settingMenus } from "./settings.ts";
import { sortedWorkspaces, workspaceName } from "./sidebar.ts";
import { createReady, store, useOx } from "./store.ts";

export function NewSessionDetail({ draft, layout, active }: { draft: Draft; layout: Layout; active: boolean }) {
  const { id, form } = draft;
  const target = { kind: "draft", id } as const;
  const listing = useOx((s) => s.listing);
  const catalog = useOx((s) => s.catalog);
  const connected = useOx((s) => s.link === "connected");
  const storageError = useOx((s) => s.composerStorageError);
  const probe = useOx((s) => s.probe);
  const ready = useOx((s) => createReady(s, draft));
  const [menu, setMenu] = useState<{ label: "Workspace" | "Worktree"; at: Point }>();
  const close = useCallback(() => setMenu(undefined), []);
  const ordered = sortedWorkspaces(listing ?? []);
  const names = Map.groupBy(ordered, (w) => workspaceName(w.path));
  const options = ordered.map((w) => ({
    id: w.workspace_id,
    label: names.get(workspaceName(w.path))!.length > 1 ? w.path : workspaceName(w.path),
  }));
  const showRepo =
    probe?.id === id && probe.workspace_id === form.workspace_id && probe.status === "loaded" && probe.repository;
  const trigger = (label: "Workspace" | "Worktree", text: string) => {
    const Icon = label === "Workspace" ? Folder : GitBranch;
    return (
      <Button
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu?.label === label}
        disabled={draft.creating}
        className={styles.picker}
        onClick={(e) => {
          const { left, top } = e.currentTarget.getBoundingClientRect();
          setMenu({ label, at: { x: left, y: top } });
        }}
      >
        <Icon aria-hidden />
        {text}
        <ChevronsUpDown aria-hidden />
      </Button>
    );
  };
  return (
    <div className={styles.detail}>
      <div className={styles.bottom}>
        <div className={styles.pickers}>
          {trigger("Workspace", options.find((o) => o.id === form.workspace_id)?.label ?? form.workspace_id)}
          {showRepo && trigger("Worktree", form.worktree ? "New Worktree" : "Work Locally")}
        </div>
        {menu && active && !draft.creating && (menu.label === "Workspace" || showRepo) && (
          <Menu
            label={menu.label}
            at={menu.at}
            onClose={close}
            items={
              menu.label === "Workspace"
                ? [
                    ...options.map((o) => ({
                      ...o,
                      checked: form.workspace_id === o.id,
                      onSelect: () => store.editForm(id, { ...form, workspace_id: o.id }),
                    })),
                    { label: "Add Workspace…", onSelect: () => store.showDialog({ kind: "add", draftId: id }) },
                  ]
                : [true, false].map((worktree) => ({
                    label: worktree ? "New Worktree" : "Work Locally",
                    checked: form.worktree === worktree,
                    onSelect: () => store.editForm(id, { ...form, worktree }),
                  }))
            }
          />
        )}
        <Composer
          target={{ kind: "draft", creating: !!draft.creating, canCreate: ready }}
          draft={probe?.id === id && probe.status === "failed" ? { ...draft, error: probe.error } : draft}
          active={active}
          layout={layout}
          storageError={!!storageError}
          {...attachmentActions(store, target)}
          commandSource={{ catalog, harness: form.harness, context: form.workspace_id, connected }}
          settings={settingMenus(catalog, form.harness, form, !draft.creating && !!catalog)}
          onChoose={({ field, value }) => {
            const next = { ...form, [field]: value };
            if (field === "model") {
              const offered = efforts(catalog, form.harness, value);
              if (!offered.some((e) => e.id === next.effort)) next.effort = offered[0]?.id ?? "";
            }
            store.editForm(id, next);
          }}
          onEdit={(text) => store.editPrompt(target, () => ({ text }))}
          onSend={() => createSession(id)}
        />
      </div>
    </div>
  );
}
