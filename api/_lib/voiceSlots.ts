// Slot-Logik für den Voice Agent (Demo-Werkstatt).
// Reine Funktionen ohne I/O, damit alles per Unit-Test prüfbar ist.
// Die Regeln hier sind die Wahrheit: Was das LLM sagt, wird gegen diese Regeln geprüft, nicht umgekehrt.

export const TIME_ZONE = "Europe/Berlin";
export const OPEN_HOUR = 9; // erster möglicher Start
export const CLOSE_HOUR = 17; // Termin muss bis hier beendet sein
export const MAX_DAYS_AHEAD = 14;
export const MIN_LEAD_MINUTES = 120; // kein Termin in den nächsten 2 Stunden
export const SLOT_GRID_MINUTES = 60; // Starts nur zur vollen Stunde

export const SERVICES = {
  inspektion: { label: "Inspektion", minutes: 120 },
  oelwechsel: { label: "Ölwechsel", minutes: 60 },
  reifenwechsel: { label: "Reifenwechsel", minutes: 60 },
  diagnose: { label: "Diagnose", minutes: 60 },
  bremsen: { label: "Bremsen prüfen", minutes: 60 },
} as const;

export type ServiceKey = keyof typeof SERVICES;

export interface Interval {
  start: Date;
  end: Date;
}

export interface Slot {
  start: string; // ISO UTC
  end: string; // ISO UTC
  label: string; // z. B. "Dienstag, 01.12., 10:00 Uhr"
}

export type BookingCheck =
  | { ok: true; start: Date; end: Date; label: string }
  | { ok: false; reason: BookingRejectReason; message: string };

export type BookingRejectReason =
  | "invalid_service"
  | "invalid_time"
  | "weekend"
  | "outside_hours"
  | "not_on_grid"
  | "too_soon"
  | "too_far"
  | "conflict";

const WEEKDAYS_DE = ["Sonntag", "Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag"];

// ── Leistung aus freiem Text ermitteln ─────────────────────────────────────────

const SERVICE_SYNONYMS: Array<[ServiceKey, RegExp]> = [
  ["inspektion", /inspektion|wartung|service/],
  ["oelwechsel", /öl|oel/],
  ["reifenwechsel", /reifen|räder|raeder|rad/],
  ["bremsen", /brems/],
  ["diagnose", /diagnose|warnleuchte|geräusch|geraeusch|fehler|leuchte|klappert|quietscht/],
];

export function normalizeService(input: unknown): ServiceKey | null {
  if (typeof input !== "string") return null;
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (s in SERVICES) return s as ServiceKey;
  for (const [key, re] of SERVICE_SYNONYMS) if (re.test(s)) return key;
  return null;
}

// ── Zeitzonen-Helfer (Europe/Berlin, inkl. Sommerzeit) ──────────────────────────

interface BerlinParts {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
  weekday: number; // 0 = Sonntag
}

export function berlinParts(date: Date): BerlinParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    weekday: "short",
  });
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(date)) p[part.type] = part.value;
  const weekdayIdx = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    weekday: weekdayIdx,
  };
}

/** Offset Berlin gegenüber UTC in Minuten zum Zeitpunkt `date` (+60 Winter, +120 Sommer). */
function berlinOffsetMinutes(date: Date): number {
  const p = berlinParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  return Math.round((asUtc - date.getTime()) / 60000);
}

/** Berliner Ortszeit → echter Zeitpunkt (UTC). */
export function berlinLocalToDate(year: number, month: number, day: number, hour: number, minute = 0): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  let result = guess - berlinOffsetMinutes(new Date(guess)) * 60000;
  // zweiter Durchlauf korrigiert den Tag der Zeitumstellung
  result = guess - berlinOffsetMinutes(new Date(result)) * 60000;
  return new Date(result);
}

export function formatBerlinLabel(date: Date): string {
  const p = berlinParts(date);
  const dd = String(p.day).padStart(2, "0");
  const mm = String(p.month).padStart(2, "0");
  const hh = String(p.hour).padStart(2, "0");
  const mi = String(p.minute).padStart(2, "0");
  return `${WEEKDAYS_DE[p.weekday]}, ${dd}.${mm}., ${hh}:${mi} Uhr`;
}

export function formatBerlinDay(date: Date): string {
  const p = berlinParts(date);
  return `${WEEKDAYS_DE[p.weekday]}, ${String(p.day).padStart(2, "0")}.${String(p.month).padStart(2, "0")}.${p.year}`;
}

/** "YYYY-MM-DD" → {year, month, day} oder null bei ungültigem Datum. */
export function parseIsoDay(s: unknown): { year: number; month: number; day: number } | null {
  if (typeof s !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  return { year, month, day };
}

/** Kalendertag in Berlin, `offset` Tage nach dem Tag von `date`. */
function berlinDayPlus(date: Date, offset: number): { year: number; month: number; day: number } {
  const p = berlinParts(date);
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + offset));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

export function dayIndexFromToday(now: Date, day: { year: number; month: number; day: number }): number {
  const p = berlinParts(now);
  const today = Date.UTC(p.year, p.month - 1, p.day);
  const target = Date.UTC(day.year, day.month - 1, day.day);
  return Math.round((target - today) / 86400000);
}

function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

// ── Freie Zeiten berechnen ─────────────────────────────────────────────────────

export interface FreeSlotQuery {
  service: ServiceKey;
  now: Date;
  busy: Interval[];
  fromDay?: { year: number; month: number; day: number }; // Wunschtag; sonst ab heute
  daysToScan?: number; // wie viele Kalendertage ab fromDay
  limit?: number;
}

export function computeFreeSlots(q: FreeSlotQuery): Slot[] {
  const minutes = SERVICES[q.service].minutes;
  const limit = q.limit ?? 3;
  const startOffset = q.fromDay ? Math.max(0, dayIndexFromToday(q.now, q.fromDay)) : 0;
  const daysToScan = q.daysToScan ?? (q.fromDay ? 1 : MAX_DAYS_AHEAD + 1);
  const earliest = new Date(q.now.getTime() + MIN_LEAD_MINUTES * 60000);
  const slots: Slot[] = [];

  for (let i = startOffset; i < startOffset + daysToScan && i <= MAX_DAYS_AHEAD; i++) {
    const day = berlinDayPlus(q.now, i);
    const weekday = new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;

    for (let h = OPEN_HOUR; h * 60 + minutes <= CLOSE_HOUR * 60; h += SLOT_GRID_MINUTES / 60) {
      const start = berlinLocalToDate(day.year, day.month, day.day, h);
      const end = new Date(start.getTime() + minutes * 60000);
      if (start < earliest) continue;
      if (q.busy.some((b) => overlaps({ start, end }, b))) continue;
      slots.push({ start: start.toISOString(), end: end.toISOString(), label: formatBerlinLabel(start) });
      if (slots.length >= limit) return slots;
    }
  }
  return slots;
}

// ── Buchung prüfen ─────────────────────────────────────────────────────────────

export function validateBooking(input: { service: unknown; start: unknown; now: Date; busy: Interval[] }): BookingCheck {
  const service = normalizeService(input.service);
  if (!service) {
    return { ok: false, reason: "invalid_service", message: "Unbekannte Leistung. Erlaubt: Inspektion, Ölwechsel, Reifenwechsel, Diagnose, Bremsen prüfen." };
  }
  if (typeof input.start !== "string" || Number.isNaN(Date.parse(input.start))) {
    return { ok: false, reason: "invalid_time", message: "Ungültige Startzeit. Bitte einen Slot aus check_availability verwenden." };
  }
  const start = new Date(input.start);
  const end = new Date(start.getTime() + SERVICES[service].minutes * 60000);
  const p = berlinParts(start);
  const endP = berlinParts(end);

  if (p.weekday === 0 || p.weekday === 6) {
    return { ok: false, reason: "weekend", message: "Am Wochenende hat die Werkstatt geschlossen." };
  }
  if (p.minute !== 0 || (p.hour * 60) % SLOT_GRID_MINUTES !== 0) {
    return { ok: false, reason: "not_on_grid", message: "Termine beginnen nur zur vollen Stunde." };
  }
  const endMinutes = endP.hour * 60 + endP.minute;
  if (p.hour < OPEN_HOUR || endMinutes > CLOSE_HOUR * 60 || endP.day !== p.day) {
    return { ok: false, reason: "outside_hours", message: "Außerhalb der Öffnungszeiten (Mo–Fr 9–17 Uhr)." };
  }
  if (start.getTime() < input.now.getTime() + MIN_LEAD_MINUTES * 60000) {
    return { ok: false, reason: "too_soon", message: "So kurzfristig ist kein Termin möglich." };
  }
  if (dayIndexFromToday(input.now, { year: p.year, month: p.month, day: p.day }) > MAX_DAYS_AHEAD) {
    return { ok: false, reason: "too_far", message: `Termine nur in den nächsten ${MAX_DAYS_AHEAD} Tagen.` };
  }
  if (input.busy.some((b) => overlaps({ start, end }, b))) {
    return { ok: false, reason: "conflict", message: "Dieser Termin ist inzwischen belegt. Bitte neu prüfen." };
  }
  return { ok: true, start, end, label: formatBerlinLabel(start) };
}

/**
 * Werktage ab heute (max. 14 Tage) als Spickzettel fürs LLM, damit "kommenden Dienstag"
 * sicher in ein Datum übersetzt wird: [{ date: "2026-12-01", label: "Dienstag, 01.12." }, ...]
 */
export function upcomingWorkdays(now: Date): Array<{ date: string; label: string }> {
  const out: Array<{ date: string; label: string }> = [];
  for (let i = 0; i <= MAX_DAYS_AHEAD; i++) {
    const d = berlinDayPlus(now, i);
    const weekday = new Date(Date.UTC(d.year, d.month - 1, d.day)).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    const mm = String(d.month).padStart(2, "0");
    const dd = String(d.day).padStart(2, "0");
    out.push({ date: `${d.year}-${mm}-${dd}`, label: `${WEEKDAYS_DE[weekday]}, ${dd}.${mm}.` });
  }
  return out;
}

const WEEKDAY_INPUT: Record<string, number> = {
  sonntag: 0, montag: 1, dienstag: 2, mittwoch: 3, donnerstag: 4, freitag: 5, samstag: 6, sonnabend: 6,
};

/**
 * Wochentag ("freitag", "Freitag", "kommenden Freitag") → nächster solcher Tag ab heute (heute zählt mit).
 * Das Backend rechnet, nicht das LLM: Datumsrechnung war die Fehlerquelle im ersten Sprachtest.
 */
export function resolveWeekday(
  now: Date,
  input: unknown,
): { year: number; month: number; day: number; weekday: number } | null {
  if (typeof input !== "string") return null;
  const key = Object.keys(WEEKDAY_INPUT).find((k) => input.toLowerCase().includes(k));
  if (key === undefined) return null;
  const target = WEEKDAY_INPUT[key];
  const todayWeekday = berlinParts(now).weekday;
  const d = berlinDayPlus(now, (target - todayWeekday + 7) % 7);
  return { ...d, weekday: target };
}

/** Telefonnummer grob prüfen: 6–15 Ziffern, optional führendes +. */
export function normalizePhone(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const cleaned = input.replace(/[\s\-/().]/g, "");
  return /^\+?\d{6,15}$/.test(cleaned) ? cleaned : null;
}
