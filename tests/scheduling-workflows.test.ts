import { beforeEach, expect, it, vi } from "vitest";
import { BookingService } from "@/services/bookingService";
import { WaitlistService } from "@/services/waitlistService";
import { AppError } from "@/lib/errors/app-error";
import type { SchedulingRepositories, SchedulingTransaction } from "@/lib/db/scheduling-transaction";
import type { RequestSession } from "@/types/auth";
const session:RequestSession={userId:"scheduler",email:"s@test.com",fullName:"Scheduler",platformRole:"MEMBER",organizationId:"org",organizationSlug:"org",organizationName:"Org",organizationTimezone:"UTC",membershipId:"member",membershipRole:"SCHEDULER"};
const resource={id:"resource",timezone:"UTC",bookingLeadMinutes:0,availabilityRules:Array.from({length:7},(_,index)=>({dayOfWeek:index+1,startTimeLocal:"09:00",endTimeLocal:"17:00"})),availabilityExceptions:[]};
const original={id:"old",organizationId:"org",resourceId:"resource",customerId:"customer",createdByMembershipId:"member",status:"CONFIRMED",version:1,rescheduleCount:0,startsAtUtc:new Date("2040-09-17T10:00Z"),endsAtUtc:new Date("2040-09-17T11:00Z"),timezone:"UTC",localStart:"2040-09-17T10:00:00",localEnd:"2040-09-17T11:00:00Z",notes:"",resource};
const waiting={id:"wait",organizationId:"org",resourceId:"resource",customerId:"next",createdByMembershipId:"next-member",desiredDate:"2040-09-17",desiredStartTimeLocal:"06:00",desiredEndTimeLocal:"07:00",timezone:"America/New_York",durationMinutes:30,status:"ACTIVE",promotedBookingId:null as string|null,createdAt:new Date("2040-01-01")};
type Booking=typeof original;
type Wait=typeof waiting;
function fixture() {
 let state={bookings:[structuredClone(original)],waitlist:[structuredClone(waiting)],audits:[] as {action:string}[]};
 let queue:Promise<unknown>=Promise.resolve();let failAudit="";let stale=false;let txCount=0;
 const transaction:SchedulingTransaction = work=>{
  const execute=async()=>{
   txCount++;const draft=structuredClone(state);let nextId=draft.bookings.length;
   const requireBooking=(org:string,id:string,version:number)=>{const booking=draft.bookings.find(item=>item.id===id && item.organizationId===org);if(!booking || booking.version!==version || booking.status!=="CONFIRMED" || stale)throw new AppError(409,"BOOKING_CHANGED","Changed");return booking;};
   const repos={resource:{findById:async(org:string,id:string)=>org==="org"&&id==="resource"?resource:null,findByIdWithSchedulingData:async({organizationId,resourceId}:{organizationId:string;resourceId:string})=>organizationId==="org"&&resourceId==="resource"?resource:null},
    customer:{findById:async(org:string,id:string)=>org==="org"&&["customer","next"].includes(id)?{id}:null},
    booking:{findById:async(org:string,id:string)=>draft.bookings.find(item=>item.organizationId===org&&item.id===id)??null,
     findConflicts:async({organizationId,resourceId,windowStartUtc,windowEndUtc,excludeBookingId}:{organizationId:string;resourceId:string;windowStartUtc:Date;windowEndUtc:Date;excludeBookingId?:string})=>draft.bookings.filter(item=>item.organizationId===organizationId&&item.resourceId===resourceId&&item.id!==excludeBookingId&&item.status==="CONFIRMED"&&item.startsAtUtc<windowEndUtc&&item.endsAtUtc>windowStartUtc),
     create:async(input:Partial<Booking>)=>{const booking={...structuredClone(original),...input,id:`new-${++nextId}`,version:1,rescheduleCount:0};draft.bookings.push(booking);return booking;},
     updateSchedule:async(input:Partial<Booking>&{bookingId:string;expectedVersion:number;organizationId:string})=>{const booking=requireBooking(input.organizationId,input.bookingId,input.expectedVersion);Object.assign(booking,input,{version:booking.version+1,rescheduleCount:booking.rescheduleCount+1});return booking;},
     cancel:async(org:string,id:string,version:number,reason:string)=>{const booking=requireBooking(org,id,version);Object.assign(booking,{status:"CANCELED",version:version+1,cancellationReason:reason});return booking;}},
    waitlist:{findActiveEntriesForResource:async(org:string,id:string)=>draft.waitlist.filter(item=>item.organizationId===org&&item.resourceId===id&&item.status==="ACTIVE").sort((a,b)=>a.createdAt.getTime()-b.createdAt.getTime()||a.id.localeCompare(b.id)),
     promote:async(org:string,id:string,bookingId:string)=>{const row=draft.waitlist.find(item=>item.organizationId===org&&item.id===id&&item.status==="ACTIVE");if(!row)throw new AppError(409,"WAITLIST_CHANGED","Changed");row.status="PROMOTED";row.promotedBookingId=bookingId;},
     create:async(input:Partial<Wait>)=>{const row={...waiting,...input,id:"added",status:"ACTIVE"};draft.waitlist.push(row);return row;}},
    audit:{create:async(input:{action:string})=>{if(input.action===failAudit)throw new Error("audit unavailable");draft.audits.push(input);return input;}}} as unknown as SchedulingRepositories;
   const result=await work(repos);state=draft;return structuredClone(result);
  };
  // This fixture serializes in-memory work; it is not evidence of live PostgreSQL isolation.
  const result=queue.then(execute);queue=result.catch(()=>undefined);return result;
 };
 const outer=new Proxy({}, {get:()=>()=>{throw new Error("outer repository used during mutation");}}) as never;
 return {service:new BookingService(outer,outer,outer,outer,outer,transaction),waitlistService:new WaitlistService(outer,outer,outer,outer,transaction),
  read:()=>structuredClone(state),edit:(fn:(value:typeof state)=>void)=>fn(state),failAudit:(action:string)=>{failAudit=action;},stale:()=>{stale=true;},count:()=>txCount};
}
beforeEach(()=>{vi.useRealTimers();});
it("cancellation promotes the oldest compatible request using its own timezone and duration",async()=>{
 const f=fixture();const result=await f.service.cancelBooking(session,"old","No longer needed");expect(result.canceledBooking.status).toBe("CANCELED");
 expect(result.promotedBooking?.startsAtUtc).toEqual(new Date("2040-09-17T10:00Z"));expect(result.promotedBooking?.endsAtUtc).toEqual(new Date("2040-09-17T10:30Z"));expect(result.promotedBooking?.timezone).toBe("America/New_York");
 expect(f.read().waitlist[0].promotedBookingId).toBe(result.promotedBooking?.id);expect(f.read().audits.map(item=>item.action)).toEqual(["booking.canceled","waitlist.promoted"]);expect(f.count()).toBe(1);
});
it("ineligible FIFO entries are skipped and ties use ID ordering",async()=>{
 const f=fixture();f.edit(state=>{state.waitlist=[{...waiting,id:"a-too-short",durationMinutes:90},{...waiting,id:"b-first"},{...waiting,id:"c-second"}];});
 const result=await f.service.cancelBooking(session,"old","Cancel appointment");const rows=f.read().waitlist;
 expect(rows.find(item=>item.id==="b-first")?.promotedBookingId).toBe(result.promotedBooking?.id);expect(rows.find(item=>item.id==="a-too-short")?.status).toBe("ACTIVE");expect(rows.find(item=>item.id==="c-second")?.status).toBe("ACTIVE");
});
it("cancellation succeeds without promotion when every request is ineligible",async()=>{
 const f=fixture();f.edit(state=>{state.waitlist[0].desiredStartTimeLocal="08:00";state.waitlist[0].desiredEndTimeLocal="09:00";});
 expect((await f.service.cancelBooking(session,"old","Cancel appointment")).promotedBooking).toBeNull();expect(f.read().bookings).toHaveLength(1);
});
it("late promotion audit failure rolls back cancellation, new booking, entry and earlier audit",async()=>{
 const f=fixture();const before=f.read();f.failAudit("waitlist.promoted");await expect(f.service.cancelBooking(session,"old","Cancel appointment")).rejects.toThrow("audit unavailable");expect(f.read()).toEqual(before);
});
it("duplicate concurrent cancellation promotes only once in the transaction-aware fixture",async()=>{
 const f=fixture();const results=await Promise.allSettled([f.service.cancelBooking(session,"old","Cancel appointment"),f.service.cancelBooking(session,"old","Duplicate request")]);
 expect(results.filter(item=>item.status==="fulfilled")).toHaveLength(1);expect(f.read().bookings).toHaveLength(2);expect(f.read().audits).toHaveLength(2);
});
it("create uses scoped repositories, respects adjacent half-open slots and rolls back failed audit",async()=>{
 const f=fixture();const input={resourceId:"resource",customerId:"customer",startsAtLocal:"2040-09-17T11:00:00",timezone:"UTC",durationMinutes:30};
 const created=await f.service.createBooking(session,input);expect(created.startsAtUtc).toEqual(original.endsAtUtc);
 const before=f.read();f.failAudit("booking.created");await expect(f.service.createBooking(session,{...input,startsAtLocal:"2040-09-17T12:00:00"})).rejects.toThrow("audit unavailable");expect(f.read()).toEqual(before);
 await expect(f.service.createBooking(session,{...input,startsAtLocal:"2040-09-17T10:15:00"})).rejects.toMatchObject({code:"BOOKING_CONFLICT"});
});
it("reschedule uses expected version and failed stale write cannot append audit",async()=>{
 const f=fixture();const input={startsAtLocal:"2040-09-17T12:00:00",timezone:"UTC",durationMinutes:30};
 const result=await f.service.rescheduleBooking(session,"old",input);expect(result.version).toBe(2);expect(result.rescheduleCount).toBe(1);
 const before=f.read();f.stale();await expect(f.service.rescheduleBooking(session,"old",{...input,startsAtLocal:"2040-09-17T13:00:00"})).rejects.toMatchObject({code:"BOOKING_CHANGED"});expect(f.read()).toEqual(before);
});
it("wrong tenant and direct malformed command cannot write",async()=>{
 const f=fixture();const before=f.read();await expect(f.service.cancelBooking({...session,organizationId:"foreign"},"old","Cancel appointment")).rejects.toMatchObject({statusCode:404});expect(f.read()).toEqual(before);
 const count=f.count();await expect(f.service.createBooking(session,{resourceId:"resource",customerId:"customer",startsAtLocal:"2040-09-17T12:00:00",timezone:"UTC",durationMinutes:-1})).rejects.toThrow();expect(f.count()).toBe(count);
 await expect(f.service.cancelBooking(session,"old","   ")).rejects.toThrow();expect(f.read()).toEqual(before);
});
it("waitlist create validates window before transaction and saves its audit atomically",async()=>{
 const f=fixture();const input={...waiting};const before=f.read();
 await expect(f.waitlistService.createEntry(session,{...input,desiredEndTimeLocal:"06:15"})).rejects.toMatchObject({statusCode:400});expect(f.count()).toBe(0);
 f.failAudit("waitlist.created");await expect(f.waitlistService.createEntry(session,input)).rejects.toThrow("audit unavailable");expect(f.read()).toEqual(before);
 f.failAudit("");expect((await f.waitlistService.createEntry(session,input)).status).toBe("ACTIVE");expect(f.read().audits[0].action).toBe("waitlist.created");
});
it("lead time is rechecked before promotion and no eligible entry still commits cancellation",async()=>{
 const f=fixture();vi.useFakeTimers();vi.setSystemTime(new Date("2040-09-17T10:15Z"));try{expect((await f.service.cancelBooking(session,"old","Cancel appointment")).promotedBooking).toBeNull();}finally{vi.useRealTimers();}
});
