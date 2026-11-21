# ADR-0001 — Record architecture decisions

**Status:** Accepted
**Date:** 2026-11-21

## Context

This system will outlive the people who built it. Regulatory retention is
measured in decades, and a future engineer will find a constraint, a trigger or
a narrowly-held permission and reasonably ask "why is this here, can I remove
it?"

In a system where several of those constraints are the difference between a safe
transfusion and an unsafe one, the answer must be recorded. "Git blame says
someone added it in 2026" is not an answer.

## Decision

Architecturally significant decisions are recorded as numbered ADRs in
`docs/adr/`. A decision is significant if reversing it would be expensive, if it
affects safety or privacy, or if a reasonable engineer might undo it without
realising the cost.

Each ADR states the context, the decision, the alternatives considered and **why
they were rejected**, and the consequences including the bad ones.

ADRs are immutable once accepted. A changed decision gets a new ADR that
supersedes the old, and the old one stays. The reasoning that was true at the
time remains useful even when the conclusion changes.

## Consequences

**Good.** Future maintainers can distinguish a deliberate constraint from an
accident. Onboarding has somewhere to start. Open questions have a home
(`docs/11-open-architectural-decisions.md`).

**Bad.** Writing them takes time, and a stale ADR is worse than none. Mitigated
by keeping them short and by the supersede-rather-than-edit rule.

## Alternatives considered

- **Comments in code.** Good for local reasoning, poor for cross-cutting
  decisions that touch twelve files.
- **A wiki.** Drifts from the code and is rarely read by someone in an editor.
- **Nothing.** The default, and the reason so much production code contains
  constraints nobody dares touch.
