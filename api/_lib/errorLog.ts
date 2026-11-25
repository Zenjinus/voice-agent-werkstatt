// Fehlerlog für den eigenständigen Betrieb.
// Im Ursprungsprojekt (AIOS) schreibt logError in ein zentrales Redis-Fehlerlog mit Dashboard-Ansicht.
// Hier reicht eine strukturierte Zeile auf stderr; die Signatur bleibt gleich, damit die Handler unverändert bleiben.

export interface ErrorEntry {
  endpoint: string;
  agent?: string;
  source?: string;
  tool?: string;
  error: string;
}

export function logError(e: ErrorEntry): Promise<void> {
  console.error(JSON.stringify({ level: "error", at: new Date().toISOString(), ...e }));
  return Promise.resolve();
}

/** Wartet höchstens `ms` auf das Schreiben des Logs, damit ein langsames Log nie die Antwort blockiert. */
export function flushLog(p: Promise<void>, ms = 1500): Promise<void> {
  return Promise.race([p, new Promise<void>((r) => setTimeout(r, ms))]);
}
