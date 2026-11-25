// Post-Call-Webhook von ElevenLabs: speichert Anrufprotokoll (Transkript, Dauer, Kosten) für die AIOS-Seite /voice.
// Auth: HMAC-Signatur im Header ElevenLabs-Signature über den Roh-Body (server.ts legt req.rawBody ab).
import type { VercelRequest, VercelResponse } from "../_types";
import { verifyWebhookSignature } from "../_lib/voiceSecurity";
import { CALLS_KEY, pushRecord } from "../_lib/voiceAgent";
import { logError, flushLog } from "../_lib/errorLog";

interface TranscriptTurn {
  role?: string;
  message?: string | null;
  time_in_call_secs?: number;
  tool_calls?: Array<{ tool_name?: string }> | null;
}

interface PostCallPayload {
  type?: string;
  event_timestamp?: number;
  data?: {
    agent_id?: string;
    conversation_id?: string;
    status?: string;
    transcript?: TranscriptTurn[];
    metadata?: {
      start_time_unix_secs?: number;
      call_duration_secs?: number;
      cost?: number;
      termination_reason?: string;
    };
    analysis?: { call_successful?: string; transcript_summary?: string };
  };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  const rawBody = typeof req.rawBody === "string" ? req.rawBody : undefined;
  const check = verifyWebhookSignature(rawBody, req.headers["elevenlabs-signature"], process.env.VOICE_AGENT_WEBHOOK_SECRET);
  if (!check.ok) return res.status(401).json({ error: "Invalid signature", reason: check.reason });

  const payload = req.body as PostCallPayload;
  if (payload?.type !== "post_call_transcription" || !payload.data) {
    return res.status(200).json({ ok: true, ignored: payload?.type ?? "unknown" });
  }

  const expectedAgent = process.env.VOICE_AGENT_ID;
  if (expectedAgent && payload.data.agent_id !== expectedAgent) {
    return res.status(200).json({ ok: true, ignored: "other_agent" });
  }

  try {
    const d = payload.data;
    const transcript = (d.transcript ?? [])
      .map((t) => ({
        role: t.role === "agent" ? "agent" : "user",
        message: (t.message ?? "").slice(0, 1000),
        t: t.time_in_call_secs ?? null,
        tools: (t.tool_calls ?? []).map((c) => c.tool_name).filter(Boolean),
      }))
      .filter((t) => t.message || t.tools.length)
      .slice(0, 120);

    await pushRecord(CALLS_KEY, {
      conversation_id: d.conversation_id ?? null,
      status: d.status ?? null,
      started_at: d.metadata?.start_time_unix_secs ? new Date(d.metadata.start_time_unix_secs * 1000).toISOString() : null,
      duration_secs: d.metadata?.call_duration_secs ?? null,
      cost_credits: d.metadata?.cost ?? null,
      termination_reason: d.metadata?.termination_reason ?? null,
      call_successful: d.analysis?.call_successful ?? null,
      summary: (d.analysis?.transcript_summary ?? "").slice(0, 2000),
      transcript,
    });
    return res.status(200).json({ ok: true });
  } catch (e) {
    await flushLog(logError({ endpoint: "/api/voice-agent/webhook", agent: "voice", source: "handler", error: String(e) }));
    // 500 → ElevenLabs darf erneut zustellen
    return res.status(500).json({ ok: false });
  }
}
