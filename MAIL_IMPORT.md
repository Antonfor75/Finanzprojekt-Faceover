# Rechnungen per Mail: Einrichtung

Die Web-App schaut täglich in dein Gmail-Postfach, merkt sich, welche Mails nach Rechnungen aussehen, und hält sie für die Handy-App bereit. Das Postfach wird nur gelesen. Es wird nichts verschoben, gelöscht oder als gelesen markiert.

Die Funktion ist nur für dein eigenes Konto freigeschaltet.

## Einrichtung

1. **App-Passwort bei Google anlegen**
   - Im Google-Konto die Zwei-Faktor-Anmeldung einschalten (falls noch nicht aktiv).
   - Unter „App-Passwörter“ ein neues Passwort mit dem Namen „Cashflow-Rechnungen“ anlegen und die 16 Zeichen notieren.
   - In Gmail unter Einstellungen, „Weiterleitung und POP/IMAP“, prüfen, dass IMAP aktiviert ist.
2. **Vercel-Umgebungsvariablen setzen** (im Vercel-Dashboard, nicht im Chat)
   - `MAIL_SECRET_KEY`: ein neuer Schlüssel, erzeugt mit `openssl rand -hex 32`
   - `MAIL_IMPORT_ENABLED`: `1`
   - Danach neu ausrollen.
3. **Datenbank-Tabellen anlegen:** `node scripts/apply-0015-mail-inbox.mjs`
   (Vorher zur Probe: `node scripts/apply-0015-mail-inbox.mjs --dry-run`. Das rollt alles zurück.)
4. **Konto freischalten:** `node scripts/enable-mail-import.mjs <deine-mail>`
   (Bereits gesetzte Freischaltungen wie der Bon-Scan bleiben erhalten.)
5. **Postfach verbinden:** `npx tsx scripts/mail-connect.ts`
   Das Skript fragt in deinem Terminal nach der Anmeldung der Web-App und nach Gmail-Adresse und App-Passwort. Passwörter erscheinen beim Tippen nicht. Mit `--url <adresse>` lässt sich eine andere Web-Adresse angeben (Standard: `https://melinasbudgetplaner.vercel.app`).

Die Skripte laufen mit den Zugangsdaten aus der lokalen `.env`.

## Notschalter

- **Alles stoppen:** In Vercel `MAIL_IMPORT_ENABLED` auf etwas anderes als `1` setzen oder löschen und neu ausrollen. Alle Routen antworten dann mit „abgeschaltet“, der tägliche Lauf tut nichts.
- **Nur dein Konto abschalten:** `node scripts/enable-mail-import.mjs <deine-mail> --off`

## App-Passwort widerrufen

Im Google-Konto unter „App-Passwörter“ das Passwort „Cashflow-Rechnungen“ entfernen. Ab dann kommt niemand mehr mit dem gespeicherten Passwort ins Postfach. Zum Neu-Verbinden ein neues App-Passwort anlegen und Schritt 5 wiederholen.

## Was gespeichert wird

Gespeichert werden nur **Merker**: Absender, Betreff, Datum, Ordner, Mail-Kennung und Status (offen, abgeschlossen, zu groß, nicht gefunden). Abgeschlossene Merker werden nach 90 Tagen gelöscht.

Zusätzlich liegt dein App-Passwort **verschlüsselt** (AES-256-GCM, Schlüssel nur in Vercel) in der Datenbank, nie im Klartext.

## Was nicht gespeichert wird

Nie gespeichert und nie in Logs geschrieben werden Mailtext, Anhänge (PDF, Bilder) und Rohquelle. Beim Abholen durch die Handy-App wird der Inhalt direkt aus Gmail gelesen, ans Handy geschickt und dort ausgewertet.
