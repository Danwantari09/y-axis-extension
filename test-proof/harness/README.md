# The browser harness

Walks the real journeys with the real extension in a real Chromium, against a scratch copy of this
platform and a stand-in career site. It never touches the live record: it copies the repo to
`/tmp/yax-h/app`, deletes that copy's `data/`, and runs its own server on port 8811 and its own site
on 8899.

Why it exists: Chrome 137 and later refuse `--load-extension` in Chrome-branded builds, so the
extension cannot be loaded by hand into a stock Chrome for a test. Playwright's own Chromium still
honours it, which is why this runs on Playwright's Chromium and not on `/usr/bin/google-chrome`.

## Run it

    npm i playwright && npx playwright install chromium
    xvfb-run -a node test-proof/harness/run.mjs

A display is needed: the extension needs a headed browser (`headless: false` under Xvfb).
`YAX_REPO` and `YAX_APP` override the repo path and the scratch copy.

Exit code 0 means every check passed. Screenshots and `results.json` land in `out/`, next to the
script when it runs from `test-proof/harness`.

## What it covers

- C1 the setup page signs the extension in, and stores a consultant account, not a client one
- C2 the popup lists the server's clients and remembers the one picked
- A1-A5 a form apply on the stand-in site: filed with no click, filed to the picked client, evidence
  names the submit then the confirmation, the screenshot passes the server's own check, the uploaded
  resume is fingerprinted and stored, the job is named from the page, a receipt is written, and the
  popup shows the capture
- B1-B2 a one-click apply with no form at all: still filed, role filled, confirmed by the site's own
  2xx, screenshot usable
- C3-C4 popup sign-out clears the account, and signing in again restores it
- C6 one press on the site's Extension tab signs the extension in
- D the client record shows the applications just filed

Two defects this harness found on its first runs, both fixed in 0.22.8: the role was taken from a
"Why this role?" textarea (a sentence became the job title), and the screenshot crop was so tight
that the server's own check refused the proof as too small.
