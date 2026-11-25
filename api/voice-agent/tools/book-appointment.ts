// Tool für den ElevenLabs-Agent: Termin verbindlich buchen.
// Nur was dieser Endpoint mit ok:true zurückgibt, gilt als gebucht (siehe Agent-Prompt, Abschnitt "Werkzeuge").
// Auth: Header x-voice-agent-secret.
import type { VercelRequest, VercelResponse } from "../../_types";
import { isValidToolSecret } from "../../_lib/voiceSecurity";
import { SERVICES, normalizePhone, normalizeService, validateBooking } from "../../_lib/voiceSlots";
import { BOOKINGS_KEY, fetchBusy, getCalendarId, insertEvent, notifyTelegram, pushRecord } from "../../_lib/voiceAgent";
import { logError, flushLog } from "../../_lib/errorLog";

function cleanText(v: unknown, max: number): string {
  return typeof v === "string" ? v.replace(/[\r\n\t]+/g, " ").trim().slice(0, max) : "";
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!isValidToolSecret(req.headers["x-voice-agent-secret"], process.env.VOICE_AGENT_TOOL_SECRET)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const calendarId = getCalendarId();
  if (!calendarId) return res.status(503).json({ ok: false, error: "Kalender nicht konfiguriert." });

  const body = (req.body ?? {}) as Record<string, unknown>;
  const name = cleanText(body.name, 80);
  const vehicle = cleanText(body.vehicle, 80);
  const phone = normalizePhone(body.phone);
  const conversationId = cleanText(body.conversation_id, 80);

  if (!name) return res.status(200).json({ ok: false, error: "Name fehlt." });
  if (!phone) return res.status(200).json({ ok: false, error: "Telefonnummer fehlt oder ist ungültig. Bitte Ziffer für Ziffer erfragen." });
  if (!vehicle) return res.status(200).json({ ok: false, error: "Fahrzeug (Marke und Modell) fehlt." });

  const now = new Date();
  // Erste Prüfung ohne Kalender (Format, Öffnungszeiten, Fenster), spart den API-Call bei Unsinn
  const pre = validateBooking({ service: body.service, start: body.start, now, busy: [] });
  if (!pre.ok) return res.status(200).json({ ok: false, reason: pre.reason, error: pre.message });

  try {
    // Zweite Prüfung direkt vor dem Eintragen gegen den echten Kalender (Doppelbuchung vermeiden)
    const busy = await fetchBusy(calendarId, pre.start, pre.end);
    const check = validateBooking({ service: body.service, start: body.start, now, busy });
    if (!check.ok) return res.status(200).json({ ok: false, reason: check.reason, error: check.message });

    const service = normalizeService(body.service)!;
    const label = SERVICES[service].label;
    const event = await insertEvent(calendarId, {
      start: check.start,
      end: check.end,
      summary: `${label} · ${vehicle} · ${name}`,
      description: [
        `Leistung: ${label}`,
        `Fahrzeug: ${vehicle}`,
        `Name: ${name}`,
        `Rückrufnummer: ${phone}`,
        "",
        "Gebucht per AIOS Voice Agent (Demo-Werkstatt).",
        conversationId ? `Gespräch: ${conversationId}` : "",
      ].filter(Boolean).join("\n"),
    });

    await pushRecord(BOOKINGS_KEY, {
      event_id: event.id,
      conversation_id: conversationId || null,
      service: label,
      vehicle,
      name,
      phone,
      start: check.start.toISOString(),
      end: check.end.toISOString(),
      label: check.label,
    }).catch(() => {});
    void notifyTelegram(`📞 Voice Agent hat gebucht: ${label}, ${check.label}, ${vehicle}, ${name}`);

    return res.status(200).json({ ok: true, booked: true, label: check.label, service: label, event_id: event.id });
  } catch (e) {
    await flushLog(logError({ endpoint: "/api/voice-agent/tools/book-appointment", agent: "voice", source: "tool", tool: "book_appointment", error: String(e) }));
    return res.status(500).json({ ok: false, booked: false, error: "Buchung gerade nicht möglich. Rückruf durch das Team anbieten." });
  }
}
