# Putting the client status app online

Two ways. Option A is free and quick (for a demo). Option B is a paid server (for real clients). Both are done by you, not us.

## Option A: Render free tier (demo)

What you get: a public https address like https://yaxis-status.onrender.com. Staff and clients open it from any laptop. The extension signs in to it.

### Steps
1. Put this folder at the root of a **private** GitHub repo. The `.env` file and `data/` are git-ignored, so keys stay out of the repo.
2. In Render: New > Blueprint > choose the repo. Render reads `render.yaml` and creates the web service and a free Postgres database.
3. When asked, fill the three secrets: `TELEGRAM_BOT_TOKEN`, `GEMINI_API_KEY`, `GROQ_API_KEY` (any can stay empty; the feature just stays off).
4. Wait for the build (about 5-10 minutes the first time, it installs Chromium for the proof PDFs).
5. Open the service's Environment tab and copy `STAFF_PASSWORD` (Render generated it). Staff user is `consultant`.
6. Open the address, then `/dashboard.html`, sign in as staff, create a client, as in Option B steps 6 to 8 below. The server address in the extension is filled in for you.
7. Telegram: the server registers its own webhook with Telegram at start-up (it uses the https address Render gives it). Nothing else to do. Check `/api/health`: `telegram.tokenSet` should be true.

### Telegram notifications
- A client opens the dashboard, Notifications tab, presses Link Telegram, taps the link and presses Start in Telegram. That links their chat to their account.
- They pick: every update, half-day summary (09:00 and 21:00 India time), daily summary (09:00 India time), or off. Telegram commands `/status` and `/stop` also work.
- Messages only repeat what is in the client's own record. Sample captures are labelled SAMPLE.
- Chat: a linked client can also just type questions to the bot. It uses the same engine as the dashboard Ask page (Gemini, then Groq, then rules; only the client's own record; "Not found in your record" when missing) and lists the records it used. Unlinked chats get only linking instructions. Asking for "proof" or "screenshot" sends the saved screenshot and proof PDF if the record has them. Update messages attach the screenshot too. Sample proofs are captioned SAMPLE.
- Real delivery to Telegram was not tested with a real chat by us (no chat was linked yet). It was tested against a stand-in Telegram server, and the bot token was checked as valid with Telegram.

### Free-tier limits (checked against https://render.com/docs/free)
- The web service sleeps after 15 minutes without traffic and takes about a minute to wake on the next visit.
- Its disk is wiped on every restart, redeploy and sleep. This build copies screenshots, proofs and resume copies into Postgres (once a minute) and puts them back at start-up, so they survive. A file made in the last minute before a sleep could be lost.
- The free Postgres database is deleted 30 days after it is created. Upgrade it, or export a backup before then (`pg_dump` with the connection string from the Render dashboard). Free databases are 1 GB.
- 750 free instance hours a month.
- **Summaries need the service awake.** A sleeping service cannot send the 09:00 or 21:00 summary. Use a free pinger (for example cron-job.org or UptimeRobot) to open this address every 10 minutes: `https://YOUR-SERVICE.onrender.com/api/cron/summaries?key=YOUR_CRON_SECRET` (the key is the `CRON_SECRET` value from Render's Environment tab). It keeps the service awake and sends any summary that is due. Without it, summaries go out only after something wakes the service, and then only the latest one is sent. "Every update" messages still wake the service, because Telegram and the extension both call it.
- Good for the interview demo. Not for real clients: the database expires, there are no automatic backups, and security is demo-grade (see Limits below).

## Staff accounts, passwords, phones (added in this version)
- **Per-person staff accounts.** The built-in admin is the STAFF_USER / STAFF_PASSWORD setting (on Render: user `consultant`, password in the service's Environment tab). Sign in as staff with it, open the Staff tab, and add one account per person (staff, or admin who can also manage staff). Each person signs in with their own username and password, and "logged by" on employer outcomes shows who did it. An admin can reset a password, deactivate someone (signs them out at once) or change their role. Keep the built-in admin as your recovery login.
- **Forgot password.** Clients: "Forgot password?" on the sign-in page sends a 6-digit code (valid 10 minutes, 5 tries) to their linked Telegram. A client without Telegram linked asks a consultant, who uses Reset password on the Clients table. Staff: an admin resets it on the Staff tab; if the built-in admin password is lost, change STAFF_PASSWORD in the server settings. There is no email sending in this build, so no reset-by-email.
- **Change password** is on the Account tab for clients and staff.
- **Phones.** The dashboard now has a phone layout: tabs scroll along the top, tables scroll sideways, forms are full width. Checked on a 390 px wide screen for client and staff pages.
- The extension has a red Y toolbar icon (version 0.11.0).

## Option B: your own server (VPS, Docker)

What you get: a hosted server where staff create client accounts, Y-Axis consultants install the extension (staff only), pick the client they are applying for, and each client's applications show only on that client's own dashboard.

Honest note: this build is demo-grade for security (see "Limits" at the end). It is fine to show and to run with a few trusted test clients. Do not put real clients' sensitive data on it until the limits are dealt with.

## What you need
1. A small server (VPS) with Docker and Docker Compose. Any Ubuntu VPS with 1 GB RAM or more works (DigitalOcean, Hetzner, AWS Lightsail, etc.). Costs a few dollars a month.
2. A domain or subdomain, for example status.yourdomain.com. Add a DNS "A" record pointing to the VPS's IP address.
3. Ports 80 and 443 open on the VPS firewall.

## Steps
1. Copy this project folder to the VPS (scp, or git). Do not copy the `data` folder.
2. On the VPS, inside the folder: `cp .env.example .env` then edit `.env`:
   - DOMAIN and PUBLIC_URL: your domain (PUBLIC_URL must start with https://).
   - POSTGRES_PASSWORD, SECRET_KEY: long random strings (`openssl rand -hex 32` makes one).
   - STAFF_USER and STAFF_PASSWORD: your staff login. The server refuses to start if the password is short or a default.
3. Start it: `docker compose up -d --build`
4. Wait about a minute. Caddy gets the HTTPS certificate by itself once DNS points at the server. Open `https://YOUR-DOMAIN/api/health`. It should show `"hosted": true`.
5. Open `https://YOUR-DOMAIN/dashboard.html`, sign in with the staff login, open "Create client".
6. Create a client (name, email, username). Tick the box that the client agreed to be recorded. A password is shown once. Send it to the client by a private channel.
7. A consultant signs in to the dashboard as staff, opens the Extension tab (or `https://YOUR-DOMAIN/extension.zip` while signed in as staff), unzips it, then in Chrome opens chrome://extensions, turns on Developer mode, clicks "Load unpacked" and picks the folder. In the setup page the consultant signs in with the staff login and picks the client in the popup ("Working on client"). Clients never get the extension.
8. The consultant applies for the client with that client chosen in the extension. Captures appear on the client's dashboard (the client signs in at the same dashboard address with their own username and password).

## Updating and stopping
- Update: copy new files, then `docker compose up -d --build`.
- Stop: `docker compose down` (data stays in volumes). `docker compose down -v` deletes all data.
- Backup the database: `docker compose exec db pg_dump -U yaxis yaxis > backup.sql`. Also back up the `appdata` volume (screenshots, proofs, resume copies).

## What still needs real work (not done by this build)
- Chrome Web Store: until the extension is published there, every consultant must use "Load unpacked" as in step 7. Publishing needs a Google developer account (one-time $5 fee) and a review of a few days. Once published, the install is one click and you stop serving extension.zip.
- Docker files were written but not built or run by us (no Docker on the build machine). The server itself, with Postgres, was tested locally. Expect to fix a small thing on first build.

## Limits (demo-grade security)
- No email verification, no "forgot password" email (staff reset passwords), no two-factor login.
- Login rate limiting is in memory and resets on restart.
- Data is stored as JSON documents in Postgres (read, change, write whole document). Fine for a handful of users, not for heavy load. The 12-table schema in the roadmap is not wired in.
- Screenshots, proofs and resume copies sit on a disk volume, not encrypted.
- No audit log, no automatic backups, no monitoring.
- The AI step (Ask page wording) uses Gemini then Groq only if their keys are set; otherwise it answers from rules. It only rewords what is in the client's record.
- Staff is one shared login, not individual staff accounts.
- The extension captures what a client types into job forms. Clients must be told this and agree (the Create client page records that you confirmed it). Check the legal side (consent, data protection law, e.g. India DPDP Act) before using real clients.
