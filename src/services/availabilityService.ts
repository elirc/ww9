/**
 * What this file does:
 * Builds the availability view for a single resource on a single date.
 * What calls it:
 * src/app/api/resources/[resourceId]/availability/route.ts and src/services/bookingService.ts.
 * What it calls:
 * src/repositories/resourceRepository.ts and the slot-generation helpers in src/lib/time/availability.ts.
 * One thing a junior engineer would likely get wrong when writing something similar:
 * Calculating availability in the requester's timezone instead of the resource's timezone, which breaks operational calendars.
 */
import { availabilityQuerySchema } from "@/lib/validation/resourceSchemas";
import { AppError } from "@/lib/errors/app-error";
import { withPermission } from "@/lib/middleware/withPermission";
import { generateSlotsForDay } from "@/lib/time/availability";
import { coerceDate } from "@/lib/time/timezone";
import { ResourceRepository } from "@/repositories/resourceRepository";
import type { RequestSession } from "@/types/auth";

export class AvailabilityService {
  constructor(private readonly resourceRepository = new ResourceRepository()) {}

  async listAvailability(
    session: RequestSession,
    input: { resourceId: string; date: string; durationMinutes: number },
  ) {
    withPermission(session, "resource:read");

    const parsed = availabilityQuerySchema.parse(input);
    if (typeof input.resourceId !== "string" || !input.resourceId.trim()) throw new AppError(400, "RESOURCE_ID_REQUIRED", "A resource ID is required.");
    const baseResource = await this.resourceRepository.findById(session.organizationId, input.resourceId);
    if (!baseResource) throw new AppError(404, "RESOURCE_NOT_FOUND", "Resource was not found for this organization.");
    const localDate = coerceDate(parsed.date, baseResource.timezone);
    const resource = await this.resourceRepository.findByIdWithSchedulingData({
      organizationId: session.organizationId, resourceId: input.resourceId,
      windowStartUtc: localDate.toUTC().toJSDate(), windowEndUtc: localDate.plus({ days: 1 }).toUTC().toJSDate(),
    });
    if (!resource) throw new AppError(404, "RESOURCE_NOT_FOUND", "Resource was not found for this organization.");

    return {
      resourceId: resource.id,
      resourceName: resource.name,
      timezone: resource.timezone,
      date: localDate.toISODate(),
      slots: generateSlotsForDay({
        date: localDate,
        timezone: resource.timezone,
        durationMinutes: parsed.durationMinutes,
        slotIntervalMinutes: resource.slotIntervalMinutes,
        rules: resource.availabilityRules,
        busyWindows: [
          ...resource.availabilityExceptions.map((entry) => ({
            startsAtUtc: entry.startsAtUtc,
            endsAtUtc: entry.endsAtUtc,
          })),
          ...resource.bookings.map((booking) => ({
            startsAtUtc: booking.startsAtUtc,
            endsAtUtc: booking.endsAtUtc,
          })),
        ],
      }),
    };
  }
}
