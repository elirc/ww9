import { ZodError } from "zod";
import { runSchedulingTransaction, type SchedulingTransaction } from "@/lib/db/scheduling-transaction";
import { bookingListQuerySchema, createBookingSchema, rescheduleBookingSchema, cancelBookingSchema } from "@/lib/validation/bookingSchemas";
/**
 * What this file does:
 * Owns the booking lifecycle: list, create, reschedule, cancel, and waitlist promotion after cancellation.
 * What calls it:
 * src/app/api/bookings/route.ts, src/app/api/bookings/[bookingId]/reschedule/route.ts, and src/app/api/bookings/[bookingId]/cancel/route.ts.
 * What it calls:
 * Repositories in src/repositories/* plus the scheduling helpers in src/lib/time/*.
 * One thing a junior engineer would likely get wrong when writing something similar:
 * Doing availability, conflict checks, and writes in separate uncoordinated steps, which invites race conditions and inconsistent audit trails.
 */
import { DateTime } from "luxon";
import { AppError } from "@/lib/errors/app-error";
import { withPermission } from "@/lib/middleware/withPermission";
import { isSlotCoveredByRules } from "@/lib/time/availability";
import { toUtcInterval, waitlistUtcWindow, coerceDate } from "@/lib/time/timezone";
import { AuditLogRepository } from "@/repositories/auditLogRepository";
import { BookingRepository } from "@/repositories/bookingRepository";
import { CustomerRepository } from "@/repositories/customerRepository";
import { ResourceRepository } from "@/repositories/resourceRepository";
import { WaitlistRepository } from "@/repositories/waitlistRepository";
import type { RequestSession } from "@/types/auth";

export class BookingService {
  constructor(
    private readonly resourceRepository = new ResourceRepository(),
    private readonly customerRepository = new CustomerRepository(),
    private readonly bookingRepository = new BookingRepository(),
    private readonly waitlistRepository = new WaitlistRepository(),
    private readonly auditLogRepository = new AuditLogRepository(),
    private readonly transaction: SchedulingTransaction = runSchedulingTransaction,
    private readonly transactionScoped = false,
  ) {}

  private atomic<T>(work: (service: BookingService) => Promise<T>): Promise<T> {
    return this.transaction(repos => work(new BookingService(repos.resource, repos.customer,
      repos.booking, repos.waitlist, repos.audit, this.transaction, true)));
  }

  async listBookings(
    session: RequestSession,
    filters: { resourceId?: string; startsOn?: string; endsOn?: string },
  ) {
    withPermission(session, "booking:read");
    filters = bookingListQuerySchema.parse(filters);
    if (filters.startsOn && filters.endsOn && filters.endsOn < filters.startsOn)
      throw new AppError(400, "INVALID_DATE_WINDOW", "The ending date must not precede the starting date.");

    return this.bookingRepository.listByOrganization({
      organizationId: session.organizationId,
      resourceId: filters.resourceId,
      windowStartUtc: filters.startsOn
        ? coerceDate(filters.startsOn, session.organizationTimezone).toUTC().toJSDate()
        : undefined,
      windowEndUtc: filters.endsOn
        ? coerceDate(filters.endsOn, session.organizationTimezone).plus({ days: 1 }).toUTC().toJSDate()
        : undefined,
    });
  }

  async createBooking(
    session: RequestSession,
    input: {
      resourceId: string;
      customerId: string;
      startsAtLocal: string;
      timezone: string;
      durationMinutes: number;
      notes?: string;
    },
  ): Promise<Awaited<ReturnType<BookingRepository["create"]>>> {
    withPermission(session, "booking:manage");
    input = createBookingSchema.parse(input);
    if (!this.transactionScoped) return this.atomic(service => service.createBooking(session, input));
    return this.assertValidSlotAndCreate(session, input);
  }

  async rescheduleBooking(
    session: RequestSession,
    bookingId: string,
    input: {
      startsAtLocal: string;
      timezone: string;
      durationMinutes: number;
      notes?: string;
    },
  ): Promise<Awaited<ReturnType<BookingRepository["updateSchedule"]>>> {
    withPermission(session, "booking:manage");

    input = rescheduleBookingSchema.parse(input);
    if (!this.transactionScoped) return this.atomic(service => service.rescheduleBooking(session, bookingId, input));

    const existingBooking = await this.bookingRepository.findById(session.organizationId, bookingId);

    if (!existingBooking) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "Booking was not found for this organization.");
    }

    if (existingBooking.status !== "CONFIRMED") {
      throw new AppError(409, "INVALID_STATUS_TRANSITION", "Only confirmed bookings can be rescheduled.");
    }

    const updatedBooking = await this.assertValidSlotAndUpdate(session, existingBooking.id, existingBooking.version, existingBooking.resourceId, {
      customerId: existingBooking.customerId,
      startsAtLocal: input.startsAtLocal,
      timezone: input.timezone,
      durationMinutes: input.durationMinutes,
      notes: input.notes ?? existingBooking.notes ?? undefined,
    });

    await this.auditLogRepository.create({
      organizationId: session.organizationId,
      actorUserId: session.userId,
      action: "booking.rescheduled",
      entityType: "booking",
      entityId: updatedBooking.id,
      metadata: {
        rescheduleCount: updatedBooking.rescheduleCount,
      },
    });

    return updatedBooking;
  }

  async cancelBooking(session: RequestSession, bookingId: string, cancellationReason: string): Promise<{ canceledBooking: Awaited<ReturnType<BookingRepository["cancel"]>>; promotedBooking: Awaited<ReturnType<BookingRepository["create"]>> | null }> {
    withPermission(session, "booking:manage");

    cancellationReason = cancelBookingSchema.parse({ cancellationReason }).cancellationReason;
    if (!this.transactionScoped) return this.atomic(service => service.cancelBooking(session, bookingId, cancellationReason));

    const booking = await this.bookingRepository.findById(session.organizationId, bookingId);

    if (!booking) {
      throw new AppError(404, "BOOKING_NOT_FOUND", "Booking was not found for this organization.");
    }

    if (booking.status !== "CONFIRMED") {
      throw new AppError(409, "INVALID_STATUS_TRANSITION", "Only confirmed bookings can be canceled.");
    }

    const canceledBooking = await this.bookingRepository.cancel(session.organizationId, bookingId, booking.version, cancellationReason);

    await this.auditLogRepository.create({
      organizationId: session.organizationId,
      actorUserId: session.userId,
      action: "booking.canceled",
      entityType: "booking",
      entityId: canceledBooking.id,
      metadata: {
        cancellationReason,
      },
    });

    const promotedBooking = await this.promoteWaitlistIfPossible(session, canceledBooking);

    return {
      canceledBooking,
      promotedBooking,
    };
  }

  private async assertValidSlotAndCreate(
    session: RequestSession,
    input: {
      resourceId: string;
      customerId: string;
      startsAtLocal: string;
      timezone: string;
      durationMinutes: number;
      notes?: string;
    },
  ) {
    const schedulingContext = await this.loadSchedulingContext(
      session,
      input.resourceId,
      input.customerId,
      input.startsAtLocal,
      input.timezone,
      input.durationMinutes,
    );

    const createdBooking = await this.bookingRepository.create({
      organizationId: session.organizationId,
      resourceId: input.resourceId,
      customerId: input.customerId,
      createdByMembershipId: session.membershipId,
      startsAtUtc: schedulingContext.startUtc.toJSDate(),
      endsAtUtc: schedulingContext.endUtc.toJSDate(),
      timezone: input.timezone,
      localStart: input.startsAtLocal,
      localEnd: schedulingContext.localEndIso,
      notes: input.notes,
    });

    await this.auditLogRepository.create({
      organizationId: session.organizationId,
      actorUserId: session.userId,
      action: "booking.created",
      entityType: "booking",
      entityId: createdBooking.id,
      metadata: {
        resourceId: createdBooking.resourceId,
        customerId: createdBooking.customerId,
      },
    });

    return createdBooking;
  }

  private async assertValidSlotAndUpdate(
    session: RequestSession,
    bookingId: string,
    expectedVersion: number,
    resourceId: string,
    input: {
      customerId: string;
      startsAtLocal: string;
      timezone: string;
      durationMinutes: number;
      notes?: string;
    },
  ) {
    const schedulingContext = await this.loadSchedulingContext(
      session,
      resourceId,
      input.customerId,
      input.startsAtLocal,
      input.timezone,
      input.durationMinutes,
      bookingId,
    );

    return this.bookingRepository.updateSchedule({
      organizationId: session.organizationId,
      expectedVersion,
      bookingId,
      startsAtUtc: schedulingContext.startUtc.toJSDate(),
      endsAtUtc: schedulingContext.endUtc.toJSDate(),
      timezone: input.timezone,
      localStart: input.startsAtLocal,
      localEnd: schedulingContext.localEndIso,
      notes: input.notes,
    });
  }

  private async loadSchedulingContext(
    session: RequestSession,
    resourceId: string,
    customerId: string,
    startsAtLocal: string,
    timezone: string,
    durationMinutes: number,
    excludeBookingId?: string,
  ) {
    const { startUtc, endUtc, localEndIso } = toUtcInterval(startsAtLocal, durationMinutes, timezone);

    const [resource, customer, conflicts] = await Promise.all([
      this.resourceRepository.findByIdWithSchedulingData({
        organizationId: session.organizationId,
        resourceId,
        windowStartUtc: startUtc.startOf("day").toJSDate(),
        windowEndUtc: endUtc.endOf("day").toJSDate(),
      }),
      this.customerRepository.findById(session.organizationId, customerId),
      this.bookingRepository.findConflicts({
        organizationId: session.organizationId,
        resourceId,
        windowStartUtc: startUtc.toJSDate(),
        windowEndUtc: endUtc.toJSDate(),
        excludeBookingId,
      }),
    ]);

    if (!resource) {
      throw new AppError(404, "RESOURCE_NOT_FOUND", "Resource was not found for this organization.");
    }

    if (!customer) {
      throw new AppError(404, "CUSTOMER_NOT_FOUND", "Customer was not found for this organization.");
    }

    const localStart = DateTime.fromISO(startsAtLocal, { zone: timezone }).setZone(resource.timezone);
    const localEnd = localStart.plus({ minutes: durationMinutes });

    if (startUtc < DateTime.now().plus({ minutes: resource.bookingLeadMinutes })) {
      throw new AppError(409, "BOOKING_LEAD_TIME_VIOLATION", "This slot violates the resource lead-time rule.");
    }

    if (!isSlotCoveredByRules(localStart, localEnd, resource.availabilityRules)) {
      throw new AppError(409, "OUTSIDE_AVAILABILITY", "The requested slot falls outside the resource's availability rules.");
    }

    const overlappingException = resource.availabilityExceptions.find(
      (entry) => entry.startsAtUtc < endUtc.toJSDate() && entry.endsAtUtc > startUtc.toJSDate(),
    );

    if (overlappingException) {
      throw new AppError(409, "RESOURCE_BLOCKED", "The requested slot is blocked by an availability exception.");
    }

    // ⚠️ SENIOR NOTE: conflict checks must run after tenant-scoped repository reads or you risk comparing against another organization's bookings by mistake.
    if (conflicts.length > 0) {
      throw new AppError(409, "BOOKING_CONFLICT", "The requested slot overlaps an existing confirmed booking.");
    }

    return {
      startUtc,
      endUtc,
      localEndIso,
    };
  }

  private async promoteWaitlistIfPossible(session: RequestSession, booking: Awaited<ReturnType<BookingRepository["cancel"]>>) {
    // Scan active entries because their local dates may differ across timezones.
    const entries = await this.waitlistRepository.findActiveEntriesForResource(session.organizationId, booking.resourceId);
    for (const entry of entries) {
      let input: Parameters<BookingService["createBooking"]>[1];
      try {
        const window = waitlistUtcWindow(entry);
        const start = DateTime.fromMillis(Math.max(booking.startsAtUtc.getTime(), window.start.toMillis()), { zone: entry.timezone });
        const end = start.plus({ minutes: entry.durationMinutes });
        if (end.toMillis() > booking.endsAtUtc.getTime() || end > window.end) continue;
        input = createBookingSchema.parse({ resourceId: booking.resourceId, customerId: entry.customerId,
          startsAtLocal: start.toISO()!, timezone: entry.timezone, durationMinutes: entry.durationMinutes,
          notes: "Auto-promoted from waitlist after a cancellation." });
        await this.loadSchedulingContext(session, input.resourceId, input.customerId, input.startsAtLocal, input.timezone, input.durationMinutes);
      } catch (error) {
        // Stale, malformed or ineligible entries are skipped; database/audit failures abort cancellation.
        if (error instanceof AppError && [400, 404, 409].includes(error.statusCode)) continue;
        if (error instanceof ZodError) continue;
        throw error;
      }
      const context = toUtcInterval(input.startsAtLocal, input.durationMinutes, input.timezone);
      const promoted = await this.bookingRepository.create({ organizationId: session.organizationId, resourceId: input.resourceId,
        customerId: input.customerId, createdByMembershipId: entry.createdByMembershipId,
        startsAtUtc: context.startUtc.toJSDate(), endsAtUtc: context.endUtc.toJSDate(), timezone: input.timezone,
        localStart: input.startsAtLocal, localEnd: context.localEndIso, notes: input.notes });
      await this.waitlistRepository.promote(session.organizationId, entry.id, promoted.id);
      await this.auditLogRepository.create({ organizationId: session.organizationId, actorUserId: session.userId,
        action: "waitlist.promoted", entityType: "waitlistEntry", entityId: entry.id, metadata: { promotedBookingId: promoted.id } });
      return promoted;
    }
    return null;
  }
}
