"""A read-only link to one application's proof, for a client to show someone else (family, a sponsor) without
sharing a password.

What the link shows: the role, the employer, when it was filed, the receipt number, what confirmed it, where it
stands, and the screenshot. What it never shows: the answers typed into the form (email, phone, salary), the
resume, or anything else on the client's record.

A link lasts 7 days, can be revoked at any time by the client or staff, and its code is random (not derived from
the capture id), so one link cannot be guessed from another.
"""
import base64
import html
import os
import re
import secrets
import time

FILE = "shares.json"
DAYS = 7
CODE = re.compile(r"^[A-Za-z0-9_-]{24,64}$")


def _all(srv):
    v = srv.jread(FILE, []) or []
    return v if isinstance(v, list) else []


def create(srv, cap, by):
    rec = {"id": secrets.token_urlsafe(24), "captureId": cap["id"], "clientId": cap.get("clientId") or "",
           "by": str(by or "")[:60], "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
           "exp": int(time.time()) + DAYS * 86400, "revoked": False, "views": 0}
    with srv.LOCK:
        rows = [r for r in _all(srv) if r.get("exp", 0) > time.time() - 30 * 86400]   # drop long-dead links
        rows.append(rec)
        srv.jwrite(FILE, rows)
    return rec


def active_for(srv, capture_id):
    now = time.time()
    return [r for r in _all(srv) if r.get("captureId") == capture_id and not r.get("revoked") and r.get("exp", 0) > now]


def revoke(srv, sid, client_id=None):
    """client_id given: only that client's own link may be revoked. Returns True when a link was revoked."""
    with srv.LOCK:
        rows = _all(srv)
        hit = False
        for r in rows:
            if r.get("id") == sid and (client_id is None or r.get("clientId") == client_id) and not r.get("revoked"):
                r["revoked"] = True
                r["revokedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
                hit = True
        if hit:
            srv.jwrite(FILE, rows)
    return hit


def url_for(srv, sid, h=None):
    base = str(getattr(srv, "PUBLIC_URL", "") or "").rstrip("/")
    if not base and h is not None:
        base = "http://" + (h.headers.get("Host") or "localhost")
    return base + "/s/" + sid


def _shot_data(srv, cap):
    """The screenshot inline, so the shared page needs no second, unauthenticated file route."""
    for rel in (cap.get("screenshot"), cap.get("fullScreenshot")):
        rel = str(rel or "").lstrip("/")
        if not rel:
            continue
        data = None
        fp = os.path.join(getattr(srv, "ROOT", ""), rel)
        try:
            if os.path.exists(fp):
                with open(fp, "rb") as f:
                    data = f.read()
        except Exception:
            data = None
        if not data:
            try:
                data = srv.blob_bytes(rel)
            except Exception:
                data = None
        if data and len(data) < 6 * 1024 * 1024:
            return "data:image/png;base64," + base64.b64encode(data).decode()
    return ""


def _page(title, body, status_note=""):
    return ("<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'>"
            "<meta name='robots' content='noindex,nofollow'><meta name='referrer' content='no-referrer'><title>%s</title><style>"
            "body{font:15px/1.55 system-ui,-apple-system,Segoe UI,sans-serif;margin:0;background:#f6f6f2;color:#1b1f1c}"
            ".w{max-width:760px;margin:0 auto;padding:28px 18px 60px}.top{font:12px ui-monospace,monospace;letter-spacing:.08em;color:#6b726d}"
            "h1{font-size:26px;margin:6px 0 2px}.co{color:#4c524e;margin:0 0 16px}.box{background:#fff;border:1px solid #e3e5df;border-radius:12px;padding:16px 18px;margin:0 0 14px}"
            "table{border-collapse:collapse;width:100%%}th{text-align:left;font-weight:600;color:#6b726d;padding:6px 12px 6px 0;width:34%%;vertical-align:top}td{padding:6px 0}"
            "img{max-width:100%%;border:1px solid #e3e5df;border-radius:8px}.n{font-size:12.5px;color:#6b726d}.st{display:inline-block;padding:2px 10px;border-radius:99px;background:#e9f3ec;color:#1c6b43;font-size:12px;font-weight:600}"
            "</style></head><body><div class='w'>%s%s</div></body></html>") % (html.escape(title), status_note, body)


def serve(h, srv, sid):
    """GET /s/<code>. Answers every request itself; an unknown, expired or revoked code gets the same 404 page."""
    e = html.escape
    rec = next((r for r in _all(srv) if r.get("id") == sid), None) if CODE.match(sid or "") else None
    cap = None
    if rec and not rec.get("revoked") and rec.get("exp", 0) > time.time():
        cap = next((c for c in (srv.jread("captures.json", []) or []) if c.get("id") == rec.get("captureId")), None)
    if not cap:
        body = _page("Link not available", "<div class='top'>Y-AXIS · APPLICATION PROOF</div><h1>This link is not available</h1>"
                     "<p>It may have expired (links last %d days) or been withdrawn by the person who shared it. Ask them for a new one.</p>" % DAYS)
        _send(h, 404, body)
        return
    try:
        with srv.LOCK:
            rows = _all(srv)
            for r in rows:
                if r.get("id") == sid:
                    r["views"] = int(r.get("views") or 0) + 1
                    r["lastView"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
            srv.jwrite(FILE, rows)
    except Exception:
        pass
    m = cap.get("meta") or {}
    prof = (srv.profiles() or {}).get(cap.get("clientId")) or {}
    first = (str(prof.get("name") or "").split() or ["the applicant"])[0]
    try:
        rc = (srv.receipt_index()[0] or {}).get(cap["id"]) or {}
    except Exception:
        rc = {}
    stage = "Applied"
    try:
        import cap_portal
        outs = [o for o in cap_portal._outcomes(srv) if o.get("captureId") == cap["id"]]
        if outs:
            stage = str(outs[-1].get("outcome") or "Applied").replace("_", " ").capitalize()
    except Exception:
        pass
    if cap.get("unconfirmed"):
        stage = "Submitted, not confirmed"
    when = str(cap.get("time") or "")[:10]
    confirm = str(cap.get("confirmSaid") or cap.get("evidence") or "").strip()
    host = re.sub(r"^www\.", "", (re.match(r"^https?://([^/]+)", str(cap.get("url") or "")) or [None, ""])[1] or "")
    shot = _shot_data(srv, cap)
    exp = time.strftime("%d %b %Y", time.gmtime(rec["exp"]))
    rows = [("Role", m.get("jobTitle") or cap.get("title") or ""), ("Employer", m.get("company") or ""),
            ("Filed", when), ("Receipt", rc.get("receiptNo") or ""), ("Site", host),
            ("Confirmed by", confirm[:240])]
    table = "".join("<tr><th>%s</th><td>%s</td></tr>" % (e(k), e(str(v))) for k, v in rows if str(v or "").strip())
    body = ("<div class='top'>Y-AXIS · APPLICATION PROOF</div><h1>%s</h1><p class='co'>%s <span class='st'>%s</span></p>"
            "<div class='box'><table>%s</table></div>"
            "<div class='box'><b>The screen at the moment of submitting</b><div style='margin-top:10px'>%s</div></div>"
            "<p class='n'>Shared by %s through Y-Axis. Read-only: the answers given in the form and the resume are not shown. "
            "This link stops working on %s.</p>") % (
        e(m.get("jobTitle") or cap.get("title") or "Application"),
        ("at <b>" + e(m.get("company")) + "</b>") if m.get("company") else "",
        e(stage), table,
        ("<img alt='the confirmation screen' src='%s'>" % shot) if shot else "<p class='n'>No screenshot was saved for this application. The receipt above is the record.</p>",
        e(first), e(exp))
    _send(h, 200, _page("Application proof · Y-Axis", body))


def _send(h, status, page):
    data = page.encode("utf-8")
    h.send_response(status)
    h.send_header("Content-Type", "text/html; charset=utf-8")
    h.send_header("Cache-Control", "no-store")
    h.send_header("X-Robots-Tag", "noindex, nofollow")
    h.send_header("Referrer-Policy", "no-referrer")
    h.send_header("X-Frame-Options", "DENY")
    h.send_header("Content-Length", str(len(data)))
    h.end_headers()
    h.wfile.write(data)
