// Unit-Tests Absicherung. Ausführen: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "crypto";
import { isValidToolSecret, verifyWebhookSignature } from "./voiceSecurity";

const SECRET = "test-secret-0123456789abcdef";

function sign(body: string, tSec: number, secret = SECRET): string {
  return `t=${tSec},v0=` + createHmac("sha256", secret).update(`${tSec}.${body}`).digest("hex");
}

test("Tool-Secret: nur exakter Wert, nie ohne konfiguriertes Secret", () => {
  assert.equal(isValidToolSecret(SECRET, SECRET), true);
  assert.equal(isValidToolSecret(SECRET + "x", SECRET), false);
  assert.equal(isValidToolSecret("", SECRET), false);
  assert.equal(isValidToolSecret(undefined, SECRET), false);
  assert.equal(isValidToolSecret(SECRET, undefined), false);
  assert.equal(isValidToolSecret("kurz", "kurz"), false); // zu kurzes Secret gilt als nicht konfiguriert
  assert.equal(isValidToolSecret([SECRET], SECRET), true);
});

test("Webhook: gültige Signatur", () => {
  const body = JSON.stringify({ type: "post_call_transcription", data: { conversation_id: "c1" } });
  const now = 1_800_000_000_000;
  assert.deepEqual(verifyWebhookSignature(body, sign(body, now / 1000), SECRET, now), { ok: true });
});

test("Webhook: manipulierter Body, falsches Secret, alter/zukünftiger Zeitstempel", () => {
  const body = '{"a":1}';
  const now = 1_800_000_000_000;
  const t = now / 1000;
  const r = (b: string, h: unknown, s: string | undefined = SECRET, n = now) => verifyWebhookSignature(b, h, s, n);

  assert.deepEqual(r('{"a":2}', sign(body, t)), { ok: false, reason: "signature_mismatch" });
  assert.deepEqual(r(body, sign(body, t, "anderes-secret")), { ok: false, reason: "signature_mismatch" });
  assert.deepEqual(r(body, sign(body, t - 31 * 60)), { ok: false, reason: "timestamp_too_old" });
  assert.deepEqual(r(body, sign(body, t + 10 * 60)), { ok: false, reason: "timestamp_in_future" });
  assert.deepEqual(r(body, sign(body, t - 29 * 60)), { ok: true });
});

test("Webhook: fehlende Teile", () => {
  const body = '{"a":1}';
  assert.deepEqual(verifyWebhookSignature(body, "garbage", SECRET), { ok: false, reason: "malformed_signature" });
  assert.deepEqual(verifyWebhookSignature(body, undefined, SECRET), { ok: false, reason: "missing_signature" });
  assert.deepEqual(verifyWebhookSignature(undefined, "t=1,v0=x", SECRET), { ok: false, reason: "missing_body" });
  assert.deepEqual(verifyWebhookSignature(body, "t=1,v0=x", undefined), { ok: false, reason: "secret_not_configured" });
});
