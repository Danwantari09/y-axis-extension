"""Smoke and regression tests for the fixes on fix/critical-issues.

Run from the repository root:   python -m unittest discover -s tests -v

The server tests start server.py in hosted mode (HOSTED=1, no DATABASE_URL, so documents are files) on a free
local port, from a throwaway copy of the repository, so nothing is written into this checkout. Every login,
password and key is generated here at random; nothing real is used.
"""
import base64, hashlib
import json
import os
import secrets
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, ROOT)


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class Server:
    def __init__(self):
        self.dir = tempfile.mkdtemp(prefix="yaxis-test-")
        shutil.copytree(ROOT, os.path.join(self.dir, "app"),
                        ignore=shutil.ignore_patterns(".git", ".env", ".env.*", "data", "__pycache__", "workboard", "test-proof", "*.zip"))
        self.app = os.path.join(self.dir, "app")
        self.port = free_port()
        self.base = "http://127.0.0.1:%d" % self.port
        self.staff_user = "admin-" + secrets.token_hex(3)
        self.staff_pw = secrets.token_urlsafe(18)
        self.secret = secrets.token_hex(32)
        env = dict(os.environ, HOSTED="1", PORT=str(self.port), BIND_HOST="127.0.0.1", PUBLIC_URL=self.base,
                   STAFF_USER=self.staff_user, STAFF_PASSWORD=self.staff_pw, SECRET_KEY=self.secret,
                   CRON_SECRET=secrets.token_hex(16), DATABASE_URL="", GEMINI_API_KEY="", GROQ_API_KEY="",
                   XAI_API_KEY="", TELEGRAM_BOT_TOKEN="", YAX_CHROME=os.path.join(self.dir, "no-chrome"))
        self.log = open(os.path.join(self.dir, "server.log"), "wb")
        self.proc = subprocess.Popen([sys.executable, "-u", "server.py"], cwd=self.app, env=env,
                                     stdout=self.log, stderr=subprocess.STDOUT)
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                urllib.request.urlopen(self.base + "/api/health", timeout=2).read()
                return
            except Exception:
                if self.proc.poll() is not None:
                    break
                time.sleep(0.3)
        self.stop()
        raise RuntimeError("server did not start; see " + os.path.join(self.dir, "server.log"))

    def stop(self):
        if self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.log.close()

    def req(self, method, path, body=None, token=None, headers=None, raw=None):
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        h = {"Content-Type": "application/json", "Accept": "application/json"}
        if token:
            h["Authorization"] = "Bearer " + token
        h.update(headers or {})
        r = urllib.request.Request(self.base + path, data=data, method=method, headers=h)
        try:
            with urllib.request.urlopen(r, timeout=30) as resp:
                txt = resp.read().decode("utf-8", "replace")
                return resp.status, _json(txt), dict(resp.headers)
        except urllib.error.HTTPError as e:
            try:
                txt = e.read().decode("utf-8", "replace")
            except OSError:
                txt = ""        # a refused upload closes the connection before the body is read
            return e.code, _json(txt), dict(e.headers)


def _json(txt):
    try:
        return json.loads(txt)
    except ValueError:
        return {"_text": txt[:200]}


class HostedServerTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.s = Server()
        st, j, _ = cls.s.req("POST", "/api/p/login", {"kind": "staff", "username": cls.s.staff_user, "password": cls.s.staff_pw})
        assert st == 200, (st, j)
        cls.admin = j["token"]

    @classmethod
    def tearDownClass(cls):
        cls.s.stop()
        shutil.rmtree(cls.s.dir, ignore_errors=True)

    # ---- files that must never be served ----
    def test_private_files_are_not_served(self):
        for path in ("/.env", "/.env.example", "/server.py", "/cap_portal.py", "/data/profiles.json",
                     "/data/secret.key", "/workboard/app.py", "/docs/production-build-gaps.md"):
            st, _, _ = self.s.req("GET", path)
            self.assertEqual(st, 404, path)

    # ---- body size limits ----
    def test_public_login_refuses_a_large_body(self):
        st, _, _ = self.s.req("POST", "/api/p/login", raw=b"{" + b" " * (70 * 1024) + b"}")
        self.assertEqual(st, 413)

    def test_any_post_refuses_a_body_over_the_limit(self):
        # the header alone is enough: the server must refuse before reading anything
        sock = socket.create_connection(("127.0.0.1", self.s.port), timeout=10)
        try:
            sock.sendall(("POST /api/ext/clients HTTP/1.1\r\nHost: x\r\nContent-Type: application/json\r\n"
                          "Content-Length: %d\r\n\r\n{}" % (26 * 1024 * 1024)).encode())
            first = sock.recv(64).decode("latin-1")
        finally:
            sock.close()
        self.assertIn(" 413 ", first)

    # ---- CORS ----
    def test_cors_only_for_the_extension(self):
        _, _, h = self.s.req("GET", "/api/health", headers={"Origin": "https://evil.example"})
        self.assertNotIn("Access-Control-Allow-Origin", h)
        _, _, h = self.s.req("GET", "/api/health", headers={"Origin": "chrome-extension://abcdef"})
        self.assertEqual(h.get("Access-Control-Allow-Origin"), "chrome-extension://abcdef")

    # ---- clients, roles ----
    def _client(self, name):
        un = "c" + secrets.token_hex(3)
        pw = secrets.token_urlsafe(12)
        st, j, _ = self.s.req("POST", "/api/p/staff/clients", {"name": name, "email": un + "@example.com", "username": un,
                                                                "password": pw, "recordConsent": True}, token=self.admin)
        self.assertEqual(st, 200, j)
        pid = j.get("id") or j.get("clientId") or next(k for k, v in self._profiles().items() if v.get("username") == un)
        return pid, un, pw

    def _profiles(self):
        with open(os.path.join(self.s.app, "data", "profiles.json"), encoding="utf-8") as f:
            return json.load(f)

    def _login_client(self, un, pw):
        return self.s.req("POST", "/api/p/login", {"kind": "client", "username": un, "password": pw})

    def test_client_cannot_reach_staff_routes(self):
        _, un, pw = self._client("Role Check Person")
        st, j, _ = self._login_client(un, pw)
        self.assertEqual(st, 200, j)
        st, _, _ = self.s.req("GET", "/api/p/staff/clients", token=j["token"])
        self.assertEqual(st, 403)

    def _staff(self, role="staff"):
        un = "s" + secrets.token_hex(3)
        pw = secrets.token_urlsafe(16)
        st, j, _ = self.s.req("POST", "/api/p/staff/accounts", {"name": "Staff Person", "username": un, "password": pw, "role": role},
                              token=self.admin)
        self.assertEqual(st, 200, j)
        st, j, _ = self.s.req("POST", "/api/p/login", {"kind": "staff", "username": un, "password": pw})
        self.assertEqual(st, 200, j)
        return j["token"], un, pw

    def test_non_admin_staff_can_open_staff_tools(self):
        tok, _, _ = self._staff()
        for path in ("/api/p/staff/evidence",):
            st, j, _ = self.s.req("GET", path, token=tok)
            self.assertEqual(st, 200, (path, j))

    def test_client_counts_answers_once(self):
        pid, _, _ = self._client("Counts Person")
        st, j, _ = self.s.req("GET", "/api/p/staff/client-counts?id=" + pid, token=self.admin)
        self.assertEqual(st, 200, j)
        self.assertEqual(j.get("id"), pid)
        # the server must still be healthy after it (a second response used to be written on the same socket)
        st, _, _ = self.s.req("GET", "/api/health")
        self.assertEqual(st, 200)

    # ---- password reset by code ----
    def test_reset_with_code_works_and_the_code_is_used_up(self):
        pid, un, _ = self._client("Reset Person")
        code = "123456"
        h = hashlib.sha256(self.s.secret.encode() + b"|reset|" + code.encode()).hexdigest()
        path = os.path.join(self.s.app, "data", "resets.json")
        with open(path, "w", encoding="utf-8") as f:
            json.dump({pid: {"h": h, "exp": time.time() + 600, "tries": 0}}, f)
        new_pw = secrets.token_urlsafe(12)
        st, j, _ = self.s.req("POST", "/api/p/reset", {"identifier": un, "code": code, "password": new_pw})
        self.assertEqual(st, 200, j)
        self.assertTrue(j.get("ok"))
        st, j, _ = self._login_client(un, new_pw)
        self.assertEqual(st, 200, j)
        st, _, _ = self.s.req("POST", "/api/p/reset", {"identifier": un, "code": code, "password": secrets.token_urlsafe(12)})
        self.assertEqual(st, 400)

    # ---- captures: evidence sheet, intents, resume path ----
    def _consultant(self):
        st, j, _ = self.s.req("POST", "/api/ext/login", {"kind": "consultant", "username": self.s.staff_user, "password": self.s.staff_pw})
        self.assertEqual(st, 200, j)
        return j["token"]

    def _capture(self, pid, key, fields):
        tok = self._consultant()
        body = {"clientId": pid, "kind": "confirmation", "captureKey": key, "trigger": "auto",
                "url": "https://careers.acme-test.org/apply/" + key + "/done", "title": "Application received",
                "time": time.strftime("%Y-%m-%dT%H:%M:%S+0000", time.gmtime()), "fields": fields,
                "evidence": "confirmation wording on the page", "meta": {"jobTitle": "Data Analyst", "company": "Acme"},
                "job": {"url": "https://careers.acme-test.org/jobs/" + key, "title": "Data Analyst"}}
        st, j, _ = self.s.req("POST", "/api/capture", body, token=tok)
        self.assertEqual(st, 200, j)
        return j.get("id")

    def test_evidence_sheet_counts_the_recorded_fields(self):
        pid, _, _ = self._client("Evidence Person")
        cid = self._capture(pid, secrets.token_hex(4), [{"label": "Email", "value": "e@example.com", "type": "email"},
                                                        {"label": "Phone", "value": "+91 90000 00002", "type": "tel"},
                                                        {"label": "Portfolio", "value": "", "type": "text"}])
        st, j, _ = self.s.req("GET", "/api/p/staff/evidence", token=self.admin)
        self.assertEqual(st, 200, j)
        rows = [r for r in (j.get("rows") or []) if r.get("captureId") == cid]
        self.assertEqual(len(rows), 1, j)
        self.assertEqual(rows[0].get("fieldsAsked"), 3, rows[0])
        self.assertEqual(rows[0].get("fieldsFilled"), 2, rows[0])

    def test_client_intent_is_always_their_own(self):
        pid, un, pw = self._client("Intent Person")
        other, _, _ = self._client("Other Intent Person")
        _, j, _ = self._login_client(un, pw)
        st, j2, _ = self.s.req("POST", "/api/p/jobs-intent", {"jobId": "job-1", "clientId": other}, token=j["token"])
        self.assertEqual(st, 200, j2)
        self.assertEqual(j2.get("clientId"), pid)
        st, _, _ = self.s.req("POST", "/api/p/jobs-intent", {"jobId": "job-1", "clientId": "u-nobody"}, token=self.admin)
        self.assertEqual(st, 400)

    def test_capture_resume_upload_drops_foreign_paths(self):
        pid, un, pw = self._client("Resume Path Person")
        cid = self._capture(pid, secrets.token_hex(4), [{"label": "Email", "value": "r@example.com", "type": "email"}])
        _, j, _ = self._login_client(un, pw)
        for bad in ("../server.py", "/etc/passwd", "data/resumes/u-someone-else/cv.pdf", "data/resumes/%s/../../secret.key" % pid):
            st, r, _ = self.s.req("POST", "/api/p/capture-resume", {"captureId": cid, "mode": "upload",
                                                                    "resume": {"name": "cv.pdf", "path": bad, "stored": True}}, token=j["token"])
            self.assertEqual(st, 200, r)
            self.assertEqual((r.get("resume") or {}).get("path"), "", bad)
            self.assertFalse((r.get("resume") or {}).get("stored"), bad)

    def test_health_says_little_to_strangers(self):
        st, j, _ = self.s.req("GET", "/api/health")
        self.assertEqual(st, 200, j)
        self.assertTrue(j.get("ok"))
        for k in ("model", "telegram", "storage", "ai", "gmail", "keyConfigured"):
            self.assertNotIn(k, j)
        st, j, _ = self.s.req("GET", "/api/health", token=self.admin)
        self.assertIn("storage", j)

    def test_share_link_shows_proof_without_answers(self):
        pid, un, pw = self._client("Share Person")
        other, oun, opw = self._client("Other Share Person")
        cid = self._capture(pid, secrets.token_hex(4), [{"label": "Phone", "value": "+91 90000 00077", "type": "tel"}])
        _, j, _ = self._login_client(un, pw)
        _, oj, _ = self._login_client(oun, opw)
        st, r, _ = self.s.req("POST", "/api/p/share", {"captureId": cid}, token=oj["token"])
        self.assertEqual(st, 404, "another client cannot share it")
        st, r, _ = self.s.req("POST", "/api/p/share", {"captureId": cid}, token=j["token"])
        self.assertEqual(st, 200, r)
        path = "/s/" + r["url"].rsplit("/s/", 1)[1]
        st, page, _ = self.s.req("GET", path, headers={"Accept": "text/html"})
        self.assertEqual(st, 200)
        text = page.get("_text", "") if isinstance(page, dict) else ""
        st2 = urllib.request.urlopen(self.s.base + path, timeout=10).read().decode()
        self.assertIn("Data Analyst", st2)
        self.assertNotIn("90000 00077", st2, "form answers are never on a shared page")
        st, _, _ = self.s.req("POST", "/api/p/share/revoke", {"id": r["id"]}, token=oj["token"])
        self.assertEqual(st, 404, "another client cannot withdraw it")
        st, _, _ = self.s.req("POST", "/api/p/share/revoke", {"id": r["id"]}, token=j["token"])
        self.assertEqual(st, 200)
        st, _, _ = self.s.req("GET", path)
        self.assertEqual(st, 404, "a withdrawn link is gone")
        st, _, _ = self.s.req("GET", "/s/" + "x" * 32)
        self.assertEqual(st, 404)

    def test_staff_can_log_an_employer_reply(self):
        pid, _, _ = self._client("Outcome Person")
        cid = self._capture(pid, secrets.token_hex(4), [{"label": "Email", "value": "o@example.com", "type": "email"}])
        st, r, _ = self.s.req("POST", "/api/p/staff/outcome", {"captureId": cid, "outcome": "interview"}, token=self.admin)
        self.assertEqual(st, 200, r)

    def test_report_page_needs_sign_in(self):
        st, _, _ = self.s.req("GET", "/report.html")
        self.assertIn(st, (302, 401))

    def test_a_skip_can_be_undone(self):
        pid, un, pw = self._client("Skip Undo Person")
        cid = self._capture(pid, secrets.token_hex(4), [{"label": "Email", "value": "s@example.com", "type": "email"}])
        tok = self._consultant()
        st, r, _ = self.s.req("POST", "/api/p/capture-resume", {"captureId": cid, "mode": "skip"}, token=tok)
        self.assertEqual(st, 200, r)
        st, m, _ = self.s.req("GET", "/api/p/resume-memory?host=careers.acme-test.org&client=" + pid, token=tok)
        self.assertTrue((m.get("remembered") or {}).get("skipped"), m)
        # someone else's client cannot be undone by a client sign-in; staff must name a real client
        st, _, _ = self.s.req("POST", "/api/p/resume-memory/forget", {"clientId": "u-nobody", "host": "careers.acme-test.org"}, token=tok)
        self.assertEqual(st, 400)
        st, f, _ = self.s.req("POST", "/api/p/resume-memory/forget", {"clientId": pid, "url": "https://careers.acme-test.org/x"}, token=tok)
        self.assertEqual(st, 200, f)
        self.assertTrue(f.get("forgotten"), f)
        self.assertEqual(f.get("reopened"), 1, f)
        st, m, _ = self.s.req("GET", "/api/p/resume-memory?host=careers.acme-test.org&client=" + pid, token=tok)
        self.assertIsNone(m.get("remembered"), m)
        st, c, _ = self.s.req("GET", "/api/p/capture?id=" + cid, token=tok)
        self.assertEqual(st, 200, c)
        self.assertFalse(c.get("resumeAnswered"), c)

    # ---- capture integrity: network-only, late shots, identity, duplicates, refresh, usernames ----
    def _caps(self):
        with open(os.path.join(self.s.app, "data", "captures.json"), encoding="utf-8") as f:
            return {c["id"]: c for c in json.load(f)}

    def _post_capture(self, pid, **over):
        key = secrets.token_hex(4)
        body = {"clientId": pid, "kind": "confirmation", "captureKey": key, "trigger": "auto",
                "url": "https://careers.acme-test.org/apply/" + key, "title": "Acme careers",
                "time": time.strftime("%Y-%m-%dT%H:%M:%S+0000", time.gmtime()), "fields": [],
                "meta": {"jobTitle": "Data Analyst", "company": "Acme"}}
        meta = over.pop("meta", None)
        body.update(over)
        if meta:
            body["meta"] = dict(body["meta"], **meta)
        st, j, _ = self.s.req("POST", "/api/capture", body, token=self._consultant())
        self.assertEqual(st, 200, j)
        return j

    def _client_job_ids(self, un, pw):
        _, j, _ = self._login_client(un, pw)
        st, d, _ = self.s.req("GET", "/api/p/me/dashboard", token=j["token"])
        self.assertEqual(st, 200, d)
        return {x.get("id") or x.get("captureId") for x in (d.get("jobs") or [])}

    def test_applying_time_is_for_staff_only(self):
        """Decided 21 Dec: a client never receives the applying time, nor the start times it could be worked out from."""
        pid, un, pw = self._client("Timing Person")
        t1 = time.gmtime()
        t0 = time.gmtime(time.time() - 180)
        fmt = "%Y-%m-%dT%H:%M:%S+0000"
        j = self._post_capture(pid, time=time.strftime(fmt, t1), title="Application received",
                               url="https://careers.acme-test.org/apply/timing", evidence="confirmation wording on the page",
                               meta={"formStartedAt": time.strftime(fmt, t0), "pageSeenAt": time.strftime(fmt, t0),
                                     "submittedAt": time.strftime(fmt, t1)})
        cid = j["id"]
        st, staff_view, _ = self.s.req("GET", "/api/p/capture?id=" + cid, token=self.admin)
        self.assertEqual(st, 200, staff_view)
        self.assertIn("durationSeconds", json.dumps(staff_view), "staff still see the time")
        _, lj, _ = self._login_client(un, pw)
        for path in ("/api/p/capture?id=" + cid, "/api/p/me/dashboard"):
            st, body, _ = self.s.req("GET", path, token=lj["token"])
            self.assertEqual(st, 200, (path, body))
            text = json.dumps(body)
            self.assertIn(cid, text, path)
            for k in ("durationSeconds", "durationBasis", "formStartedAt", "pageSeenAt"):
                self.assertNotIn(k, text, "%s leaks %s to the client" % (path, k))

    def test_network_only_capture_waits_for_review(self):
        pid, un, pw = self._client("Netonly Person")
        j = self._post_capture(pid, confirmedBy="network-only", netOnly=True,
                               evidence="the site's own success response", shotStrategy="the viewport: no element on this page carried the confirmation wording",
                               meta={"confirmedBy": "network-only"})
        c = self._caps()[j["id"]]
        self.assertTrue(c.get("unconfirmed"), c)
        self.assertEqual(c.get("confirmedBy"), "network-only")
        self.assertEqual(c.get("evidence"), "the site answered; nothing on the page confirmed")
        self.assertNotIn(j["id"], self._client_job_ids(un, pw))
        # the same answer with the confirmation element photographed is confirmed
        j2 = self._post_capture(pid, url="https://careers.acme-test.org/apply/other", confirmedBy="network-only",
                                shotStrategy="the confirmation element on the page", meta={"jobTitle": "Other Analyst"},
                                evidence="the site's own success response")
        self.assertFalse(self._caps()[j2["id"]].get("unconfirmed"))

    def test_extension_refresh_credential(self):
        st, j, _ = self.s.req("POST", "/api/ext/login", {"kind": "consultant", "username": self.s.staff_user, "password": self.s.staff_pw})
        self.assertEqual(st, 200, j)
        ref = j.get("refresh")
        self.assertTrue(ref and len(ref) >= 32, j)
        with open(os.path.join(self.s.app, "data", "ext_refresh.json"), encoding="utf-8") as f:
            self.assertNotIn(ref, f.read(), "only a hash of the refresh credential is stored")
        st, r, _ = self.s.req("POST", "/api/ext/refresh", {"refresh": ref}, token="garbage.token")
        self.assertEqual(st, 200, r)
        self.assertTrue(r.get("token") and r.get("consultant"), r)
        self.assertEqual(r.get("clientId"), "unassigned")
        st, _, _ = self.s.req("GET", "/api/ext/clients", token=r["token"])
        self.assertEqual(st, 200)
        st, r2, _ = self.s.req("POST", "/api/ext/refresh", {"refresh": ref})
        self.assertEqual(st, 200, "not rotated: the same refresh works again")
        st, _, _ = self.s.req("POST", "/api/ext/refresh", {"refresh": "x" * 43})
        self.assertEqual(st, 401)
        # a staff account whose password is changed loses its refresh credential
        tok, sun, spw = self._staff()
        st, e, _ = self.s.req("POST", "/api/p/staff/ext-token", {}, token=tok)
        self.assertEqual(st, 200, e)
        self.assertTrue(e.get("refresh"))
        st, _, _ = self.s.req("POST", "/api/ext/refresh", {"refresh": e["refresh"]})
        self.assertEqual(st, 200)
        accts_path = os.path.join(self.s.app, "data", "staff.json")
        with open(accts_path, encoding="utf-8") as f:
            accts = json.load(f)
        accts[sun]["tokenVersion"] = int(accts[sun].get("tokenVersion", 0)) + 1
        with open(accts_path, "w", encoding="utf-8") as f:
            json.dump(accts, f)
        st, _, _ = self.s.req("POST", "/api/ext/refresh", {"refresh": e["refresh"]})
        self.assertEqual(st, 401)

    def test_late_shot_never_replaces_proof(self):
        pid, _, _ = self._client("Late Shot Person")
        png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
        j = self._post_capture(pid, evidence="confirmation wording on the page", title="Application received", screenshot=png)
        before = self._caps()[j["id"]]
        self.assertTrue(before.get("screenshot"))
        tok = self._consultant()
        st, r, _ = self.s.req("POST", "/api/attach-shot", {"captureId": j["id"], "screenshot": png}, token=tok)
        self.assertEqual(st, 409, r)
        self.assertEqual(r.get("error"), "this capture already has a screenshot")
        self.assertEqual(self._caps()[j["id"]].get("screenshot"), before.get("screenshot"))
        # a capture with no picture takes a late one, labelled, and stays unconfirmed
        j2 = self._post_capture(pid, url="https://careers.acme-test.org/apply/noshot", meta={"jobTitle": "Late Analyst"})
        self.assertTrue(self._caps()[j2["id"]].get("unconfirmed"))
        st, r, _ = self.s.req("POST", "/api/attach-shot", {"captureId": j2["id"], "screenshot": png}, token=tok)
        self.assertEqual(st, 200, r)
        self.assertIn("ok", r)
        c = self._caps()[j2["id"]]
        self.assertTrue(c.get("lateShot") and c.get("screenshot"), c)
        self.assertEqual(c.get("shotAddedBy"), "by hand")
        self.assertTrue(c.get("unconfirmed"))

    def test_linkedin_account_must_be_the_client(self):
        pid, pun, ppw = self._client("Priya Raman")
        j = self._post_capture(pid, url="https://www.linkedin.com/jobs/view/123456/", evidence="confirmation wording on the page",
                               title="Application submitted", meta={"account": "D Sample", "jobId": "123456"})
        c = self._caps()[j["id"]]
        self.assertEqual((c.get("accountMismatch") or {}).get("account"), "D Sample", c)
        st, cap, _ = self.s.req("GET", "/api/p/capture?id=" + j["id"], token=self.admin)
        self.assertEqual(st, 200, cap)
        j2 = self._post_capture(pid, url="https://www.linkedin.com/jobs/view/654321/", evidence="confirmation wording on the page",
                                title="Application submitted", meta={"account": "Priya R.", "jobId": "654321", "jobTitle": "Analyst Two"})
        self.assertNotIn("accountMismatch", self._caps()[j2["id"]])
        # what the extension really sends: a labelled account plus the bare name
        j3 = self._post_capture(pid, url="https://www.linkedin.com/jobs/view/777777/", evidence="confirmation wording on the page",
                                title="Application submitted", meta={"account": "LinkedIn account: Priya Raman", "accountName": "Priya Raman",
                                                                     "jobId": "777777", "jobTitle": "Analyst Three"})
        self.assertNotIn("accountMismatch", self._caps()[j3["id"]], "the label is not part of the name")
        j4 = self._post_capture(pid, url="https://www.linkedin.com/jobs/view/888888/", evidence="confirmation wording on the page",
                                title="Application submitted", meta={"account": "LinkedIn account: Priya Raman", "jobId": "888888", "jobTitle": "Analyst Four"})
        self.assertNotIn("accountMismatch", self._caps()[j4["id"]], "the label is stripped when only account is sent")
        import importlib
        sys.path.insert(0, self.s.app)
        try:
            srvmod = importlib.import_module("server")
        finally:
            sys.path.pop(0)
        st_, why = srvmod.cap_status(c)
        self.assertEqual(st_, "needs_review")
        self.assertIn("applied from LinkedIn account D Sample, not Priya Raman", why)
        # held from the client until staff release it; the matching-account one shows straight away
        _, lj, _ = self._login_client(pun, ppw)
        ids = lambda: [x["id"] for x in self.s.req("GET", "/api/p/me/dashboard", token=lj["token"])[1].get("jobs", [])]
        self.assertNotIn(j["id"], ids())
        self.assertIn(j2["id"], ids())
        st, _, _ = self.s.req("POST", "/api/p/staff/account-ok", {"captureId": j["id"]}, token=lj["token"])
        self.assertIn(st, (401, 403), "a client cannot release it")
        st, r, _ = self.s.req("POST", "/api/p/staff/account-ok", {"captureId": j["id"]}, token=self.admin)
        self.assertEqual(st, 200, r)
        self.assertIn(j["id"], ids())

    def test_same_page_twice_is_a_hidden_duplicate(self):
        pid, un, pw = self._client("Duplicate Person")
        body = dict(url="https://careers.acme-test.org/apply/same", title="Application received", evidence="confirmation wording on the page")
        a = self._post_capture(pid, **body)
        b = self._post_capture(pid, **body)
        caps = self._caps()
        self.assertFalse(caps[a["id"]].get("duplicateOf"))
        self.assertEqual(caps[b["id"]].get("duplicateOf"), a["id"], "kept, marked as a copy of the first")
        ids = self._client_job_ids(un, pw)
        self.assertIn(a["id"], ids)
        self.assertNotIn(b["id"], ids)
        # another role on the same page is not a duplicate
        c = self._post_capture(pid, meta={"jobTitle": "Senior Data Analyst"}, **body)
        self.assertFalse(self._caps()[c["id"]].get("duplicateOf"))

    def test_same_job_later_is_a_linked_reapply(self):
        pid, un, pw = self._client("Reapply Person")
        job = {"url": "https://careers.acme-test.org/jobs/4411-data-analyst", "title": "Data Analyst", "pageText": ""}
        old = time.strftime("%Y-%m-%dT%H:%M:%S+0000", time.gmtime(time.time() - 3 * 3600))
        a = self._post_capture(pid, job=job, time=old, evidence="confirmation wording on the page")
        b = self._post_capture(pid, job=job, evidence="confirmation wording on the page")
        caps = self._caps()
        self.assertFalse(caps[b["id"]].get("duplicateOf"), "hours later is a second application, not a hidden copy")
        self.assertEqual(caps[b["id"]].get("reapplyOf"), a["id"])
        self.assertEqual(b.get("reapplyOf"), a["id"], "the extension is told at once")
        ids = self._client_job_ids(un, pw)
        self.assertIn(a["id"], ids)
        self.assertIn(b["id"], ids)
        st, d, _ = self.s.req("GET", "/api/p/applied-before?client=" + pid + "&url=" + urllib.request.quote(job["url"], safe=""),
                              token=self._consultant())
        self.assertEqual(st, 200, d)
        self.assertEqual([x["id"] for x in d["applied"]], [b["id"], a["id"]])
        # another job on the same site was never applied to
        st, d, _ = self.s.req("GET", "/api/p/applied-before?client=" + pid + "&url=" + urllib.request.quote("https://careers.acme-test.org/jobs/9999-other", safe=""),
                              token=self._consultant())
        self.assertEqual(d["applied"], [])

    def test_resume_question_only_for_a_missed_upload(self):
        pid, _, _ = self._client("Saved Resume Person")
        li = dict(url="https://www.linkedin.com/jobs/view/987654/", job={"url": "https://www.linkedin.com/jobs/view/987654/", "title": "PM", "pageText": ""},
                  evidence="Your application was sent")
        # a site that keeps resumes and showed no name: asked, and the record says what is known
        j = self._post_capture(pid, **li)
        self.assertIn("LinkedIn did not show which resume", (j.get("resumeGap") or {}).get("ask", ""))
        c = self._caps()[j["id"]]
        self.assertTrue(c.get("resumeUnknown"))
        self.assertIn("saved on LinkedIn", c.get("resumeSource", ""))
        # the saved resume picked in the form, by name: recorded, not asked
        j = self._post_capture(pid, siteResume={"name": "Priya_PM_2026.pdf", "how": "selected in the form"},
                               **dict(li, url="https://www.linkedin.com/jobs/view/111/", job={"url": "https://www.linkedin.com/jobs/view/111/", "title": "PM", "pageText": ""}))
        self.assertFalse(j.get("resumeGap"), j)
        c = self._caps()[j["id"]]
        self.assertEqual(c["resume"]["name"], "Priya_PM_2026.pdf")
        self.assertTrue(c["resume"]["fromSite"])
        # a resume uploaded for this job that could not be kept: asked, at once
        j = self._post_capture(pid, resumeUploadMissed={"name": "Priya_PM_tailored.pdf", "why": "over 6 MB"},
                               **dict(li, url="https://www.linkedin.com/jobs/view/222/", job={"url": "https://www.linkedin.com/jobs/view/222/", "title": "PM", "pageText": ""}))
        self.assertTrue(j.get("resumeGap"), j)
        self.assertIn("Priya_PM_tailored.pdf", j["resumeGap"]["ask"])

    def test_resume_is_asked_on_every_site_that_keeps_one(self):
        import base64
        pid, _, _ = self._client("Every Site Person")
        def cap(host, n, **kw):
            u = "https://%s/jobs/view-%s" % (host, n)
            return self._post_capture(pid, **dict(dict(url=u, job={"url": u, "title": "Commis Chef", "pageText": "", "jdText": "Requirements: food safety, baking, HACCP, inventory management and menu planning experience."},
                                                       evidence="Your application has been submitted"), **kw))
        for i, (h, name) in enumerate((("smartapply.indeed.com", "Indeed"), ("www.naukri.com", "Naukri"), ("www.naukrigulf.com", "Naukri Gulf"), ("www.instahyre.com", "Instahyre"), ("www.bayt.com", "bayt.com"))):
            g = cap(h, 700 + i).get("resumeGap") or {}
            self.assertIn(name + " did not show", g.get("ask", ""), h)
        # an employer's own form: asked only when the form spoke of a resume
        self.assertFalse(cap("careers.acme-test.org", 801).get("resumeGap"))
        self.assertTrue(cap("careers.beta-test.org", 802, resumeWanted=True).get("resumeGap"))
        # the answer, with its file, is read, measured and remembered for the whole of Indeed
        j = cap("smartapply.indeed.com", 900)
        body = {"captureId": j["id"], "mode": "upload", "resume": {"name": "Chef.txt", "dataB64": base64.b64encode(b"Commis chef. Food safety, baking and HACCP.").decode()}}
        st, d, _ = self.s.req("POST", "/api/p/capture-resume", body, token=self._consultant())
        self.assertEqual(st, 200, d)
        c = self._caps()[j["id"]]
        self.assertFalse(c.get("resumeGap") or c.get("resumeUnknown"))
        self.assertIn("haccp", [x.lower() for x in c["match"]["matched"]])
        nxt = cap("in.indeed.com", 901)
        self.assertFalse(nxt.get("resumeGap"), "one site, one answer")

    def test_confirmations_in_the_portal_languages(self):
        import server
        for t in ("Vielen Dank für Ihre Bewerbung", "Ihre Bewerbung wurde erfolgreich gesendet", "Je sollicitatie is verzonden", "Tack för din ansökan",
                  "Hakemuksesi on lähetetty", "Votre candidature a bien été envoyée", "Candidatura inviata", "応募が完了しました"):
            self.assertTrue(server.confirmation_on_page({"pageText": t}), t)
        for t in ("Jetzt bewerben", "Bewerbung schreiben: Tipps", "Solliciteer nu", "Postuler", "応募する"):
            self.assertFalse(server.confirmation_on_page({"pageText": t}), t)
        import resume_memory as rm
        for h in ("de.indeed.com", "glassdoor.co.uk", "seek.com.au", "jobs.ch", "xing.com"):
            self.assertTrue(rm.keeps_resumes(h), h)
        self.assertFalse(rm.keeps_resumes("careers.acme-test.org"))

    def test_indeed_jobs_keep_their_own_address(self):
        import server
        self.assertEqual(server.clean_url("https://in.indeed.com/viewjob?jk=0123456789abcdef&from=x&tk=secret"), "https://in.indeed.com/viewjob?jk=0123456789abcdef")
        self.assertEqual(server.clean_url("https://evil.test/viewjob?jk=0123456789abcdef"), "https://evil.test/viewjob")
        self.assertEqual(server.clean_url("https://www.naukri.com/job-1?tk=secret"), "https://www.naukri.com/job-1")

    def test_a_site_resume_never_borrows_the_base_score(self):
        import cap_portal
        base = {"baseResume": {"fileName": "Base.pdf"}}
        nc = cap_portal._resume_not_compared
        self.assertTrue(nc({"resume": {"name": "1-Other.pdf", "fromSite": True}}, base), "only the name is known")
        self.assertFalse(nc({"resume": {"name": "Base.pdf", "fromSite": True, "matchesBase": True}}, base))
        self.assertFalse(nc({"resume": {"name": "1-Other.pdf", "sha256": "ab", "path": "data/resumes/x/1.pdf"}}, base))

    def test_resume_name_loses_the_hint_and_badge(self):
        import server
        f = server.clean_resume_name
        self.assertEqual(f("DOC, DOCX, or PDF format that is less than 2MB PDF 1-Sample_CV.pdf"), "1-Sample_CV.pdf")
        self.assertEqual(f("ume in DOC, DOCX, or PDF format that is less than 2MB PDF Sample.pdf"), "Sample.pdf")
        self.assertEqual(f("PDF guide.pdf"), "PDF guide.pdf")

    def test_a_cover_letter_is_kept_whole(self):
        pid, _, _ = self._client("Long Answer Person")
        letter = "Dear Hiring Manager, " + "x" * 2400
        j = self._post_capture(pid, fields=[{"label": "Cover letter", "name": "", "type": "textarea", "value": letter},
                                            {"label": "City", "name": "", "type": "text", "value": "y" * 900}])
        got = {f["label"]: f["value"] for f in self._caps()[j["id"]]["fields"]}
        self.assertEqual(got["Cover letter"], letter)
        self.assertEqual(len(got["City"]), 300)

    def test_staff_and_client_usernames_cannot_collide(self):
        st, j, _ = self.s.req("POST", "/api/p/staff/clients", {"name": "Clash Person", "email": "clash@example.com",
                                                                "username": self.s.staff_user.upper(), "password": secrets.token_urlsafe(12),
                                                                "recordConsent": True}, token=self.admin)
        self.assertEqual(st, 409, j)
        _, sun, _ = self._staff()
        st, j, _ = self.s.req("POST", "/api/p/staff/clients", {"name": "Clash Two", "email": "clash2@example.com", "username": sun,
                                                                "password": secrets.token_urlsafe(12), "recordConsent": True}, token=self.admin)
        self.assertEqual(st, 409, j)
        _, cun, _ = self._client("Clash Three")
        st, j, _ = self.s.req("POST", "/api/p/staff/accounts", {"name": "Staff Clash", "username": cun, "password": secrets.token_urlsafe(16)},
                              token=self.admin)
        self.assertEqual(st, 409, j)


    # ---- a resume that went for the job but was not kept: compared from its text, flagged, or attached by staff ----
    def _resume_client(self, creds=False):
        pid, un, pw = self._client("Resume Compare Person")
        path = os.path.join(self.s.app, "data", "profiles.json")
        pr = self._profiles()
        pr[pid].update({"resumeConsent": True, "consent": True, "resume": "Product manager. Roadmap. Stakeholder management."})
        with open(path, "w", encoding="utf-8") as f:
            json.dump(pr, f)
        return (pid, un, pw) if creds else pid

    def _resume_capture(self, pid, resume):
        key = secrets.token_hex(4)
        body = {"clientId": pid, "kind": "confirmation", "captureKey": key, "trigger": "auto",
                "url": "https://careers.acme-test.org/apply/" + key + "/done", "title": "Application received",
                "time": time.strftime("%Y-%m-%dT%H:%M:%S+0000", time.gmtime()), "fields": [],
                "evidence": "confirmation wording on the page", "meta": {"jobTitle": "Product Manager", "company": "Acme"},
                "job": {"url": "https://careers.acme-test.org/jobs/" + key, "title": "Product Manager",
                        "jdText": "Requirements\n- SQL\n- Analytics\n- Roadmap\n- Stakeholder management\n"},
                "resume": resume}
        st, j, _ = self.s.req("POST", "/api/capture", body, token=self._consultant())
        self.assertEqual(st, 200, j)
        with open(os.path.join(self.s.app, "data", "captures.json"), encoding="utf-8") as f:
            return next(c for c in json.load(f) if c["id"] == j["id"])

    def test_a_big_resume_is_compared_from_its_text(self):
        pid = self._resume_client()
        t = b"Product manager. Roadmap. Stakeholder management. SQL dashboards and analytics."
        cap = self._resume_capture(pid, {"name": "Tailored.txt", "sha256": "ab" * 32, "size": 3 * 1024 * 1024,
                                         "dataB64": base64.b64encode(t).decode(), "textOnly": True})
        self.assertFalse(cap["resume"].get("stored"))
        self.assertTrue(cap["resume"].get("textOnly"))
        self.assertEqual(cap["match"]["pct"], 100)
        self.assertEqual(cap["match"]["base"]["pct"], 50)

    def test_a_scanned_pdf_is_flagged_and_staff_can_attach_the_file(self):
        pid = self._resume_client()
        cap = self._resume_capture(pid, {"name": "Scan.pdf", "sha256": "cd" * 32, "size": 900,
                                         "dataB64": base64.b64encode(b"%PDF-1.4 no text here").decode()})
        self.assertIn("scanned", cap["resumeUnreadable"]["why"])
        st, j, _ = self.s.req("POST", "/api/p/staff/attach-resume",
                              {"captureId": cap["id"], "name": "Tailored.txt",
                               "dataB64": base64.b64encode(b"Roadmap. Stakeholder management. SQL. Analytics.").decode()},
                              token=self.admin)
        self.assertEqual(st, 200, j)
        self.assertEqual(j["match"], {"pct": 100, "base": 50})
        with open(os.path.join(self.s.app, "data", "captures.json"), encoding="utf-8") as f:
            cap = next(c for c in json.load(f) if c["id"] == cap["id"])
        self.assertNotIn("resumeUnreadable", cap)
        self.assertTrue(cap["resume"]["stored"])

    def test_the_ask_chat_answers_scores_skills_and_follow_ups(self):
        pid, un, pw = self._resume_client(creds=True)
        cap1 = self._resume_capture(pid, {"name": "A.txt", "sha256": "ef" * 32, "size": 60,
                                          "dataB64": base64.b64encode(b"Roadmap. Stakeholder management. SQL. Analytics.").decode()})
        cap2 = self._resume_capture(pid, {"name": "B.txt", "sha256": "12" * 32, "size": 40,
                                          "dataB64": base64.b64encode(b"Roadmap only.").decode()})
        # name the two employers apart, as real captures are
        path = os.path.join(self.s.app, "data", "captures.json")
        with open(path, encoding="utf-8") as f:
            caps = json.load(f)
        for c in caps:
            if c["id"] == cap1["id"]:
                c["meta"]["company"] = "Northwind"
            if c["id"] == cap2["id"]:
                c["meta"]["company"] = "Litware"
        with open(path, "w", encoding="utf-8") as f:
            json.dump(caps, f)
        st, j, _ = self._login_client(un, pw)
        self.assertEqual(st, 200, j)
        tok = j["token"]
        hist = []
        def ask(q):
            st, a, _ = self.s.req("POST", "/api/p/me/ask", {"q": q, "history": hist}, token=tok)
            self.assertEqual(st, 200, a)
            hist.append({"q": q, "a": a["answer"]})
            return a["answer"]
        self.assertIn("Northwind", ask("which has the highest jd score"))
        low = ask("and the lowest?")
        self.assertIn("Litware", low)
        self.assertNotIn("Northwind", low.split("\n")[0])
        self.assertIn("100% match", ask("what about Northwind"))
        self.assertIn("SQL is named by", ask("which jobs ask for sql"))

    def test_a_client_cannot_attach_a_resume(self):
        pid, un, pw = self._client("Attach Refused Person")
        st, j, _ = self._login_client(un, pw)
        st, _, _ = self.s.req("POST", "/api/p/staff/attach-resume", {"captureId": "cap-1", "name": "x.txt",
                                                                     "dataB64": base64.b64encode(b"x").decode()}, token=j["token"])
        self.assertEqual(st, 403)

    def test_the_ad_is_measured_and_never_the_thank_you_page(self):
        pid = self._resume_client()
        thanks = "Thank you for applying. Our analytics team will read your application."
        job = {"url": "https://careers.acme-test.org/jobs/" + secrets.token_hex(3), "title": "Product Manager",
               "jdText": "We need SQL, a roadmap and stakeholder management.", "pageText": "Product Manager"}
        a = self._post_capture(pid, job=job, pageText=thanks, evidence="confirmation wording on the page")
        c = self._caps()[a["id"]]
        self.assertEqual(sorted(c["match"]["matched"]), ["roadmap", "stakeholder management"])
        self.assertEqual(c["match"]["missing"], ["sql"], "nothing from the thank-you page")
        self.assertIn("We need SQL", c["sf"]["jobDescription"])
        # no ad was read at all: the description stays empty and nothing is scored
        b = self._post_capture(pid, pageText=thanks, evidence="confirmation wording on the page")
        c = self._caps()[b["id"]]
        self.assertFalse(c["sf"].get("jobDescription"))
        self.assertFalse((c.get("match") or {}).get("terms"))

    def test_company_logo_comes_from_the_job_page_and_only_for_that_company(self):
        def png(side):
            raw = b"".join(b"\0" + b"\x10\x50\xa0" * side for _ in range(side))
            ch = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
            return "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + ch(b"IHDR", struct.pack(">IIBBBBB", side, side, 8, 2, 0, 0, 0))
                                                                + ch(b"IDAT", zlib.compress(raw)) + ch(b"IEND", b"")).decode()
        pid, un, pw = self._client("Logo Person")
        ev = "confirmation wording on the page"
        a = self._post_capture(pid, evidence=ev, meta={"company": "Tailspin Toys"}, companyLogo=png(64))
        b = self._post_capture(pid, evidence=ev, meta={"company": "TAILSPIN  toys"})
        c = self._post_capture(pid, evidence=ev, meta={"company": "Other Company"})
        d = self._post_capture(pid, evidence=ev, meta={"company": "Big Picture"}, companyLogo=png(400))
        e = self._post_capture(pid, evidence=ev, meta={"company": "Not A Picture"},
                               companyLogo="data:image/png;base64," + base64.b64encode(b"<svg onload=alert(1)>" * 9).decode())
        _, lj, _ = self._login_client(un, pw)
        jobs = {j["id"]: j for j in self.s.req("GET", "/api/p/me/dashboard", token=lj["token"])[1]["jobs"]}
        self.assertTrue(jobs[a["id"]]["logo"].startswith("/api/p/logo/"))
        self.assertEqual(jobs[b["id"]]["logo"], jobs[a["id"]]["logo"], "every card of that company shows it")
        self.assertEqual([jobs[x["id"]]["logo"] for x in (c, d, e)], ["", "", ""])
        st, _, h = self.s.req("GET", jobs[a["id"]]["logo"], token=lj["token"])
        self.assertEqual((st, h.get("Content-Type")), (200, "image/png"))
        self.assertEqual(self.s.req("GET", jobs[a["id"]]["logo"])[0], 404, "signed in only")
        self.assertEqual(self.s.req("GET", "/api/p/logo/..%2fcaptures.json", token=lj["token"])[0], 404)
        # opening a job page gives older applications of that company their logo; a job board's own mark is refused
        for co, url in (("Other Company", "https://careers.other-test.org/jobs/77-analyst"), ("Naukri", "https://www.naukri.com/job-listings-x-1")):
            self.s.req("POST", "/api/ext/jobs-seen", {"url": url, "title": "Data Analyst", "pageText": "Data Analyst. Responsibilities and requirements. Apply.",
                                                      "meta": {"jobTitle": "Data Analyst", "company": co}, "companyLogo": png(48)}, token=self._consultant())
        jobs = {j["id"]: j for j in self.s.req("GET", "/api/p/me/dashboard", token=lj["token"])[1]["jobs"]}
        self.assertTrue(jobs[c["id"]]["logo"])
        self.assertEqual(len([f for f in os.listdir(os.path.join(self.s.app, "data", "logos"))]), 2)

    def test_one_receipt_even_when_the_save_is_retried(self):
        pid = self._resume_client()
        for who in (pid, "unassigned"):
            key = "ck-" + secrets.token_hex(6)
            over = dict(captureKey=key, url="https://careers.acme-test.org/apply/" + key, evidence="confirmation wording on the page")
            a = self._post_capture(who, **over)
            for _ in range(2):
                self.assertEqual(self._post_capture(who, **over)["id"], a["id"])
            time.sleep(2)
            with open(os.path.join(self.s.app, "data", "receipts.json"), encoding="utf-8") as f:
                mine = [r for r in json.load(f) if r.get("captureId") == a["id"]]
            self.assertEqual(len(mine), 1, who)
            self.assertTrue(mine[0].get("receiptNo"))

    def test_staff_confirm_an_unconfirmed_submit_with_evidence(self):
        pid, un, pw = self._resume_client(creds=True)
        key = secrets.token_hex(4)
        body = {"clientId": pid, "kind": "confirmation", "captureKey": key, "trigger": "auto", "unconfirmed": True,
                "url": "https://careers.acme-test.org/apply/" + key, "title": "Product Manager",
                "time": time.strftime("%Y-%m-%dT%H:%M:%S+0000", time.gmtime()), "fields": [],
                "meta": {"jobTitle": "Product Manager", "company": "Acme"}}
        st, j, _ = self.s.req("POST", "/api/capture", body, token=self._consultant())
        self.assertEqual(st, 200, j)
        cid = j["id"]
        st, lj, _ = self._login_client(un, pw)
        ids = lambda: [x["id"] for x in self.s.req("GET", "/api/p/me/dashboard", token=lj["token"])[1].get("jobs", [])]
        self.assertNotIn(cid, ids())
        # a client may not confirm, and staff must say what shows it
        st, _, _ = self.s.req("POST", "/api/p/staff/confirm-capture", {"captureId": cid, "evidence": "the site said it was submitted"}, token=lj["token"])
        self.assertEqual(st, 403)
        st, e, _ = self.s.req("POST", "/api/p/staff/confirm-capture", {"captureId": cid, "evidence": "ok"}, token=self.admin)
        self.assertEqual(st, 400, e)
        st, e, _ = self.s.req("POST", "/api/p/staff/confirm-capture",
                              {"captureId": cid, "evidence": "LinkedIn showed Application submitted now after the submit"}, token=self.admin)
        self.assertEqual(st, 200, e)
        self.assertIn(cid, ids())
        with open(os.path.join(self.s.app, "data", "captures.json"), encoding="utf-8") as f:
            c = next(x for x in json.load(f) if x["id"] == cid)
        self.assertEqual(c["confirmedBy"], "staff")
        self.assertIn("Application submitted", c["staffConfirmed"]["evidence"])
        st, e, _ = self.s.req("POST", "/api/p/staff/confirm-capture", {"captureId": cid, "evidence": "again, the same evidence"}, token=self.admin)
        self.assertEqual(st, 400)


class UnitTests(unittest.TestCase):
    def test_opening_a_record_never_starts_a_browser(self):
        """24 Dec: opening records one after another rendered a PDF each time and the live instance ran out of memory."""
        src = open(os.path.join(ROOT, "cap_portal.py"), encoding="utf-8").read()
        opened = src[src.index('if p == "/api/p/capture" and method == "GET":'):]
        opened = opened[:opened.index("h._json(_reply)")]
        self.assertNotIn("_pdf_warm", opened)
        self.assertEqual(src.count("target=_pdf_warm"), 1)

    def test_the_server_runs_one_browser_at_a_time(self):
        import threading
        import server
        now, most, real = [0], [0], server.subprocess.run

        def fake(args, **kw):
            now[0] += 1
            most[0] = max(most[0], now[0])
            time.sleep(0.05)
            now[0] -= 1
        server.subprocess.run = fake
        try:
            ts = [threading.Thread(target=server.run_chrome, args=(["x"],)) for _ in range(4)]
            [x.start() for x in ts]
            [x.join() for x in ts]
        finally:
            server.subprocess.run = real
        self.assertEqual(most[0], 1)
        for f in ("server.py", "cap_portal.py"):
            self.assertNotIn("subprocess.run([chrome", open(os.path.join(ROOT, f), encoding="utf-8").read())

    def test_private_addresses_are_not_fetchable(self):
        import jobs
        for url in ("http://127.0.0.1/x", "http://localhost:8000/api/health", "http://169.254.169.254/latest/meta-data/",
                    "http://10.0.0.5/", "http://192.168.1.1/", "http://[::1]/", "file:///etc/passwd", "ftp://example.org/"):
            self.assertFalse(jobs.fetchable(url), url)

    def test_a_payments_job_is_a_job_and_a_checkout_is_not(self):
        import server
        v = lambda t: server.capture_verdict({"kind": "confirmation", "url": "https://www.linkedin.com/jobs/search-results/", "title": t})[0]
        for t in ("Payment Product Manager | EPOS | LinkedIn", "Senior product manager, payments", "Payments Lead - Acme",
                  "Payment Operations Analyst", "Payment Gateway Engineer"):
            self.assertTrue(v(t), t)
        for t in ("Payment", "Payment | Shop", "Payment method", "Complete your payment", "Payment successful", "Your cart"):
            self.assertFalse(v(t), t)

    def test_ids_never_repeat(self):
        import server
        ids = [server.new_id("cap") for _ in range(2000)]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertTrue(all(__import__("re").match(r"^cap-\d+$", i) for i in ids))

    def test_throttle_uses_the_proxy_address(self):
        import cap_portal
        class H:
            client_address = ("10.0.0.1", 1)
            headers = {"X-Forwarded-For": "1.2.3.4, 203.0.113.9"}
        os.environ["TRUST_PROXY"] = "1"
        try:
            self.assertEqual(cap_portal._client_ip(H()), "203.0.113.9")
            cap_portal.FAILS.clear()
            for _ in range(30):
                H.headers = {"X-Forwarded-For": "203.0.113.9"}
                _, keys = cap_portal._throttled(H(), "name%d" % _)
                cap_portal._fail(keys)
            locked, _ = cap_portal._throttled(H(), "someone-new")
            self.assertTrue(locked, "one address trying many names is stopped")
            H.headers = {"X-Forwarded-For": "198.51.100.7"}
            locked, _ = cap_portal._throttled(H(), "someone-new")
            self.assertFalse(locked, "another address is not")
        finally:
            os.environ.pop("TRUST_PROXY", None)
            cap_portal.FAILS.clear()

    def test_own_resume_path(self):
        import cap_portal
        f = cap_portal._own_resume_path
        self.assertEqual(f("u1", "data/resumes/u1/cap-1_v1_cv.pdf"), "data/resumes/u1/cap-1_v1_cv.pdf")
        for bad in ("data/resumes/u2/cv.pdf", "../data/resumes/u1/cv.pdf", "data/resumes/u1/../../x", "/data/resumes/u1/x", ""):
            self.assertEqual(f("u1", bad), "", bad)

    def test_workboard_never_submits(self):
        src = open(os.path.join(ROOT, "workboard", "app.py"), encoding="utf-8").read()
        body = src[src.index("def apply_worker"):src.index("def card_sweeper")] if "def apply_worker" in src else src
        self.assertNotIn("submit_run(", body)
        self.assertIn('WORKBOARD_ALLOW_REAL_SUBMIT', src)
        self.assertNotIn("AutomationControlled", src)


if __name__ == "__main__":
    unittest.main()
