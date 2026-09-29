import { expect, it } from "vitest";
import { DateTime } from "luxon";
import { toUtcInterval, waitlistUtcWindow } from "@/lib/time/timezone";
import { generateSlotsForDay } from "@/lib/time/availability";
it.each([0,-1,NaN,Infinity,0.5])("rejects unsafe interval duration %s",duration=>{expect(()=>toUtcInterval("2026-09-21T10:00",duration,"UTC")).toThrow();});
it("rejects DST gaps and resolves offset-free folds to the earlier instant",()=>{
 expect(()=>toUtcInterval("2026-03-08T02:30",30,"America/New_York")).toThrow();
 expect(toUtcInterval("2026-11-01T01:30",30,"America/New_York").startUtc.toISO()).toBe("2026-11-01T05:30:00.000Z");
 expect(toUtcInterval("2026-11-01T01:30-05:00",30,"America/New_York").startUtc.toISO()).toBe("2026-11-01T06:30:00.000Z");
 expect(()=>toUtcInterval("2026-09-21T10:00+02:00",30,"America/New_York")).toThrow();
 expect(()=>toUtcInterval("2026-02-30T10:00",30,"UTC")).toThrow();
});
it("waitlist windows compare UTC instants across local date boundaries",()=>{
 const result=waitlistUtcWindow({desiredDate:"2026-09-22",desiredStartTimeLocal:"00:00",desiredEndTimeLocal:"01:00",durationMinutes:30,timezone:"Asia/Tokyo"});expect(result.start.toISO()).toBe("2026-09-21T15:00:00.000Z");
 expect(()=>waitlistUtcWindow({desiredDate:"2026-09-22",desiredStartTimeLocal:"23:00",desiredEndTimeLocal:"01:00",durationMinutes:30,timezone:"UTC"})).toThrow();
});
it("slot generation rejects zero step and deduplicates overlapping windows",()=>{
 const params={date:DateTime.fromISO("2026-09-21",{zone:"UTC"}),timezone:"UTC",durationMinutes:30,slotIntervalMinutes:30,rules:[{dayOfWeek:1,startTimeLocal:"09:00",endTimeLocal:"10:00"}],busyWindows:[]};
 expect(()=>generateSlotsForDay({...params,slotIntervalMinutes:0})).toThrow();const slots=generateSlotsForDay({...params,rules:[...params.rules,...params.rules]});expect(slots).toHaveLength(2);
});
