"""Überträgt Agent-Konfiguration, Tools und Post-Call-Webhook nach ElevenLabs.

Quelle der Wahrheit sind die Dateien in diesem Ordner:
  agent.config.json   Prompt, Stimme, Sprache, Gesprächslimits
  tools.config.json   Webhook-Tools (Platzhalter ${VOICE_AGENT_SECRET_ID} und ${BACKEND_URL} werden aus der Umgebung ersetzt)
Bereits angelegte Tool-IDs stehen in tools.ids.json (wird angelegt/aktualisiert).

Aufruf:  python agent/deploy.py
Liest ELEVENLABS_API_KEY, VOICE_AGENT_ID, VOICE_AGENT_SECRET_ID, VOICE_AGENT_WEBHOOK_ID, BACKEND_URL
aus der Umgebung oder der .env im Repo-Root.
Gibt keine Secrets aus.
"""
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent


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


def api(method: str, path: str, body=None) -> dict:
    req = urllib.request.Request(
        "https://api.elevenlabs.io" + path,
        method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"xi-api-key": KEY, "Content-Type": "application/json"},
    )
    try:
        return json.loads(urllib.request.urlopen(req, timeout=30).read() or b"{}")
    except urllib.error.HTTPError as e:
        sys.exit(f"{method} {path} -> HTTP {e.code}: {e.read().decode()[:600]}")


def main() -> None:
    agent_id = ENV["VOICE_AGENT_ID"]
    tools_raw = (HERE / "tools.config.json").read_text(encoding="utf-8")
    tools = json.loads(
        tools_raw.replace("${VOICE_AGENT_SECRET_ID}", ENV["VOICE_AGENT_SECRET_ID"])
        .replace("${BACKEND_URL}", ENV["BACKEND_URL"].rstrip("/"))
    )

    ids_file = HERE / "tools.ids.json"
    ids = json.loads(ids_file.read_text()) if ids_file.exists() else {}
    for tool in tools:
        name = tool["name"]
        if name in ids:
            api("PATCH", f"/v1/convai/tools/{ids[name]}", {"tool_config": tool})
            print(f"Tool aktualisiert: {name}")
        else:
            ids[name] = api("POST", "/v1/convai/tools", {"tool_config": tool})["id"]
            print(f"Tool angelegt: {name}")
    ids_file.write_text(json.dumps(ids, indent=2))

    cfg = json.loads((HERE / "agent.config.json").read_text(encoding="utf-8"))
    cfg["conversation_config"]["agent"]["prompt"]["tool_ids"] = list(ids.values())
    cfg.setdefault("platform_settings", {})["workspace_overrides"] = {
        "webhooks": {"post_call_webhook_id": ENV["VOICE_AGENT_WEBHOOK_ID"], "events": ["transcript"]}
    }
    api("PATCH", f"/v1/convai/agents/{agent_id}", cfg)

    check = api("GET", f"/v1/convai/agents/{agent_id}")
    prompt = check["conversation_config"]["agent"]["prompt"]
    hooks = (check.get("platform_settings") or {}).get("workspace_overrides", {}).get("webhooks", {})
    print("Agent aktualisiert:", check["name"])
    print("  Tools am Agent:", sorted(prompt.get("tool_ids") or []) == sorted(ids.values()))
    print("  Post-Call-Webhook gesetzt:", hooks.get("post_call_webhook_id") == ENV["VOICE_AGENT_WEBHOOK_ID"], hooks.get("events"))


if __name__ == "__main__":
    main()
