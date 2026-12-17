# Plan title

Write the plan after settling the design. Delete unused headings and placeholder text, including this guidance.

## Goal

State the problem and what is true when the work is done.

## Related code

- `path/to/file:42` — What this code does and why it matters to the change.

## Design

Keep the subsections the change touches.

### Ownership

Which component owns each piece of state and decides each rule the change adds or moves, and how the others derive from it or ask it.

### Boundaries

What crosses each interface the change touches, which side knows what, and where input is checked into which type.

### State

The new or changed types, written so they admit only valid values, and each state with the events that enter and leave it.

```go
type Example struct{}
```

### Performance

The cost of each path the change puts work on, at realistic sizes.

### Failures

Each concrete failure and what the user sees.

## Decisions

Choices the Design and tasks do not explain, with the constraint behind each.

## Implementation plan

### 1. Task title

Files: `path/to/file`, `path/to/other`

- What to add, change, or remove: the type, function, field, or component, what it does, and the call sites it changes.

```go
func Example(arg Type) (Result, error)
```

## Test plan

- Expected behavior or error case, and the existing test that gets the assertion. For a new test, the behavior it guards and why no existing test can carry it.

## Documentation updates

- Each guide or developer document whose facts change, and the change. Omit this section if there is none.
