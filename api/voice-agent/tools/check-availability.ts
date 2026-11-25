// Tool für den ElevenLabs-Agent: freie Werkstatttermine.
// Auth: Header x-voice-agent-secret (nicht Dashboard-Login, siehe server.ts).
// Antworten gehen ans LLM: Validierungsfehler daher als 200 mit ok:false + verständlicher Meldung.
import type { VercelRequest, VercelResponse } from "../../_types";
import { isValidToolSecret } from "../../_lib/voiceSecurity";
import {
  MAX_DAYS_AHEAD,
  SERVICES,
  computeFreeSlots,
  formatBerlinDay,
  normalizeService,
  parseIsoDay,
  berlinLocalToDate,
  dayIndexFromToday,
  resolveWeekday,
  upcomingWorkdays,
} from "../../_lib/voiceSlots";
import { fetchBusy, getCalendarId } from "../../_lib/voiceAgent";
import { logError, flushLog } from "../../_lib/errorLog";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  if (!isValidToolSecret(req.headers["x-voice-agent-secret"], process.env.VOICE_AGENT_TOOL_SECRET)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  const calendarId = getCalendarId();
  if (!calendarId) return res.status(503).json({ ok: false, error: "Kalender nicht konfiguriert." });

  const now = new Date();
  const body = (req.body ?? {}) as { service?: unknown; date?: unknown; weekday?: unknown };
  const service = normalizeService(body.service);
  if (!service) {
    return res.status(200).json({
      ok: false,
      error: "Unbekannte Leistung. Erlaubt: Inspektion, Ölwechsel, Reifenwechsel, Diagnose, Bremsen prüfen.",
      today: formatBerlinDay(now),
    });
  }

  let fromDay: { year: number; month: number; day: number } | undefined;
  if (body.date !== undefined && body.date !== null && body.date !== "") {
    const parsed = parseIsoDay(body.date);
    if (!parsed) {
      return res.status(200).json({ ok: false, error: "Datum bitte als YYYY-MM-DD.", today: formatBerlinDay(now) });
    }
    const idx = dayIndexFromToday(now, parsed);
    if (idx < 0) {
      return res.status(200).json({ ok: false, error: "Dieses Datum liegt in der Vergangenheit.", today: formatBerlinDay(now) });
    }
    if (idx > MAX_DAYS_AHEAD) {
      return res.status(200).json({ ok: false, error: `Termine nur in den nächsten ${MAX_DAYS_AHEAD} Tagen.`, today: formatBerlinDay(now) });
    }
    fromDay = parsed;
  } else if (typeof body.weekday === "string" && body.weekday.trim()) {
    // Wochentag rechnet das Backend selbst in ein Datum um (LLM-Datumsrechnung war fehleranfällig)
    const resolved = resolveWeekday(now, body.weekday);
    if (!resolved) {
      return res.status(200).json({ ok: false, error: "Unbekannter Wochentag. Bitte Montag bis Freitag nennen.", today: formatBerlinDay(now) });
    }
    if (resolved.weekday === 0 || resolved.weekday === 6) {
      return res.status(200).json({
        ok: false,
        error: "Am Wochenende hat die Werkstatt geschlossen. Termine gibt es Montag bis Freitag. Frag nach einem Werktag oder rufe ohne Wunschtag auf.",
        today: formatBerlinDay(now),
      });
    }
    fromDay = resolved;
  }

  try {
    const windowEnd = new Date(now.getTime() + (MAX_DAYS_AHEAD + 1) * 86400000);
    const busy = await fetchBusy(calendarId, now, windowEnd);
    let slots = computeFreeSlots({ service, now, busy, fromDay, limit: 3 });
    let hinweis: string | undefined;
    const wunschtagFrei = fromDay ? slots.length > 0 : undefined;
    const wunschtag = fromDay ? formatBerlinDay(berlinLocalToDate(fromDay.year, fromDay.month, fromDay.day, 12)) : null;

    if (fromDay && slots.length === 0) {
      // Wunschtag voll, Wochenende oder außerhalb des Fensters: nächste freie Zeiten ab dem Folgetag
      const next = new Date(berlinLocalToDate(fromDay.year, fromDay.month, fromDay.day, 12).getTime() + 86400000);
      slots = computeFreeSlots({
        service,
        now,
        busy,
        fromDay: { year: next.getUTCFullYear(), month: next.getUTCMonth() + 1, day: next.getUTCDate() },
        daysToScan: MAX_DAYS_AHEAD,
        limit: 3,
      });
      hinweis = "Am Wunschtag ist nichts frei. Das sind die nächsten freien Zeiten.";
    }

    return res.status(200).json({
      ok: true,
      today: formatBerlinDay(now),
      werktage: upcomingWorkdays(now),
      // Eindeutige Aussage zum Wunschtag, damit der Agent nichts über einen nicht abgefragten Tag behauptet
      wunschtag,
      ...(wunschtagFrei !== undefined ? { wunschtag_frei: wunschtagFrei } : {}),
      ...(wunschtag === null ? { hinweis_wunschtag: "Kein Wunschtag abgefragt. Über einen bestimmten Tag erst etwas sagen, nachdem du mit weekday oder date erneut abgefragt hast." } : {}),
      service: SERVICES[service].label,
      duration_minutes: SERVICES[service].minutes,
      slots,
      ...(hinweis ? { hinweis } : {}),
      ...(slots.length === 0 ? { hinweis: "In den nächsten 14 Tagen ist nichts frei. Rückruf durch das Team anbieten." } : {}),
    });
  } catch (e) {
    await flushLog(logError({ endpoint: "/api/voice-agent/tools/check-availability", agent: "voice", source: "tool", tool: "check_availability", error: String(e) }));
    return res.status(500).json({ ok: false, error: "Kalender gerade nicht erreichbar." });
  }
}
