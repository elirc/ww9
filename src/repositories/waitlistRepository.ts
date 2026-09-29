import { AppError } from "@/lib/errors/app-error";
/**
 * What this file does:
 * Owns tenant-scoped waitlist storage and the query used to find promotable entries after a cancellation.
 * What calls it:
 * src/services/waitlistService.ts and src/services/bookingService.ts.
 * What it calls:
 * The Prisma client in src/lib/db/prisma.ts.
 * One thing a junior engineer would likely get wrong when writing something similar:
 * Promoting the oldest waitlist entry without first proving that its requested window still matches the newly open slot.
 */
import { prisma } from "@/lib/db/prisma";
import type { DatabaseClient } from "@/types/database";

export class WaitlistRepository {
  constructor(private readonly db: DatabaseClient = prisma) {}

  async listByOrganization(organizationId: string) {
    return this.db.waitlistEntry.findMany({
      where: {
        organizationId,
      },
      include: {
        customer: true,
        resource: true,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  async create(params: {
    organizationId: string;
    resourceId: string;
    customerId: string;
    createdByMembershipId: string | null;
    desiredDate: string;
    desiredStartTimeLocal: string;
    desiredEndTimeLocal: string;
    timezone: string;
    durationMinutes: number;
    notes?: string;
  }) {
    return this.db.waitlistEntry.create({
      data: {
        ...params,
        status: "ACTIVE",
      },
      include: {
        customer: true,
        resource: true,
      },
    });
  }

  async findActiveEntriesForResource(organizationId: string, resourceId: string) {
    return this.db.waitlistEntry.findMany({
      where: {
        // ⚠️ SENIOR NOTE: promotion reads must stay tenant-scoped or a cancellation in one org could promote another org's waitlist entry.
        organizationId,
        resourceId,
        status: "ACTIVE",
      },
      include: {
        customer: true,
      },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
  }

  async promote(organizationId: string, entryId: string, promotedBookingId: string) {
    const result = await this.db.waitlistEntry.updateMany({
      where: { id: entryId, organizationId, status: "ACTIVE" },
      data: { status: "PROMOTED", promotedBookingId, promotedAt: new Date() },
    });
    if (result.count !== 1) throw new AppError(409, "WAITLIST_CHANGED", "The waitlist entry was already changed.");
  }
}
