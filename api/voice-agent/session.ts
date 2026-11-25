// Signierte Anruf-URL für den Browser (AIOS-Seite /voice). Hinter dem Dashboard-Login (server.ts).
// Der ElevenLabs-API-Key bleibt auf dem Server; der Browser bekommt nur eine kurzlebige signed_url.
import type { VercelRequest, VercelResponse } from "../_types";
import { logError, flushLog } from "../_lib/errorLog";

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  const apiKey = process.env.ELEVENLABS_API_KEY;
  const agentId = process.env.VOICE_AGENT_ID;
  if (!apiKey || !agentId) return res.status(503).json({ error: "Voice Agent nicht konfiguriert." });

  try {
    const r = await fetch(
      `https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(agentId)}`,
      { headers: { "xi-api-key": apiKey } },
    );
    const data = (await r.json()) as { signed_url?: string; detail?: unknown };
    if (!r.ok || !data.signed_url) throw new Error(`get-signed-url ${r.status}: ${JSON.stringify(data.detail ?? data).slice(0, 200)}`);
    res.setHeader("Cache-Control", "no-store");
    return res.status(200).json({ signed_url: data.signed_url });
  } catch (e) {
    await flushLog(logError({ endpoint: "/api/voice-agent/session", agent: "voice", source: "handler", error: String(e) }));
    return res.status(502).json({ error: "Anruf konnte nicht gestartet werden." });
  }
}
