# Y-Axis Agent Work Board - deploy package

Self-contained FastAPI + single-page-app demo. No database; state is one JSON file.

## 1. Contents
- `app.py` - the whole backend (FastAPI) and the one process to run
- `ui.html` - the single-page front end, served by app.py at `/`
- `resumedata.py` - structured per-person resume content + PDF renderer (imported by app.py)
- `data.json` - seed state: jobs, 3 people (1 real + 2 SAMPLE), applications, cards, profiles
- `resumes/` - per-person base PDFs + tailored PDFs referenced by data.json
- `shots/` - proof/preview images referenced by data.json
- `telegram_bridge.py` - OPTIONAL: Telegram client/consultant chat bridge (needs TELEGRAM_BOT_TOKEN)
- `screenshots/` - what each screen should look like (reference for the embed)
- `.env.example`, `requirements.txt`, `render.yaml`

## 2. Runtime / build / start
- Python 3.10+, FastAPI + uvicorn (server-rendered shell + vanilla JS SPA; no static build step, no Node)
- Build: `pip install -r requirements.txt && playwright install --with-deps chromium`
  (Playwright + Chromium are required for live form scans, fills and JS-heavy job pages. On Render use a native environment, not Docker-slim without deps.)
- Start: `python3 app.py` (binds `0.0.0.0:$PORT`, default 8002)
- Everything is server-side; the only "static" assets are served by the app itself (`/shots/{name}`, `/resumes/{name}`).

## 3. Storage and env vars
- Storage: `data.json` in the app directory (read on boot, rewritten on every change). On Render's free tier the filesystem is EPHEMERAL - state resets on redeploy/restart. For persistence attach a Render Disk and set the working copy there, or accept ephemeral for the demo. `shots/`, `resumes/`, `vids/` are written at runtime the same way.
- Env vars: `GEMINI_API_KEY` (required for intake chat, field mapping, job scraping, resume tailor), `DEMO_KEY` (required: gates all pages/APIs), `TELEGRAM_BOT_TOKEN` + `BOARD_APP_URL` (optional bridge), `PORT` (Render-provided).

## 4. Routes
Pages (all gated: `?key=$DEMO_KEY` once, then cookie):
- `/` - the whole SPA (tabs: Board, Jobs, Answer cards, Profiles, Intake interview)
API (same key gate):
- `GET /api/state` - full board state (jobs, clients, applications, cards, eligibility, runs)
- `POST /api/apply` `{job_id, client_ids}` - start gated apply runs
- `POST /api/card/answer` `{card_id, answer}` - answer an answer card (saves to profile)
- `POST /api/intake` `{client_id, message, history}` - intake interview chat
- `POST /api/review` `{review_id, approve}` - consultant review approve/reject
- `POST /api/tailor` `{job_id, client_id, mode}` / `POST /api/tailor_all` `{job_id}` - JD-tailored resume (light|strong)
- `POST /api/resume/review` `{job_id, client_id, approve, mode}` - approve/reject a tailored resume
- `POST /api/preflight` `{job_id, client_id, refresh}` - live read-only form scan (fields, values, sources, screenshot)
- `POST /api/jobprepare` `{job_id, refresh}` - scan + prepare a job's question set for its eligible group
- `POST /api/jobs/scrape` `{urls}` - job links scraper: reads live postings, adds them as jobs
- `POST /api/field/edit` `{job_id, client_id, label, value}` - edit any scanned answer (saves to profile)
- `POST /api/jobconnect` `{job_id}` - request account connection for sign-in sites
- `GET /shots/{name}`, `GET /resumes/{name}` - proof images / PDF files
- `POST /api/resume/upload` - replace a person's base resume PDF
PATH PREFIX: yes, the block can live under `/board`. All front-end calls are relative, so mounting the FastAPI app with `app.mount("/board", board_app)` (Starlette strips the prefix) works unchanged. The demo gate cookie is set on the first `?key=` hit.

## 5. Screens / components (see screenshots/)
- `qa-01-board.png` - Board: state lanes (Ready / Filling now / Review before submit / Waiting on answer / Needs a human) with proof cards
- `qa-15-jobs-scrapebox.png` - Jobs: "Add jobs by link" scraper box, country tabs (India pack / UAE pack), role-family sections, AGENT APPLY tags
- `qa-16-meesho-grouped.png` - Job card: eligible group, not-grouped reasons, inline extra-question card, gated per-person Start + group Apply-for-all
- `qa-03-jobs-uae.png` - UAE country tab
- `qa-17-humanapply.png` - HUMAN APPLY marking (JazzHR/captcha sites)
- `qa-18-scraped-job.png` - a job added by the scraper
- `qa-19-field-edit.png` - Details: live scan table with per-field edit links + real page preview
- `qa-09-details-scan.png` / `qa-10-resume-variants.png` - Details + tailor variants (LIGHT/STRONG, before/after diff, Approve/Reject)
- `qa-04-cards.png` - Answer cards tab
- `qa-05-profiles-jump.png` - Profiles: jump-to nav, per-person resume section
- `qa-14-intake-chat.png` - Intake interview chat
Style: self-contained CSS in ui.html (off-white cards, Y-Axis red #b3452e accents, serif headings). Re-skin by editing the <style> block; structure and classes are flat and small.

## Embedding as a block in the existing Render app
Option A (separate service, fastest): deploy this package as its own Render web service and link or iframe it as a block. The `?key=` link opens the full board.
Option B (in-process): `pip install` the same requirements in the host app, then `from fastapi import FastAPI; app.mount("/board", board_app)` where `board_app` is `app` from this package's app.py. Keep `DEMO_KEY` set in the host env. No front-end changes needed (all paths relative).
NOTE: matching the host site's EXACT look needs its stylesheet/components - the block ships its own CSS (see above). Swap the <style> block in ui.html for the host's tokens to blend it in.
