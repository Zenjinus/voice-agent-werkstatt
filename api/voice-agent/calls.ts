// Anrufprotokolle + Buchungen für die AIOS-Seite /voice. Hinter dem Dashboard-Login (server.ts).
import type { VercelRequest, VercelResponse } from "../_types";
import { BOOKINGS_KEY, CALLS_KEY, RETENTION_DAYS, readRecords } from "../_lib/voiceAgent";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  try {
    const [calls, bookings] = await Promise.all([readRecords(CALLS_KEY), readRecords(BOOKINGS_KEY)]);
    return res.status(200).json({ calls, bookings, retention_days: RETENTION_DAYS });
  } catch (e) {
    return res.status(500).json({ error: String(e) });
  }
}
