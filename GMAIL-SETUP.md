# Connect Gmail (optional, per client, read-only)

What it does: a client opts in on the Gmail tab. Y-Axis reads their inbox read-only (scope gmail.readonly), finds application
confirmations and employer replies, and adds them to the record. The mail excerpt is the proof. Stages (Shortlisted, Interview,
Rejected, Offer) change only when an email clearly says so and matches ONE application by company. Anything unsure goes to
Needs review for staff. An "applied" email is matched to the extension capture so there is no duplicate.

An AI only classifies the email text and copies out company, role and one sentence. The server checks that the sentence and
company really are in the email. Emails that are not about the client's applications are dropped and not stored.

## One-time setup (owner)
1. Google Cloud console, new project. APIs and Services, Library: enable "Gmail API".
2. OAuth consent screen: External. App name, support email. Add the scope `.../auth/gmail.readonly`.
   Publishing status: Testing. Add each client's Gmail address under Test users.
3. Credentials, Create credentials, OAuth client ID, type Web application.
   Authorized redirect URI (exactly): `https://yaxis-status.onrender.com/api/p/gmail/callback`
4. In Render, Environment: add `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Redeploy. /api/health then shows gmail configured true.
   Never paste the secret in chat or in the repo.

## Limits
- In Testing status Google expires each test user's access after 7 days, so clients must press Connect Gmail again weekly, and only 100 test users are allowed.
- Staying connected longer needs the app published and verified by Google. gmail.readonly is a restricted scope, so that needs a verification review and usually a paid security assessment.
- Mail is read every 30 minutes and on "Read my mail now". The first read looks back 60 days.
- Disconnect removes Google access; the client can also delete the stored excerpts.
