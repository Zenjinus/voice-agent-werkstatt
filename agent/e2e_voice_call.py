"""Echter Sprach-Testanruf gegen den ElevenLabs-Agent, ohne Mikrofon.

Die Sätze des Anrufers werden per ElevenLabs-TTS als PCM erzeugt und in Echtzeit als
user_audio_chunk über die Agents-WebSocket gesendet. Für ElevenLabs ist das ein normales
Sprachgespräch: STT, LLM, Tools, TTS und Post-Call-Webhook laufen wie bei einem echten Anruf.

Ablauf reagiert auf Stichworte in den Antworten des Agents (Uhrzeit anbieten, Name/Nummer,
Nummer bestätigen, verbindlich eintragen). Das Gespräch wird als WAV gespeichert.

Aufruf:  python agent/e2e_voice_call.py
Kosten:  ca. 1–2 Gesprächsminuten + wenige TTS-Credits.
"""
import asyncio
import base64
import json
import os
import re
import sys
import time
import urllib.request
import wave
from datetime import datetime
from pathlib import Path

import websockets

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CALLER_VOICE = "cjVigY5qzO86Huf0OWal"  # Eric, männlich, für Deutsch verifiziert
RATE = 16000
CHUNK = 3200  # 100 ms bei 16 kHz, 16 bit mono
MAX_TURNS = 10

LINES = {
    "start": "Hallo, ich brauche einen Ölwechsel für meinen Audi A4, am liebsten am Freitag.",
    "contact": "Mein Name ist Lena Hoffmann. Meine Nummer ist null eins sieben sechs, eins zwei drei, vier fünf sechs sieben.",
    "number_ok": "Ja, die Nummer stimmt.",
    "confirm": "Ja, bitte tragen Sie das verbindlich ein.",
    "vehicle": "Ein Audi A4.",
    "bye": "Super, vielen Dank. Tschüss!",
    "fallback": "Ja, gerne.",
}
TIME_WORDS = ["neun", "zehn", "elf", "zwölf", "dreizehn", "vierzehn", "fünfzehn", "sechzehn"]


def load_env() -> dict:
    """Umgebungsvariablen, ergänzt um eine .env im Repo-Root (falls vorhanden)."""
    env = dict(os.environ)
    dotenv = ROOT / ".env"
    if dotenv.exists():
        for line in dotenv.read_text(encoding="utf-8").splitlines():
            if "=" in line and not line.lstrip().startswith("#"):
                k, v = line.split("=", 1)
                env.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    return env


ENV = load_env()
KEY = ENV["ELEVENLABS_API_KEY"]


def http(method: str, url: str, body=None, raw=False):
    req = urllib.request.Request(
        url, method=method, data=json.dumps(body).encode() if body is not None else None,
        headers={"xi-api-key": KEY, "Content-Type": "application/json"},
    )
    data = urllib.request.urlopen(req, timeout=60).read()
    return data if raw else json.loads(data)


def tts_pcm(text: str) -> bytes:
    return http(
        "POST",
        f"https://api.elevenlabs.io/v1/text-to-speech/{CALLER_VOICE}?output_format=pcm_16000",
        {"text": text, "model_id": "eleven_flash_v2_5", "language_code": "de"},
        raw=True,
    )


def choose_reply(agent_text: str, state: dict) -> str:
    t = agent_text.lower()
    if re.search(r"\b(gebucht|eingetragen)\b", t) and "soll ich" not in t:
        return "bye"
    if "verbindlich" in t and "?" in agent_text:
        return "confirm"
    if re.search(r"(korrekt|richtig|stimmt)\s*\?", t) and state.get("contact_sent"):
        return "number_ok"
    if ("name" in t or "nummer" in t) and not state.get("contact_sent"):
        return "contact"
    if "fahrzeug" in t or "marke" in t or "modell" in t:
        return "vehicle"
    offered = [w for w in TIME_WORDS if re.search(rf"\b{w} uhr", t)]
    if offered and not state.get("time_chosen"):
        state["time_choice"] = offered[0]
        return "time"
    return "fallback"


async def main() -> None:
    agent_id = ENV["VOICE_AGENT_ID"]
    signed = http("GET", f"https://api.elevenlabs.io/v1/convai/conversation/get-signed-url?agent_id={agent_id}")["signed_url"]
    timeline: list[bytes] = []
    transcript: list[str] = []
    state: dict = {}
    conv_id = None
    agent_audio = bytearray()
    play_until = time.monotonic()  # simuliertes Abspielende des Agent-Audios (Server sendet schneller als Echtzeit)
    pending_agent_text: list[str] = []
    waiting_since: float | None = None  # Notbremse: wartet auf Erkennung des Anrufer-Satzes

    async with websockets.connect(signed, max_size=None) as ws:
        await ws.send(json.dumps({"type": "conversation_initiation_client_data"}))

        async def send_line(key: str) -> None:
            text = LINES[key] if key != "time" else f"{state['time_choice'].capitalize()} Uhr passt mir gut."
            if key == "contact":
                state["contact_sent"] = True
            if key == "time":
                state["time_chosen"] = True
            pcm = tts_pcm(text)
            transcript.append(f"ANRUFER: {text}")
            print(f"ANRUFER: {text}", flush=True)
            timeline.append(pcm + b"\x00" * (RATE * 2 // 2))
            for i in range(0, len(pcm), CHUNK):
                await ws.send(json.dumps({"user_audio_chunk": base64.b64encode(pcm[i:i + CHUNK]).decode()}))
                await asyncio.sleep(0.1)
            silence = b"\x00" * CHUNK
            for _ in range(15):  # 1,5 s Stille → Sprechpause erkannt
                await ws.send(json.dumps({"user_audio_chunk": base64.b64encode(silence).decode()}))
                await asyncio.sleep(0.1)

        turns = 0
        said_bye = False
        deadline = time.monotonic() + 180
        while time.monotonic() < deadline:
            try:
                msg = json.loads(await asyncio.wait_for(ws.recv(), timeout=0.5))
            except asyncio.TimeoutError:
                msg = None
            except websockets.ConnectionClosed:
                break

            if msg:
                typ = msg.get("type")
                if typ == "conversation_initiation_metadata":
                    meta = msg["conversation_initiation_metadata_event"]
                    conv_id = meta.get("conversation_id")
                    print(f"[verbunden, conversation_id={conv_id}, out={meta.get('agent_output_audio_format')}, in={meta.get('user_input_audio_format')}]", flush=True)
                elif typ == "ping":
                    await ws.send(json.dumps({"type": "pong", "event_id": msg["ping_event"]["event_id"]}))
                elif typ == "audio":
                    chunk = base64.b64decode(msg["audio_event"]["audio_base_64"])
                    agent_audio.extend(chunk)
                    play_until = max(play_until, time.monotonic()) + len(chunk) / (RATE * 2)
                elif typ == "agent_response":
                    pending_agent_text.append(msg["agent_response_event"]["agent_response"])
                elif typ == "user_transcript":
                    waiting_since = None
                    print(f"  (STT hat verstanden: {msg['user_transcription_event']['user_transcript']})", flush=True)
                elif typ == "agent_tool_response":
                    print(f"  [Tool: {json.dumps(msg.get('agent_tool_response', {}), ensure_ascii=False)[:160]}]", flush=True)
                elif typ not in ("internal_tentative_agent_response", "vad_score", "interruption"):
                    pass

            if waiting_since and time.monotonic() - waiting_since > 15:
                print("[Abbruch: Anrufer-Satz wurde 15 s lang nicht erkannt]", flush=True)
                break

            # Agent ist fertig, wenn Text da ist und sein Audio (in Echtzeit gedacht) zu Ende gespielt wäre
            if pending_agent_text and time.monotonic() > play_until + 0.8:
                text = " ".join(pending_agent_text)
                pending_agent_text.clear()
                transcript.append(f"AGENT: {text}")
                print(f"AGENT: {text}", flush=True)
                timeline.append(bytes(agent_audio) + b"\x00" * (RATE * 2 // 2))
                agent_audio.clear()
                if said_bye:
                    break
                turns += 1
                if turns > MAX_TURNS:
                    break
                key = "start" if turns == 1 else choose_reply(text, state)
                await send_line(key)
                waiting_since = time.monotonic()
                if key == "bye":
                    said_bye = True

        await ws.close()

    stamp = datetime.now().strftime("%Y-%m-%d_%H%M")
    wav_path = HERE / f"testanruf_{stamp}.wav"
    with wave.open(str(wav_path), "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(b"".join(timeline))
    (HERE / f"testanruf_{stamp}.txt").write_text("\n".join(transcript), encoding="utf-8")
    print(f"\nconversation_id: {conv_id}\nAufnahme: {wav_path.name}")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    asyncio.run(main())
