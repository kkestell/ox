import { Archive, CodeXml, Eye, FolderPlus, MessagesSquare, Settings, TriangleAlert, Unplug } from "lucide-react";
import { type ReactElement, useLayoutEffect, useMemo } from "react";
import { Button, IconButton } from "./Button.tsx";
import {
  addWorkspace,
  archiveAnyway,
  confirmRemoveWorkspace,
  deleteSession,
  openSettings,
  removeOpenRouter,
  removeWorkspace,
  renameSession,
  renameWorkspace,
  saveOpenRouter,
  sessionAction,
  showRenameWorkspace,
  unpairDevices,
} from "./calls.ts";
import { useClock } from "./clock.ts";
import { useConnecting } from "./connecting.ts";
import type { Link } from "./connection.ts";
import { DesktopLayout } from "./DesktopLayout.tsx";
import { Alert, Confirmation, Prompt } from "./Dialog.tsx";
import { EmptyState } from "./EmptyState.tsx";
import { FileViewer } from "./FileViewer.tsx";
import {
  canBrowseFiles,
  markdownFile,
  previewHeading,
  previewTarget,
  renderedFileLinks,
  sessionFileLinks,
} from "./files.ts";
import { useLayout, useUnscrolledPage, useVisibleInsets } from "./layout.ts";
import { NewSessionDetail } from "./NewSessionDetail.tsx";
import { back, open, openSession, replace, selectSession, useRoute } from "./navigation.ts";
import { PhoneLayout } from "./PhoneLayout.tsx";
import { selectedSession } from "./route.ts";
import { SessionDetail } from "./SessionDetail.tsx";
import { sessionMenuItems } from "./SessionMenu.tsx";
import { SettingsDialog } from "./SettingsDialog.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { headerMenu } from "./sidebar.ts";
import { type Dialog, listedSession, store, useOx } from "./store.ts";

export function App() {
  const link = useOx((s) => s.link);
  const connecting = useConnecting(link);
  // The Sessions navigation reads busy until the listing arrives, unless the
  // client has stopped trying to connect.
  const listing = useOx((s) => s.listing);
  const loading = listing === undefined && link !== "unreachable";
  const section = useOx((s) => s.section);
  const collapsed = useOx((s) => s.collapsed);
  const closedFamilies = useOx((s) => s.closedFamilies);
  const dialog = useOx((s) => s.dialog);
  const drafts = useOx((s) => s.drafts);
  const defaults = useOx((s) => s.catalog?.defaults);
  const now = useClock(60_000);
  const layout = useLayout();
  useVisibleInsets();
  useUnscrolledPage();
  const route = useRoute();
  const id = selectedSession(route);
  // title is the selected session's label, or "Ox" with none selected or one
  // the listing does not hold.
  const session = useOx((s) => (id === undefined ? undefined : listedSession(s, id)));
  const label = session?.label;
  const target = previewTarget(route);
  const heading = target && previewHeading(target, session?.directory);
  const markdown = target && markdownFile(target.view) ? target : undefined;
  const sourceShown = useOx((s) => markdown !== undefined && s.sourceShown.has(markdown.key));
  const markdownPath = markdown?.view.kind === "file" ? markdown.view.path : undefined;
  const links = useOx((s) =>
    markdownPath === undefined || id === undefined ? undefined : sessionFileLinks(s.listing, id),
  );
  const rendered = useMemo(
    () => (markdownPath === undefined ? undefined : { links: renderedFileLinks(links, markdownPath) }),
    [links, markdownPath],
  );
  const viewer = target && heading && (
    <FileViewer key={target.key} target={target} title={heading.title} rendered={sourceShown ? undefined : rendered} />
  );
  const viewToggle = markdown && (
    <IconButton
      icon={sourceShown ? Eye : CodeXml}
      label={sourceShown ? "Show Preview" : "Show Source"}
      onClick={() => store.toggleSource(markdown.key)}
    />
  );
  const selectedDraft = route.kind === "draft" ? drafts.get(route.id) : undefined;
  const title = selectedDraft ? "New Session" : (label ?? "Ox");
  const chooseDraft = (id: string) =>
    (layout === "phone" && route.kind === "none" ? open : replace)({ kind: "draft", id });
  const launch = defaults
    ? (workspace_id: string) => {
        const slot = store.startDraft(workspace_id, selectedDraft?.id);
        if (slot) chooseDraft(slot);
      }
    : undefined;
  const sidebarActions = (
    <>
      <IconButton icon={FolderPlus} label="Add Workspace" onClick={() => store.showDialog({ kind: "add" })} />
      <IconButton
        icon={Archive}
        label="Show Archived"
        aria-pressed={section === "archived"}
        onClick={() => store.setSection(section === "archived" ? "workspaces" : "archived")}
      />
      <IconButton icon={Settings} label="Settings" onClick={openSettings} />
    </>
  );
  const failed = useOx((s) => (s.load?.id === id && s.load?.status === "failed" ? s.load : undefined));
  useLayoutEffect(() => {
    document.documentElement.dataset.layout = layout;
  }, [layout]);

  const failure =
    link === "unreachable" ? (
      <EmptyState icon={Unplug} title="Can’t Connect to oxd">
        <Button onClick={() => location.reload()}>Reload</Button>
      </EmptyState>
    ) : undefined;

  const sessions = listing && (
    <Sidebar
      listing={listing}
      section={section}
      collapsed={collapsed}
      closedFamilies={closedFamilies}
      selected={id}
      selectedDraft={selectedDraft?.id}
      drafts={drafts}
      onNew={launch}
      onDraft={chooseDraft}
      onDiscard={store.discardDraft}
      now={now}
      onToggleCollapsed={store.toggleCollapsed}
      onToggleFamily={store.toggleFamily}
      onSelect={layout === "phone" ? openSession : selectSession}
      onAction={sessionAction}
      onRenameWorkspace={showRenameWorkspace}
      onRemoveWorkspace={confirmRemoveWorkspace}
    />
  );

  const body =
    failure ??
    (selectedDraft ? (
      <NewSessionDetail key={selectedDraft.id} draft={selectedDraft} layout={layout} active={!dialog} />
    ) : id === undefined ? (
      <EmptyState icon={MessagesSquare} title="No Session Selected" />
    ) : failed ? (
      <EmptyState icon={TriangleAlert} title="Can’t Load Session" description={failed.message} />
    ) : (
      <SessionDetail
        key={id}
        id={id}
        layout={layout}
        visible={route.kind === "session" && (layout === "desktop" || route.view.kind === "detail")}
        dialogOpen={!!dialog}
      />
    ));

  const menu = id === undefined ? undefined : headerMenu(listing ?? [], id);
  const sessionItems = menu && sessionMenuItems(menu.session, menu.items, sessionAction);
  const screen =
    layout === "desktop" ? (
      <DesktopLayout
        loading={loading}
        sessions={sessions}
        title={title}
        route={route}
        filesAvailable={canBrowseFiles(session)}
        sessionItems={sessionItems}
        heading={heading}
        viewer={viewer}
        viewToggle={viewToggle}
        failure={failure}
        sidebarActions={sidebarActions}
        connecting={connecting}
      >
        {body}
      </DesktopLayout>
    ) : (
      <PhoneLayout
        loading={loading}
        sessions={sessions}
        route={route}
        filesAvailable={canBrowseFiles(session)}
        sessionItems={sessionItems}
        heading={heading}
        viewer={viewer}
        viewToggle={viewToggle}
        sidebarActions={sidebarActions}
        title={title}
        connecting={connecting}
        failure={failure}
        onBack={back}
        onFiles={() => {
          if (id !== undefined) open({ kind: "session", id, view: { kind: "files" } });
        }}
      >
        {body}
      </PhoneLayout>
    );
  return (
    <>
      {screen}
      {dialog && <OpenDialog key={dialog.kind} dialog={dialog} link={link} />}
    </>
  );
}

function OpenDialog({ dialog, link }: { dialog: Dialog; link: Link }): ReactElement {
  switch (dialog.kind) {
    case "settings":
      return (
        <SettingsDialog
          reading={dialog.openrouter}
          pairing={dialog.pairing}
          onUnpair={unpairDevices}
          link={link}
          onSave={saveOpenRouter}
          onRemove={removeOpenRouter}
          onClose={store.closeDialog}
        />
      );
    case "add":
      return (
        <Prompt
          title="Add Workspace"
          field="Absolute path on Mac"
          verbatim
          action="Add"
          accepts={(path) => path.startsWith("/")}
          onSubmit={(path) => addWorkspace(path, dialog.draftId)}
          onClose={store.closeDialog}
        />
      );
    case "rename":
      return (
        <Prompt
          title="Rename Session"
          field="Title"
          value={dialog.label}
          maxLength={48}
          action="Rename"
          accepts={(title) => title.trim() !== ""}
          onSubmit={(title) => renameSession(dialog.session_id, title)}
          onClose={store.closeDialog}
        />
      );
    case "renameWorkspace":
      return (
        <Prompt
          title="Rename Workspace"
          field="Name"
          value={dialog.name}
          maxLength={48}
          message={`Leave the name empty to use the folder name, “${dialog.folder}”.`}
          action="Rename"
          accepts={() => true}
          onSubmit={(name) => renameWorkspace(dialog.workspace_id, name)}
          onClose={store.closeDialog}
        />
      );
    case "delete":
      return (
        <Confirmation
          title={`Delete “${dialog.label}”?`}
          message="Any sessions beneath this one will also be deleted. You can’t undo this action."
          action="Delete"
          destructive
          onConfirm={() => deleteSession(dialog.session_id)}
          onClose={store.closeDialog}
        />
      );
    case "archive":
      return (
        <Confirmation
          title={`Archive “${dialog.label}” anyway?`}
          message={`The ${dialog.reason}. Archiving deletes the worktree and this work. You can’t undo this action.`}
          action="Archive"
          destructive
          onConfirm={() => archiveAnyway(dialog.session_id)}
          onClose={store.closeDialog}
        />
      );
    case "remove":
      return (
        <Confirmation
          title={`Remove “${dialog.name}”?`}
          message="The folder stays on disk."
          action="Remove"
          onConfirm={() => removeWorkspace(dialog.workspace_id)}
          onClose={store.closeDialog}
        />
      );
    case "failed":
      return <Alert title={dialog.title} message={dialog.message} onClose={store.closeDialog} />;
  }
}
