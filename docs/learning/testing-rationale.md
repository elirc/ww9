# Testing Rationale

## `tests/resource-route-permissions.test.ts` — `rejects a viewer trying to create a resource with 403`
This is the kind of test I want in a code review because permission regressions are rarely obvious in local happy-path testing. The route authenticates successfully, then the service rejects the viewer in `ResourceService.createResource()`. That is exactly the failure mode we care about: an authenticated but underprivileged user attempting a write.

In a broader production suite, I would add the same assertion for other protected endpoints like booking creation and cancellation, plus role-matrix tests for `PLATFORM_SUPPORT`, `RESOURCE_MANAGER`, and `ORG_ADMIN`.

## `tests/validation-boundaries.test.ts` — `rejects an invalid timezone and non-standard duration`
This is worth testing because bad schedule payloads are the kind of inputs that create subtle data corruption rather than obvious crashes. A broken timezone or unsupported duration can poison UTC conversion and conflict checks if it slips past the boundary.

In a broader production suite, I would add boundary tests around DST transitions, malformed local timestamps, empty optional notes, and invalid `dayOfWeek` availability rules.

## `tests/booking-state-transition.test.ts` — `rejects rescheduling a canceled booking`
This test protects the workflow contract, not just the syntax. Once a booking is canceled, stronger systems do not let it drift back into active scheduling without an explicit reviewable action. The test proves `BookingService.rescheduleBooking()` enforces that boundary.

In a broader production suite, I would add transitions for `COMPLETED`. Repeated cancellation and `version`-based optimistic concurrency are now covered by the workflow and repository suites below.

## `tests/tenant-isolation.test.ts` — `returns only bookings from the caller's organization context`
This is the highest-severity data safety test in the suite. The service boundary must always pass the current `organizationId` into the repository. If that scoping value disappears, the result is not a normal bug; it is a tenant data leak.

In a broader production suite, I would add repository-level integration tests against a real PostgreSQL database to prove the Prisma `where: { organizationId }` filters hold across list, detail, and conflict-check queries.

## What Each Test Really Proves

Read with a reviewer's eye, the four original tests are narrower than their names suggest:

| Test | What it proves | What it cannot catch |
| --- | --- | --- |
| `resource-route-permissions` | `withAuth` is mocked to return a viewer (`tests/resource-route-permissions.test.ts:17-19`); the real route, service, `withPermission` and `fail()` then produce 403 `FORBIDDEN`. Because the body is valid, Zod passes and the 403 genuinely comes from the service. | the real cookie path; any other role or route |
| `validation-boundaries` | `createBookingSchema` rejects `Mars/Olympus` and a 50-minute duration (`tests/validation-boundaries.test.ts:9-19`). It depends on `isValidIanaTimezone()` (Luxon) at runtime. | `Date.parse` accepting strings Luxon rejects; DST gaps |
| `booking-state-transition` | `rescheduleBooking()` throws 409 for a `CANCELED` booking. Every other repository is `{}`, and the injected transaction (the sixth constructor argument) hands back the same stubs, so the test also proves nothing else is touched before the status guard (`tests/booking-state-transition.test.ts:32-39`). | real transaction behavior |
| `tenant-isolation` | `listBookings()` passes `organizationId: "org_acme_health"` to the repository (`tests/tenant-isolation.test.ts:43-45`). | **the filtering itself**: the mock repository does the filtering (`:28-30`), so the `toEqual` assertion at `:46` checks the mock, not Prisma. Only the `toHaveBeenCalledWith` assertion carries signal. |

## Tests added with the transaction work

| File | Tests | What they pin |
| --- | --- | --- |
| `tests/scheduling-workflows.test.ts` | 10 | Cancellation promotes the oldest compatible entry in its own timezone and duration (`:41`). Ineligible entries are skipped, with `id` breaking FIFO ties (`:46`). Cancel commits with no promotion when nothing fits (`:51`). A late audit failure rolls back the cancel, the new booking, the entry and the earlier audit (`:55`). A duplicate concurrent cancel promotes once (`:58`). Create respects adjacent half-open slots and rolls back a failed audit (`:62`). A stale reschedule writes no audit (`:68`). Wrong tenant and malformed direct calls cannot write (`:73`). Waitlist create is validated and atomic (`:78`). Lead time is re-checked before promotion (`:84`) |
| `tests/repository-transactions.test.ts` | 4 | The real `cancel`, `updateSchedule`, `promote` and `findActiveEntriesForResource` send the conditional `where` clauses and ordering shown in `docs/architecture/auth-and-permissions.md`. `runSchedulingTransaction()` retries `P2034` exactly up to three attempts, maps exhaustion to 409, and does not retry other errors |
| `tests/time-boundaries.test.ts` | 8 (one `it.each` with 5 cases) | `toUtcInterval` rejects unsafe durations and DST gaps, resolves folds to the earlier instant, and rejects mismatched offsets and non-dates. Waitlist windows compare UTC instants across local date boundaries. Slot generation rejects a zero step and de-duplicates overlapping windows |

Caveat for reviewers: the workflow fixture runs transactions one at a time on an in-memory draft (`tests/scheduling-workflows.test.ts:13-39`, with the comment "it is not evidence of live PostgreSQL isolation"). So the "concurrent" tests prove ordering, rollback and the conditional-write checks, not PostgreSQL's Serializable behavior.

## Run Status

- The repo carries run records in `astraupskill/evidence/`: `resume14-tests-03.json` (`npm test -- --maxWorkers=1 --testTimeout=30000`, exit 0), plus typecheck, lint, `prisma generate` and `next build -- --webpack`, all exit 0. `astraupskill/VERIFICATION.md` reports 26 passing tests, which matches the 21 `it` blocks plus the 5 `it.each` cases in `tests/`. The `.log` files those records name are not committed. These docs did not re-run anything.
- Before those suites existed, an earlier documentation pass with no `node_modules` copied the dependency-free pieces were copied verbatim into a scratch `.mjs` file and run with `node --test` on Node 22.16. Result: **9 tests, 9 passed, 0 failed.** The cases were:
  1. session token round-trip, forged payload rejected, missing signature rejected (`session.ts:40-69`);
  2. a token with `issuedAt` in 2001 still verifies (no expiry);
  3. `payload.sig.extra` still verifies (extra segments ignored);
  4. a same-string-length non-ASCII signature makes `timingSafeEqual` throw `RangeError` (500 path, not 401);
  5. ten cells of the permission matrix (`permissions.ts:14-45`);
  6. half-open overlap: back-to-back allowed, containment and partial overlap rejected (`bookingRepository.ts:64-65`);
  7. waitlist matching including a 60-minute request promoted into a 120-minute slot (the earlier string-compare logic, since replaced; current code is `bookingService.ts:318-324`);
  8. a 10:00 Eastern instant is 07:00 Los Angeles and therefore fails the seeded waitlist window (`prisma/seed.ts:181-183`);
  9. a 21:00 Pacific booking falls outside the New York day window that availability used at the time (since fixed; see `availabilityService.ts:30-36`).
- In that scratch pass, Luxon-dependent functions (`toUtcInterval`, `isSlotCoveredByRules`, `generateSlotsForDay`) were **not** executed. They are now covered by `tests/time-boundaries.test.ts`.

## Tests Worth Adding Next (Goal + Check)

1. **Goal:** prove creation rejects overlapping bookings. **Check:** stub `findConflicts` to return one row and expect 409 `BOOKING_CONFLICT`; stub it empty and expect `create` to be called once.
2. **Goal:** extend the DST tests to Los Angeles. **Check:** `toUtcInterval("2026-03-08T02:30:00", 60, "America/Los_Angeles")` (a time that does not exist locally) throws 400 `INVALID_LOCAL_TIME`, matching the New York case already in `tests/time-boundaries.test.ts:6-12`.
3. **Goal:** run one workflow test against PostgreSQL. **Check:** with a disposable database, two parallel `createBooking` calls for the same slot end with exactly one row and one 409, and the loser's audit row does not exist.
4. **Goal:** guard the error mapper. **Check:** `fail(new SyntaxError("x"))` returns 500 today; write the test first, then decide whether it should be 400.
5. **Goal:** real tenant isolation. **Check:** against a disposable PostgreSQL, seed two orgs, call `BookingRepository.listByOrganization` for one, and assert no rows from the other. This is the test the current `tenant-isolation` test is standing in for.
6. **Goal:** session expiry. **Check:** once `issuedAt` is enforced, a token older than eight hours yields 401 from `withAuth()`.
