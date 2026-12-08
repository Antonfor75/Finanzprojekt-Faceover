-- Rechnungen per Mail, Stufe 1 (Server): Merker für Mails, die wie eine Rechnung aussehen.
-- Der Server liest das Postfach des Nutzers per IMAP und merkt sich NUR Verweise (Nachrichten-ID,
-- Ordner, UID, Absender, Betreff, Zeit) — nie Mailinhalt, nie Anhänge. Das PDF holt später die
-- Handy-App selbst über eine Route nach.
--
-- Alle vier Tabellen haben RLS ohne jede Policy: Clients (anon, authenticated) sehen und ändern nichts.
-- Zugriff nur über die Service-Rolle in den Routen (die umgeht RLS). So kann auch das verschlüsselte
-- Postfach-Passwort (password_enc) nie über die Supabase-Client-API gelesen werden.
-- Keine Fremdschlüssel auf auth.users (Konvention der übrigen Tabellen).

-- Verbindung zum Postfach (ein Postfach je Nutzer). Das Passwort liegt nur verschlüsselt.
CREATE TABLE IF NOT EXISTS "mail_connection" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"imap_host" text NOT NULL,
	"imap_port" integer NOT NULL,
	"username" text NOT NULL,
	"password_enc" text NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"last_scan_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
-- Wasserstand je Ordner: bis zu welcher UID schon gelesen wurde. uidvalidity als Text, weil imapflow es als bigint liefert.
CREATE TABLE IF NOT EXISTS "mail_scan_state" (
	"user_id" uuid NOT NULL,
	"folder" text NOT NULL,
	"uidvalidity" text NOT NULL,
	"last_uid" bigint NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_scan_state_pkey" PRIMARY KEY ("user_id", "folder")
);
--> statement-breakpoint
-- Gemerkte Rechnungs-Mails (nur Verweise). status: offen -> abgeschlossen (Handy hat das PDF geholt)
-- oder zu_gross / nicht_gefunden (nicht abholbar).
CREATE TABLE IF NOT EXISTS "mail_inbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"message_id" text NOT NULL,
	"folder" text NOT NULL,
	"uid" bigint NOT NULL,
	"uidvalidity" text NOT NULL,
	"from_address" text NOT NULL,
	"from_name" text,
	"subject" text,
	"received_at" timestamp with time zone NOT NULL,
	"has_pdf" boolean NOT NULL,
	"matched_rule" text NOT NULL,
	"status" text DEFAULT 'offen' NOT NULL,
	"fetch_attempts" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now(),
	"completed_at" timestamp with time zone,
	CONSTRAINT "mail_inbox_matched_rule_check" CHECK ("matched_rule" IN ('absender', 'pdf', 'betreff')),
	CONSTRAINT "mail_inbox_status_check" CHECK ("status" IN ('offen', 'abgeschlossen', 'zu_gross', 'nicht_gefunden')),
	CONSTRAINT "mail_inbox_user_message_unique" UNIQUE ("user_id", "message_id")
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "mail_inbox_user_status_idx" ON "mail_inbox" ("user_id", "status");
--> statement-breakpoint
-- Bekannte Rechnungs-Absender je Nutzer (Muster wie '@paypal.de'). source: start (Vorgabe), qwen (gelernt), nutzer.
CREATE TABLE IF NOT EXISTS "mail_senders" (
	"user_id" uuid NOT NULL,
	"pattern" text NOT NULL,
	"label" text,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_senders_pkey" PRIMARY KEY ("user_id", "pattern"),
	CONSTRAINT "mail_senders_source_check" CHECK ("source" IN ('start', 'qwen', 'nutzer'))
);
--> statement-breakpoint
-- RLS an, bewusst KEINE Policies (siehe Kopf): nur die Service-Rolle kommt heran.
ALTER TABLE "mail_connection" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_scan_state" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_inbox" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "mail_senders" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Zweites Schloss neben RLS: Supabase gibt neuen public-Tabellen per Standardrechten Zugriff für anon und
-- authenticated. Hier nehmen wir ihn weg; die Service-Rolle (Besitzer-Rechte) bleibt unberührt.
REVOKE ALL ON "mail_connection", "mail_scan_state", "mail_inbox", "mail_senders" FROM anon, authenticated;
