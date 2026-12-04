# Ox development skills

The skills keep the decisions the developer has to make few and visible, keep
each role in its own context, and leave records of the work. The rules for
running them are in [`AGENTS.md`](../../AGENTS.md#workflow).

| Skill | Role | Record |
| ----- | ---- | ------ |
| [`ox-dev-plan`](ox-dev-plan/SKILL.md) | Settle the design and bring product questions to the user. | `agents/plans/` |
| [`ox-dev-work`](ox-dev-work/SKILL.md) | Implement a plan or repair a review's findings. | The change itself |
| [`ox-dev-review`](ox-dev-review/SKILL.md) | Judge the change independently and verify its repairs. | `agents/reviews/` |
| [`ox-dev-audit`](ox-dev-audit/SKILL.md) | Find structures that let classes of defects happen. | `agents/audits/` |
| [`ox-dev-sweep`](ox-dev-sweep/SKILL.md) | Find defects across the whole repository. | `agents/audits/` |
| [`ox-dev-docs`](ox-dev-docs/SKILL.md) | Correct documentation and propose requirement edits. | `agents/audits/` |

Plans and reviews distinguish everyday behavior, which the user decides, from
engineering decisions, which agents settle. See the
[requirements ownership rule](../../AGENTS.md#workflow) and
[defect outcomes](../../AGENTS.md#defects).

Working records feed the next audit: defects and the fixes that closed them
show which structures cost the project repeated work.
