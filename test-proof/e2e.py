"""End-to-end test of the Job Search Studio Capture extension in a real Chromium window.
Runs the server from a scratch copy (port 8000) so the real data/ folder is never touched."""
import json, os, shutil, subprocess, sys, time, urllib.request
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
JSS = os.path.join(HERE, "jss")
EXT = sys.argv[1]
PROFILE = os.path.join(HERE, "chrome-profile")
BASE = "http://localhost:8000"
results = []
srv = None


def ok(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("PASS " if cond else "FAIL ") + name + (" - " + detail if detail else ""), flush=True)


def start_server():
    global srv
    srv = subprocess.Popen([sys.executable, "server.py"], cwd=JSS, stdout=open(os.path.join(JSS, "srv.log"), "a"), stderr=subprocess.STDOUT)
    for _ in range(40):
        try:
            urllib.request.urlopen(BASE + "/api/health", timeout=1); return
        except Exception:
            time.sleep(0.25)
    raise SystemExit("server did not start")


def stop_server():
    srv.terminate(); srv.wait(5)


def caps():
    return json.loads(urllib.request.urlopen(BASE + "/api/captures").read())


def wait_new(n_before, secs=15):
    end = time.time() + secs
    while time.time() < end:
        c = caps()
        if len(c) > n_before:
            time.sleep(0.5); return caps()[n_before:]
        time.sleep(0.5)
    return []


def make_pdf(name):
    p = os.path.join(HERE, name)
    with open(p, "wb") as f:
        f.write(b"%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\nSolidWorks FEA GD&T Lean Six Sigma SAP\n")
    return p


def apply_demo(ctx, host, name, email, phone, pdf):
    pg = ctx.new_page()
    pg.goto(host + "/demo/job.html"); time.sleep(1.2)
    pg.click("a.btn"); pg.wait_for_selector("#full_name")
    pg.fill("#full_name", name); pg.fill("#email", email); pg.fill("#phone", phone)
    pg.fill("#loc", "Pune"); pg.select_option("#notice", label="30 days"); pg.fill("#exp", "4")
    if pdf: pg.set_input_files("#resume", pdf)
    pg.fill("#note", "Machine design is what I do."); pg.fill("#pw", "SuperSecret123!"); pg.check("#agree")
    time.sleep(1.5)   # let the debounced snapshot, pill and resume hashing finish
    pg.click("#submitbtn"); pg.wait_for_load_state()
    return pg


if os.path.exists(PROFILE): shutil.rmtree(PROFILE)
if os.path.exists(os.path.join(JSS, "data")): shutil.rmtree(os.path.join(JSS, "data"))
start_server()

with sync_playwright() as p:
    ctx = p.chromium.launch_persistent_context(PROFILE, headless=False, viewport={"width": 1200, "height": 800},
        args=["--disable-extensions-except=" + EXT, "--load-extension=" + EXT])
    sw = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event("serviceworker", timeout=15000)
    ext_id = sw.url.split("/")[2]
    ok("Extension loaded (service worker running)", ext_id, ext_id)

    # ---- setup page (options) ----
    op = ctx.new_page(); op.goto("chrome-extension://%s/options.html" % ext_id)
    op.fill("#tok", "test-token"); op.click("#save"); time.sleep(0.5)
    ok("Options page saves token + blocked list", "Saved" in op.inner_text("#msg"), op.input_value("#blocked").replace("\n", ","))

    # ---- popup (the const-reassignment bug would leave the client list empty) ----
    pp = ctx.new_page(); pp.goto("chrome-extension://%s/popup.html" % ext_id); time.sleep(1.5)
    opts = pp.eval_on_selector_all("#client option", "os => os.map(o => o.textContent)")
    ok("Popup loads client list after setup saved a backend URL", len(opts) >= 4, ", ".join(opts))
    pp.close()

    # ---- self-test page ----
    st = ctx.new_page(); st.goto("chrome-extension://%s/selftest.html" % ext_id); time.sleep(2.5)
    rows = st.eval_on_selector_all(".row", "rs => rs.map(r => [r.querySelector('.b').textContent, r.children[1].textContent])")
    bad = [r[1] for r in rows if r[0] != "OK" and r[1] != "A capture exists"]
    ok("Self-test rows green (except 'a capture exists' before any capture)", not bad, "; ".join(bad) or "%d rows" % len(rows))
    st.screenshot(path=os.path.join(HERE, "shot-selftest.png"), full_page=True)

    arjun_pdf = make_pdf("Arjun_Sample_resume.pdf"); plain_pdf = make_pdf("resume.pdf")

    # ---- S1: Arjun applies on demo portal, fully automatic ----
    n = len(caps())
    pg = apply_demo(ctx, BASE, "Arjun Sample", "arjun.sample@example.com", "+91 90000 10001", arjun_pdf)
    new = wait_new(n)
    c = new[0] if new else {}
    ok("S1 auto capture after submit (no click)", c.get("trigger") == "auto", c.get("id", "nothing captured"))
    ok("S1 filed under the right client (auto-detected)", c.get("clientId") == "c1", c.get("clientId", ""))
    ok("S1 screenshot saved and checked", c.get("screenshot") and os.path.exists(os.path.join(JSS, c["screenshot"])), str(c.get("shotCheck")))
    ok("S1 evidence: submit seen then confirmation", "then confirmation" in c.get("evidence", ""), c.get("evidence", ""))
    vals = json.dumps(c.get("fields", []))
    ok("S1 answers kept, password/csrf NOT stored", "Pune" in vals and "SuperSecret" not in vals and "demo-csrf" not in vals, "%d fields" % len(c.get("fields", [])))
    r = c.get("resume") or {}
    ok("S1 resume fingerprinted + copied (consent on)", r.get("sha256") and r.get("stored") is True, json.dumps({k: r.get(k) for k in ("name", "stored", "path")}))
    ok("S1 job meta read from page", (c.get("meta") or {}).get("company", "").startswith("Northwind"), json.dumps(c.get("meta")))
    pg.screenshot(path=os.path.join(HERE, "shot-s1-confirmation.png"))
    time.sleep(4)
    rc = json.loads(urllib.request.urlopen(BASE + "/api/receipts").read())
    rlist = rc if isinstance(rc, list) else list(rc.values()) if isinstance(rc, dict) else []
    ok("S1 receipt generated", any(x.get("captureId") == c.get("id") for x in rlist if isinstance(x, dict)), "%d receipts" % len(rlist))
    pg.close()

    # ---- S2: same application again within 10 min -> extension skips ----
    n = len(caps())
    pg = apply_demo(ctx, BASE, "Arjun Sample", "arjun.sample@example.com", "+91 90000 10001", arjun_pdf)
    new = wait_new(n, 8)
    ok("S2 duplicate within 10 min is not filed twice", not new, "%d new" % len(new)); pg.close()

    # ---- S3: Rohit (no resume consent) ----
    n = len(caps())
    pg = apply_demo(ctx, BASE, "Rohit Sample", "rohit.sample@example.com", "+91 90000 10003", plain_pdf)
    new = wait_new(n); c = new[0] if new else {}
    r = c.get("resume") or {}
    ok("S3 Rohit auto-detected", c.get("clientId") == "c3", c.get("clientId", "nothing"))
    ok("S3 no consent -> fingerprint only, no file copy", r.get("sha256") and r.get("stored") is False, r.get("note", "")); pg.close()

    # ---- S4: unknown person -> unassigned, never guessed ----
    n = len(caps())
    pg = apply_demo(ctx, BASE, "Zed Nobody", "zed@nowhere.invalid", "+1 555 0100 999", None)
    new = wait_new(n); c = new[0] if new else {}
    ok("S4 unknown applicant filed under unassigned", c.get("clientId") == "unassigned", c.get("clientId", "nothing")); pg.close()

    # ---- S5: only a first name -> pill asks instead of guessing ----
    pg = ctx.new_page(); pg.goto(BASE + "/demo/apply.html"); pg.fill("#full_name", "Meera"); pg.fill("#loc", "Pune"); time.sleep(2.5)
    pill = pg.inner_text("#jss-pill") if pg.query_selector("#jss-pill") else ""
    ok("S5 weak match: pill asks which client", "Which client" in pill, pill.replace("\n", " "))
    pg.screenshot(path=os.path.join(HERE, "shot-s5-pill.png")); pg.close()

    # ---- S6: blocked site (127.0.0.1) -> prompt, then manual capture ----
    n = len(caps())
    pg = apply_demo(ctx, "http://127.0.0.1:8000", "Meera Sample", "meera.sample@example.com", "+91 90000 10002", None)
    time.sleep(3)
    ok("S6 blocked site: nothing auto-filed", len(caps()) == n)
    rec = sw.evaluate("chrome.storage.local.get('recent').then(o => o.recent[0])")
    ok("S6 blocked site: client asked to capture by hand", rec and rec.get("trigger") == "blocked", json.dumps(rec)[:120])
    pg.screenshot(path=os.path.join(HERE, "shot-s6-blocked.png"))
    tid = sw.evaluate("chrome.tabs.query({url: 'http://127.0.0.1:8000/*'}).then(t => t[0].id)")
    pg.bring_to_front()
    sw.evaluate("(tid) => chrome.tabs.get(tid).then(async t => { let page; try { page = await chrome.tabs.sendMessage(tid, {type:'collectNow'}); } catch(e) { page = {fields:[], url:t.url, title:t.title}; } return capture(t, 'manual', page); })", tid)
    new = wait_new(n); c = new[0] if new else {}
    ok("S6 manual capture on blocked site saved for Meera", c.get("trigger") == "manual" and c.get("clientId") == "c2", "%s %s" % (c.get("clientId"), c.get("trigger"))); pg.close()

    # ---- S7: sensitive values never stored ----
    n = len(caps())
    pg = ctx.new_page(); pg.goto(BASE + "/testpages/conf.html"); time.sleep(3)
    ok("S7 page that still shows a form is NOT auto-captured (by design)", len(caps()) == n)
    pg.bring_to_front()
    tid = sw.evaluate("chrome.tabs.query({url: '%s/testpages/conf.html'}).then(t => t[0].id)" % BASE)
    sw.evaluate("(tid) => chrome.tabs.get(tid).then(async t => capture(t, 'manual', await chrome.tabs.sendMessage(tid, {type:'collectNow'})))", tid)
    new = wait_new(n); c = new[0] if new else {}
    vals = json.dumps(c.get("fields", []))
    leaks = [s for s in ("SuperSecret123", "4111111111111111", "abc123", "998877") if s in vals]
    ok("S7 test confirmation page captured", bool(c), c.get("id", "nothing"))
    sig = sw.evaluate("(tid) => chrome.storage.session.get('sig:' + tid).then(o => o['sig:' + tid] || null)", tid)
    ok("S7 hand capture read identity from the page; first-name-only match asks, not guesses", c.get("clientId") == "unassigned" and sig and "Arjun Sample" in sig.get("names", []), json.dumps(sig))
    ok("S7 no password / card / csrf / OTP stored", not leaks and c, "leaked: " + ",".join(leaks) if leaks else vals[:150]); pg.close()

    # ---- S7b: hand capture on a form filled without typing events (auto-detect never saw it) ----
    n = len(caps())
    pg = ctx.new_page(); pg.goto(BASE + "/testpages/noconfirm.html"); time.sleep(1.5)
    pg.evaluate("() => { n.value='Meera Sample'; e.value='meera.sample@example.com'; p.value='+91 90000 10002'; l.value='Pune'; }")
    pg.bring_to_front()
    tid = sw.evaluate("chrome.tabs.query({url: '%s/testpages/noconfirm.html'}).then(t => t[0].id)" % BASE)
    sw.evaluate("(tid) => chrome.tabs.get(tid).then(async t => capture(t, 'manual', await chrome.tabs.sendMessage(tid, {type:'collectNow'})))", tid)
    new = wait_new(n); c = new[0] if new else {}
    ok("S7b hand capture identifies client from the form it collects (Meera's email)", c.get("clientId") == "c2", c.get("clientId", "nothing")); pg.close()

    # ---- S8: submit without a confirmation page -> 'Submit clicked, unconfirmed' ----
    n = len(caps())
    pg = ctx.new_page(); pg.goto(BASE + "/testpages/noconfirm.html")
    pg.fill("#n", "Meera Sample"); pg.fill("#e", "meera.sample@example.com"); pg.fill("#p", "+91 90000 10002"); pg.fill("#l", "Pune"); time.sleep(1)
    pg.click("#go"); pg.wait_for_load_state()
    new = wait_new(n, 30); c = new[0] if new else {}
    ok("S8 unconfirmed submit filed after ~20 s", c.get("unconfirmed") is True, c.get("evidence", "nothing"))
    ok("S8 filed for Meera, query string stripped", c.get("clientId") == "c2" and "?" not in c.get("url", "?"), c.get("url", ""))
    pg.close()

    # ---- S9: a search form submit must NOT be filed ----
    n = len(caps())
    pg = ctx.new_page(); pg.set_content("x"); pg.goto(BASE + "/testpages/after.html")
    pg.evaluate("""() => { document.body.insertAdjacentHTML('beforeend', '<form action="after.html"><input name="q" aria-label="Search jobs"><button>Search</button></form>'); }""")
    pg.fill("input[name=q]", "engineer"); pg.click("form button"); pg.wait_for_load_state()
    time.sleep(24)
    ok("S9 search box submit is not filed as an application", len(caps()) == n, "%d new" % (len(caps()) - n)); pg.close()

    # ---- S10: unconfirmed submit, then person switches tab -> no wrong screenshot ----
    n = len(caps())
    pg = ctx.new_page(); pg.goto(BASE + "/testpages/noconfirm.html")
    pg.fill("#n", "Rohit Sample"); pg.fill("#e", "rohit.sample@example.com"); pg.fill("#p", "+91 90000 10003"); pg.fill("#l", "Delhi"); time.sleep(1)
    pg.click("#go"); pg.wait_for_load_state()
    other = ctx.new_page(); other.goto(BASE + "/index.html"); other.bring_to_front()
    new = wait_new(n, 30); c = new[0] if new else {}
    ok("S10 tab switched: filed without a wrong screenshot", c and not c.get("screenshot") and "not on screen" in c.get("evidence", ""), c.get("evidence", "nothing"))
    other.close(); pg.close()

    # ---- S11: server down -> queued in extension -> sent when back ----
    stop_server()
    # server is down, so its pages can't load: capture an in-memory page by hand instead
    pg = ctx.new_page(); pg.set_content("<title>Application received</title><h1>Application received</h1><p>Thanks Meera</p>")
    pg.bring_to_front()
    tid = sw.evaluate("chrome.tabs.query({active: true, currentWindow: true}).then(t => t[0].id)")
    sw.evaluate("(tid) => chrome.tabs.get(tid).then(t => capture(t, 'manual', {fields: [], url: 'https://offline.example/applied', title: 'Application received (offline test)'}))", tid)
    q = sw.evaluate("chrome.storage.local.get('queue').then(o => (o.queue || []).length)")
    ok("S11 server down: capture queued in the extension", q == 1, "queue=%s" % q)
    start_server(); n = len(caps())
    sw.evaluate("flushQueue()")
    new = wait_new(n); q2 = sw.evaluate("chrome.storage.local.get('queue').then(o => (o.queue || []).length)")
    ok("S11 server back: queued capture delivered", new and q2 == 0, "delivered=%d queue=%s" % (len(new), q2)); pg.close()

    # ---- portal isolation ----
    allc = caps()
    ok("Portal data: Arjun's entries only under c1", all(x["clientId"] == "c1" for x in allc if "arjun.sample@example.com" in json.dumps(x.get("fields", [])).lower()))
    st.reload(); time.sleep(2.5); st.screenshot(path=os.path.join(HERE, "shot-selftest-after.png"), full_page=True)
    log = st.inner_text("#log"); open(os.path.join(HERE, "ext-log.txt"), "w", encoding="utf-8").write(log)
    ctx.close()

stop_server()
print("\n%d/%d passed" % (sum(1 for r in results if r[1]), len(results)))
json.dump(results, open(os.path.join(HERE, "e2e-results.json"), "w"), indent=1)
