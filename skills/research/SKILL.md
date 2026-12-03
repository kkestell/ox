---
name: research
description: Answer a question by fanning sub-questions out to read-only child sessions, then confirming and synthesizing.
argument-hint: <question>
disable-model-invocation: true
---

# Research fan-out and synthesis

The question: $ARGUMENTS

If the question is blank, ask the user for it and end your turn.

You decide the answer. Children gather evidence.

## Setup

- Working directory `W`: the place the repository's agent instructions name for
  working files; otherwise `mktemp -d "${TMPDIR:-/tmp}/ox-research.XXXXXX"`.
  Give children absolute paths.
- Split the question into 2 to 5 sub-questions that do not overlap and together
  answer it. Write `W/questions.md`: each sub-question with its number, and what
  is already known or decided, with paths, names, and commands.
- Call `list_models`. Evidence gathering gets a mid-range model, or the
  strongest where reading the evidence takes judgment.

## Fan out

Start one child per sub-question with `create_session` (`name`: lowercase
letters, digits, hyphens; `title`: one line, at most 48 characters). Brief:

- Objective: gather the evidence for sub-question <n>: <text>.
- Read: `W/questions.md`, which says what each sibling covers; <known starting
  points: paths, documents, URLs>.
- Steps: collect evidence; write `W/evidence-<n>.md`: each claim with its source
  (file and line, URL, or command and its output), and a "Not established"
  section for what the evidence did not settle.
- Boundaries: read only; change no file but your evidence file. Report evidence;
  the decision stays with the parent.
- Format: conclusion first, under 6 lines: the short answer to the sub-question
  and the path.
- Stop: when the sub-question is answered or its sources are exhausted.

End your turn. Reports arrive as each child's turn ends; end your turn again
until every child has reported. A report is that child's account: the evidence
file is what counts.

## Synthesize

Read every evidence file. Pick the facts the answer depends on and confirm each
yourself: open the file at the line, fetch the source, or rerun the command.
Mark what fails. A gap goes back to the child that covered its sub-question, by
`send_message`, for one more round; after that it stays a gap.

Write the answer: the conclusion first, each supporting fact with its source,
then conflicts and gaps stated as such. Where the evidence cannot settle a
point, keep the disagreement and say so. If the answer is longer than a screen,
write it to `W/answer.md` and give the user the conclusion and the path.

Once the answer is written, archive every child with `archive_session`.
