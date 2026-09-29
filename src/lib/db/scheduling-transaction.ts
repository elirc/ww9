import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db/prisma";
import { AppError } from "@/lib/errors/app-error";
import { ResourceRepository } from "@/repositories/resourceRepository";
import { CustomerRepository } from "@/repositories/customerRepository";
import { BookingRepository } from "@/repositories/bookingRepository";
import { WaitlistRepository } from "@/repositories/waitlistRepository";
import { AuditLogRepository } from "@/repositories/auditLogRepository";

export interface SchedulingRepositories {
  resource: ResourceRepository; customer: CustomerRepository; booking: BookingRepository;
  waitlist: WaitlistRepository; audit: AuditLogRepository;
}
export type SchedulingTransaction = <T>(work: (repositories: SchedulingRepositories) => Promise<T>) => Promise<T>;

// Only local database work belongs here: retrying external effects would need idempotency.
export const runSchedulingTransaction: SchedulingTransaction = async work => {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await prisma.$transaction(tx => work({ resource: new ResourceRepository(tx),
        customer: new CustomerRepository(tx), booking: new BookingRepository(tx),
        waitlist: new WaitlistRepository(tx), audit: new AuditLogRepository(tx) }),
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable, timeout: 15_000 });
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== "P2034") throw error;
      if (attempt === 2) throw new AppError(409, "SCHEDULING_RETRY_EXHAUSTED", "The calendar changed concurrently. Retry the request.");
    }
  }
  throw new Error("Unreachable scheduling retry state.");
};
