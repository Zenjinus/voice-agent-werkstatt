// Absicherung der Voice-Agent-Endpunkte. Reine Funktionen, per Unit-Test geprüft.
import { createHmac, timingSafeEqual } from "crypto";

/** Konstantzeit-Vergleich zweier Strings (verhindert Timing-Angriffe auf Secrets). */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf-8");
  const bb = Buffer.from(b, "utf-8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/**
 * Tool-Aufrufe vom ElevenLabs-Agent: Header `x-voice-agent-secret` muss dem
 * Env-Secret entsprechen. Ohne konfiguriertes Secret wird immer abgelehnt.
 */
export function isValidToolSecret(header: unknown, secret: string | undefined): boolean {
  if (!secret || secret.length < 16) return false;
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== "string" || !value) return false;
  return safeEqual(value, secret);
}

export const WEBHOOK_TOLERANCE_MS = 30 * 60 * 1000;

export type WebhookCheck = { ok: true } | { ok: false; reason: string };

/**
 * Prüft den Header `ElevenLabs-Signature` (Format `t=<unix>,v0=<hex>`).
 * Signiert wird `${t}.${rawBody}` per HMAC-SHA256 mit dem Webhook-Secret.
 * Nachgebaut nach `constructEvent` im offiziellen SDK @elevenlabs/elevenlabs-js 2.80.0
 * (wrapper/webhooks.js), inkl. 30 Minuten Toleranz. Zusätzlich: Konstantzeit-Vergleich
 * und Ablehnung von Zeitstempeln aus der Zukunft.
 */
export function verifyWebhookSignature(
  rawBody: string | undefined,
  header: unknown,
  secret: string | undefined,
  nowMs: number = Date.now(),
): WebhookCheck {
  if (!secret) return { ok: false, reason: "secret_not_configured" };
  if (typeof rawBody !== "string" || !rawBody) return { ok: false, reason: "missing_body" };
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== "string" || !value) return { ok: false, reason: "missing_signature" };

  const parts = value.split(",").map((s) => s.trim());
  const t = parts.find((p) => p.startsWith("t="))?.slice(2);
  const v0 = parts.find((p) => p.startsWith("v0="));
  if (!t || !v0 || !/^\d+$/.test(t)) return { ok: false, reason: "malformed_signature" };

  const tsMs = Number(t) * 1000;
  if (tsMs < nowMs - WEBHOOK_TOLERANCE_MS) return { ok: false, reason: "timestamp_too_old" };
  if (tsMs > nowMs + 5 * 60 * 1000) return { ok: false, reason: "timestamp_in_future" };

  const expected = "v0=" + createHmac("sha256", secret).update(`${t}.${rawBody}`, "utf-8").digest("hex");
  return safeEqual(v0, expected) ? { ok: true } : { ok: false, reason: "signature_mismatch" };
}
