// I/O für den Voice Agent: Google Calendar, Upstash-Ablage, Telegram-Info.
// Die Regeln (Slots, Öffnungszeiten) liegen in voiceSlots.ts, die Absicherung in voiceSecurity.ts.
import { Redis } from "@upstash/redis";
import { getAccessToken } from "./google-token";
import type { Interval } from "./voiceSlots";
import { TIME_ZONE } from "./voiceSlots";

export const CALLS_KEY = "aios:voice:calls";
export const BOOKINGS_KEY = "aios:voice:bookings";
const MAX_ENTRIES = 200;
export const RETENTION_DAYS = 30; // DSGVO: Transkripte/Buchungsdaten nur 30 Tage

const hasRedis = !!(process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN);
const redis = hasRedis
  ? new Redis({ url: process.env.KV_REST_API_URL!, token: process.env.KV_REST_API_TOKEN! })
  : null;

export function getCalendarId(): string | null {
  return process.env.VOICE_CALENDAR_ID?.trim() || null;
}

// ── Google Calendar ────────────────────────────────────────────────────────────

export async function fetchBusy(calendarId: string, timeMin: Date, timeMax: Date): Promise<Interval[]> {
  const token = await getAccessToken();
  const r = await fetch("https://www.googleapis.com/calendar/v3/freeBusy", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      timeZone: TIME_ZONE,
      items: [{ id: calendarId }],
    }),
  });
  const data = (await r.json()) as {
    calendars?: Record<string, { busy?: Array<{ start: string; end: string }>; errors?: unknown[] }>;
    error?: unknown;
  };
  if (!r.ok) throw new Error(`freeBusy ${r.status}: ${JSON.stringify(data.error ?? data).slice(0, 300)}`);
  const cal = data.calendars?.[calendarId];
  if (!cal || (cal.errors && cal.errors.length)) {
    throw new Error(`freeBusy Kalenderfehler: ${JSON.stringify(cal?.errors ?? "Kalender nicht gefunden").slice(0, 300)}`);
  }
  return (cal.busy ?? []).map((b) => ({ start: new Date(b.start), end: new Date(b.end) }));
}

export interface NewEvent {
  start: Date;
  end: Date;
  summary: string;
  description: string;
}

export async function insertEvent(calendarId: string, ev: NewEvent): Promise<{ id: string; htmlLink?: string }> {
  const token = await getAccessToken();
  const r = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calendarId)}/events`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      summary: ev.summary,
      description: ev.description,
      start: { dateTime: ev.start.toISOString(), timeZone: TIME_ZONE },
      end: { dateTime: ev.end.toISOString(), timeZone: TIME_ZONE },
    }),
  });
  const data = (await r.json()) as { id?: string; htmlLink?: string; error?: unknown };
  if (!r.ok || !data.id) throw new Error(`events.insert ${r.status}: ${JSON.stringify(data.error ?? data).slice(0, 300)}`);
  return { id: data.id, htmlLink: data.htmlLink };
}

// ── Ablage (Upstash, Liste neueste zuerst, 30 Tage) ─────────────────────────────

export interface StoredRecord {
  stored_at: string; // ISO
  [key: string]: unknown;
}

export async function pushRecord(key: string, record: Omit<StoredRecord, "stored_at">): Promise<void> {
  if (!redis) return;
  const entry: StoredRecord = { ...record, stored_at: new Date().toISOString() };
  await redis.lpush(key, JSON.stringify(entry));
  await redis.ltrim(key, 0, MAX_ENTRIES - 1);
}

export async function readRecords(key: string): Promise<StoredRecord[]> {
  if (!redis) return [];
  const raw = await redis.lrange<string | StoredRecord>(key, 0, MAX_ENTRIES - 1);
  const cutoff = Date.now() - RETENTION_DAYS * 86400000;
  const items = raw
    .map((r) => (typeof r === "string" ? (JSON.parse(r) as StoredRecord) : r))
    .filter((r) => Date.parse(r.stored_at) >= cutoff);
  if (items.length < raw.length) {
    // Ältere Einträge physisch entfernen (Liste ist nach Zeit sortiert, neueste vorne)
    await redis.ltrim(key, 0, Math.max(items.length - 1, 0));
    if (items.length === 0) await redis.del(key);
  }
  return items;
}

// ── Telegram (fire-and-forget) ─────────────────────────────────────────────────

export async function notifyTelegram(text: string): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const chatId = process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
  } catch {
    /* Info-Kanal, darf nie die Buchung brechen */
  }
}
