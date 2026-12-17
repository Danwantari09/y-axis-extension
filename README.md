# Y-Axis Client Status (demo build, sample + real data)

Demo build of a proposed Y-Axis product. Local only. The Y-Axis logo is taken from y-axis.com; palette and font follow their public site.

Run: `python3 server.py` then open http://localhost:8000
Optional: put GEMINI_API_KEY (and GEMINI_MODEL) in .env. Without it, template mode is used.

Pages: index (overview), profile (client profile + resume), receipts (sample receipts + live captures),
chat (client chat), replies (replies inbox), agent (stall flag), ops (consultant view), client (case page).

Chrome extension: chrome://extensions, Developer mode, Load unpacked, pick the `extension` folder.
Captures go to data/ (git-ignored): captures.json, shots/, profiles.json, receipts.json.
Never captured: passwords, hidden/file fields, card/otp fields, cookies, session data, URL query strings.

## Proof library and work receipts

Every capture the Chrome extension files is stored under `data/proof/<client>/<capture-id>/` with:

- `confirmation.png` - the screenshot saved at the moment of capture
- `receipt.html` - a designed receipt card (receipt number, submitted values, resume match, client message draft, evidence, SHA-256 integrity of the stored capture)
- `receipt.pdf` - the same card rendered to PDF by the local Chrome
- `receipt.json` - the raw receipt and capture record

Open `receipts.html` (Proof Library) to browse them per client. Captures from the local demo page are labelled SAMPLE; captures from live sites are labelled REAL. Receipts are numbered JSS-<year>-<seq> (counter in `data/meta.json`). Run `python3 server.py migrate` once to file proofs for captures that predate this.

Receipts are written in template mode (plain keyword rules, honestly labelled) until a Gemini key is set in `.env`; the live LLM path is already wired and guarded, and the mode is printed on every receipt.

## Interview prep (v25)
Telegram: "I got an interview at Redbus as APM", /prep Redbus | APM, /share Company | Role | q1 ; q2. Dashboard: Interview prep tab.
Sources are labelled: client-shared (consent, anonymised), public review pages (Google Search grounding, each line with its link; no scraping), and AI-written general practice.
Staff can load SAMPLE demo questions from Needs review.

## Tests
Server and unit tests (start a throwaway hosted server on a free local port, from a temp copy):

    python -m unittest discover -s tests -v

Extension: `cd extension` then `node test.js`.

