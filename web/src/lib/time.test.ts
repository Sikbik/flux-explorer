import { describe, expect, it } from "vitest";
import { dayToUnix, describeTime, formatDate, formatDay, localDay, timesIn, unixToDay } from "./time";

const at = (iso: string) => Date.parse(iso) / 1000;

describe("a moment", () => {
  const winter = at("2026-01-04T05:06:07Z");
  const summer = at("2026-07-04T05:06:07Z");
  const full = (timeZone: string, unix: number) => timesIn(timeZone).formatDateTime(unix);

  it("is written in the time of a place, with its distance from UTC", () => {
    expect(full("America/New_York", winter)).toBe("4 Jan 2026, 00:06:07 UTC−5");
    expect(full("America/New_York", summer)).toBe("4 Jul 2026, 01:06:07 UTC−4");
    expect(full("America/Los_Angeles", winter)).toBe("3 Jan 2026, 21:06:07 UTC−8");
    expect(full("Asia/Kolkata", winter)).toBe("4 Jan 2026, 10:36:07 UTC+5:30");
    expect(full("Europe/London", winter)).toBe("4 Jan 2026, 05:06:07 UTC");
    expect(full("Europe/London", summer)).toBe("4 Jul 2026, 06:06:07 UTC+1");
    expect(full("UTC", summer)).toBe("4 Jul 2026, 05:06:07 UTC");
  });

  it("is the visitor's own by default, and gives UTC as well when described", () => {
    expect(formatDate(at("2026-01-04T03:00:00Z"))).toBe("3 Jan 2026");
    expect(describeTime(winter)).toBe("4 Jan 2026, 00:06:07 UTC−5\n4 Jan 2026, 05:06:07 UTC");
  });
});

describe("a day", () => {
  it("of the statistics is the same for everybody", () => {
    expect(formatDay(dayToUnix("2026-03-01"))).toBe("1 Mar 2026");
    expect(unixToDay(at("2026-03-01T03:00:00Z"))).toBe("2026-03-01");
  });

  it("of the visitor is not", () => {
    expect(localDay(at("2026-03-01T03:00:00Z"))).toBe("2026-02-28");
  });
});
