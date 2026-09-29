import { beforeEach, expect, it, vi } from "vitest";
import { Prisma } from "@prisma/client";
const db=vi.hoisted(()=>({$transaction:vi.fn(),booking:{updateMany:vi.fn(),findFirst:vi.fn(),findMany:vi.fn()},waitlistEntry:{updateMany:vi.fn(),findMany:vi.fn()}}));
vi.mock("@/lib/db/prisma",()=>({prisma:db}));
import { BookingRepository } from "@/repositories/bookingRepository";
import { WaitlistRepository } from "@/repositories/waitlistRepository";
import { runSchedulingTransaction } from "@/lib/db/scheduling-transaction";
beforeEach(()=>{vi.resetAllMocks();db.booking.updateMany.mockResolvedValue({count:1});db.booking.findFirst.mockResolvedValue({id:"book"});db.waitlistEntry.updateMany.mockResolvedValue({count:1});});
it("cancellation requires organization, confirmed status and expected version in the actual write",async()=>{
 await new BookingRepository().cancel("org","book",7,"reason");expect(db.booking.updateMany.mock.calls[0][0].where).toEqual({id:"book",organizationId:"org",status:"CONFIRMED",version:7});expect(db.booking.findFirst.mock.calls[0][0].where).toEqual({id:"book",organizationId:"org"});
});
it("rescheduling and promotion reject a conditional loser without an unrestricted fallback",async()=>{
 db.booking.updateMany.mockResolvedValue({count:0});const input={organizationId:"org",bookingId:"book",expectedVersion:7,startsAtUtc:new Date(),endsAtUtc:new Date(),timezone:"UTC",localStart:"start",localEnd:"end"};
 await expect(new BookingRepository().updateSchedule(input)).rejects.toMatchObject({code:"BOOKING_CHANGED"});expect(db.booking.updateMany.mock.calls[0][0].where).toEqual({id:"book",organizationId:"org",status:"CONFIRMED",version:7});expect(db.booking.findFirst).not.toHaveBeenCalled();
 db.waitlistEntry.updateMany.mockResolvedValue({count:0});await expect(new WaitlistRepository().promote("org","entry","new")).rejects.toMatchObject({code:"WAITLIST_CHANGED"});expect(db.waitlistEntry.updateMany.mock.calls[0][0].where).toEqual({id:"entry",organizationId:"org",status:"ACTIVE"});
});
it("waitlist candidate query retains tenant, resource, active status and deterministic FIFO across dates",async()=>{
 await new WaitlistRepository().findActiveEntriesForResource("org","resource");expect(db.waitlistEntry.findMany).toHaveBeenCalledWith({where:{organizationId:"org",resourceId:"resource",status:"ACTIVE"},include:{customer:true},orderBy:[{createdAt:"asc"},{id:"asc"}]});
});
it("bounded serializable retry repeats only recognized serialization failures",async()=>{
 const collision=new Prisma.PrismaClientKnownRequestError("serialization",{code:"P2034",clientVersion:"6"});db.$transaction.mockRejectedValueOnce(collision).mockRejectedValueOnce(collision).mockImplementationOnce(async work=>work(db));
 expect(await runSchedulingTransaction(async repositories=>{await repositories.booking.cancel("org","book",1,"reason");return "saved";})).toBe("saved");expect(db.$transaction).toHaveBeenCalledTimes(3);expect(db.$transaction.mock.calls[0][1]).toEqual({isolationLevel:"Serializable",timeout:15000});
 vi.clearAllMocks();db.$transaction.mockRejectedValue(collision);await expect(runSchedulingTransaction(async()=>"unused")).rejects.toMatchObject({statusCode:409,code:"SCHEDULING_RETRY_EXHAUSTED"});expect(db.$transaction).toHaveBeenCalledTimes(3);
 vi.clearAllMocks();const unrelated=new Error("connection failed");db.$transaction.mockRejectedValue(unrelated);await expect(runSchedulingTransaction(async()=>"unused")).rejects.toBe(unrelated);expect(db.$transaction).toHaveBeenCalledTimes(1);
});
