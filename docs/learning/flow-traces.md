# Flow Traces

## Flow: Happy-path booking creation
1. `src/components/booking-console.tsx` — `submitBooking()` triggers `useCreateBooking().mutate()`
2. `src/hooks/use-bookings.ts` — `useCreateBooking()` fires `POST /api/bookings`
3. `src/app/api/bookings/route.ts` — `POST()` calls `withAuth()` and `createBookingSchema.parse()`
4. `src/lib/middleware/withAuth.ts` — `withAuth()` resolves the signed cookie into a request session
5. `src/services/bookingService.ts` — `createBooking()` checks `booking:manage`
6. `src/services/bookingService.ts` — `loadSchedulingContext()` converts local input to UTC and enforces lead time plus rule coverage
7. `src/repositories/resourceRepository.ts` — `findByIdWithSchedulingData()` loads the resource, rules, exceptions, and active bookings scoped by `organizationId`
8. `src/repositories/customerRepository.ts` — `findById()` verifies the customer belongs to the same org
9. `src/repositories/bookingRepository.ts` — `findConflicts()` checks for overlapping confirmed bookings
10. `src/repositories/bookingRepository.ts` — `create()` writes the booking
11. `src/repositories/auditLogRepository.ts` — `create()` writes `booking.created`
12. Returns `201` with the booking payload

## Flow: Permission rejection on resource creation
1. `src/components/session-switcher.tsx` — signs in as the viewer persona
2. `src/components/booking-console.tsx` — resource creation button would eventually hit `useCreateResource().mutate()`
3. `src/hooks/use-resources.ts` — `useCreateResource()` fires `POST /api/resources`
4. `src/app/api/resources/route.ts` — `POST()` authenticates and parses `createResourceSchema`
5. `src/services/resourceService.ts` — `createResource()` calls `withPermission(session, "resource:manage")`
6. `src/lib/middleware/withPermission.ts` — `withPermission()` throws `AppError(403, "FORBIDDEN", ...)`
7. `src/lib/http/responses.ts` — `fail()` serializes the error
8. Returns `403` with `{ error: { code: "FORBIDDEN" } }`

## Flow: Booking reschedule state transition
1. `src/components/booking-console.tsx` — reschedule button calls `useRescheduleBooking().mutate()`
2. `src/hooks/use-bookings.ts` — `useRescheduleBooking()` fires `PATCH /api/bookings/[bookingId]/reschedule`
3. `src/app/api/bookings/[bookingId]/reschedule/route.ts` — `PATCH()` authenticates and parses `rescheduleBookingSchema`
4. `src/services/bookingService.ts` — `rescheduleBooking()` loads the existing booking with `BookingRepository.findById()`
5. `src/services/bookingService.ts` — `rescheduleBooking()` rejects non-`CONFIRMED` records with `INVALID_STATUS_TRANSITION`
6. `src/services/bookingService.ts` — `assertValidSlotAndUpdate()` reuses the same scheduling validation path as creation
7. `src/repositories/bookingRepository.ts` — `updateSchedule()` updates timestamps and increments `version`, but only if the row still has the `version` read in step 4 (otherwise 409 `BOOKING_CHANGED`)
8. `src/repositories/auditLogRepository.ts` — `create()` writes `booking.rescheduled`. Steps 4-8 run in one Serializable transaction (`src/lib/db/scheduling-transaction.ts`)
9. Returns `200` with the updated booking

## Flow: Cancellation with waitlist promotion
1. `src/components/booking-console.tsx` — cancel button calls `useCancelBooking().mutate()`
2. `src/hooks/use-bookings.ts` — `useCancelBooking()` fires `POST /api/bookings/[bookingId]/cancel`
3. `src/app/api/bookings/[bookingId]/cancel/route.ts` — `POST()` authenticates and parses `cancelBookingSchema`
4. `src/services/bookingService.ts` — `cancelBooking()` loads the booking via `BookingRepository.findById()`
5. `src/repositories/bookingRepository.ts` — `cancel()` marks the booking `CANCELED` with a conditional `updateMany` (organization, `CONFIRMED`, expected `version`)
6. `src/repositories/auditLogRepository.ts` — `create()` records `booking.canceled`
7. `src/services/bookingService.ts` — `promoteWaitlistIfPossible()` walks candidate entries, building each one's window in the entry's own timezone
8. `src/repositories/waitlistRepository.ts` — `findActiveEntriesForResource()` loads every `ACTIVE` tenant-scoped entry for the resource, oldest first
9. `src/repositories/bookingRepository.ts` — `create()` inserts the promoted replacement booking, sized to the entry's `durationMinutes`, after `loadSchedulingContext()` re-checks it
10. `src/repositories/waitlistRepository.ts` — `promote()` marks the waitlist row `PROMOTED`
11. `src/repositories/auditLogRepository.ts` — `create()` records `waitlist.promoted`
12. Returns `200` with `{ canceledBooking, promotedBooking }`. Steps 4-11 are one Serializable transaction, so a failure in 9-11 also undoes 5-6

## Flow: Availability read model
1. `src/components/booking-console.tsx` — availability panel calls `useAvailability(resourceId, date, duration)`
2. `src/hooks/use-resources.ts` — `useAvailability()` fires `GET /api/resources/[resourceId]/availability`
3. `src/app/api/resources/[resourceId]/availability/route.ts` — `GET()` authenticates and parses `availabilityQuerySchema`
4. `src/services/availabilityService.ts` — `listAvailability()` checks `resource:read`
5. `src/repositories/resourceRepository.ts` — `findByIdWithSchedulingData()` loads rules, exceptions, and active bookings for the date window
6. `src/lib/time/availability.ts` — `generateSlotsForDay()` expands weekly rules into slot candidates
7. `src/lib/time/availability.ts` — `hasOverlap()` removes blocked or booked intervals
8. Returns `200` with `{ resourceId, resourceName, timezone, date, slots }`

## Line-Anchored Detail For The Two Hardest Flows

### Booking creation, inside `loadSchedulingContext()` (`src/services/bookingService.ts:248-313`)
- `:257` `toUtcInterval(startsAtLocal, durationMinutes, timezone)` interprets the string in the **caller's** timezone (`src/lib/time/timezone.ts:18-33`). It rejects DST-gap times, and it rejects a string whose explicit offset disagrees with the zone (`:24-27`). An offset-free time that occurs twice (DST fold) resolves to the earlier instant (`:28-29`).
- `:263-264` the resource read window is the **UTC** calendar day around the request.
- `:284-285` the requested start is re-expressed in the **resource's** timezone, because weekly rules are written in resource-local wall-clock time.
- `:287` lead time compares the UTC start against `now + bookingLeadMinutes`.
- `:291` `isSlotCoveredByRules()` requires one rule on the same weekday to contain the whole slot (`src/lib/time/availability.ts:45-53`). A slot that crosses local midnight can never be covered, because the rule window is built from `requestedLocalStart.startOf("day")`.
- `:295-297` exceptions use the same half-open overlap test as bookings.

### Waitlist promotion (`src/services/bookingService.ts:315-346`)
- `:317` loads every `ACTIVE` entry for the resource, with no date filter, ordered `createdAt` then `id` (`waitlistRepository.ts:55-68`). A local date in one zone can be a different UTC day.
- `:321` `waitlistUtcWindow(entry)` turns the entry's `desiredDate` and `HH:mm` window into UTC instants in the entry's **own** `timezone` (`src/lib/time/timezone.ts:35-40`).
- `:322-324` the candidate starts at the later of the released start and the window start, and lasts `entry.durationMinutes`. It must end within both the released booking and the entry window, or the entry is skipped.
- `:325-328` the candidate is validated with `createBookingSchema` and re-checked with `loadSchedulingContext()`, so lead time, rules, exceptions and conflicts apply as for a normal create.
- `:329-334` 400/404/409 `AppError`s and `ZodError`s skip to the next entry. Anything else aborts the whole cancellation.
- `:335-343` the first eligible entry gets a booking of its own duration, `promote()` (conditional on `ACTIVE`), and a `waitlist.promoted` audit.
- An earlier version compared `HH:mm` strings in the resource timezone, ignored `entry.timezone`, and copied the canceled booking's full duration. Scenario 4 below describes the symptom of that version.

## Flow: Creating a waitlist entry
1. `src/components/booking-console.tsx:195` — the waitlist button calls `createWaitlistEntry.mutate(...)`.
2. `src/hooks/use-waitlist.ts:31-45` — `useCreateWaitlistEntry()` fires `POST /api/waitlist`.
3. `src/app/api/waitlist/route.ts:28-36` — `withAuth()` then `createWaitlistEntrySchema.parse()`.
4. `src/services/waitlistService.ts:45-49` — `withPermission(session, "waitlist:manage")`, re-parse, `waitlistUtcWindow(input)` (400 `INVALID_WAITLIST_WINDOW` unless the window is increasing and can hold `durationMinutes`), then a scheduling transaction.
5. `src/services/waitlistService.ts:51-62` — scoped `findById()` for resource and customer (404s).
6. `src/repositories/waitlistRepository.ts:31-53` — insert with `status: "ACTIVE"`.
7. `src/services/waitlistService.ts:78-88` — audit `waitlist.created`.
8. Returns `201`.

The schema alone does not check that `desiredStartTimeLocal < desiredEndTimeLocal` or that the window can hold `durationMinutes` (`src/lib/validation/waitlistSchemas.ts:14-24`). The service does, through `waitlistUtcWindow()` in step 4, so an entry of `14:00`-`10:00` is now rejected with 400 instead of being stored and never matching.

## Debugging Scenarios

Each scenario is symptom -> where to look -> cause -> fix. All causes were confirmed by reading the cited code.

### 1. "Platform admin in Acme Health" always shows signed out
- **Where to look:** `src/repositories/organizationRepository.ts:54-58`, `prisma/seed.ts:71-92`.
- **Cause:** the seed never creates a membership for `user_platform_admin`, and session resolution requires one, so `POST /api/auth/demo-session` returns 401.
- **Fix:** seed a membership for that user in `acme-health` (any role; the platform role already grants all writes).

### 2. The slot list shows 9:00 PM free, but booking it returns 409 `BOOKING_CONFLICT` (fixed; kept as a lesson)
- **Where to look:** `src/services/availabilityService.ts:30-36`.
- **Cause in the earlier version:** availability loaded busy windows for the day in the **org** timezone but built slots in the **resource** timezone. For an org in `America/New_York` and a resource in `America/Los_Angeles`, a booking at 21:00 Pacific starts at 04:00Z the next UTC day, after the New York day window ends at 03:59:59Z, so it was never loaded as busy. (The window arithmetic was checked with a scratch `node --test` case.)
- **Current code:** loads the resource first, then builds the window from `coerceDate(date, resource.timezone)` to the next local midnight. If you still see this symptom, check whether the conflicting booking was written outside the scheduling transaction.

### 3. Canceling the seeded 10:00 booking promotes nobody
- **Where to look:** `prisma/seed.ts:181-183`, `src/services/bookingService.ts:321-324`.
- **Cause:** the seed builds "tomorrow at 10:00" in the host machine's zone. On an Eastern-time machine that instant is 07:00 Los Angeles, so the released slot `07:00`-`08:00` is not inside the waitlist window `10:00`-`12:00`. Verified with `Intl.DateTimeFormat` in the scratch test.
- **Fix:** seed with `DateTime.now().setZone("America/Los_Angeles")`.

### 4. A waitlist entry made by a New York scheduler for a Los Angeles resource never matches (fixed; kept as a lesson)
- **Where to look:** `src/services/bookingService.ts:321-324`.
- **Cause in the earlier version:** the entry's `HH:mm` window was in `entry.timezone`, the slot's `HH:mm` was in `resource.timezone`, and the string comparison ignored the difference. This was reachable from the dashboard: the console's waitlist button sends a fixed `10:00`-`12:00` window together with whatever timezone is selected in the form (`src/components/booking-console.tsx:195-204`).
- **Current code:** compares UTC instants built in the entry's own zone (`waitlistUtcWindow()`). The test `cancellation promotes the oldest compatible request using its own timezone and duration` (`tests/scheduling-workflows.test.ts:41`) pins it.

### 5. `POST /api/bookings` returns 500 with "The server hit an unexpected error."
- **Where to look:** the server console (`fail()` logs unknown errors at `responses.ts:46`).
- **Likely causes:** the body is not valid JSON (`request.json()` throws `SyntaxError`); `DEMO_SESSION_SECRET` is unset (that one is a 500 with code `MISSING_SESSION_SECRET`); or the database is unreachable.
- **Fix:** send valid JSON; set the env var; for the first case, consider mapping `SyntaxError` to 400 in `fail()`.

### 6. Creating a resource with an existing slug returns 500
- **Where to look:** `prisma/schema.prisma:103`, `src/lib/http/responses.ts:46-56`.
- **Cause:** the Prisma unique-constraint error is neither `AppError` nor `ZodError`.
- **Fix:** catch Prisma error code `P2002` in `ResourceService.createResource()` (or in `fail()`) and raise `AppError(409, "RESOURCE_SLUG_TAKEN", ...)`.

### 7. Two schedulers book the same slot at the same moment and one gets 409 `SCHEDULING_RETRY_EXHAUSTED`
- **Where to look:** `src/lib/db/scheduling-transaction.ts:17-29`.
- **Cause:** the read (`bookingService.ts:259-274`) and insert (`:184`) run in a Serializable transaction. Under heavy contention, a request can lose the serialization check three times in a row.
- **Fix:** this is the intended outcome: the client should retry. If both requests *succeed*, a write path bypassed `runSchedulingTransaction()`. See "Concurrency" in `docs/architecture/request-lifecycle.md`.

### 8. Every booking on a Sunday is rejected with `OUTSIDE_AVAILABILITY`
- **Where to look:** the resource's rules and `src/lib/time/availability.ts:46`.
- **Cause:** rules use Luxon weekdays (7 = Sunday). If rules were inserted directly in SQL with `0` for Sunday, they never match; Zod would have rejected `0` (`resourceSchemas.ts:24`), but the seed and raw SQL bypass Zod. The seed itself only creates Monday-Friday rules (`prisma/seed.ts:126-150`), so Sunday rejection is expected for seeded resources.
- **Fix:** store Sunday as 7.
