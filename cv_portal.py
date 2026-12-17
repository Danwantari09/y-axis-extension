"""The candidate portal: a CV as a PDF goes in, the profile comes out for the candidate to correct.

Everything here is the candidate's own record. The parse never guesses: a field the PDF does not
support comes back empty and marked `needs`, and the page asks them for it.
"""

import base64
import hashlib
import json
import os
import re
import time
from urllib.parse import parse_qs, urlparse

import cap_portal
import cvparse

DRAFT_FILE = "cv_drafts.json"
MAX_PDF = 6 * 1024 * 1024
SCALARS = ("name", "email", "phone", "location", "currentRole")


def _now():
    return time.strftime("%Y-%m-%dT%H:%M:%S%z")


def _drafts(srv):
    d = srv.jread(DRAFT_FILE, {}) or {}
    return d if isinstance(d, dict) else {}


def _put_draft(srv, cid, draft):
    with srv.LOCK:
        d = _drafts(srv)
        d[cid] = draft
        srv.jwrite(DRAFT_FILE, d)


def _drop_draft(srv, cid):
    with srv.LOCK:
        d = _drafts(srv)
        if cid in d:
            d.pop(cid, None)
            srv.jwrite(DRAFT_FILE, d)


def _public_draft(draft):
    """What the page gets: the parse, never the raw text of the CV."""
    if not draft:
        return None
    out = dict(draft)
    out.pop("text", None)
    return out


def _saved_view(prof):
    cv = prof.get("cv") or {}
    return {
        "saved": bool(cv.get("savedAt")),
        "file": cv.get("file") or "",
        "fileName": cv.get("fileName") or "",
        "uploadedAt": cv.get("uploadedAt") or "",
        "savedAt": cv.get("savedAt") or "",
        "corrected": cv.get("corrected") or [],
        "fields": {
            "name": prof.get("name", ""),
            "email": prof.get("email", ""),
            "phone": prof.get("phone", ""),
            "location": prof.get("location", ""),
            "currentRole": prof.get("currentRole", ""),
        },
        "employers": prof.get("employers") or [],
        "education": prof.get("education") or [],
        "skills": prof.get("skills") or [],
        "resumeOnFile": bool(prof.get("resume")),
    }


def _base_view(prof):
    """The one resume this client's record calls its base: the file, when it arrived, and what it is for."""
    b = prof.get("baseResume") or {}
    text = str(prof.get("resume") or "")
    return {
        "set": bool(b.get("fileName") or text),
        "fileName": b.get("fileName") or prof.get("resumeFile") or "",
        "file": b.get("file") or "",
        "sha256": b.get("sha256") or "",
        "bytes": b.get("bytes"),
        "uploadedAt": b.get("uploadedAt") or "",
        "version": int(b.get("version") or (1 if text else 0)),
        "textChars": len(text),
        "hasText": bool(text.strip()),
        "download": bool(b.get("file")),
    }


def _set_base(srv, cid, name, blob, text, source):
    """Make this file the client's base resume. Replacing it bumps the version, which is what makes every
    cached score stale: a score is cached against the resume text, so a new base is scored afresh and old
    applications keep the file they were actually sent with."""
    import hashlib
    sha = hashlib.sha256(blob).hexdigest()[:12]
    folder = os.path.join(getattr(srv, "DATA", ""), "cv")
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, "%s-%s.pdf" % (re.sub(r"[^A-Za-z0-9]", "", cid)[:20] or "c", sha))
    with open(path, "wb") as f:
        f.write(blob)
    with srv.LOCK:
        ps = srv.profiles()
        prof = ps.get(cid) or {}
        version = int((prof.get("baseResume") or {}).get("version") or 0) + 1
        prof["baseResume"] = {"fileName": name, "file": "data/cv/" + os.path.basename(path), "sha256": sha,
                              "bytes": len(blob), "uploadedAt": _now(), "version": version,
                              "textChars": len(text), "source": source}
        prof["baseResumeVersion"] = version
        prof["resume"] = text[:20000]
        prof["resumeFile"] = name
        ps[cid] = prof
        srv.jwrite("profiles.json", ps)
    return _base_view(prof)


def _applications(srv, cid):
    """The roles this person was put forward for, and where each one stands."""
    out = []
    try:
        jobs = cap_portal._jobs_for(srv, cid)
    except Exception as e:
        print("applications list failed:", e)
        jobs = []
    for j in jobs:
        out.append({
            "id": j.get("id"),
            "role": j.get("title") or "",
            "company": j.get("company") or "",
            "place": j.get("location") or "",
            "appliedOn": (j.get("date") or "")[:10],
            "state": j.get("stage") or "",
            "receipt": j.get("receiptNo") or "",
            "next": (j.get("next") or {}).get("label") if isinstance(j.get("next"), dict) else (j.get("next") or ""),
        })
    return out


def _clean_list(v, keys, limit=12):
    out = []
    for item in (v or [])[:limit]:
        if isinstance(item, str):
            item = {"line": item}
        if not isinstance(item, dict):
            continue
        row = {}
        for k in keys:
            row[k] = re.sub(r"\s+", " ", str(item.get(k) or "")).strip()[:200]
        if any(row.values()):
            out.append(row)
    return out


def handle(h, method, srv):
    p = urlparse(h.path).path
    if p not in ("/api/p/me/cv", "/api/p/me/cv/save", "/api/p/me/applications",
                 "/api/p/me/base-resume", "/api/p/me/base-resume/file", "/api/ext/base-resume/file"):
        return False
    who = cap_portal._who(h, srv)
    if not who:
        h._json({"error": "sign in required"}, 401)
        return True
    cid = who["sub"]
    if who.get("role") != "client":
        # A consultant applies on behalf of a client and needs that client's base resume at the moment of applying,
        # so the extension's fetch of the file is open to staff: a named client, a GET, and nothing else on this page.
        asked = ""
        try:
            asked = (parse_qs(urlparse(h.path).query).get("client") or [""])[0].strip()
        except Exception:
            asked = ""
        if not (p == "/api/ext/base-resume/file" and method == "GET" and re.match(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$", asked or "")):
            h._json({"error": "this page is for candidates. Staff work from the dashboard."}, 403)
            return True
        cid = asked
    prof = (srv.profiles() or {}).get(cid) or {}

    if p == "/api/p/me/applications" and method == "GET":
        h._json({"applications": _applications(srv, cid)})
        return True

    if p == "/api/p/me/cv" and method == "GET":
        h._json({"profile": _saved_view(prof), "draft": _public_draft(_drafts(srv).get(cid)),
                 "base": _base_view(prof)})
        return True

    if p == "/api/p/me/cv" and method == "POST":
        body = cap_portal._body(h)
        name = re.sub(r"[^\w .()\-]", "", str(body.get("fileName") or ""))[:120] or "cv.pdf"
        raw_b64 = str(body.get("data") or "")
        if not raw_b64:
            h._json({"error": "No file arrived. Choose the PDF and try again."}, 400)
            return True
        try:
            blob = base64.b64decode(raw_b64, validate=False)
        except Exception:
            h._json({"error": "That file could not be read. Send the CV as a PDF."}, 400)
            return True
        if not blob[:5] == b"%PDF-":
            h._json({"error": "That is not a PDF. Save your CV as a PDF and upload that file."}, 400)
            return True
        if len(blob) > MAX_PDF:
            h._json({"error": "That PDF is larger than 6 MB. Send a smaller one."}, 413)
            return True
        sha = hashlib.sha256(blob).hexdigest()[:12]
        folder = os.path.join(getattr(srv, "DATA", ""), "cv")
        os.makedirs(folder, exist_ok=True)
        path = os.path.join(folder, "%s-%s.pdf" % (re.sub(r"[^A-Za-z0-9]", "", cid)[:20] or "c", sha))
        with open(path, "wb") as f:
            f.write(blob)
        # the same reader the staff screen uses: several readings of the PDF, the one that loses least kept
        reading = cvparse.read_cv(blob)
        text = reading["text"]
        if not text or not text.strip():
            h._json({"error": "This PDF has no text we can read. If it is a scan or a photo, save it as a text PDF and try again, or type your details below.",
                     "needsTyping": True}, 422)
            return True
        parsed = cvparse.to_portal(reading["parsed"])
        draft = {"file": "data/cv/" + os.path.basename(path), "fileName": name, "sha256": sha,
                 "bytes": len(blob), "uploadedAt": _now(), "parsed": parsed, "text": text[:20000]}
        _put_draft(srv, cid, draft)
        h._json({"ok": True, "draft": _public_draft(draft)})
        return True

    if p == "/api/p/me/cv/save" and method == "POST":
        body = cap_portal._body(h)
        draft = _drafts(srv).get(cid) or {}
        parsed = (draft.get("parsed") or {})
        given = body.get("fields") or {}
        employers = _clean_list(body.get("employers"), ("title", "company", "period"))
        education = [row.get("line", "") for row in _clean_list(body.get("education"), ("line",)) if row.get("line")]
        skills = []
        for s in (body.get("skills") or [])[:40]:
            s = re.sub(r"\s+", " ", str(s or "")).strip()[:40]
            if s and s.lower() not in [x.lower() for x in skills]:
                skills.append(s)
        if not str(given.get("name") or "").strip():
            h._json({"error": "A name is needed before this can be saved."}, 400)
            return True
        updates = {k: re.sub(r"\s+", " ", str(given.get(k) or "")).strip()[:200] for k in SCALARS}
        # what the candidate changed, so the record says which values came from the CV and which they corrected
        corrected = []
        pf = {f["id"]: f.get("value") or "" for f in (parsed.get("fields") or [])}
        for k in SCALARS:
            if (pf.get(k) or "").strip() != (updates.get(k) or "").strip():
                corrected.append(k)
        was = [{"title": e.get("title") or "", "company": e.get("company") or "", "period": e.get("period") or ""}
               for e in (parsed.get("employers") or [])]
        if employers != was:
            corrected.append("employers")
        if education != [e.get("line") for e in (parsed.get("education") or [])]:
            corrected.append("education")
        if [s.lower() for s in skills] != [s.lower() for s in (parsed.get("skills") or [])]:
            corrected.append("skills")
        with srv.LOCK:
            ps = srv.profiles()
            prof = ps.get(cid) or {}
            prof.update(updates)
            prof["employers"] = employers
            prof["education"] = education
            prof["skills"] = skills
            if draft.get("text"):
                prof["resume"] = draft["text"]
            prof["resumeFile"] = draft.get("fileName") or prof.get("resumeFile") or ""
            _v = int((prof.get("baseResume") or {}).get("version") or 0) + 1
            prof["baseResume"] = {"fileName": draft.get("fileName") or "", "file": draft.get("file") or "",
                                  "sha256": draft.get("sha256") or "", "bytes": draft.get("bytes"),
                                  "uploadedAt": draft.get("uploadedAt") or "", "version": _v,
                                  "textChars": len(str(draft.get("text") or "")), "source": "the candidate portal"}
            prof["baseResumeVersion"] = _v
            prof["cv"] = {"file": draft.get("file") or "", "fileName": draft.get("fileName") or "",
                          "uploadedAt": draft.get("uploadedAt") or "", "savedAt": _now(),
                          "corrected": corrected,
                          "fromCv": sum(1 for f in (parsed.get("fields") or []) if f.get("value"))}
            ps[cid] = prof
            srv.jwrite("profiles.json", ps)
        _drop_draft(srv, cid)
        h._json({"ok": True, "profile": _saved_view(prof), "base": _base_view(prof), "corrected": corrected})
        return True

    if p == "/api/p/me/base-resume" and method == "GET":
        h._json({"base": _base_view(prof)})
        return True

    if p == "/api/p/me/base-resume/file" or p == "/api/ext/base-resume/file":
        b = prof.get("baseResume") or {}
        rel = str(b.get("file") or "")
        fp = os.path.join(getattr(srv, "ROOT", ""), rel) if rel else ""
        if fp and not os.path.exists(fp):
            tail = rel.split("data/", 1)[-1]
            alt = os.path.join(getattr(srv, "DATA", ""), tail)
            if os.path.exists(alt):
                fp = alt
        if not fp or not os.path.exists(fp):
            h._json({"error": "There is no base resume file stored on this record yet."}, 404)
            return True
        with open(fp, "rb") as f:
            blob = f.read()
        name = re.sub(r"[^\w .()\-]", "", str(b.get("fileName") or "base-resume.pdf"))[:120] or "base-resume.pdf"
        h.send_response(200)
        h.send_header("Content-Type", "application/pdf")
        h.send_header("Content-Length", str(len(blob)))
        h.send_header("Content-Disposition", 'inline; filename="%s"' % name)
        h.send_header("Cache-Control", "no-store")
        h.end_headers()
        h.wfile.write(blob)
        return True

    if p == "/api/p/me/base-resume" and method == "POST":
        body = cap_portal._body(h)
        name = re.sub(r"[^\w .()\-]", "", str(body.get("fileName") or ""))[:120] or "base-resume.pdf"
        try:
            blob = base64.b64decode(str(body.get("data") or ""), validate=False)
        except Exception:
            h._json({"error": "That file could not be read. Send the resume as a PDF."}, 400)
            return True
        if not blob[:5] == b"%PDF-":
            h._json({"error": "That is not a PDF. Save the resume as a PDF and upload that file."}, 400)
            return True
        if len(blob) > MAX_PDF:
            h._json({"error": "That PDF is larger than 6 MB. Send a smaller one."}, 413)
            return True
        folder = os.path.join(getattr(srv, "DATA", ""), "cv")
        os.makedirs(folder, exist_ok=True)
        tmp = os.path.join(folder, "incoming-%s.pdf" % hashlib.sha256(blob).hexdigest()[:12])
        with open(tmp, "wb") as f:
            f.write(blob)
        text = None
        try:
            text = srv.extract_resume_text(tmp)
        except Exception as e:
            print("base resume text extraction failed:", e)
        if not text or not text.strip():
            os.remove(tmp)
            h._json({"error": "This PDF has no text we can read, so scores could not be measured against it. If it is a scan, save it as a text PDF and try again."}, 422)
            return True
        base = _set_base(srv, cid, name, blob, text, "the candidate portal")
        try:
            os.remove(tmp)
        except Exception:
            pass
        h._json({"ok": True, "base": base, "rescores": True,
                 "note": "Every score is measured against the base resume, so the scores on the board are recomputed against this file."})
        return True

    h._json({"error": "not found"}, 404)
    return True
