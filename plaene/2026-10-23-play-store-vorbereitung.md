# Play-Store-Vorbereitung (Datenschutz, Konto löschen, Console-Angaben, KI-Modell über Play) – Umsetzungsplan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Die Handy-App „Mein Cashflow“ erfüllt die Play-Store-Punkte 3 (Datenschutzerklärung), 4 (Konto löschen), 6 (Play-Console-Formulare) und 8 (Entwickler-Funktionen, KI-Modell für normale Nutzer). Bestehende Funktionen bleiben unverändert, es wird nur ergänzt.

**Architecture:**
- **Rechtstexte und Löschung:** Die Web-App (`Finanzprojekt-Faceover`, live auf `melinasbudgetplaner.vercel.app`) hat Datenschutzerklärung, Impressum und `deleteOwnAccount` bereits. Sie bekommt einen Abschnitt für die Handy-App, eine öffentliche Seite `/konto-loeschen` und einen Bearer-Token-Endpunkt `POST /api/account/delete`. Die Handy-App verlinkt die Seiten und ruft den Endpunkt auf.
- **KI-Modell:** Das Modell (Qwen3.5-4B Q4_K_M, ca. 2,7 GB) kommt per **Play Asset Delivery** als zwei On-Demand-Pakete. Das Limit liegt bei 1,5 GB je Paket. Ein nativer Baustein setzt die Teile nach dem Laden zu genau der Datei zusammen, die die App heute schon erwartet (`<externalFilesDir>/models/Qwen3.5-4B-Q4_K_M.gguf`). Danach gibt er die Pakete wieder frei. Die KI-Logik selbst bleibt unangetastet.

**Tech Stack:** Next.js 16 (statischer Export) + Capacitor 8 (Android, Java-Plugins), Vitest, Gradle/AGP 8.13 mit `com.android.asset-pack`, `com.google.android.play:asset-delivery:2.3.0`. Web: Next.js 16 Route Handler, Supabase Admin.

**Spec:** Die Play-Store-Prüfung vom 2026-10-23 in diesem Chat. Daraus fallen diese Punkte unter den Auftrag:
- **Punkt 3:** Datenschutzerklärung als öffentliche URL, in der App verlinkt.
- **Punkt 4:** Wer ein Konto hat, kann es in der App löschen und zusätzlich über eine Webseite ohne App.
- **Punkt 6:** Antworten für alle Pflichtformulare in der Play Console.
- **Punkt 8:** Entwickler-Funktionen nicht im Normalbetrieb zeigen und das lokale KI-Modell über Google Play ausliefern.

Vorgabe des Nutzers: Was gebaut wird, darf bestehende Funktionen nicht ändern.

## Global Constraints

- UI-Texte auf **Deutsch**, Du-Form, Stil wie die vorhandenen Einstellungen (`ledger-row`, `eyebrow`, `text-[11px] text-muted-foreground/70`). Keine Rohfarben, nur Theme-Variablen.
- Netzwerk nur über `withNetwork(...)` aus `utils/networkGate.ts`. Jeder neue Netz-Ort kommt in `ALLOWED_APP_FILES` (`utils/networkAudit.test.ts`), jeder neue Host in `buildConnectSrc` (`utils/csp.ts`).
- Web-Host: `https://melinasbudgetplaner.vercel.app` an **einer** Stelle als `WEB_BASE_URL` in `lib/legal.ts` (Handy-App).
- Modelldatei: Name `Qwen3.5-4B-Q4_K_M.gguf`, Ziel `context.getExternalFilesDir(null)/models/`. Das entspricht `DEFAULT_MODEL_PATH` in `utils/receiptLlm/harnessConfig.ts`, dieser Wert bleibt.
- Asset-Pakete heißen `qwen_part1` und `qwen_part2`, Auslieferung `on-demand`, je Paket höchstens 1,5 GB.
- Modell-Teile (`*.part`) kommen **nie** in Git: `.gitignore`-Eintrag `android/qwen_part*/src/main/assets/`.
- Web-Repo: `deleteAccountOfUser` darf **nicht** in einer `'use server'`-Datei liegen. Sonst wäre es eine von außen aufrufbare Action mit frei wählbarem Nutzer.
- Admin-Konto (`ADMIN_EMAIL`) kann sich nie selbst löschen, das gilt auch über den neuen Endpunkt.
- Commits enden mit `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Löschen ohne Internet:** Der Netz-Riegel ist zu oder das Gerät offline. Erwartet: klare Meldung „Ohne Internet kann das Konto nicht gelöscht werden.“, nichts wird lokal verändert. Test in Task 4.
2. **Abgelaufene Sitzung beim Löschen:** Der Endpunkt antwortet mit 401. Erwartet: Hinweis, sich neu anzumelden, keine Abmeldung und kein Datenverlust. Test in Task 4.
3. **Zu wenig Speicher beim Zusammensetzen** (2,7 GB Ziel + 2,7 GB Pakete): Erwartet wird ein Abbruch *vor* dem Schreiben mit verständlicher Meldung. Eine halbe Datei bleibt nie liegen, also erst `.tmp` schreiben und dann umbenennen. Test in Task 6 (Java-Logik `ModelAssembler` als reine Klasse mit JUnit).
4. **Heutige Installation (seitengeladen, Modell per Kabel):** Die Datei existiert schon. Erwartet: Der Bereich zeigt „KI-Modell vorhanden“, es gibt keinen Download-Knopf und keinen Play-Aufruf. Test in Task 7.
5. **Mobilfunk statt WLAN:** Bei über 200 MB setzt Play `WAITING_FOR_WIFI`. Erwartet: Bestätigungsdialog von Play einmal anbieten, sonst Hinweis „Wartet auf WLAN“. Test in Task 7 (Statusabbildung).

---

## Teil A – Web-Repo `C:\Anton\Finanzprojekt-Faceover` (eigener Worktree von `main`)

### Task 1: Datenschutzerklärung um die Handy-App ergänzen, öffentliche Seite „Konto löschen“

**Files:**
- Modify: `app/datenschutz/page.tsx` (neuer Abschnitt „Handy-App ‚Mein Cashflow‘“ vor „Deine Rechte“)
- Modify: `lib/legal/operator.ts` (`PRIVACY_VERSION = '2026-11'`, `PRIVACY_DATE` = Tag der Umsetzung)
- Create: `app/konto-loeschen/page.tsx`
- Test: `e2e/legal-pages.spec.ts` (neu)

**Interfaces:**
- Produces: öffentliche URLs `/datenschutz`, `/impressum`, `/konto-loeschen` (ohne Login, ohne Middleware, weil der Matcher nur Server Actions und `/api` erfasst)

- [ ] **Step 1: Failing E2E-Test schreiben.** `e2e/legal-pages.spec.ts`: Ohne Login liefern `/konto-loeschen` und `/datenschutz` den Status 200. `/konto-loeschen` enthält „Mein Cashflow“, „Einstellungen“ und einen `mailto:`-Link. `/datenschutz` enthält „Handy-App“, „ML Kit“ und „Google Play“.
- [ ] **Step 2:** `npx playwright test e2e/legal-pages.spec.ts` → FAIL (404 bzw. Text fehlt)
- [ ] **Step 3: Abschnitt Handy-App** in `app/datenschutz/page.tsx`, inhaltlich genau diese Punkte:
  - Daten liegen lokal auf dem Gerät (IndexedDB). Ohne Anmeldung verlässt nichts das Gerät.
  - Optionaler Abgleich mit Supabase nach Anmeldung (dieselben Kategorien wie im Web).
  - Geteilte Einkäufe: Der verknüpfte Freund sieht den geteilten Anteil.
  - Kassenbon-Texterkennung mit Google ML Kit auf dem Gerät. Bilder werden nicht hochgeladen. ML Kit sendet laut Google technische Diagnosedaten an Google: Gerätemodell, Android-Version, App-Version, Leistungswerte, eine Kennung pro Installation.
  - KI-Auswertung (Qwen) läuft vollständig auf dem Gerät. Das Modell wird über Google Play geladen.
  - App-Updates: Abruf von `raw.githubusercontent.com` / `cdn.jsdelivr.net` (IP-Adresse beim Anbieter), nur auf Knopfdruck.
  - Löschen: Konto in der App (Einstellungen → Daten → Konto löschen) oder über `/konto-loeschen`. Lokale Daten werden durch Deinstallation entfernt.
- [ ] **Step 4: `app/konto-loeschen/page.tsx`** mit `LegalPage` (eyebrow „Rechtliches“, Titel „Konto löschen – Mein Cashflow“). Drei Wege:
  - in der Handy-App,
  - in der Web-App nach Anmeldung (Einstellungen → Konto löschen),
  - per E-Mail an `OPERATOR.email`, Antwort binnen 30 Tagen.

  Dazu: Was gelöscht wird (alle Einträge, Bon-Artikel, Bonbilder, Freundschaft und Teilungen, Konto). Und was bleibt: anonymisierte Zählung genutzter Einladungscodes.
- [ ] **Step 5:** Test → PASS. Außerdem `npm run build` grün.
- [ ] **Step 6: Commit** `feat(legal): Datenschutz für die Handy-App, öffentliche Seite Konto löschen`

### Task 2: Endpunkt `POST /api/account/delete` (Bearer-Token) für die Handy-App

**Files:**
- Create: `lib/accountDeletionFlow.ts` (ohne `'use server'`)
- Modify: `app/actions/account.ts` (ruft nur noch den Flow auf)
- Create: `app/api/account/delete/route.ts`
- Test: `lib/accountDeletionFlow.test.ts`, `app/api/account/delete/route.test.ts`

**Interfaces:**
- Produces: `deleteAccountOfUser(user: { id: string; email: string | null }, confirmEmail: string): Promise<{ success: true } | { success: false; error: string; status: 400 | 403 | 500 }>`. Darin steht exakt die heutige Logik von `deleteOwnAccount` ab der E-Mail-Prüfung (Admin-Sperre, Bonbilder, `wipeUserRows`, Einlösungen, `auth.admin.deleteUser`).
- Produces HTTP:
  - Anfrage: `POST /api/account/delete`, Header `Authorization: Bearer <access_token>`, Body `{ "confirmEmail": string }`.
  - Antwort: `200 {success:true}` | `401 {error}` | `400/403/500 {error}`.
  - CORS: `Access-Control-Allow-Origin: https://localhost` (Capacitor-Ursprung), `OPTIONS` beantwortet mit 204, erlaubte Header `authorization, content-type`.

- [ ] **Step 1: Failing Tests.**
  - Flow, gemocktes `supabaseAdmin`:
    - Falsche E-Mail ergibt `status 400`, und es wird nichts gelöscht.
    - `ADMIN_EMAIL` ergibt `status 403`.
    - Erfolg ruft `wipeUserRows` vor `auth.admin.deleteUser` auf.
  - Route:
    - Ohne Header kommt 401.
    - Bei `supabaseAdmin.auth.getUser(token)` mit Fehler kommt 401.
    - Gültiges Token plus korrekte E-Mail ergibt 200, und der Flow bekommt die User-ID **aus dem Token**, nie aus dem Body.
    - `OPTIONS` liefert 204 mit CORS-Header.
- [ ] **Step 2:** `npx vitest run lib/accountDeletionFlow.test.ts app/api/account/delete` → FAIL
- [ ] **Step 3:** Flow nach `lib/accountDeletionFlow.ts` verschieben, `deleteOwnAccount` delegiert dorthin (Fehlertexte unverändert). Route Handler mit `export async function POST` / `OPTIONS` bauen.
- [ ] **Step 4:** Tests → PASS. `npx vitest run` gesamt grün, `npm run build` grün.
- [ ] **Step 5: Commit** `feat(account): Löschen per Bearer-Token für die Handy-App`

> Ausrollen von Teil A (Push auf `main` = Vercel-Deploy) erst nach Freigabe durch den Nutzer, mit Skill `push-web-app`.

---

## Teil B – Handy-App (dieser Worktree)

### Task 3: Abschnitt „Rechtliches“ in den Einstellungen

**Files:**
- Create: `lib/legal.ts`
- Create: `components/LegalSection.tsx`
- Modify: `components/SettingsOverlay.tsx` (nach dem Block „Farbschema“ als letzter Abschnitt einbinden)
- Test: `lib/legal.test.ts`

**Interfaces:**
- Produces:
  - `WEB_BASE_URL = 'https://melinasbudgetplaner.vercel.app'`
  - `LEGAL_LINKS: ReadonlyArray<{ label: string; href: string }>` mit den Labels „Datenschutzerklärung“, „Impressum“ und „Konto löschen (ohne App)“, jeweils `WEB_BASE_URL` plus `/datenschutz`, `/impressum`, `/konto-loeschen`.

- [ ] **Step 1: Failing Test.** Alle `href` beginnen mit `https://melinasbudgetplaner.vercel.app/`, und die drei Pfade sind enthalten.
- [ ] **Step 2:** `npm run test -- lib/legal.test.ts` → FAIL
- [ ] **Step 3:** `lib/legal.ts` anlegen. `LegalSection` zeigt die Links als `<a target="_blank" rel="noopener">` in `ledger-row`-Zeilen. Capacitor öffnet fremde Hosts im System-Browser, also kein Netz-Zugriff der App selbst. Darunter steht der Satz „Deine Daten bleiben auf dem Gerät, solange du nicht abgleichst.“
- [ ] **Step 4:** Test → PASS, außerdem `npm run test` gesamt (Netz-Audit bleibt grün, Links sind kein `fetch`).
- [ ] **Step 5: Commit** `feat(settings): Rechtliches mit Datenschutz, Impressum, Konto löschen`

### Task 4: „Konto löschen“ in der App

**Files:**
- Create: `utils/accountDelete.ts`
- Modify: `components/SyncSection.tsx` (Knopf „Konto löschen“ nur, wenn `syncStatus.account` gesetzt ist, unter dem Abmelden-Knopf)
- Create: `components/DeleteAccountDialog.tsx`
- Modify: `utils/csp.ts` (`WEB_BASE_URL`-Origin in `connect-src`), `utils/networkAudit.test.ts` (`'utils/accountDelete.ts'` erlauben)
- Test: `utils/accountDelete.test.ts`

**Interfaces:**
- Consumes: `POST /api/account/delete` (Task 2), `WEB_BASE_URL` (Task 3), `signOutOfSync()` (`utils/sync.ts`), `withNetwork` / `gatedFetch` (`utils/networkGate.ts`), `supabaseRemote.auth.getSession()`
- Produces: `deleteSyncAccount(confirmEmail: string): Promise<{ status: 'deleted' } | { status: 'offline' } | { status: 'login-required' } | { status: 'error'; message: string }>`

- [ ] **Step 1: Failing Tests**, gemockte Session und gemocktes `fetch`:
  - `navigator.onLine === false` → `offline`, kein `fetch`.
  - Keine Session → `login-required`.
  - 401 → `login-required` und **kein** `signOutOfSync`.
  - 400 mit `{error:'Die eingegebene E-Mail …'}` → `error` mit genau diesem Text.
  - 200 → `deleted`, und `signOutOfSync` wurde aufgerufen.
  - Body ist `{"confirmEmail":"<eingabe>"}`, Header `Authorization: Bearer <token>`.
- [ ] **Step 2:** `npm run test -- utils/accountDelete.test.ts` → FAIL
- [ ] **Step 3:** `deleteSyncAccount` umsetzen.
- [ ] **Step 4:** `DeleteAccountDialog` bauen:
  - Titel „Konto löschen?“
  - Text „Dein Online-Konto und alle abgeglichenen Daten werden endgültig gelöscht. Die Daten auf diesem Handy bleiben, bis du die App deinstallierst.“
  - E-Mail-Eingabe als Bestätigung, roter Knopf über Theme-Variable `--chart-neg-heavy`.
  - Meldungen je Status:
    - `offline`: „Ohne Internet kann das Konto nicht gelöscht werden.“
    - `login-required`: „Bitte melde dich erneut an und versuche es dann noch einmal.“
    - `deleted`: „Dein Konto wurde gelöscht.“
- [ ] **Step 5:** `npm run test` gesamt → PASS (inklusive Netz-Audit und CSP-Test)
- [ ] **Step 6: Commit** `feat(sync): Konto löschen aus der App`

### Task 5: Entwickler-Funktionen nur nach Freischaltung zeigen

**Files:**
- Create: `utils/devUnlock.ts`
- Modify: `components/SettingsOverlay.tsx` (Zeile „Web-Stand“ zählt Tipps; `<HarnessLabEntry />` nur bei `isDevUnlocked()`)
- Test: `utils/devUnlock.test.ts`

**Interfaces:**
- Produces:
  - `isDevUnlocked(): boolean`, wahr bei localStorage-Schlüssel `devUnlocked === '1'` **oder** wenn `isDevModeOn()` schon an ist. Damit verliert das heutige Handy nichts.
  - `registerDevTap(now: number): boolean`, gibt `true` beim 7. Tipp innerhalb von 3000 ms zurück und setzt dann den Schlüssel.

- [ ] **Step 1: Failing Tests.**
  - 6 Tipps → `false`.
  - 7 Tipps in 3 s → `true` und `isDevUnlocked()`.
  - 7 Tipps mit Pause über 3 s → `false`.
  - Bei `isDevModeOn() === true` ohne Schlüssel ist `isDevUnlocked()` `true`.
  - Werfender localStorage → `false`, kein Absturz.
- [ ] **Step 2:** → FAIL
- [ ] **Step 3:** Umsetzen. Beim Freischalten erscheint der Hinweis „Entwickler-Optionen freigeschaltet“. Das KI-Protokoll (`AgentProtocolEntry`) bleibt für alle sichtbar.
- [ ] **Step 4:** → PASS, `npm run test` gesamt grün
- [ ] **Step 5: Commit** `feat(settings): Modell-Labor erst nach Freischaltung`

### Task 6: KI-Modell als Play-Asset-Pakete und nativer Baustein zum Zusammensetzen

**Files:**
- Create: `android/qwen_part1/build.gradle`, `android/qwen_part2/build.gradle` (je `plugins { id 'com.android.asset-pack' }`, `assetPack { packName = "qwen_partN"; dynamicDelivery { deliveryType = "on-demand" } }`)
- Modify: `android/settings.gradle` (`include ':qwen_part1', ':qwen_part2'`; bleibt bei `npx cap sync` erhalten, weil nur `capacitor.settings.gradle` neu geschrieben wird)
- Modify: `android/app/build.gradle` (`assetPacks = [":qwen_part1", ":qwen_part2"]`, `implementation "com.google.android.play:asset-delivery:2.3.0"`)
- Create: `scripts/prepare-model-packs.mjs`
- Create: `android/app/src/main/res/raw/model_pack.json` (wird vom Skript geschrieben und eingecheckt)
- Create: `android/app/src/main/java/de/anton/cashflow/ModelAssembler.java` (reine Logik ohne Android-Abhängigkeit)
- Create: `android/app/src/main/java/de/anton/cashflow/ModelPackPlugin.java`
- Modify: `android/app/src/main/java/de/anton/cashflow/MainActivity.java` (`registerPlugin(ModelPackPlugin.class)`)
- Modify: `.gitignore` (`android/qwen_part*/src/main/assets/`)
- Test: `android/app/src/test/java/de/anton/cashflow/ModelAssemblerTest.java`

**Interfaces:**
- Skript: `node scripts/prepare-model-packs.mjs <pfad-zur.gguf>`
  - Teilt die Datei bytegenau in zwei Hälften: `android/qwen_part1/src/main/assets/models/qwen.part1` und `…/qwen_part2/…/qwen.part2`.
  - Schreibt `model_pack.json`: `{ "fileName": "Qwen3.5-4B-Q4_K_M.gguf", "totalBytes": n, "sha256": "…", "parts": [{ "pack": "qwen_part1", "path": "models/qwen.part1", "bytes": n1 }, { "pack": "qwen_part2", … }] }`
  - Bricht ab, wenn ein Teil größer als 1 500 000 000 Bytes ist.
- `ModelAssembler.assemble(List<File> parts, File target, long totalBytes, String sha256, long freeBytes) throws AssembleException`:
  - Prüft zuerst `freeBytes >= totalBytes + 64 MB`, sonst gibt es eine `AssembleException("Zu wenig Speicher: … GB frei, … GB nötig")`.
  - Schreibt nach `target + ".tmp"`, prüft dann Größe und SHA-256 und benennt erst danach um.
  - Bei jedem Fehler wird `.tmp` gelöscht.
- Plugin `ModelPack` (JS-Name), Methoden:
  - `getState()` → `{ fileReady: boolean, path: string, packs: Record<string, string /* AssetPackStatus-Name */>, bytesDownloaded: number, totalBytes: number }`
  - `download()` → startet `assetPackManager.fetch(["qwen_part1","qwen_part2"])`
  - `confirmCellular()` → `showConfirmationDialog`
  - `assemble()` → läuft im Hintergrund-Thread. Nach Erfolg folgt `removePack` für beide Pakete.
  - Event `progress` mit denselben Feldern wie `getState`.
  - `fileReady` = Zieldatei existiert und Größe == `totalBytes`.

- [ ] **Step 1: Failing JUnit-Tests** für `ModelAssembler`, mit Temp-Dateien und kleinen Testbytes:
  - Zwei Teile ergeben eine Zieldatei gleich der Verkettung, `.tmp` ist weg.
  - Falsche SHA-256 → Exception, weder Ziel noch `.tmp` existieren.
  - `freeBytes` zu klein → Exception mit „Zu wenig Speicher“, es wird keine Datei angelegt.
- [ ] **Step 2:** `cd android && ./gradlew :app:testDebugUnitTest --tests de.anton.cashflow.ModelAssemblerTest` → FAIL
- [ ] **Step 3:** `ModelAssembler` umsetzen → Tests PASS
- [ ] **Step 4:** Gradle-Module, Skript und Plugin anlegen. `node scripts/prepare-model-packs.mjs <gguf>` mit der echten Datei laufen lassen. Der Nutzer liefert den Pfad, liegt die Datei nur auf dem Handy: `adb pull /sdcard/Android/data/de.anton.cashflow/files/models/Qwen3.5-4B-Q4_K_M.gguf`.
- [ ] **Step 5:** `./gradlew :app:bundleDebug` → AAB enthält `qwen_part1/` und `qwen_part2/` (Prüfung mit `unzip -l app-debug.aab | grep qwen`). Außerdem muss `./gradlew :app:assembleDebug` (heutige APK) weiter gelingen.
- [ ] **Step 6: Commit** `feat(android): KI-Modell als Play-Asset-Pakete mit sicherem Zusammensetzen` (ohne `.part`-Dateien; `git status` prüfen)

### Task 7: Bereich „KI für Kassenbons“ in den Einstellungen

**Files:**
- Create: `utils/modelPack.ts`
- Create: `components/ModelDownloadSection.tsx`
- Modify: `components/SettingsOverlay.tsx` (im Block „Daten“ nach der Diagnose, nur bei `isScanAvailable()`)
- Modify: `utils/receiptLlm/scanAgent.ts:34` (Meldung bei fehlender Modelldatei um „Du kannst es unter Einstellungen → KI für Kassenbons laden.“ ergänzen; Logik unverändert)
- Test: `utils/modelPack.test.ts`

**Interfaces:**
- Consumes: Plugin `ModelPack` (Task 6)
- Produces:
  - `type ModelView = { kind: 'ready' } | { kind: 'unsupported' } | { kind: 'idle' } | { kind: 'downloading'; percent: number } | { kind: 'waiting-wifi' } | { kind: 'confirm' } | { kind: 'assembling' } | { kind: 'failed'; message: string }`
  - `toModelView(state: ModelPackState | null): ModelView` (rein, getestet)
  - `loadModelState(): Promise<ModelPackState | null>` (`null`, wenn das Plugin fehlt)
  - `startModelDownload()`, `confirmCellular()`, `assembleModel()`

- [ ] **Step 1: Failing Tests für `toModelView`.**
  - `null` → `unsupported`.
  - `fileReady` → `ready`, auch wenn die Pakete `FAILED` melden. Das ist der Fall der heutigen Installation.
  - Ein Paket `DOWNLOADING` mit 1/4 der Bytes → `downloading` mit `percent 25`.
  - `WAITING_FOR_WIFI` → `waiting-wifi`.
  - `REQUIRES_USER_CONFIRMATION` → `confirm`.
  - Beide `COMPLETED` → `assembling`.
  - `FAILED` → `failed`.
  - Alle `NOT_INSTALLED` → `idle`.
- [ ] **Step 2:** `npm run test -- utils/modelPack.test.ts` → FAIL
- [ ] **Step 3:** Umsetzen. Die Oberfläche zeigt je Zustand:
  - `idle`: Knopf „Herunterladen (ca. 2,7 GB, WLAN empfohlen)“.
  - `downloading`: Fortschrittsbalken.
  - `waiting-wifi`: Knopf „Über Mobilfunk laden“ (`confirmCellular`).
  - `assembling`: „Wird eingerichtet …“. Startet `assembleModel()` automatisch.
  - `ready`: „KI-Modell vorhanden“.
  - `unsupported`: Bereich ausgeblendet.
- [ ] **Step 4:** `npm run test` gesamt → PASS, `npm run build` grün
- [ ] **Step 5: Commit** `feat(settings): KI-Modell über Google Play laden`

### Task 8: Antworten für die Play-Console-Formulare (Punkt 6)

**Files:**
- Create: `docs/play-store/play-console-angaben.md`

- [ ] **Step 1:** Je Formular die fertige Antwort plus einen Satz Begründung mit Fundstelle im Code eintragen:
  - **Datensicherheit:** Gesammelt nur bei Abgleich: E-Mail (Konto), „Sonstige Finanzinformationen“ (Einträge), Einkaufsverlauf (Bon-Artikel). Zweck App-Funktion, verschlüsselt übertragen, Löschung möglich. Zusätzlich ML Kit: App-Info und Leistung (Diagnose), Geräte-/Installationskennung, Zweck Analyse/Diagnose durch Google, nicht weitergegeben. Kein Tracking, keine Werbung. Löschlink `/konto-loeschen`.
  - **Altersfreigabe (IARC):** keine Gewalt, kein Glücksspiel, keine Nutzerkommunikation außer dem Teilen mit *einem* verknüpften Freund. Das muss ehrlich als „Nutzer können Inhalte teilen“ angegeben werden.
  - **Zielgruppe:** ab 18. **Werbung:** nein. **Finanzfunktionen:** „Persönliche Finanzverwaltung / Budget“, kein Geldverkehr. **Gesundheit:** keine. **Behörden-App / Nachrichten-App:** nein.
  - **Vordergrunddienst `dataSync`:** Begründung „lokale Dateiverarbeitung: Auswertung eines Kassenbons auf dem Gerät, nutzerausgelöst, mit sichtbarer Benachrichtigung“. Dazu ein Drehbuch für das 30-Sekunden-Video.
  - **App-Zugriff:** Hinweis, dass die App ohne Login voll nutzbar ist. Testzugang für den Abgleich wird vom Nutzer angelegt (Zugangsdaten **nicht** ins Repo).
  - **EU-Händlerstatus:** „Kein Händler“.
- [ ] **Step 2: Commit** `docs(play-store): Antworten für die Play-Console-Formulare`

### Task 9: Gesamtprüfung auf dem Handy

- [ ] **Step 1:** `npm run test`, `npm run lint`, `npm run build` → alles grün
- [ ] **Step 2:** APK wie gewohnt bauen und installieren. Prüfen:
  - „Rechtliches“-Links öffnen den Browser.
  - Modell-Labor erst nach 7 Tipps sichtbar, auf dem heutigen Handy dank aktivem Entwicklermodus sofort.
  - „KI-Modell vorhanden“ wird angezeigt.
  - Die Bon-Auswertung läuft wie vorher.
- [ ] **Step 3:** Asset-Delivery lokal testen mit `bundletool build-apks --local-testing --bundle app-debug.aab` und `bundletool install-apks`. Den Download von bundletool (GitHub, google/bundletool) vorher mit dem Nutzer bestätigen. Dazu ein Testgerät oder Emulator **ohne** vorhandene Modelldatei: Download, Zusammensetzen, Bon-Auswertung.
- [ ] **Step 4:** Konto löschen mit einem Wegwerf-Testkonto: Konto weg, in Supabase keine Zeilen mehr, Handy abgemeldet, lokale Daten noch da.
- [ ] **Step 5:** `UEBERSICHT.md` im Web-Repo auf den Stand bringen. Danach Auslieferung auf Nachfrage: Web mit `push-web-app`, Handy-Web-Teil mit `push-local-app`. Die nativen Teile (Tasks 6/7) brauchen eine neue APK bzw. später das AAB im Play Store.

---

**Nicht in diesem Plan:** Store-Paket mit Upload-Schlüssel und Release-Signatur (Punkt 5), Store-Eintrag mit Bildern (Punkt 7), Entwicklerkonto und 12-Tester-Phase (Punkte 1/2). Das sind eigene Schritte. Für Task 9 Step 3 reicht ein Debug-AAB.
