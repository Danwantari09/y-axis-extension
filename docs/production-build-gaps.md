# Y-Axis platform: gaps and the production build

Working document for the platform at `yaxis-status.onrender.com` (repo `Danwantari/yaxis-client-status`).
The earlier 26-item audit lived only in a scratch download that no longer exists; this file keeps the
decisions that have to survive into the production build, plus the gaps confirmed since.

## Production build: the six LLM cost cuts

Decided 16 Dec 2026. These go into the build for the company, **not** into this demo. The demo stays as
it is: no change to the model calls, the receipt writer, the screenshot check, or caching.

Measured today on the demo: one capture = 2 model calls, ~2,700-3,000 input tokens and ~500-600 output,
about **Rs0.36 per capture** at published Gemini Flash rates. The six cuts below bring that to roughly
**Rs0.16 per capture**, a saving of about 55%.

Do them in this order, each verified live on a real capture before the next:

1. **Screenshot check off the model.** The extension is already on the page, so read the confirmation
   from the DOM: confirmation text, success banner, reference or application ID. Rules only. Keep the
   same visible outcome for the client, and keep a manual flag for a capture where no confirmation text
   was found, so nothing is silently marked done. Touches the extension, so it needs its own version.
   Saves the vision call: ~1,610 input tokens per capture.
2. **Client message in the receipt becomes a template** with slots: name, role, company, matched, gaps,
   next step. The model stops writing it. Output roughly halves for that call.
3. **JD requirements extracted by rules**: bullets, numbered lines, "requirements" and "must have"
   sections. The model only judges matched or not. This is the biggest input block, so measure the
   receipt call before and after.
4. **Cache keyed by JD URL**: reuse the requirement extraction and the receipt for the same job. Also
   key the tailored resume on client plus JD, so pressing the button twice does not re-run it.
5. **Ask assistant: a lookup table** for the record questions it already answers by rule, so the model
   is only called for genuinely general questions.
6. **Gmail stage reading by keyword rules** (applied, interview, offer, rejected) instead of a model
   call per email, with anything unclear left for staff review.

Order matters: 1 and 3 remove the two largest input blocks; 2 and 4 cut the rest; 5 and 6 are separate
paths that only matter once Gmail is connected.

## What the demo does now (16 Dec 2026)

- **Proof that cannot be faked.** A confirmation only counts on the job's own site. Mail, search and
  error pages are refused by host and by page heading, and the role no longer falls back to whatever
  heading the confirmation page had. A refused capture waits in the staff Needs review queue with the
  reason and is never shown to a client. The same-host rule applies only when a job page was recorded
  in that tab, so a company's own careers site is not refused.
- **Resume on the client view.** Each application shows the file that was sent, downloadable where a
  copy was stored, and says plainly where it was not captured.
- **A next step per application**, with the date it is due, derived from the record only.
- **Tailored resume per job in the portal**: built from the resume that was sent, with the exact
  before/after of every line that changed. Guards: whole lines only, no line that starts in lower case,
  the same numbers, and every product, tool and name kept. If nothing can be reworded safely it says so
  instead of producing a file identical to what was sent.
- **Staff can set a client's password** from the client row, so a client locked out of their dashboard
  is not blocked on a Telegram code or on the user.
- **Role reading**: Naukri's single-quoted "you have successfully applied to X", the job ad's own page
  text, and page titles of the shape "Role at Company" / "Role - Company" / "Company careers: Role".
- **Extension 0.20.5**: unconfirmed captures force a screenshot and go loud when one cannot be taken;
  the popup lists held captures and sends them on demand.
- **Extension 0.21.0**: one row per application (a repeat confirmation for the same tab, page and role
  inside 30 s is dropped before it is written), an unconfirmed submit is shown as "Not submitted" and kept
  off the client view, quiet by default with an x on every notice, one-press Remove on a review row.
- **Extension 0.22.0**: one-click applies. `net.js` runs in the page's own world and watches the request
  the site makes when Apply is pressed (fetch and XHR), keeping only the method, host, path, HTTP status
  and ids whose own key says they are ids (jobId, resumeId ...). Never a request body, never a query
  string, never a typed value. A 2xx to an apply-shaped request confirms the application on its own, and
  the page's own change (button turns to Applied, success toast, thank-you page) is the second signal.
  Each capture records which confirmed it: network, state, or both. A click with neither signal stays
  "Not submitted".

## Data quality the production build must fix

- **Every captured application is written twice.** The extension fires a confirmation capture and then a
  second one seconds later; the server keeps both and marks the second `duplicateOf` the first
  (server.py, save_capture). Every count skips the duplicate, so the client view is right, but the
  table holds roughly two rows per application: One client has 27 rows for 12 applications. The
  production build should stop the second write at the source rather than marking it after the fact.
- **Junk from non-job pages used to be counted.** Eleven of That client's rows were captured on a
  mail.google.com page and counted as applications until the proof rule went live on 16 Dec. Refused
  rows now sit in Needs review and are never shown to a client.
- **The platform only knows what the extension captured.** That client's Y-Axis status letter lists 20
  employers for 08-15 Dec; 10 match a stored application, 10 have no row at all, and every row he has
  is dated 15 Dec. Applications made where the extension was not running are simply absent. A
  reconciliation view that puts a letter's rows next to the captures would answer this in one screen.

## Gaps still open

1. **Client login.** The stored password for the real client account is rejected. The new Set password
   box on the staff row fixes it when the user sets one; his vault entry for that login is stale and
   should be updated at the same time.
2. **Role not read on one capture.** One Garena row still has no role because no job page text was
   saved with it. Staff can type the role on the capture; the client should not see "job title not
   read" for long.
3. **Gmail connect** is built but off until Google OAuth keys exist.
4. **Telegram notifications** show no recent sends, so the notification path has not been exercised.
5. **Free-tier rate limits.** The Gemini key returns 429 under repeated calls; the portal retries three
   times and falls back to Groq. On a paid key this disappears.
6. **The work board** (yaxis-work-board.onrender.com) is stale and is deliberately out of the demo path.
