# Y-Axis Application Capture

Chrome extension (Manifest V3) that records a job application for the client it was made for: the page, a
screenshot, the answers that went out, the resume that went with them, and a receipt number.

The version you have is in `manifest.json`, and the popup header shows it too. There is no separate "demo build":
this is the build that is served.

## Where it talks to

The server address is baked into the zip this server serves: download the extension from the dashboard's Extension
tab (or `/extension.zip` while signed in as staff) and it already points at that server. The copy in this repository
points at `http://localhost:8000`, which is only for running the server on the same machine.

## Install

1. Sign in to the dashboard as staff and open the Extension tab. Download the zip.
2. Unzip it. You get a folder called `y-axis-capture` with `manifest.json` directly inside.
3. Open `chrome://extensions`, switch on Developer mode, choose Load unpacked, pick that folder. Pin the icon.
4. Open the extension's setup page and sign in with the staff account. Then pick the client in the popup under
   "Working on client".

Icons are included (`icon16/32/48/128.png`).

## What it does, without a button press

1. On a page that carries one posting, it reads the role, the company and the place, and keeps the page text for
   the receipt. On a search or listing page it reads none of the job's facts: those pages hold many postings.
2. While the form is filled it keeps the visible answers and the resume file's name and fingerprint (never the
   file itself, unless resume storage is on for that client).
3. When the form is submitted it records that before the page changes.
4. When the site's own wording confirms the application ("Thank you for applying", "Your application has been
   submitted", "Application sent" and similar), it takes a screenshot and files the capture with a receipt.
5. A submit with no confirmation after 20 seconds is filed as unconfirmed, and only on a page that carries a job.

A capture the server already has is never filed twice: each attempt carries a key and a retry of that key is the
same capture. A later step of an application already on the board folds into it and says so.

## Files

- `background.js` — the service worker: capture, queue, sign-in checks, alarms.
- `content.js` — the page side: what a page is, what it says, the panel.
- `net.js` — the site's own response to an apply request, when there is one.
- `popup.html/js`, `options.html/js` — the popup and the setup page.
- `test.js`, `selftest.html` — the test harness. Not shipped in the zip.
