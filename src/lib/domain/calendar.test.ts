import { describe, expect, it } from "vitest";
import { CalendarUrlError, maskIcsUrl, normalizeIcsUrl, parseIcsEvents } from "./calendar";

const ICS = [
  "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Test//FR",
  "BEGIN:VTIMEZONE", "TZID:Africa/Djibouti", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0300", "TZOFFSETTO:+0300", "TZNAME:EAT", "END:STANDARD", "END:VTIMEZONE",
  // Réunion simple à 9 h heure de Djibouti = 06:00 UTC
  "BEGIN:VEVENT", "UID:a1", "DTSTART;TZID=Africa/Djibouti:20261207T090000", "DTEND;TZID=Africa/Djibouti:20261207T100000", "SUMMARY:COPIL NOVAIR", "LOCATION:Visio", "END:VEVENT",
  // Hebdomadaire le lundi, une occurrence déplacée, une annulée
  "BEGIN:VEVENT", "UID:w1", "DTSTART:20261130T080000Z", "DTEND:20261130T083000Z", "RRULE:FREQ=WEEKLY;COUNT=4", "EXDATE:20261214T080000Z", "SUMMARY:Point hebdo", "END:VEVENT",
  "BEGIN:VEVENT", "UID:w1", "RECURRENCE-ID:20261207T080000Z", "DTSTART:20261207T120000Z", "DTEND:20261207T123000Z", "SUMMARY:Point hebdo (déplacé)", "END:VEVENT",
  // Journée entière
  "BEGIN:VEVENT", "UID:d1", "DTSTART;VALUE=DATE:20261208", "DTEND;VALUE=DATE:20261209", "SUMMARY:Mission Mogadiscio", "END:VEVENT",
  // Annulé
  "BEGIN:VEVENT", "UID:c1", "DTSTART:20261207T150000Z", "DTEND:20261207T160000Z", "STATUS:CANCELLED", "SUMMARY:Annulé", "END:VEVENT",
  // Hors fenêtre
  "BEGIN:VEVENT", "UID:o1", "DTSTART:20270101T080000Z", "DTEND:20270101T090000Z", "SUMMARY:Plus tard", "END:VEVENT",
  "END:VCALENDAR",
].join("\r\n");

describe("agenda iCal", () => {
  const from = new Date("2026-12-06T00:00:00Z"), to = new Date("2026-12-20T00:00:00Z");
  const ev = parseIcsEvents(ICS, from, to);

  it("fuseau horaire, récurrence, exception déplacée, date exclue, annulé et hors fenêtre", () => {
    expect(ev.map((e) => e.title)).toEqual(["COPIL NOVAIR", "Point hebdo (déplacé)", "Mission Mogadiscio"]);
    expect(ev[0]).toMatchObject({ start: "2026-12-07T06:00:00.000Z", location: "Visio", allDay: false });
    expect(ev[1]!.start).toBe("2026-12-07T12:00:00.000Z");
    expect(ev[2]).toMatchObject({ allDay: true, start: "2026-12-08" });
  });

  it("n'accepte que les adresses https des services d'agenda officiels", () => {
    expect(normalizeIcsUrl("webcal://calendar.google.com/calendar/ical/x%40group/private-abc/basic.ics"))
      .toBe("https://calendar.google.com/calendar/ical/x%40group/private-abc/basic.ics");
    expect(() => normalizeIcsUrl("http://calendar.google.com/x.ics")).toThrow(CalendarUrlError);
    expect(() => normalizeIcsUrl("https://evil.example.com/x.ics")).toThrow(CalendarUrlError);
    expect(() => normalizeIcsUrl("https://169.254.169.254/latest")).toThrow(CalendarUrlError);
    expect(() => normalizeIcsUrl("pas une adresse")).toThrow(CalendarUrlError);
  });

  it("masque l'adresse privée", () => {
    expect(maskIcsUrl("https://calendar.google.com/calendar/ical/abc/private-123456789/basic.ics")).toBe("calendar.google.com/…/basic.ics");
  });
});
