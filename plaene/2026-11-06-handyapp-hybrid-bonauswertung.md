# Handy-App: hybride Bon-Auswertung (Gemini online, Qwen lokal) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Ziel:** Die Handy-App „Mein Cashflow“ wertet einen Bon mit Gemini aus, wenn Internet da ist (WLAN oder mobile Daten), das Konto freigeschaltet ist und das Tageskontingent reicht. Sonst übernimmt Qwen lokal. Eine kleine Anzeige zeigt, welches Modell gerade benutzt wird.

**Architektur:** Der Gemini-Schlüssel bleibt auf Vercel. Die Web-App bekommt die Route `POST /api/receipt-scan`, die das vorhandene `analyzeReceipt()` (Flash-Lite, bei Summen-Fehler Nachprüfung mit Flash) für die Handy-App aufruft. Die Route speichert nichts. Die Handy-App liest den Text wie bisher zuerst lokal (ML Kit, einfache Erkennung). Danach entscheidet eine reine Funktion, ob Gemini oder Qwen auswertet. Scheitert Gemini (Netz, Zeitlimit, Überlast, Kontingent), wertet Qwen denselben Bon aus. Fehlt Qwen, gilt wie bisher die einfache Erkennung.

**Tech-Stack:** Next.js 16 / Vercel (Web), Next.js-Static-Export + Capacitor 8 (Handy), Supabase Auth (Bearer-Token), Vitest.

**Spec:** Entwurf aus der Sitzung vom 2026-11-06, hier unter „Entscheidungen“ festgehalten.

## Stand 2026-11-06

Aufgaben 1–5 sind umgesetzt und geprüft, Aufgabe 6 (Ausliefern, Test am Handy) steht aus. Abweichungen vom Plan:

- **Kein Kontingent-Zähler.** Google liefert den Restbestand nicht über die API, ein eigener Zähler wäre nur geschätzt. Die Anzeige zeigt deshalb Modell und Grund (z. B. „Kontingent leer bis 09:00 Uhr“), keine Zahl.
- **Nur Bilder, keine PDFs.** Die offenen Bons führen immer Seitenbilder (auch geteilte PDFs werden zu Bildern gerendert). Mehr als 4 Seiten liest Qwen lokal, statt dass still gekürzt wird.
- **Gemini-Anfragen laufen nacheinander** (eine Status-Zeile, kein Ansturm aufs Kontingent). Wer wartet, entscheidet neu, wenn der Vorgänger „Kontingent leer“ meldet.
- **Zusätzliche Merker** aus dem Review: „nicht angemeldet“ (30 Minuten oder bis zur nächsten Anmeldung) und „Web-Adresse fehlt in dieser App-Version“. Abbrechen eines Gemini-Bons stoppt das Qwen eines anderen Bons nicht mehr.
- **Neues Modul M15** `utils/receiptOnline/` in der Architektur-Prüfung.
- Bewusst offen gelassen: kurzer Erreichbarkeits-Check vor dem Upload (ein „online“-Funkloch kann bis zu 90 s dauern), Limit je Nutzer auf der Route, ein 429 durch Minutenlimit sperrt Gemini bis zum Tagesreset.

## Entscheidungen

| Punkt | Entscheidung | Von |
|---|---|---|
| Online-Bedingung | Jede Verbindung, **auch mobile Daten**. Es gibt keine WLAN-Erkennung und deshalb kein neues natives Plugin; ein OTA-Update reicht. | Anton |
| Kein Internet | → Qwen lokal | Anton |
| Kontingent aufgebraucht | → Qwen lokal | Anton |
| Anzeige | Abzeichen auf der Scan-Seite, Text in der Statuszeile, Zeile „gelesen mit …“ je Bon | Anton (Art), Claude (Ort) |
| Weg zu Gemini | über die Web-App (Vercel), nicht mit eingebautem Schlüssel in der APK und nicht über eine Edge Function. Die Pipeline samt Selbstkorrektur wird so wiederverwendet. | Claude |
| Freischaltung | wie im Web: nur Konten mit `app_metadata.receipt_scan === true`; sonst lokal, ohne Fehlermeldung | Claude |
| Kontingent-Merker | Nach einer `quota`-Antwort fragt die App bis zur nächsten Mitternacht Pazifikzeit (Reset des Gemini-Gratis-Kontingents, ≈ 9 Uhr deutscher Zeit) nicht mehr online an | Claude |
| Schalter | Einstellungen: „Online-Auswertung (Gemini)“, standardmäßig an. Im Entwickler-Bereich zusätzlich „Kontingent leer simulieren“ für den Handy-Test | Claude |
| Bilder | Vor dem Senden auf höchstens 1600 px lange Kante verkleinert und als JPEG mit Qualität 0,8 gespeichert. Insgesamt sind höchstens 4 Bilder und 4 MB Base64 erlaubt, weil Vercel Anfragen über 4,5 MB ablehnt. PDFs ohne Bild gehen direkt (application/pdf). | Claude |

## Global Constraints

- Texte für Nutzer auf Deutsch; Farben nur über Theme-Variablen (`bg-primary`, `text-muted-foreground` …), keine Rohfarben.
- Die Handy-App darf nur innerhalb von `withNetwork(...)` ins Netz. Neue Netz-Dateien kommen bewusst in `ALLOWED_APP_FILES` in `utils/networkAudit.test.ts`.
- `GEMINI_API_KEY` erscheint nie im Handy-Repo.
- Herkunft der Capacitor-WebView: `https://localhost`. Nur sie bekommt CORS-Freigabe.
- Web-Basis-URL der Handy-App: `NEXT_PUBLIC_WEB_APP_URL=https://melinasbudgetplaner.vercel.app` (in `.env.local`, wird in den Static Export eingebacken).
- Branch in beiden Repos: `claude/hybrid-bonauswertung` (Web ab `main`, Handy ab `master`).

## Review Focus

1. **Netz bricht während des Uploads ab** (Funkloch über mobile Daten). Erwartet: Qwen wertet denselben Bon aus, der Bon zeigt „lokal mit Qwen – Gemini nicht erreichbar“. → Test in Task 4.
2. **Abgelaufenes Login-Token** (die App hatte den ganzen Tag kein Netz, Auto-Refresh ist gesperrt). Erwartet: Der Client erneuert die Sitzung innerhalb von `withNetwork`. Ohne Sitzung wird lokal ausgewertet, ohne Fehler-Popup. → Test in Task 3.
3. **Ein großes Kamerafoto (8–12 MB)**. Erwartet: Es wird verkleinert und von Vercel angenommen, also kein 413. → Test in Task 3 prüft die Grenze, Handy-Test in Task 6.
4. **Mehrere Bons kurz hintereinander, während das Kontingent ausgeht**. Erwartet: Der erste bekommt `quota`, alle folgenden gehen sofort lokal, ohne neue Anfrage. → Test in Task 4.
5. **Online-Ergebnis kommt zurück, nachdem der Bon schon verworfen wurde**. Erwartet: Nichts wird geschrieben und es gibt keinen Absturz. Das ist dieselbe Prüfung `rows.some(...)` wie bei Qwen. → Test in Task 4.

---

### Task 1: Web-Route `POST /api/receipt-scan`

Repo: `Finanzprojekt-Faceover`, Worktree `.claude/worktrees/hybrid-bonauswertung`.

**Files:**
- Create: `app/api/receipt-scan/route.ts`
- Create: `app/api/receipt-scan/handler.ts` (testbare Logik ohne Next-Objekte)
- Test: `app/api/receipt-scan/handler.test.ts`
- Modify: `app/datenschutz/page.tsx` (Abschnitt Kassenbon-Scan: ein Satz zur Handy-App)

**Interfaces:**
- Produces (HTTP, von Task 3 genutzt):
  - Anfrage: `Authorization: Bearer <supabase access_token>`, `Content-Type: application/json`, Body `{ files: { mimeType: string; base64: string }[] }`
  - 200 `{ ok: true, result: ReceiptResult, findings: Finding[], model: string }`
  - Fehler `{ ok: false, kind: 'unauthorized' | 'not_enabled' | 'bad_request' | 'quota' | 'config' | 'failed', message: string }` mit Status 401 / 403 / 400 / 429 / 503 / 502
  - `OPTIONS` → 204 mit CORS-Kopfzeilen
- `handleReceiptScan(input: { authHeader: string | null; body: unknown }, deps: { getUser: (jwt: string) => Promise<{ app_metadata?: Record<string, unknown> } | null>; analyze: typeof analyzeReceipt; now?: () => number }): Promise<{ status: number; json: object }>`

- [ ] **Step 1: Failing tests schreiben** (`handler.test.ts`, `analyze` und `getUser` als Fakes):
  - `ohne Bearer → 401 unauthorized`
  - `Nutzer ohne receipt_scan → 403 not_enabled` (Fake-User `{ app_metadata: {} }`)
  - `keine Dateien / 5 Dateien / falscher mimeType ('image/gif') → 400 bad_request`
  - `Base64 zusammen über 4_000_000 Zeichen → 400 bad_request`
  - `Erfolg → 200, json.result.total === 12.34, json.model === 'gemini-flash-lite-latest'`, und `analyze` bekommt genau die Dateien sowie `deadlineAt` ≤ jetzt + 80 000
  - `analyze wirft GeminiError(…, 'quota') → 429 kind 'quota'`, `'config' → 503`, `'failed' → 502`, unbekannter Fehler → 502 `'Die Auswertung ist fehlgeschlagen.'`
- [ ] **Step 2:** `npx vitest run app/api/receipt-scan` → FAIL (Modul fehlt)
- [ ] **Step 3: `handler.ts` umsetzen.** Erlaubte Typen sind `image/jpeg`, `image/png`, `image/webp` und `application/pdf`, höchstens 4 Dateien. Die Freischaltung prüft `hasReceiptScan` aus `utils/receiptScan/access.ts`. Das Ergebnis von `analyze` wird als `{ ...result, model }` zurückgegeben. `usage` wird nicht mitgeschickt.
- [ ] **Step 4: `route.ts`:** `export const maxDuration = 90`. `getUser` über `createClient(NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY).auth.getUser(jwt)` aus `@supabase/supabase-js`, das prüft das Token frisch beim Auth-Server. CORS-Kopfzeilen bei jeder Antwort: `Access-Control-Allow-Origin: https://localhost` (nur wenn `Origin` genau so lautet), `Access-Control-Allow-Headers: authorization, content-type`, `Access-Control-Allow-Methods: POST, OPTIONS`, `Vary: Origin`.
- [ ] **Step 5:** `npx vitest run app/api/receipt-scan` → PASS; `npm run lint -- app/api/receipt-scan` ohne Fehler; `npm run build` grün
- [ ] **Step 6: Datenschutz-Satz** ergänzen: „In der Handy-App wird ein Bon bei bestehender Internetverbindung ebenfalls über diesen Dienst ausgewertet. Ohne Verbindung, ohne Freischaltung oder wenn das Tageskontingent aufgebraucht ist, liest die App den Bon ausschließlich auf dem Gerät.“
- [ ] **Step 7: Commit** `feat(kassenbon): API-Route für die Handy-App (Gemini, ohne Speichern)`

### Task 2: Entscheidung Gemini oder Qwen (reine Logik)

Repo: `Cashflow-AndroidApp`.

**Files:**
- Create: `utils/receiptOnline/engineChoice.ts`
- Test: `utils/receiptOnline/engineChoice.test.ts`

**Interfaces:**
- Produces:
  - `type EngineKind = 'gemini' | 'qwen'`
  - `type EngineReason = 'offline' | 'disabled' | 'not_enabled' | 'quota' | 'no_session' | null`
  - `type EngineChoice = { kind: EngineKind; reason: EngineReason }`
  - `chooseEngine(s: { online: boolean; allowed: boolean; access: boolean | null; quotaUntil: number | null; simulateQuota: boolean; now: number }): EngineChoice`. `access === null` heißt „noch unbekannt“ und gilt als erlaubt, die Route entscheidet dann.
  - `nextQuotaReset(now: Date): Date`: nächste 00:00 Uhr in `America/Los_Angeles`
  - `reasonText(r: EngineReason, quotaUntil?: number | null): string | null`. Die Texte lauten: offline → „kein Internet“, disabled → „Online-Auswertung aus“, not_enabled → „Konto nicht freigeschaltet“, quota → „Kontingent leer bis HH:MM Uhr“ (deutsche Ortszeit), no_session → „nicht angemeldet“.
  - Speicher in localStorage (jeweils mit try/catch): `getQuotaUntil() / markQuotaExhausted(now: Date)` (Schlüssel `scan.geminiQuotaUntil`), `isOnlineAllowed() / setOnlineAllowed(b)` (`scan.onlineAllowed`, Standard `true`), `isQuotaSimulated() / setQuotaSimulated(b)` (`scan.simulateQuota`), `getAccess() / setAccess(b)` (`scan.geminiAccess`), dazu `useEngineChoice(): EngineChoice & { text: string | null }` (React-Hook, hört auf `online`/`offline`-Events und auf eine eigene Änderungs-Meldung)

- [ ] **Step 1: Failing tests:**
  - `online + erlaubt + kein Merker → { kind: 'gemini', reason: null }`
  - `offline → qwen/offline` (offline hat Vorrang vor allen anderen Gründen)
  - `allowed false → qwen/disabled`; `access false → qwen/not_enabled`; `access null → gemini`
  - `quotaUntil > now → qwen/quota`; `quotaUntil <= now → gemini`; `simulateQuota → qwen/quota`
  - `nextQuotaReset(new Date('2026-11-06T10:00:00Z')).toISOString() === '2026-11-07T08:00:00.000Z'` (PST)
  - `nextQuotaReset(new Date('2026-07-01T10:00:00Z')).toISOString() === '2026-07-02T07:00:00.000Z'` (PDT)
  - `nextQuotaReset(new Date('2026-11-07T07:59:00Z')).toISOString() === '2026-11-07T08:00:00.000Z'`
  - `reasonText('quota', Date.parse('2026-11-07T08:00:00Z')) === 'Kontingent leer bis 09:00 Uhr'`
- [ ] **Step 2:** `npx vitest run utils/receiptOnline/engineChoice` → FAIL
- [ ] **Step 3:** umsetzen. `nextQuotaReset` liest Datum und Uhrzeit in LA über `Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', … })`, nimmt den nächsten Kalendertag 00:00 und rechnet über den Versatz der Zeitzone (aus `formatToParts`) zurück in UTC.
- [ ] **Step 4:** Tests → PASS
- [ ] **Step 5: Commit** `feat(scan): Entscheidung Gemini oder Qwen mit Kontingent-Merker`

### Task 3: Online-Client für Gemini (über die Web-App)

**Files:**
- Create: `utils/receiptOnline/geminiClient.ts`
- Create: `utils/receiptOnline/prepareUpload.ts`
- Test: `utils/receiptOnline/geminiClient.test.ts`
- Modify: `utils/csp.ts` (Parameter `webAppUrl`), `app/layout.tsx:59-65` (übergibt `process.env.NEXT_PUBLIC_WEB_APP_URL`), `.env.local` (+ `NEXT_PUBLIC_WEB_APP_URL`)
- Modify: `utils/networkAudit.test.ts` (`ALLOWED_APP_FILES` + `'utils/receiptOnline/geminiClient.ts'`; erwartete Importeure von `supabaseRemote` um dieselbe Datei erweitern; CSP-Test erwartet die Web-Herkunft)

**Interfaces:**
- Consumes: HTTP-Vertrag aus Task 1; `withNetwork` (`utils/networkGate.ts`); `supabaseRemote` (`utils/supabaseRemote.ts`)
- Produces:
  - `prepareUpload(paths: string[]): Promise<{ mimeType: string; base64: string }[]>`: liest über `@capacitor/filesystem`, verkleinert Bilder per Canvas (1600 px, JPEG 0,8), gibt PDFs unverändert weiter. Es wirft `UploadTooLargeError`, wenn die Summe über 4 000 000 Zeichen liegt.
  - `type OnlineOutcome = { ok: true; result: { store: string | null; date: string | null; total: number | null; category: string | null; items: PendingItem[]; ok: boolean }; findings: Finding[]; model: string } | { ok: false; kind: 'offline' | 'no_session' | 'not_enabled' | 'quota' | 'too_large' | 'failed'; message: string }`
  - `analyzeOnline(imagePaths: string[], deps?: { fetch?: typeof fetch; getToken?: () => Promise<string | null>; prepare?: typeof prepareUpload; baseUrl?: string; timeoutMs?: number }): Promise<OnlineOutcome>`. Das Zeitlimit beträgt standardmäßig 90 000 ms. Die Funktion wirft nie, sondern liefert jeden Fehler als `ok: false`.
  - `getAccessToken(): Promise<string | null>`: holt in `withNetwork` `supabaseRemote.auth.getSession()` und ruft bei abgelaufenem Token (`expires_at*1000 < Date.now()+60_000`) `refreshSession()` auf.

- [ ] **Step 1: Failing tests** (Fake-`fetch`, Fake-`getToken`, Fake-`prepare`):
  - `200 → ok true`, das Ergebnis wird 1:1 übernommen, `model` steht drin, die Anfrage geht an `${baseUrl}/api/receipt-scan` mit `Authorization: Bearer t1`
  - `429 → kind 'quota'`; `403 → 'not_enabled'`; `401 → 'no_session'`; `502/503 → 'failed'`
  - `fetch wirft TypeError → kind 'offline'`; `Zeitlimit (AbortSignal) → 'failed'`
  - `getToken liefert null → 'no_session', fetch wird nicht aufgerufen`
  - `prepare wirft UploadTooLargeError → 'too_large', fetch wird nicht aufgerufen`
  - `fetch läuft innerhalb von withNetwork` (`isNetworkOpen()` ist im Fake-fetch `true`)
  - CSP: `buildConnectSrc({ supabaseUrl: 'https://x.supabase.co', webAppUrl: 'https://melinasbudgetplaner.vercel.app/' })` enthält `https://melinasbudgetplaner.vercel.app`
- [ ] **Step 2:** `npx vitest run utils/receiptOnline utils/networkAudit` → FAIL
- [ ] **Step 3:** `prepareUpload.ts` und `geminiClient.ts` umsetzen, CSP und Layout anpassen, `.env.local` ergänzen, Audit-Listen erweitern (mit Kommentar „Online-Bon-Auswertung, nur in withNetwork“)
- [ ] **Step 4:** Tests → PASS; `npm run test` komplett grün
- [ ] **Step 5: Commit** `feat(scan): Online-Client für die Gemini-Auswertung über die Web-App`

### Task 4: Einbau in die offenen Bons (Rückfall auf Qwen)

**Files:**
- Modify: `utils/localdb.ts:128-153`: `PendingReceiptRow` bekommt `engine: { kind: 'gemini' | 'qwen' | 'regex'; model: string | null; note: string | null } | null`. Es ist kein Index-Feld, deshalb gibt es keine neue Dexie-Version. Alte Zeilen ohne Feld gelten als `null`.
- Modify: `utils/receiptLlm/pendingReceipts.ts:219-313` (`beginPending` setzt `engine: null`; `evaluate`)
- Modify: `utils/receiptLlm/agentActivity.ts`: `Activity.engine: 'gemini' | 'qwen'`, `beginActivity(source, label, queued = 0, now = Date.now, engine: 'gemini' | 'qwen' = 'qwen')`, `activityText` beginnt mit `Gemini:` oder `Qwen:`
- Test: `utils/receiptLlm/pendingReceipts.test.ts`, `utils/receiptLlm/agentActivity.test.ts`

**Interfaces:**
- Consumes: `chooseEngine`, `useEngineChoice`-Speicherfunktionen (`getQuotaUntil`, `markQuotaExhausted`, `isOnlineAllowed`, `isQuotaSimulated`, `getAccess`, `setAccess`) aus Task 2; `analyzeOnline` aus Task 3
- Produces: `row.engine`, gelesen von Task 5

Ablauf in `evaluate(id)`, vor `checkAgentAvailable()`:
1. `choice = chooseEngine({ online: navigator.onLine, allowed: isOnlineAllowed(), access: getAccess(), quotaUntil: getQuotaUntil(), simulateQuota: isQuotaSimulated(), now: Date.now() })`
2. Wenn `gemini`: eine Activity mit `engine 'gemini'` anmelden (`endReading` erst danach, wie bei Qwen), dann `analyzeOnline(row.image_paths)`.
   - `ok` → `patch(status 'ready', result, findings, engine { kind 'gemini', model, note null }, message: result.ok ? null : 'Nicht alles erkannt — bitte prüfen.')`, `setAccess(true)`, fertig.
   - `quota` → `markQuotaExhausted(new Date())`; `not_enabled` → `setAccess(false)`. Danach gilt für alle Fehler: `note = reasonText(...)` oder `'Gemini nicht erreichbar'`, und es geht weiter mit Qwen (Schritt 3).
3. Der bisherige Qwen-Weg läuft unverändert. Er setzt zusätzlich `engine { kind 'qwen', model: Dateiname aus loadConfigStore().active.model.path ohne Endung, sonst 'Qwen', note }`. Fehlt Qwen, gilt `engine { kind 'regex', model: null, note }`.

- [ ] **Step 1: Failing tests** in `pendingReceipts.test.ts` (`vi.mock('../receiptOnline/geminiClient')` und `vi.mock('../receiptOnline/engineChoice')` mit steuerbaren Werten in `h`):
  - `online + Gemini ok → engine.kind 'gemini', result.total aus Gemini, runScanAgent nicht aufgerufen`
  - `Gemini 'offline'-Fehler → runScanAgent aufgerufen, engine { kind 'qwen', note 'Gemini nicht erreichbar' }` (Review Focus 1)
  - `Gemini 'quota' → markQuotaExhausted aufgerufen; zweiter Bon direkt danach ruft analyzeOnline nicht mehr auf` (Review Focus 4; die Fake-Speicherfunktion merkt sich den Wert)
  - `chooseEngine → qwen/offline → analyzeOnline nicht aufgerufen, engine.note 'kein Internet'`
  - `Gemini ok, aber Qwen nicht verfügbar → trotzdem gemini` und `Gemini Fehler + Qwen nicht verfügbar → engine.kind 'regex'`
  - `Bon während analyzeOnline verworfen → keine Zeile, kein Fehler` (Review Focus 5)
  - `agentActivity.test.ts`: `activityText` mit `engine 'gemini'` beginnt mit `Gemini: `; die bisherigen Tests bleiben unverändert grün (Standard `qwen`)
- [ ] **Step 2:** `npx vitest run utils/receiptLlm` → FAIL
- [ ] **Step 3:** umsetzen
- [ ] **Step 4:** `npm run test` → komplett grün
- [ ] **Step 5: Commit** `feat(scan): Bons zuerst mit Gemini, Rückfall auf Qwen lokal`

### Task 5: Anzeige und Schalter

**Files:**
- Create: `components/EngineBadge.tsx`
- Modify: `components/ReceiptScanView.tsx` (Abzeichen im Kopf; unter dem Agent-Feld die Zeile „gelesen mit Gemini Flash-Lite“ bzw. „lokal mit Qwen – kein Internet“ aus `row.engine`; die Texte „vom Agenten erkannt“ bleiben)
- Modify: `components/PendingReceiptTile.tsx` (kleiner Zusatz „Gemini“ / „Qwen“ / „einfach“ neben dem Status)
- Modify: `components/SettingsOverlay.tsx` (Schalter „Online-Auswertung (Gemini)“ mit Untertext „Bons werden mit Internet über Google Gemini gelesen, sonst auf dem Gerät“)
- Modify: `components/HarnessLabEntry.tsx` (Entwickler-Schalter „Gemini-Kontingent leer simulieren“)

**Interfaces:**
- Consumes: `useEngineChoice()` (Task 2), `row.engine` (Task 4), `setOnlineAllowed`, `setQuotaSimulated` (Task 2)
- Produces: `<EngineBadge choice={EngineChoice & { text: string | null }} />`. Es zeigt eine runde Pille (`rounded-full text-[11px] px-2 py-0.5`). Bei Gemini: `bg-primary/15 text-primary` mit Wolken-Icon (`lucide-react` `Cloud`) und dem Text „Online · Gemini“. Bei Qwen: `bg-muted text-muted-foreground`, Icon `Smartphone`, Text „Lokal · Qwen“ und darunter klein `text` (Grund).

- [ ] **Step 1:** umsetzen
- [ ] **Step 2:** `npm run lint` ohne neue Fehler, `npm run build` grün
- [ ] **Step 3:** Sichtprüfung im Browser (`npm run dev`): Abzeichen auf der Scan-Seite. Im DevTools-Offline-Modus wechselt es auf „Lokal · Qwen / kein Internet“, der Schalter „aus“ zeigt „Online-Auswertung aus“
- [ ] **Step 4: Commit** `feat(scan): Anzeige, welches Modell den Bon liest, und Schalter`

### Task 6: Ausliefern und am Handy testen

- [ ] **Step 1: Web:** Branch nach `main` mergen und über den Skill **push-web-app** live bringen. Prüfen: `curl -i -X OPTIONS https://melinasbudgetplaner.vercel.app/api/receipt-scan -H "Origin: https://localhost"` → 204 mit `Access-Control-Allow-Origin: https://localhost`
- [ ] **Step 2: Handy:** `docs/ARCHITEKTUR.md` anpassen („Netz nur an vier Stellen“: + Online-Bon-Auswertung, M00 / neues Modul `receiptOnline`). Branch nach `master` mergen. Handy per USB anschließen und über `npx cap run android` neue Version installieren (alternativ OTA mit **push-local-app**).
- [ ] **Step 3: Testmatrix am Handy** (Ergebnis je Zeile in diesen Plan eintragen):

| Fall | Erwartet |
|---|---|
| WLAN an, Bon scannen | Abzeichen „Online · Gemini“, Statuszeile „Gemini: …“, Bon „gelesen mit Gemini …“ in wenigen Sekunden |
| WLAN aus, mobile Daten an | wie oben |
| Flugmodus | „Lokal · Qwen – kein Internet“, Qwen wertet aus |
| Entwickler-Schalter „Kontingent leer simulieren“ | „Lokal · Qwen – Kontingent leer bis …“ |
| Schalter „Online-Auswertung“ aus | „Lokal · Qwen – Online-Auswertung aus“ |
| Während „Gemini: …“ in den Flugmodus | Bon fällt auf Qwen zurück, Hinweis „Gemini nicht erreichbar“ |
| Großes Foto aus der Galerie | Gemini nimmt es an (kein Fehler „zu groß“) |
| Bon als PDF per Teilen | Gemini liest das PDF |

- [ ] **Step 4:** Status in `plaene/UEBERSICHT.md` nachziehen, Commit `docs(plaene): hybride Bon-Auswertung ausgeliefert`
