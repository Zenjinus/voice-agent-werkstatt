// Unit-Tests Slot-Logik. Ausführen: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  berlinLocalToDate,
  berlinParts,
  computeFreeSlots,
  formatBerlinLabel,
  normalizePhone,
  normalizeService,
  parseIsoDay,
  resolveWeekday,
  upcomingWorkdays,
  validateBooking,
} from "./voiceSlots";

// Fester "Jetzt"-Zeitpunkt: Montag, 30.11.2026, 08:00 Berlin (Winterzeit, UTC+1)
const NOW = new Date("2026-11-30T07:00:00Z");
const at = (y: number, m: number, d: number, h: number) => berlinLocalToDate(y, m, d, h);

test("Zeitzone: Winter- und Sommerzeit korrekt", () => {
  assert.equal(berlinLocalToDate(2026, 12, 1, 10).toISOString(), "2026-12-01T09:00:00.000Z");
  assert.equal(berlinLocalToDate(2026, 7, 1, 10).toISOString(), "2026-07-01T08:00:00.000Z");
  // Tag der Zeitumstellung (29.03.2026, 2 Uhr → 3 Uhr): 10 Uhr ist schon Sommerzeit
  assert.equal(berlinLocalToDate(2026, 3, 29, 10).toISOString(), "2026-03-29T08:00:00.000Z");
  assert.equal(berlinParts(new Date("2026-12-01T09:00:00Z")).hour, 10);
});

test("Label auf Deutsch mit Wochentag", () => {
  assert.equal(formatBerlinLabel(at(2026, 12, 1, 10)), "Dienstag, 01.12., 10:00 Uhr");
});

test("Leistung aus freiem Text", () => {
  assert.equal(normalizeService("Inspektion"), "inspektion");
  assert.equal(normalizeService("Ölwechsel bitte"), "oelwechsel");
  assert.equal(normalizeService("Winterreifen drauf"), "reifenwechsel");
  assert.equal(normalizeService("Motorkontrollleuchte an"), "diagnose");
  assert.equal(normalizeService("Bremsen quietschen"), "bremsen");
  assert.equal(normalizeService("Lackierung"), null);
  assert.equal(normalizeService(42), null);
});

test("Datum YYYY-MM-DD, ungültige Tage abgelehnt", () => {
  assert.deepEqual(parseIsoDay("2026-12-01"), { year: 2026, month: 12, day: 1 });
  assert.equal(parseIsoDay("2026-02-30"), null);
  assert.equal(parseIsoDay("01.12.2026"), null);
});

test("Telefonnummer normalisieren", () => {
  assert.equal(normalizePhone("0151 2345 6789"), "015123456789");
  assert.equal(normalizePhone("+49 (151) 234-56789"), "+4915123456789");
  assert.equal(normalizePhone("12"), null);
  assert.equal(normalizePhone("abc"), null);
});

test("Freie Slots: Vorlaufzeit 2 h, volle Stunden, Ende bis 17 Uhr", () => {
  const slots = computeFreeSlots({ service: "oelwechsel", now: NOW, busy: [], limit: 20 });
  // Montag 08:00 + 2 h Vorlauf → erster Slot 10:00
  assert.equal(slots[0].label, "Montag, 30.11., 10:00 Uhr");
  // 60-Min-Leistung: letzter Start 16:00
  const monday = slots.filter((s) => s.label.startsWith("Montag, 30.11."));
  assert.equal(monday.at(-1)?.label, "Montag, 30.11., 16:00 Uhr");
});

test("Freie Slots: Inspektion (2 h) endet spätestens 17 Uhr", () => {
  const slots = computeFreeSlots({ service: "inspektion", now: NOW, busy: [], fromDay: { year: 2026, month: 12, day: 1 }, limit: 20 });
  assert.equal(slots.at(-1)?.label, "Dienstag, 01.12., 15:00 Uhr");
  assert.equal(slots.length, 7); // 9,10,11,12,13,14,15
});

test("Freie Slots: Wochenende wird übersprungen", () => {
  const slots = computeFreeSlots({ service: "diagnose", now: NOW, busy: [], fromDay: { year: 2026, month: 12, day: 5 }, limit: 5 });
  assert.equal(slots.length, 0); // Samstag, nur ein Tag gescannt
});

test("Freie Slots: belegte Zeiten werden ausgelassen", () => {
  const busy = [{ start: at(2026, 12, 1, 9), end: at(2026, 12, 1, 11) }];
  const slots = computeFreeSlots({ service: "diagnose", now: NOW, busy, fromDay: { year: 2026, month: 12, day: 1 }, limit: 2 });
  assert.deepEqual(slots.map((s) => s.label), ["Dienstag, 01.12., 11:00 Uhr", "Dienstag, 01.12., 12:00 Uhr"]);
});

test("Freie Slots: nie weiter als 14 Tage", () => {
  const slots = computeFreeSlots({ service: "diagnose", now: NOW, busy: [], limit: 1000 });
  const last = new Date(slots.at(-1)!.start).getTime();
  assert.ok(last - NOW.getTime() <= 15 * 86400000);
});

test("Werktage-Spickzettel: ohne Wochenende, max. 14 Tage", () => {
  const days = upcomingWorkdays(NOW); // Mo 30.11. bis Mo 14.12.
  assert.deepEqual(days[0], { date: "2026-11-30", label: "Montag, 30.11." });
  assert.deepEqual(days[1], { date: "2026-12-01", label: "Dienstag, 01.12." });
  assert.ok(!days.some((d) => d.label.startsWith("Samstag") || d.label.startsWith("Sonntag")));
  assert.equal(days.at(-1)?.date, "2026-12-14");
  assert.equal(days.length, 11);
});

test("Wochentag → nächster solcher Tag (Backend rechnet, nicht das LLM)", () => {
  // NOW = Montag 30.11.2026
  assert.deepEqual(resolveWeekday(NOW, "freitag"), { year: 2026, month: 12, day: 4, weekday: 5 });
  assert.deepEqual(resolveWeekday(NOW, "kommenden Dienstag"), { year: 2026, month: 12, day: 1, weekday: 2 });
  assert.deepEqual(resolveWeekday(NOW, "Montag"), { year: 2026, month: 11, day: 30, weekday: 1 }); // heute zählt mit
  assert.equal(resolveWeekday(NOW, "Samstag")?.weekday, 6);
  assert.equal(resolveWeekday(NOW, "irgendwann"), null);
  assert.equal(resolveWeekday(NOW, undefined), null);
});

test("Buchung: gültiger Slot wird akzeptiert", () => {
  const r = validateBooking({ service: "Inspektion", start: at(2026, 12, 1, 10).toISOString(), now: NOW, busy: [] });
  assert.equal(r.ok, true);
  if (r.ok) assert.equal(r.end.toISOString(), at(2026, 12, 1, 12).toISOString());
});

test("Buchung: Ablehnungsgründe", () => {
  const v = (service: unknown, start: unknown, busy = [] as { start: Date; end: Date }[]) =>
    validateBooking({ service, start, now: NOW, busy });
  const reason = (r: ReturnType<typeof validateBooking>) => (r.ok ? "ok" : r.reason);

  assert.equal(reason(v("Lackierung", at(2026, 12, 1, 10).toISOString())), "invalid_service");
  assert.equal(reason(v("Inspektion", "morgen um zehn")), "invalid_time");
  assert.equal(reason(v("Inspektion", at(2026, 12, 5, 10).toISOString())), "weekend");
  assert.equal(reason(v("Inspektion", at(2026, 12, 1, 16).toISOString())), "outside_hours"); // Ende 18 Uhr
  assert.equal(reason(v("Diagnose", at(2026, 12, 1, 8).toISOString())), "outside_hours");
  assert.equal(reason(v("Diagnose", new Date(at(2026, 12, 1, 10).getTime() + 30 * 60000).toISOString())), "not_on_grid");
  assert.equal(reason(v("Diagnose", at(2026, 11, 30, 9).toISOString())), "too_soon"); // in 1 h
  assert.equal(reason(v("Diagnose", at(2026, 12, 16, 10).toISOString())), "too_far"); // 16 Tage
  const busy = [{ start: at(2026, 12, 1, 11), end: at(2026, 12, 1, 12) }];
  assert.equal(reason(v("Inspektion", at(2026, 12, 1, 10).toISOString(), busy)), "conflict"); // 10–12 überlappt 11–12
});
