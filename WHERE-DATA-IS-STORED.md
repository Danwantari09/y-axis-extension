# Where data is stored (today, all on this computer)

Folder: job-search-studio/data/ (git-ignored, nothing leaves the machine)
- profiles.json: each client's name, email, phone, resume text, skills, consent flags, plan. Portal sign-in username/password are PLAIN TEXT here (concept only; do not use real passwords).
- captures.json: every application capture (client, URL, time, trigger, company/role, duplicate flag, resume name + fingerprint).
- shots/: screenshots of the confirmation pages.
- resumes/<client>/: resume file copies, only when that client's resume-consent is ticked.
- proof/<client>/<capture>/: filed snapshot + receipt card per capture.
- receipts.json, emails.json: agent receipts and logged consultant emails (emails are SAMPLE).
- meta.json: counters.

Extension (Chrome): chrome.storage.local holds the chosen client, a retry queue if the server is offline, and an event log. Nothing is sent anywhere except to http://localhost:8000.
Backup: copy the data/ folder. Deleting a client = remove their entry in profiles.json and their folders under resumes/ and proof/.
Not stored: card numbers, OTPs, or passwords typed on career sites.
