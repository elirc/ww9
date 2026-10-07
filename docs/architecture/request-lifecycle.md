# Request Lifecycle

Request: Create a booking for a customer on a resource
1. `src/app/api/bookings/route.ts:36` — `POST()` first calls `withAuth(request)`.
2. `src/lib/middleware/withAuth.ts:18-27` — `withAuth()` verifies the signed cookie and resolves the organization-scoped session (401 if the cookie is missing or bad).
3. `src/app/api/bookings/route.ts:37` — only then parses `await request.json()` with `createBookingSchema.parse()` (400 `VALIDATION_ERROR` on a schema failure; 500 if the body is not JSON at all).
4. `src/services/bookingService.ts:74-76` — `BookingService.createBooking()` checks `booking:manage` (403), re-parses the input with `createBookingSchema` (so direct service callers are validated too), then re-enters itself through `atomic()` (`:37-40`). That opens `runSchedulingTransaction()` (`src/lib/db/scheduling-transaction.ts:17-29`): a Prisma `$transaction` at `Serializable` isolation, with every repository rebuilt on the transaction client, retried up to three times on `P2034` serialization failures.
5. `src/services/bookingService.ts:257` — `loadSchedulingContext()` converts the submitted local time to UTC via `toUtcInterval()`. That throws 400 `INVALID_INTERVAL` for a bad duration or timezone, and 400 `INVALID_LOCAL_TIME` if the string is malformed, falls in a DST gap, or carries an offset that disagrees with the timezone (`src/lib/time/timezone.ts:18-33`).
6. `src/services/bookingService.ts:259-274` — three reads run in parallel with `Promise.all`:
   - `src/repositories/resourceRepository.ts:47-84` — `findByIdWithSchedulingData()` loads the active resource, enabled rules, exceptions, and confirmed bookings in the UTC-day window, all scoped by `organizationId`. (The `bookings` it loads are not used on this path; conflicts come from the next query.)
   - `src/repositories/customerRepository.ts:26-34` — `findById()` proves the customer belongs to the same organization.
   - `src/repositories/bookingRepository.ts:52-70` — `findConflicts()` fetches overlapping confirmed bookings for the same resource and org.
7. `src/services/bookingService.ts:276-306` — checks run in this order, first failure wins: resource 404, customer 404, lead time 409 `BOOKING_LEAD_TIME_VIOLATION`, rule coverage 409 `OUTSIDE_AVAILABILITY`, exception overlap 409 `RESOURCE_BLOCKED`, booking overlap 409 `BOOKING_CONFLICT`.
8. `src/repositories/bookingRepository.ts:72-91` — `create()` inserts the booking (called from `bookingService.ts:184`).
9. `src/repositories/auditLogRepository.ts:18-30` — `create()` records `booking.created` (`bookingService.ts:197`).
10. Returns `201` with `{ data: booking }` (`route.ts:38`).

Steps 6 to 9 run inside the one Serializable transaction opened in step 4. If two requests for the same slot both read zero conflicts, PostgreSQL aborts one of them with a serialization failure. The helper retries it, the retry sees the other booking, and it fails with 409 `BOOKING_CONFLICT`. After three failed attempts the client gets 409 `SCHEDULING_RETRY_EXHAUSTED` (`scheduling-transaction.ts:26`). This is the documented design. It has been exercised only against mocks, not a live PostgreSQL race (see "Concurrency" below).

Request: Create a resource with weekly availability rules
1. `src/app/api/resources/route.ts` — `POST()` calls `withAuth()` and validates the body with `createResourceSchema.parse()`.
2. `src/services/resourceService.ts` — `ResourceService.createResource()` checks `resource:manage`.
3. `src/repositories/resourceRepository.ts` — `createWithRules()` inserts the resource and nested `availabilityRules` in one Prisma write.
4. `src/repositories/auditLogRepository.ts` — `create()` records `resource.created`.
5. Returns `201` with `{ data: resource }`

Request: Cancel a booking and promote a waitlist entry
1. `src/app/api/bookings/[bookingId]/cancel/route.ts:24` — `POST()` calls `withAuth()` to resolve the tenant session.
2. `src/app/api/bookings/[bookingId]/cancel/route.ts:25-26` — awaits `params` (a `Promise` in Next 16) and validates the cancellation reason with `cancelBookingSchema.parse()` (3 to 500 characters).
3. `src/services/bookingService.ts:128-131` — `BookingService.cancelBooking()` checks `booking:manage`, re-parses the reason, and enters `atomic()`. Every step below runs in one Serializable transaction.
4. `src/repositories/bookingRepository.ts:39` — `findById()` loads the booking scoped by `organizationId` (404, or 409 `INVALID_STATUS_TRANSITION` if not `CONFIRMED`, `bookingService.ts:133-141`).
5. `src/repositories/bookingRepository.ts:122-129` — `cancel()` runs `updateMany` filtered on `id`, `organizationId`, `status: "CONFIRMED"` and the `version` read in step 4. Zero rows is 409 `BOOKING_CHANGED`.
6. `src/repositories/auditLogRepository.ts` — `create()` records `booking.canceled` (`bookingService.ts:145-154`).
7. `src/services/bookingService.ts:315-346` — `promoteWaitlistIfPossible()` loads every `ACTIVE` entry for the resource, oldest first with `id` as tie-breaker (`waitlistRepository.ts:55-68`). For each entry it builds the entry's own window as UTC instants (`waitlistUtcWindow()`, `src/lib/time/timezone.ts:35-40`). It then fits `entry.durationMinutes` at the later of the released start and the window start, and re-runs `loadSchedulingContext()` (lead time, rules, exceptions, conflicts). Entries that fail with 400/404/409 or a `ZodError` are skipped (`bookingService.ts:329-334`).
8. `src/repositories/bookingRepository.ts:72-91` — `create()` inserts the replacement booking for the first eligible entry, using the entry's duration, not the canceled booking's.
9. `src/repositories/waitlistRepository.ts:70-76` — `promote()` updates only while the entry is still `ACTIVE` in this organization (409 `WAITLIST_CHANGED` otherwise), then `waitlist.promoted` is audited.
10. Returns `200` with `{ data: { canceledBooking, promotedBooking } }`. Any other error in steps 5-9 (for example an audit write failure) rolls back the whole cancellation.

Request: Reject a viewer trying to create a resource
1. `src/app/api/resources/route.ts:30` — `POST()` calls `withAuth()`, which resolves the viewer session.
2. `src/app/api/resources/route.ts:31` — validates the body with `createResourceSchema.parse()`. A viewer with an invalid body therefore gets 400, not 403, because validation runs before the service's permission check.
3. `src/services/resourceService.ts` — `ResourceService.createResource()` calls `withPermission(session, "resource:manage")`.
4. `src/lib/middleware/withPermission.ts` — `withPermission()` throws `AppError(403, "FORBIDDEN", ...)`.
5. `src/lib/http/responses.ts` — `fail()` maps the error into JSON.
6. Returns `403` with `{ error: { code: "FORBIDDEN", message, details } }`

Request: Reschedule a confirmed booking
1. `src/app/api/bookings/[bookingId]/reschedule/route.ts:24-26` — `PATCH()` runs `withAuth()`, awaits `params`, parses `rescheduleBookingSchema` (same duration rule as create: 15 to 480 minutes in 15-minute steps, `bookingSchemas.ts:14-17`).
2. `src/services/bookingService.ts:90-93` — `withPermission(session, "booking:manage")`, re-parse with `rescheduleBookingSchema`, then `atomic()`.
3. `src/services/bookingService.ts:95-103` — scoped `findById()`; 404 `BOOKING_NOT_FOUND` if absent, 409 `INVALID_STATUS_TRANSITION` if not `CONFIRMED`.
4. `src/services/bookingService.ts:105-111` — `assertValidSlotAndUpdate()` keeps the original `resourceId` and `customerId`, and passes the `version` read in step 3. A reschedule cannot move a booking to another resource.
5. `src/services/bookingService.ts:225-233` — the same `loadSchedulingContext()` as creation, with `excludeBookingId` so the booking does not conflict with itself (`bookingRepository.ts:66`).
6. `src/repositories/bookingRepository.ts:93-120` — `updateSchedule()` runs `updateMany` filtered on `id`, `organizationId`, `status: "CONFIRMED"` and `version: expectedVersion`, writing the new times, `rescheduleCount + 1` and `version + 1`. Zero rows is 409 `BOOKING_CHANGED` (`:118`).
7. `src/services/bookingService.ts:113-122` — audit `booking.rescheduled` with the new `rescheduleCount`.
8. Returns `200` with `{ data: booking }`.

Request: Read open slots for a resource and day
1. `src/app/api/resources/[resourceId]/availability/route.ts:24-29` — `GET()` runs `withAuth()` and parses `date` (YYYY-MM-DD) and `durationMinutes` (coerced number, 15 to 480, **no** 15-minute-step rule, unlike booking creation).
2. `src/services/availabilityService.ts:26` — `withPermission(session, "resource:read")`.
3. `src/services/availabilityService.ts:28-32` — re-parses the query, loads the resource with a plain scoped `findById()` (404 if absent), and reads `date` in `resource.timezone` with `coerceDate()`, which also rejects non-calendar dates such as `2026-02-30`.
4. `src/services/availabilityService.ts:33-36` — `findByIdWithSchedulingData()` with a window from the start of that local day to the start of the next, in the resource's zone.
5. `src/lib/time/availability.ts:67-111` — `generateSlotsForDay()` walks each matching rule from its start in `slotIntervalMinutes` steps and drops candidates that overlap an exception or confirmed booking (`hasOverlap()`, `:56-65`).
6. Returns `200` with `{ data: { resourceId, resourceName, timezone, date, slots } }`.

Steps 3 and 4 now use the same zone, the resource's. An earlier version built the window from `session.organizationTimezone` and generated slots in the resource zone, so slots near the edge of the resource's day could be advertised as open and then rejected at booking time. `generateSlotsForDay()` also now validates its inputs (`availability.ts:75-77`), rejects rules whose end is not after their start (`:88`), and de-duplicates slots produced by overlapping rules (`:95-97`).

Request: Sign in as a demo persona
1. `src/app/api/auth/demo-session/route.ts:21` — parses `{ userId, organizationSlug }`. No `withAuth()`; this is the unauthenticated entry point.
2. `src/services/sessionService.ts:18-30` — `resolveSession()` requires a matching membership (401 otherwise).
3. `src/lib/auth/session.ts:40-44` — `issueSessionToken()` signs `{ userId, organizationSlug, issuedAt }`.
4. `route.ts:33-39` — sets the `ww9_session` cookie (8 hours, `httpOnly`, `sameSite: "lax"`).
5. Returns `200` with `{ data: { session } }`. `DELETE` on the same route (`:47-51`) clears the cookie.

## Status Code Cheat Sheet

| Status | `code` | Raised at |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | any `ZodError`, `responses.ts:33-44` |
| 400 | `INVALID_INTERVAL` | `src/lib/time/timezone.ts:21`, `:31` |
| 400 | `INVALID_LOCAL_TIME` | `src/lib/time/timezone.ts:23`, `:27` |
| 400 | `INVALID_WAITLIST_WINDOW` | `src/lib/time/timezone.ts:38` |
| 400 | `INVALID_DATE` | `src/lib/time/timezone.ts:52` |
| 400 | `INVALID_DATE_WINDOW` | `bookingService.ts:49` (list `endsOn` before `startsOn`) |
| 400 | `RESOURCE_ID_REQUIRED` / `INVALID_RULE_TIME` / `INVALID_SLOT_CONFIG` / `INVALID_RULE_WINDOW` | `availabilityService.ts:29`; `availability.ts:34,77,88` |
| 401 | `UNAUTHENTICATED` | `withAuth.ts:22`, `sessionService.ts:25` |
| 403 | `FORBIDDEN` | `withPermission.ts:18` |
| 404 | `BOOKING_NOT_FOUND` / `RESOURCE_NOT_FOUND` / `CUSTOMER_NOT_FOUND` | `bookingService.ts:98,136,277,281`; `waitlistService.ts:57,61`; `availabilityService.ts:31,37` |
| 409 | `INVALID_STATUS_TRANSITION` | `bookingService.ts:102,140` |
| 409 | `BOOKING_LEAD_TIME_VIOLATION` / `OUTSIDE_AVAILABILITY` / `RESOURCE_BLOCKED` / `BOOKING_CONFLICT` | `bookingService.ts:288,292,300,305` |
| 409 | `BOOKING_CHANGED` / `WAITLIST_CHANGED` | `bookingRepository.ts:118,127`; `waitlistRepository.ts:75` |
| 409 | `SCHEDULING_RETRY_EXHAUSTED` | `scheduling-transaction.ts:26` |
| 500 | `MISSING_SESSION_SECRET` | `session.ts:30` |
| 500 | `INTERNAL_SERVER_ERROR` | anything that is not `AppError` or `ZodError`, `responses.ts:46-56` |

## Concurrency

The earlier version of this code had no `$transaction` at all, and three gaps followed from that: check-then-insert double booking, double cancel with double promotion, and a committed cancel with a failed promotion. Each is now closed in code:

1. **Double booking (check-then-insert).** `findConflicts()` (`bookingService.ts:267`) and `create()` (`:184`) run inside one Serializable transaction (`scheduling-transaction.ts:20-23`), so PostgreSQL aborts one of two conflicting writers and the retry reports `BOOKING_CONFLICT`. There is still no exclusion constraint in `prisma/schema.prisma`, so a write path that bypasses `runSchedulingTransaction()` (seed, a future script, a raw SQL fix) is not protected.
2. **Double cancel / double promotion.** `cancel()` is an `updateMany` conditional on `organizationId`, `CONFIRMED` and the expected `version` (`bookingRepository.ts:122-129`). The loser gets 409 `BOOKING_CHANGED` before any promotion runs. `promote()` is likewise conditional on `ACTIVE` (`waitlistRepository.ts:70-76`). The promoted booking now goes through `loadSchedulingContext()` first (`bookingService.ts:328`), so it gets the same conflict check as a normal create.
3. **Partial failure.** Cancel, audit, promotion and the promotion audit share one transaction. A database or audit error rolls all of them back (test: `late promotion audit failure rolls back cancellation, new booking, entry and earlier audit`, `tests/scheduling-workflows.test.ts:55`). Only 400/404/409 `AppError`s and `ZodError`s from an individual entry are treated as "skip this entry" (`bookingService.ts:329-334`).

Limits: the tests use a transaction-aware in-memory fixture and a mocked Prisma client (`tests/repository-transactions.test.ts`), so the Serializable behavior itself has not been run against PostgreSQL. The retry callback must stay free of external side effects (email, calendar sync), because a retried attempt would repeat them (comment at `scheduling-transaction.ts:16`).

## Exercises

1. **Goal:** make anonymous invalid-body requests impossible to distinguish from anonymous valid ones. **Check:** confirm by reading `src/app/api/waitlist/route.ts:30-31` that both get 401.
2. **Goal:** map malformed JSON to 400. **Check:** add `if (error instanceof SyntaxError)` to `fail()` and assert that `POST /api/bookings` with body `{` returns 400 `INVALID_JSON`.
3. **Goal:** confirm the double-cancel race is closed. **Check:** read `duplicate concurrent cancellation promotes only once in the transaction-aware fixture` (`tests/scheduling-workflows.test.ts:58`) and `cancellation requires organization, confirmed status and expected version in the actual write` (`tests/repository-transactions.test.ts:9`). Then explain which line turns a zero-row `updateMany` into 409 (`bookingRepository.ts:127`).
4. **Goal:** add a database-level backstop. **Check:** you can write (as a raw SQL migration) an exclusion constraint on `("resourceId", tstzrange("startsAtUtc", "endsAtUtc"))` for confirmed bookings, and explain how `fail()` should map its error to 409 `BOOKING_CONFLICT`.
