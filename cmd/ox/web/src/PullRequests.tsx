import { createUniqueId, For, Match, Show, Switch } from "solid-js";
import { useOx } from "./ox";
import { createPoll } from "./poll";
import type { PullRequest, PullRequestGroup, PullRequestReason } from "./protocol";

const groups: { group: PullRequestGroup; label: string }[] = [
  { group: "attention", label: "Needs your attention" },
  { group: "review", label: "Review requested" },
  { group: "authored", label: "Created by you" },
];

const reasons: Record<PullRequestReason, string> = {
  conflicts: "Merge conflicts",
  checks_failed: "Checks failing",
  changes_requested: "Changes requested",
  behind: "Behind base branch",
  ready_to_merge: "Ready to merge",
  checks_running: "Checks running",
  waiting_for_review: "Waiting for review",
};

// PullRequestRow is a pull request's title, linked to GitHub, over its
// repository and number and then its author in Review requested, or Draft or
// its reason in the other groups.
function PullRequestRow(props: { pull: PullRequest }) {
  const detail = () => {
    if (props.pull.group === "review") return props.pull.author;
    if (props.pull.draft) return "Draft";
    return props.pull.reason && reasons[props.pull.reason];
  };
  return (
    <li>
      <div class="text">
        <a href={props.pull.url} target="_blank" rel="noopener noreferrer" class="title">
          {props.pull.title}
        </a>
        <p class="detail">
          {props.pull.repository} #{props.pull.number}
          <Show when={detail()}>{(text) => ` · ${text()}`}</Show>
        </p>
      </div>
    </li>
  );
}

// PullRequests lists the open pull requests of every account gh is signed in
// to, asking oxd when it appears and every 15 ticks of the page's clock. oxd
// answers with its last fetch and refreshes it in the background once it is a
// minute old, so the list is at most about a minute and a half behind GitHub.
export function PullRequests() {
  const ox = useOx();
  const listing = createPoll(() => ox.listPullRequests(), 15);
  const value = () => {
    const current = listing();
    return current?.kind === "value" ? current.value : undefined;
  };
  const error = () => {
    const current = listing();
    return current?.kind === "error" ? current.message : undefined;
  };
  return (
    <div class="pull-requests">
      <Switch fallback={<p role="status">Loading pull requests…</p>}>
        <Match when={error()}>{(message) => <p role="alert">{message()}</p>}</Match>
        <Match when={value()}>
          {(answer) => (
            <Show
              when={answer().accounts.length}
              fallback={<p class="message">Sign in to GitHub with gh auth login to see pull requests.</p>}
            >
              <For each={answer().accounts.filter((account) => account.error !== undefined)}>
                {(account) => (
                  <p role="alert">
                    Could not read pull requests for {account.login}: {account.error}
                  </p>
                )}
              </For>
              <Show when={answer().pull_requests.length} fallback={<p class="message">No open pull requests.</p>}>
                <For each={groups}>
                  {(entry) => {
                    const pulls = () => answer().pull_requests.filter((pull) => pull.group === entry.group);
                    const id = createUniqueId();
                    return (
                      <Show when={pulls().length}>
                        <section aria-labelledby={id}>
                          <header>
                            <h2 id={id} class="name">
                              {entry.label}
                            </h2>
                          </header>
                          <ul>
                            <For each={pulls()} keyed={(pull) => `${pull.account} ${pull.url}`}>
                              {(pull) => <PullRequestRow pull={pull()} />}
                            </For>
                          </ul>
                        </section>
                      </Show>
                    );
                  }}
                </For>
              </Show>
            </Show>
          )}
        </Match>
      </Switch>
    </div>
  );
}
