// Express-Server für die Voice-Agent-Endpunkte.
// Im Ursprungsprojekt (AIOS) laufen dieselben Handler in einem größeren API-Server auf Railway.
import "dotenv/config";
import express from "express";
import { safeEqual } from "./api/_lib/voiceSecurity";
import checkAvailability from "./api/voice-agent/tools/check-availability";
import bookAppointment from "./api/voice-agent/tools/book-appointment";
import webhook from "./api/voice-agent/webhook";
import calls from "./api/voice-agent/calls";
import session from "./api/voice-agent/session";

const app = express();
const PORT = Number(process.env.PORT ?? 3001);

// Roh-Body nur für den Webhook aufheben: die HMAC-Signatur gilt für die exakten Bytes.
app.use(
  express.json({
    limit: "1mb",
    verify: (req, _res, buf) => {
      if (req.url?.startsWith("/api/voice-agent/webhook")) (req as any).rawBody = buf.toString("utf-8");
    },
  }),
);

// Endpunkte für das eigene Dashboard (Anrufliste, Browser-Testanruf) brauchen ein Admin-Token.
// Tools und Webhook ruft ElevenLabs auf: sie prüfen ihr eigenes Secret bzw. die Signatur im Handler.
function requireAdmin(req: express.Request, res: express.Response, next: express.NextFunction) {
  const expected = process.env.ADMIN_TOKEN;
  const auth = req.headers.authorization;
  const token = auth?.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!expected || expected.length < 16 || !token || !safeEqual(token, expected)) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

type Handler = (req: any, res: any) => unknown;
const route = (h: Handler) => (req: express.Request, res: express.Response) => void h(req, res);

app.all("/api/voice-agent/tools/check-availability", route(checkAvailability));
app.all("/api/voice-agent/tools/book-appointment", route(bookAppointment));
app.all("/api/voice-agent/webhook", route(webhook));
app.all("/api/voice-agent/calls", requireAdmin, route(calls));
app.all("/api/voice-agent/session", requireAdmin, route(session));
app.get("/health", (_req, res) => res.json({ ok: true }));

app.listen(PORT, () => console.log(`Voice-Agent-Backend auf http://localhost:${PORT}`));
