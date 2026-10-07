# Evidence, database scope and time policies

The accepted command records below show the finite regression suite, static checks, Prisma client generation and production build used for this delivery. Each record includes exact arguments and terminal status. The project-local logs the records name were not committed to this repository, so only the JSON records below can be opened here. The test total comes from the actual Vitest summary. Failed or incomplete attempts remain historical evidence and are not counted as successful validation.

Workflow tests exercise scoped transaction wiring, cancellation with and without promotion, requested duration, timezone conversion, FIFO selection, malformed and ineligible candidates, duplicate cancellation, create and reschedule, expected-version loss, wrong organization, lead time and late audit rollback. Repository tests inspect the real conditional predicates and bounded retry implementation. Time helpers have targeted gap, fold, local-date and invalid-step cases.

These tests use explicit mocks and a transaction-aware in-memory fixture. They do not certify live PostgreSQL Serializable behavior, deployment of a database schema or end-to-end browser use. Prisma generation creates client code, not a database. No inherited database connection was used for destructive setup, and no original bookings were changed by the test suite.

The production workflow is configured to retry at most three recognized serialization conflicts. It contains only database operations. A future external calendar, email or webhook action must not be added to this callback without its own idempotency or outbox strategy. Unknown errors remain visible failures rather than being mislabeled as ordinary waitlist ineligibility.

The waitlist query examines active entries across local dates to compare each entry in its own timezone. Large deployments may need a carefully designed indexed UTC search representation. Offset-free folded times choose the earlier instant; explicit valid offsets can disambiguate; nonexistent wall times reject. Preserve these operating rules, the exact source snapshots and the evidence links when extending the scheduling model, and rerun the relevant checks after any source change.

## Course navigation

[README](README.md) / [01-CODEBASE-MAP](01-CODEBASE-MAP.md) / [02-CONCEPTS](02-CONCEPTS.md) / [03-WORKED-CHANGE](03-WORKED-CHANGE.md) / [04-TESTING-AND-DEBUGGING](04-TESTING-AND-DEBUGGING.md) / [05-PRACTICE](05-PRACTICE.md) / [06-SOLUTIONS-AND-REVIEW](06-SOLUTIONS-AND-REVIEW.md) / [07-TRACE-LAB](07-TRACE-LAB.md) / [VERIFICATION](VERIFICATION.md)

## Recorded command evidence

The full suite passed **26 tests**. Counts refer to tests, not commands. That matches the source: 21 `it` blocks across the seven files in `tests/`, plus one `it.each` with 5 cases in `tests/time-boundaries.test.ts:5`.

| Check | Exact command arguments | Exit | Evidence |
|---|---|---:|---|
| `resume14-tests-03` | `["npm.cmd", "test", "--", "--maxWorkers=1", "--testTimeout=30000"]` | 0 | [record](evidence/resume14-tests-03.json) (log not committed) |
| `resume14-types-01` | `["npm.cmd", "run", "typecheck"]` | 0 | [record](evidence/resume14-types-01.json) (log not committed) |
| `resume14-lint-01` | `["npm.cmd", "run", "lint"]` | 0 | [record](evidence/resume14-lint-01.json) (log not committed) |
| `resume14-build-01` | `["npm.cmd", "run", "build", "--", "--webpack"]` | 0 | [record](evidence/resume14-build-01.json) (log not committed) |
| `resume14-generate-01` | `["npm.cmd", "run", "prisma:generate"]` | 0 | [record](evidence/resume14-generate-01.json) (log not committed) |
