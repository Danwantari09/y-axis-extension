# Two-person real test (REAL career sites, REAL captures)

Setup (once)
1. Run `python3 server.py` in this folder. Open http://localhost:8000/profile.html
2. Person A: pick the existing client or "+ New profile". Fill name, EMAIL, PHONE (with country code), resume text, tick both consent boxes, Save.
3. Person B: choose "+ New profile", fill the same fields with B's own email and phone. Save. (Auto-detect needs email or phone on file.)
4. Chrome: chrome://extensions > Developer mode > Load unpacked > the `extension` folder. Open the extension popup > "Self-test" page: every row should be green, including "Auto-attribution matches a known email" and "Unknown person is NOT filed to a client".

Per person (repeat for A, then B), on a real career site
1. Open a job page and start the application. Fill the form with THAT person's email/phone. Expect: pill appears bottom-right and names the client it detected. If it says "pick a client", tap the right one (it never guesses on low confidence).
2. Upload the resume in the form. Expect: pill/toast notes the resume file seen. If the client's resume-consent box is ticked, a copy is stored; if not, only name + fingerprint.
3. Submit. Expect: toast "Captured". Without a real confirmation page it is labelled "Submit clicked, unconfirmed", never "Submitted".
4. Open http://localhost:8000/portal.html?client=<id>. Expect: the application appears under that client only, with screenshot, URL, time and resume version. Check B's entry is NOT in A's portal, and the reverse.
5. Same job twice within 10 minutes: expect one entry (duplicate marked).

Fail signs to report: wrong client on an entry, entry under "unassigned" although the email matched, pill missing on a site (note the site name).
Sites the extension has been tested on: the local test pages only. Real sites are untested until you try them; note which ones work.
