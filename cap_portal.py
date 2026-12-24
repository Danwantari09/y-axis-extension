"""Client dashboards + staff dashboard API, on top of the local capture store.
Everything shown comes from data/captures.json, receipts.json and outcomes.json (outcomes are logged by staff).
Nothing is invented: a field with no recorded value says so."""
import telegram_notify, threading, gmail_sync, interview_prep, company_logo
import base64, hashlib, hmac, json, os, re, secrets, time
from urllib.parse import urlparse, parse_qs

TTL = 4 * 3600
EXT_TTL = 14 * 24 * 3600   # the extension's sign-in: it can read every client's contacts, so it lasts two weeks, not 90 days
STAFF = {"staff": "staff-demo-1"}   # DEMO staff login, local only (hosted mode refuses to start with it)
FAILS = {}   # (ip, username) -> recent failure times, in memory




def _resume_answered(srv, cap, r):
    """The answer this capture already has to "which resume went", in words, or "". A skip is an answer: it is
    remembered for that client on that site, so the prompt must not come back on a reload."""
    import resume_memory
    if (r or {}).get("name") or (r or {}).get("sha256"):
        return cap.get("resumeSource") or "a resume is recorded on this capture"
    if cap.get("resumeSkipped"):
        return "filed without a resume - the site was asked and skipped"
    host = resume_memory.host_of(cap.get("url") or "")
    mem = resume_memory.get(srv, cap.get("clientId") or "", host) if host else {}
    if mem:
        where = resume_memory.label_for(host) or host
        if mem.get("skipped"):
            return "skipped on " + where + " - no resume is sent there"
        return "remembered for " + where + ": " + (mem.get("name") or "a resume is on file")
    return ""


def _posting_link(cap):
    """The posting's own address. A capture taken on a search page carries the search address, and linking that as
    "the posting" sends the person to a list that will not show the same job tomorrow. The job page's address wins;
    when the capture never had one the field is left empty, so the page says the link was not captured."""
    import jobs as _jc
    for u in (str((cap.get("job") or {}).get("url") or ""), str(cap.get("url") or "")):
        if not u:
            continue
        try:
            host = (urlparse(u).hostname or "").lower()
            path = urlparse(u).path or "/"
        except Exception:
            continue
        if any(host == h or host.endswith("." + h) for h in _jc.NOT_JOB_HOSTS):
            continue
        if re.search(r"/search", path, re.I):
            continue        # a search page is not a posting, whatever else the address says
        if _jc.NOT_JOB_PATH.search(path) and not re.search(r"/(job|jobs|career|careers)/[^/]+", path, re.I):
            continue
        # the page the application landed on is the thank-you page, not the ad: drop that last step so the link
        # opens the posting (…/jobs/4001/confirmation -> …/jobs/4001)
        u = re.sub(r"/(confirmation|confirm|thank-?you|thanks|submitted|success|applied|complete|done)/?(?=$|\?)", "", u, flags=re.I)
        return u
    return ""


def _filer_name(srv, by):
    """Who filed an application, as a client should read it: the consultant's name from their staff account, never
    a login name. The built-in admin login and anything unknown read as "your Y-Axis consultant"."""
    by = str(by or "")
    if not by:
        return ""
    try:
        a = (_accounts(srv) or {}).get(by) or {}
    except Exception:
        a = {}
    name = str(a.get("name") or "").strip()
    return name if name and name != by else "your Y-Axis consultant"


def _flat_s(x):
    return re.sub(r"[^a-z0-9]+", " ", str(x or "").lower()).strip()


_IMPERATIVE_LABEL = re.compile(
    r"^\s*(?:please\s+)?(?:type|enter|add|select|choose|provide|input|fill\s+in)\b[\s:.\-]*"
    r"(?:(?:your|the|a|an)\s+)?(.*)$", re.I)


def _answer_label(label):
    """A form's instruction is not a field name: the box that says "Type phone number" holds the phone number, and
    the record should call it that. One rule, applied when the record is read, so no stored capture is rewritten and
    every page and document names the field the same way.

    A label that only looks like an instruction is left alone: "Type of employment" and "Additional information"
    are field names, not orders, and nothing is stripped when no noun would be left."""
    s = str(label or "").strip()
    m = _IMPERATIVE_LABEL.match(s)
    if not m:
        return s
    rest = (m.group(1) or "").strip(" .:-*")
    if len(rest) < 2:
        return s
    if re.match(r"^(of|or|and|in|to|for|by|with|from)\b", rest, re.I):
        return s
    if len(rest) > 40 or " - " in rest or " \u2013 " in rest or rest.count(" ") > 6:
        # a consent sentence that happens to open with a verb is not a field name, and trimming it would turn a
        # statement the person agreed to into a fragment: leave the sentence exactly as the page wrote it
        return s
    return rest[0].upper() + rest[1:]


def _is_form_artifact(label, value):
    """A multi-step form carries its own machinery in the same fields as the answers: a page counter, a step
    indicator, a hidden token. None of those is something we filled in for a person, so the receipt does not
    present them as answers."""
    lab = re.sub(r"[^a-z ]", " ", str(label or "").lower()).strip()
    val = str(value or "").strip()
    if not lab:
        return True
    if re.search(r"\b(current page|page number|page no|step|step number|wizard|section number|progress)\b", lab):
        return True
    if re.search(r"\b(csrf|token|nonce|otp|hidden|session|captcha|recaptcha)\b", lab):
        return True
    if re.match(r"^\s*(page|step)\s*\d+\s*$", lab) and re.match(r"^\d+$", val):
        return True
    return False


def _picture_for(srv, cap):
    """Which picture this capture can show, and whether its proof is complete.

    The crop that proves the application is the first choice. If the disk has lost it, the archive is asked, and if
    the archive has nothing under that path the capture id is used to find it under another one. When the crop is
    gone everywhere, the stored full-page image stands in for it, because a page that says "the file is gone" is
    worse than a page that shows the whole screen it was cut from. Only when neither exists is the proof incomplete,
    and that is a fact for staff, not a sentence for the client."""
    def find(rel):
        rel = str(rel or "").lstrip("/")
        if not rel:
            return ""
        full = os.path.normpath(os.path.join(getattr(srv, "ROOT", ""), rel))
        try:
            if os.path.exists(full) and os.path.getsize(full) > 0:
                return "/" + rel
        except Exception:
            pass
        try:
            if srv.blob_bytes(rel):
                return "/" + rel
        except Exception:
            pass
        return ""

    crop = find(cap.get("screenshot"))
    if crop:
        return crop, ""
    full = find(cap.get("fullScreenshot"))
    if full:
        return full, ""
    if cap.get("screenshot") or cap.get("fullScreenshot"):
        return "", "incomplete"
    return "", ""


def _resume_relation(sent, base):
    """How the resume sent compares with the base resume on the record. Three answers, decided on the full SHA-256:
    the same file, the same file under another name, or a different file."""
    s_hash = str((sent or {}).get("sha256") or "").lower()
    b_hash = str((base or {}).get("sha256") or "").lower()
    s_name = str((sent or {}).get("name") or "").strip().lower()
    b_name = str((base or {}).get("fileName") or "").strip().lower()
    if not s_hash or not b_hash:
        return "unknown"
    # the base fingerprint is stored as its first 12 characters, so the comparison is made over the length both
    # share: a match there is the same file, and only a mismatch over that overlap is a different one
    n = min(len(s_hash), len(b_hash))
    if n >= 8 and s_hash[:n] == b_hash[:n]:
        return "same" if s_name == b_name else "same-file-other-name"
    return "different"


def _resume_not_compared(cap, prof):
    """True when a resume went for this job and was never measured: missed, unreadable, or a file that reached us
    by name only and is not the base one. Its match must then not be shown as the sent resume's - the stored
    match fell back to the base resume."""
    r = cap.get("resume") or {}
    if (cap.get("resumeGap") or {}).get("missed") or cap.get("resumeUnreadable"):
        return True
    if r.get("fromSite"):
        # picked from the resumes saved on the site: only its name is known. The match on the record is the base
        # resume's, and calling it "the resume that was sent" was not true, unless the base resume is what went
        return not (r.get("matchesBase") or r.get("path") or cap.get("resumeText"))
    return bool(r.get("name") and not r.get("path") and not cap.get("resumeText")
                and not (cap.get("match") or {}).get("base")
                and str(r.get("sha256") or "")[:12] != str(((prof or {}).get("baseResume") or {}).get("sha256") or "")[:12]
                and "base resume" not in str(cap.get("resumeSource") or ""))


def _capture_payload(srv, cap, prof, rc, receipt_from=""):
    """Everything the capture page shows, in one place, so the page and the PDF it exports can never drift:
    the page renders this JSON, and the PDF is printed from an HTML document built from the same JSON."""
    import jobs_fit, resume_memory
    _picture, _proof_state = _picture_for(srv, cap)
    answers = []
    for f in cap.get("fields") or []:
        t = str(f.get("type") or "").lower()
        if t in ("password", "hidden") or re.search(r"password|csrf|token|otp", str(f.get("name") or ""), re.I):
            continue
        answers.append({"label": _answer_label(f.get("label") or f.get("name") or ""), "value": str(f.get("value") or "")[:6000]})
    r = cap.get("resume") or {}
    used = ""
    if r.get("path"):
        try:
            used = srv.extract_resume_text(os.path.join(srv.ROOT, r["path"])) or ""
        except Exception:
            used = ""
    if not used and cap.get("resumeText"):
        used = str(cap.get("resumeText"))
    if not used:
        used = str((prof or {}).get("resume") or "")
    # the job's own words, wherever the capture kept them: the ad the person read is the job snapshot, and the page
    # the confirmation landed on is often just the confirmation
    # the job ad's own words only: the whole saved page carries the site's menu, other jobs' cards and the
    # "jobs you might like" panel, and their skills were being reported as this job's
    jd = srv.ad_text(cap)[:12000]
    # the same measurement as the card and the receipt: this ad against the text of the resume that went. Skills typed on
    # the profile are not in that file, so they are not counted as if they were
    own = cap.get("match") if isinstance(cap.get("match"), dict) and "terms" in cap["match"] else None
    mm = own or (srv.jd_match(jd, used) if used else {"pct": None, "missing": [], "matched": []})
    return {
        "capture": dict({k: cap.get(k) for k in ("id", "clientId", "kind", "url", "title", "time", "evidence", "trigger",
                                            "shotStrategy", "proofBlocked", "unconfirmed", "meta", "job", "by", "duplicateOf", "resumeBuiltOnSite", "accountMismatch", "accountCleared")},
                        shotWhy=_shot_reason(cap),
                        # the evidence the record itself carries, with the old promise taken out
                        evidence=_clean_evidence(cap.get("evidence")),
                        companyRefused=cap.get("companyRefused") or "", companyNotRead=cap.get("companyNotRead") or "",
                        # the record page reads these off the capture itself, and they are the same values as the
                        # top-level ones, so a page can never say "not recorded" about a fact the API returns
                        filedBy=_filer_name(srv, cap.get("by")), durationSeconds=_duration_seconds(cap),
                        durationBasis=_duration_basis(cap)),
        "shotUrl": _picture,
        "fullShotUrl": (("/" + cap["fullScreenshot"]) if cap.get("fullScreenshot") and _picture != ("/" + str(cap.get("screenshot") or "")) else ""),
        "shotCheck": cap.get("shotCheck") or {},
        # staff see this; a client is shown the picture that is on file, or a neutral line, never a data-loss note
        "proofIncomplete": _proof_state == "incomplete",
        "receiptNo": (rc or {}).get("receiptNo") or "",
        # the capture the number was filed with, when this page is a later step of that application
        "receiptFromCapture": receipt_from,
        "receiptNoFormerly": [n for n in ((rc or {}).get("superseded") or []) if n],
        # a one-letter evidence line is not evidence: say it was not recorded rather than printing a stray letter
        "evidence": (_clean_evidence(cap.get("evidence")) if len(str(cap.get("evidence") or "").strip()) >= 8 else ""),
        "proofPage": "/capture.html?id=" + cap["id"],
        "answers": answers,
        "resume": r,
        "resumeSource": cap.get("resumeSource") or "",
        "resumeGap": cap.get("resumeGap") or None,
        "resumeUnreadable": cap.get("resumeUnreadable") or None,
        # a file that went for this job and was never measured: the staff task to attach it
        "resumeNotCompared": _resume_not_compared(cap, prof),
        "baseResumeOnFile": bool((prof or {}).get("resume")),
        "clientName": (prof or {}).get("name") or cap.get("clientId") or "",
        "filedBy": _filer_name(srv, cap.get("by")),
        # the job ad on its own, as the page shows it; the skill match is measured against exactly this text
        "jdText": jd,
        "fit": {"pct": mm.get("pct"), "matched": mm.get("matched") or [], "missing": mm.get("missing") or [],
                "total": len(mm.get("terms") or []),
                # the same ad against the base resume, when a different resume went: what the change did, in skills
                "base": (lambda bt: (lambda b: {"matched": b.get("matched") or [], "count": len(b.get("matched") or [])})(
                    srv.jd_match(jd, bt))
                    if bt and used and bt.strip() != str(used).strip() else None)(str((prof or {}).get("resume") or "")),
                "resumeHash": (r.get("sha256") or "")[:16], "basis": mm.get("basis")},
        "whatChanged": jobs_fit.what_changed(used, str((prof or {}).get("resume") or ""), mm.get("pct"), mm.get("missing") or []),
        # the receipt lines: both addresses, the file that went with its version and fingerprint, what the page let us
        # fill and what it did not, who filed it, how long it took, and when we pick it up again if nobody answers.
        "links": {"posting": _posting_link(cap),
                  "appliedAt": (cap.get("url") if ((cap.get("job") or {}).get("url") and cap.get("url") != (cap.get("job") or {}).get("url")) else "")},
        # the resume question, answered once per client per site: base, uploaded or skipped all count, and the page
        # asks only when none of the three has been answered for this client on this site
        "resumeAnswered": _resume_answered(srv, cap, r),
        "resumeSent": {"name": r.get("name") or "", "version": r.get("version"), "sha256": r.get("sha256") or "",
                       "stored": bool(r.get("stored")), "fromSite": bool(r.get("fromSite")), "matchesBase": bool(r.get("matchesBase")),
                       "deletedAt": r.get("deletedAt") or ""},
        "resumeUnknown": bool(cap.get("resumeUnknown")),
        "filled": [{"label": a["label"], "value": a["value"]} for a in answers
                   if str(a.get("value") or "").strip() and not _is_form_artifact(a["label"], a["value"])],
        # one sentence for a capture that recorded no answers, so the record and the document can say what was
        # filed instead of printing "0 answers"
        "submittedLine": _form_line(cap, [a for a in answers
                                          if str(a.get("value") or "").strip()
                                          and not _is_form_artifact(a["label"], a["value"])]),
        "missing": _missing_fields(cap),
        "whoApplied": _filer_name(srv, cap.get("by")),
        "durationSeconds": _duration_seconds(cap),
        "durationBasis": _duration_basis(cap),
        "nextStep": _follow_up_line(cap),
        # which file went, and which file the record calls the base: two names and two hashes, so a receipt can
        # say "this application used a different resume" and show both rather than asserting it in prose
        "resumeFiles": {
            "sent": {"name": r.get("name") or "", "sha256": r.get("sha256") or "", "source": cap.get("resumeSource") or ""},
            "base": {"name": ((prof or {}).get("baseResume") or {}).get("fileName") or "",
                     "sha256": ((prof or {}).get("baseResume") or {}).get("sha256") or ""},
            "differs": bool(r.get("sha256") and ((prof or {}).get("baseResume") or {}).get("sha256")
                            and r.get("sha256") != ((prof or {}).get("baseResume") or {}).get("sha256")),
            # the whole hash decides this, never a prefix: two files can share their first characters
            "relation": _resume_relation(r, (prof or {}).get("baseResume") or {}),
        },
    }


# Bump this whenever the printed document itself changes. A cached PDF is keyed on the payload, which stays the same
# when only the layout moves, so without this a fixed receipt would keep being served from the old render.
PDF_RENDER_VERSION = 9
from html import escape as _html_escape


# How long we leave an employer before picking the application up ourselves. One number, in one place, because the
# receipt promises it in words: change it here and every receipt says the new thing.
FOLLOW_UP_DAYS = int(os.environ.get("FOLLOW_UP_DAYS") or 7)


def _as_time(v):
    """An ISO timestamp from a capture, as a datetime, or None when it is missing or unreadable."""
    import datetime
    t = str(v or "").strip()
    if not t:
        return None
    t = t.replace("Z", "+00:00")
    try:
        d = datetime.datetime.fromisoformat(t)
    except Exception:
        for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
            try:
                d = datetime.datetime.strptime(t[:19], fmt)
                break
            except Exception:
                d = None
        if d is None:
            return None
    return d


def _duration_basis(cap):
    """Which two moments the duration is measured between, in words. A capture where no field was touched has no
    first-field time, so it is measured from the moment the extension first saw the page - said out loud, never
    passed off as the tighter measurement."""
    m = cap.get("meta") or {}
    if _as_time(m.get("formStartedAt")):
        return "from the first field touched to the submit"
    if _as_time(m.get("pageSeenAt")):
        return "from the page opening to the submit"
    return ""


def _duration_seconds(cap):
    """From the first field touched (or the page opening, when no field was touched) to the submit, both recorded
    on the capture. Not estimated: absent when either timestamp is missing, and the receipt then says so."""
    m = cap.get("meta") or {}
    a, b = _as_time(m.get("formStartedAt") or m.get("pageSeenAt")), _as_time(m.get("submittedAt") or cap.get("time"))
    if a and b:
        try:
            secs = int((b - a).total_seconds())
            return secs if 0 <= secs <= 24 * 3600 else None
        except Exception:
            return None
    v = m.get("durationSeconds") or m.get("secondsToSubmit")
    try:
        return int(v) if v not in (None, "") else None
    except Exception:
        return None


def _follow_up_line(cap):
    """What happens next, and only what is actually scheduled.

    This used to compute a date from the submit (submit + FOLLOW_UP_DAYS) and print it as a promise, on every record,
    with nothing anywhere that would act on it. A date in a receipt is a commitment the client can hold us to, so it
    is printed only when a follow-up item exists for this application. Nothing in the system creates one yet, and the
    line says exactly that instead of inventing a deadline."""
    item = None
    for f in (cap.get("followUps") or []):
        if isinstance(f, dict) and str(f.get("dueAt") or "").strip():
            item = f
            break
    if item:
        due = _as_time(item.get("dueAt"))
        if due:
            return {"line": "a follow-up is scheduled for %s" % due.strftime("%d %b %Y"),
                    "date": due.strftime("%Y-%m-%d"), "scheduled": True,
                    "owner": str(item.get("owner") or "")}
    return {"line": "no follow-up is scheduled on this application yet",
            "date": "", "scheduled": False, "owner": ""}


def phone_ok(value):
    """A phone is digits with an optional leading +, 7 to 15 of them once spaces, dashes and brackets are gone.
    The extension matches on digits and ignores anything under 7, so a number that fails this is not a number."""
    s = str(value or "").strip()
    if not s:
        return True                      # the field is optional; empty is honest, junk is not
    digits = re.sub(r"[\s\-()./]", "", s)
    return bool(re.fullmatch(r"\+?\d{7,15}", digits))


_IDENTITY_LABEL = re.compile(
    r"\b(first name|last name|full name|surname|given name|e-?mail|phone|mobile|contact number|location|city|"
    r"address|country|linkedin|postal|zip)\b", re.I)


def _form_line(cap, answers):
    """What was submitted, in one sentence, for a capture that recorded no answers.

    "0 answers" is a number about our own recording, not about the application: the form was filled and the submit
    was confirmed, and the person reading the receipt needs to know what the page asked for and why the answers are
    not in the document."""
    if answers:
        return ""
    m = cap.get("meta") or {}
    site = str(m.get("site") or "").strip()
    try:
        asked = int(m.get("fieldsAsked") or 0)
    except Exception:
        asked = 0
    conf = str(m.get("confirmationText") or "").strip()
    line = ("the %s form" % site if site else "the form")
    if asked:
        line += " asked for %d field%s" % (asked, "" if asked == 1 else "s")
    line += " and the submit was confirmed"
    if conf:
        line += " by the page saying \u201c%s\u201d" % conf[:80]
    line += ", but no answer was recorded on this capture."
    line += " The identity fields the extension could not record are listed below as asked, not recorded."
    return line


def _missing_fields(cap):
    """What the page asked for and we could not answer, in the capture's own words. Never a guess at why."""
    m = cap.get("meta") or {}
    raw = m.get("fieldsMissing")
    out = []
    if isinstance(raw, list):
        for x in raw[:20]:
            if isinstance(x, dict):
                _lab = _answer_label(str(x.get("label") or ""))[:80]
                _why = str(x.get("reason") or "")[:160]
                if _lab and _IDENTITY_LABEL.search(_lab) and "left empty" in _why:
                    # the page asked for it and no value came back with the capture: say that, rather than implying
                    # the person left their own name out
                    _why = "asked, not recorded"
                out.append({"label": _lab, "reason": _why})
            elif str(x or "").strip():
                out.append({"label": _answer_label(str(x))[:80], "reason": ""})
    elif isinstance(raw, str):
        for part in [p.strip() for p in raw.split(";") if p.strip()][:20]:
            out.append({"label": _answer_label(part)[:80], "reason": ""})
    return out


def _fit_line(fit):
    """The fit sentence for the document, in the page's own words. A percentage is only printed when something
    matched: "0% - gaps: content" reads as a verdict on the person when all it means is that the posting named one
    word the checker knows and the resume did not use it."""
    fit = fit or {}
    pct = fit.get("pct")
    matched = fit.get("matched") or []
    missing = fit.get("missing") or []
    if pct is None:
        return "<span class='miss'>not scored: the job ad named fewer than three skills</span>"
    if pct == 0:
        # a bare "0%" in a document that gets forwarded reads as a verdict on the person: say what was compared
        return ("<span class='miss'>The resume sent does not use the words this job ad uses: %s.</span>"
                % _html_escape(", ".join(str(x) for x in missing)))
    return ("%d%%" % pct) + (" - gaps: " + _html_escape(", ".join(str(x) for x in missing)) if missing else "")


def _follow_up_text(s):
    """The pages stopped promising an automatic follow-up: the date is when the application comes up for review and
    the consultant decides. The document says the same thing, so it cannot outlive the promise it made."""
    s = str(s or "")
    s = re.sub(r"\bwe follow up on this application\b", "it comes up for review, and your consultant decides then whether to follow up", s, flags=re.I)
    return re.sub(r"\bwe follow up\b", "it comes up for review", s, flags=re.I)


def _pdf_path(srv, cap, payload):
    """Where the rendered PDF for this capture and this exact payload lives, and the bytes if it is already there.
    One place decides the name, so the record page and the download cannot disagree about which file is current."""
    import hashlib as _hl, json as _js
    shot_sig = ""
    try:
        sp = os.path.join(getattr(srv, "ROOT", ""), str(cap.get("screenshot") or ""))
        if cap.get("screenshot") and os.path.exists(sp):
            st_shot = os.stat(sp)
            shot_sig = "%d:%d" % (st_shot.st_size, int(st_shot.st_mtime))
    except Exception:
        shot_sig = ""
    fp = _hl.sha1(_js.dumps({"v": PDF_RENDER_VERSION, "shot": shot_sig, "p": payload},
                            sort_keys=True, default=str).encode()).hexdigest()[:12]
    return os.path.join(os.path.join(getattr(srv, "DATA", ""), "pdf"), "%s-%s.pdf" % (cap.get("id"), fp))


def _pdf_ready(srv, cap, payload):
    """The cached PDF for this payload, or None. Never renders."""
    try:
        path = _pdf_path(srv, cap, payload)
        if os.path.exists(path) and os.path.getsize(path) > 1000:
            with open(path, "rb") as f:
                return f.read()
    except Exception:
        pass
    return None


_PDF_RENDER_LOCK = None


def _pdf_warm(srv, cap, payload):
    """Render the PDF in the background and store it, so the person who opens the record and then presses Download
    does not wait 20-odd seconds for a render the host may cut off. Best effort: a failure here changes nothing.

    One render in the whole process at a time, and a second ask while one is running is dropped rather than queued:
    each render is a headless Chromium, this host gives us a small slice of memory, and a page that polls while a
    render runs would otherwise start another one every few seconds until the instance was killed."""
    global _PDF_RENDER_LOCK
    try:
        if _PDF_RENDER_LOCK is None:
            import threading as _th
            _PDF_RENDER_LOCK = _th.Lock()
        if not _PDF_RENDER_LOCK.acquire(False):
            return
    except Exception:
        return
    try:
        if _pdf_ready(srv, cap, payload):
            return
        pdf = _capture_pdf(srv, payload)
        if not pdf:
            return
        path = _pdf_path(srv, cap, payload)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        tmp = path + ".tmp"
        with open(tmp, "wb") as f:
            f.write(pdf)
        os.replace(tmp, path)
    except Exception as e:
        print("pdf warm failed:", e)
    finally:
        try:
            _PDF_RENDER_LOCK.release()
        except Exception:
            pass


def _capture_pdf(srv, payload):
    """The page as a PDF, printed by the same headless Chromium the receipts already use, from an HTML
    document built out of the same payload the page renders."""
    import html as _html
    import subprocess, tempfile
    c = payload.get("capture") or {}
    m = c.get("meta") or {}
    def e(x):
        return _html.escape(str(x or ""))
    links = payload.get("links") or {}
    sent = payload.get("resumeSent") or {}
    filled = payload.get("filled") or []
    missing = payload.get("missing") or []
    nxt = payload.get("nextStep") or {}
    def a1(u, label=None):
        u = str(u or "")
        if not u:
            return "<span class='miss'>not recorded</span>"
        return "<a href='%s'>%s</a>" % (e(u), e(label or u))
    def ist(x):
        """A time in India time, labelled: the document is forwarded, and a bare clock is ambiguous."""
        t = srv.ist_time(x)
        return (t + " IST") if t else ""
    def dur(secs):
        if secs in (None, ""):
            return "<span class='miss'>not recorded</span>"
        try:
            secs = int(secs)
        except Exception:
            return "<span class='miss'>not recorded</span>"
        mins, sec = divmod(secs, 60)
        return ("%d min %d s" % (mins, sec)) if mins else ("%d s" % sec)
    filled_rows = "".join("<tr><th>%s</th><td>%s</td></tr>" % (e(a["label"]), e(a["value"])) for a in filled)
    if not filled_rows:
        # a capture can come back with no answers recorded while the application itself was filed and confirmed: the
        # document says what the page asked for rather than counting our own recording as the submission
        filled_rows = "<tr><td colspan='2'>%s</td></tr>" % e(payload.get("submittedLine") or "no answers were recorded on this capture")
    missing_rows = "".join("<tr><th>%s</th><td>%s</td></tr>" % (e(x.get("label")), e(x.get("reason") or "the page would not take a value")) for x in missing)
    fit = payload.get("fit") or {}
    wc = payload.get("whatChanged") or {}
    # the picture goes in the document itself: headless Chromium prints from a file:// document, where a
    # server-relative path like /data/shots/x.png points at nothing. The crop that proves the application is the
    # first image, with the whole page behind it when the capture kept one.
    import base64 as _b64
    shot_imgs = []
    wanted = [str(payload.get("shotUrl") or "").lstrip("/"), str(payload.get("fullShotUrl") or "").lstrip("/")]
    for rel in wanted:
        if not rel:
            continue
        sp = os.path.normpath(os.path.join(srv.ROOT, rel))
        data = None
        try:
            if os.path.exists(sp) and os.path.getsize(sp) > 0:
                with open(sp, "rb") as f:
                    data = f.read()
        except Exception:
            data = None
        if not data:
            # the disk is the fast path, not the only one: the archive holds every file the store has seen, and the
            # proof page shows the same picture from it. A document that says a screenshot was filed must contain it.
            try:
                data = srv.blob_bytes(rel)
            except Exception:
                data = None
        if data:
            shot_imgs.append("data:image/png;base64," + _b64.b64encode(data).decode())
    doc = """<!doctype html><html><head><meta charset="utf-8"><style>
body{font:13px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1b1b19;margin:28px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:13px;margin:16px 0 6px;text-transform:uppercase;letter-spacing:.06em;color:#6c6c64}
table{width:100%%;border-collapse:collapse}th{text-align:left;width:34%%;color:#6c6c64;font-weight:500;padding:4px 0;vertical-align:top}
td{padding:4px 0;border-bottom:1px solid #e5e3dc}img{max-width:100%%;border:1px solid #e5e3dc}
a{color:#12261b}.mut{color:#6c6c64}.miss{color:#8a6d1f}.proof{break-before:page;page-break-before:always}</style></head><body>
<h1>%s</h1><p class="mut">%s</p>
<h2>Receipt</h2><p><b>%s</b></p><p class="mut">%s</p>
<h2>The job</h2><table>
<tr><th>Role</th><td>%s</td></tr>
<tr><th>Company</th><td>%s</td></tr>
<tr><th>Place</th><td>%s</td></tr>
<tr><th>Date</th><td>%s</td></tr>
<tr><th>Posting</th><td>%s</td></tr>
<tr><th>Applied at</th><td>%s</td></tr>
</table>
<h2>What we filled in</h2>%s
<h2>What the page would not let us fill</h2>%s
<h2>The resume that went out</h2><table>
<tr><th>File</th><td>%s</td></tr>
<tr><th>Version</th><td>%s</td></tr>
<tr><th>SHA-256</th><td>%s</td></tr>
<tr><th>Where it came from</th><td>%s</td></tr>
</table>
<h2>Fit against that resume</h2><p>%s</p>
<h2>What changed</h2><p>%s</p>
<h2>Who applied</h2><table>
<tr><th>Filed by</th><td>%s</td></tr>
</table>
<h2>What happens next</h2><p>%s</p>
<div class="proof"><h2>The proof</h2>%s</div>
</body></html>""" % (
        e(m.get("jobTitle") or c.get("title") or "Capture"),
        e(" . ".join([x for x in [m.get("company"), m.get("location"), ist(c.get("time"))] if x])),
        e(payload.get("receiptNo") or "no receipt"),
        e(("confirmed by the page we captured: " + (c.get("confirmSaid") or "")) if (c.get("confirmedBy") == "page" and not c.get("unconfirmed") and c.get("confirmSaid")) else (c.get("evidence") or "")),
        e(m.get("jobTitle") or "") or "<span class='miss'>not recorded</span>",
        e(m.get("company") or "") or "<span class='miss'>not recorded</span>",
        e(m.get("location") or "") or "<span class='miss'>not recorded</span>",
        e(ist(c.get("time"))) or "<span class='miss'>not recorded</span>",
        a1(links.get("posting")),
        a1(links.get("appliedAt")) if links.get("appliedAt") else "<span class='mut'>the same address as the posting</span>",
        ("<table>%s</table>" % filled_rows) if filled_rows else "<p class='miss'>no answers were recorded on this capture</p>",
        ("<table>%s</table>" % missing_rows) if missing_rows else "<p class='mut'>nothing: the page took every value we had</p>",
        e(sent.get("name") or "") or "<span class='miss'>not recorded</span>",
        (e(sent.get("version")) if sent.get("version") not in (None, "") else "<span class='miss'>not recorded</span>"),
        ("<code>%s</code>" % e(sent.get("sha256"))) if sent.get("sha256") else "<span class='miss'>not recorded</span>",
        e(payload.get("resumeSource") or "") or "<span class='miss'>not recorded</span>",
        _fit_line(fit),
        e(wc.get("line") or "nothing to say"),
        e(payload.get("whoApplied") or "") or "<span class='miss'>not recorded</span>",
        # no Duration row: this PDF goes to the client, and the applying time is staff only (decided 21 Dec)
        e(_follow_up_text(nxt.get("line") or "")) or "<span class='miss'>not recorded</span>",
        ("".join("<p><img src='%s'></p>" % u for u in shot_imgs)) if shot_imgs else
        ("<p class='miss'>no screenshot was filed</p>" if not (any(wanted) or payload.get("proofIncomplete"))
         else "<p class='miss'>the picture filed with this application is held on record; ask your consultant for a copy</p>"))
    d = tempfile.mkdtemp()
    hp = os.path.join(d, "capture.html")
    with open(hp, "w", encoding="utf-8") as f:
        f.write(doc)
    pp = os.path.join(d, "capture.pdf")
    chrome = srv.find_chrome() or "chromium"
    try:
        subprocess.run([chrome, "--headless=new", "--no-sandbox", "--disable-gpu", "--no-pdf-header-footer",
                        "--virtual-time-budget=8000", "--print-to-pdf=" + pp, "file://" + hp], timeout=90, capture_output=True)
    except Exception:
        return None
    if not os.path.exists(pp):
        return None
    with open(pp, "rb") as f:
        return f.read()


def _what_changed_for(srv, cap, prof):
    """The one line the capture page may say about the resume, computed against the exact resume that went
    out: tailored (with the line diff), unchanged and a good fit, unchanged with named gaps, or nothing."""
    import jobs_fit
    used = ""
    r = cap.get("resume") or {}
    pth = r.get("path")
    if pth:
        try:
            used = srv.extract_resume_text(os.path.join(srv.ROOT, pth)) or ""
        except Exception:
            used = ""
    if not used and (r.get("sha256") or r.get("deletedAt")):
        # a file went out but its copy is gone (deleted after the keep period) or was never kept: use the change set
        # recorded when it arrived, and never compare the base resume with itself and call that "unchanged"
        ch = cap.get("resumeChanges") or {}
        if ch and not ch.get("unchanged") and int(ch.get("changed") or 0) > 0:
            n = int(ch["changed"])
            return {"kind": "tailored", "diff": ch, "line": "tailored, %d line%s changed" % (n, "" if n == 1 else "s"), "fromRecord": True}
        return {"kind": "omit"}
    if not used:
        used = str(prof.get("resume") or "")
    base = str(prof.get("resume") or "")
    jd = srv.ad_text(cap)[:12000]
    own = cap.get("match") if isinstance(cap.get("match"), dict) and "terms" in cap["match"] else None
    mm = own or (srv.jd_match(jd, used) if used else {"pct": None, "missing": []})
    return jobs_fit.what_changed(used, base, mm.get("pct"), mm.get("missing") or [])

def _promote_base_resumes(srv, only=None, dry=True):
    """Each real client's base resume becomes the file their most recent real application actually sent, with that
    capture's own fingerprint. The base is then a file that provably went out for that client rather than one
    either of us picked. A client with no confirmed application carrying a resume file is left alone and said so."""
    import cv_portal
    caps = srv.jread("captures.json", []) or []
    receipts = srv.jread("receipts.json", {}) or {}
    rlist = list(receipts.values() if isinstance(receipts, dict) else receipts)
    rlist.sort(key=lambda r: (str((r or {}).get("createdAt") or ""), str((r or {}).get("id") or "")))
    rno = {}
    for r in rlist:
        if isinstance(r, dict) and r.get("captureId"):
            rno[r["captureId"]] = r.get("receiptNo") or ""
    profs = srv.profiles() or {}
    only = [str(x) for x in (only or [])]
    out = {"dryRun": bool(dry), "done": [], "skipped": []}

    def file_for(rel):
        rel = str(rel or "")
        if not rel:
            return ""
        for base in (getattr(srv, "ROOT", ""), ""):
            fp = os.path.join(base, rel) if base else rel
            if fp and os.path.exists(fp):
                return fp
        tail = rel.split("data/", 1)[-1]
        alt = os.path.join(getattr(srv, "DATA", ""), tail)
        return alt if os.path.exists(alt) else ""

    for cid in sorted(profs):
        prof = profs.get(cid) or {}
        if only and cid not in only:
            continue
        name_of = str(prof.get("name") or "")
        if cid == "unassigned" or re.search(r"sample|demo|test", name_of, re.I):
            out["skipped"].append({"client": cid, "name": name_of, "why": "a sample or demo record, not a real client"})
            continue
        # only a confirmed application proves a file went out
        cands = [c for c in caps if c.get("clientId") == cid and c.get("kind") == "confirmation"
                 and not c.get("duplicateOf") and (c.get("resume") or {}).get("path")]
        cands.sort(key=lambda c: str(c.get("time") or ""), reverse=True)
        pick = None
        for c in cands:
            r = c.get("resume") or {}
            fp = file_for(r.get("path"))
            if fp:
                pick = (c, r, fp)
                break
        if not pick:
            out["skipped"].append({"client": cid, "name": name_of,
                                   "why": "no confirmed application of theirs carried a resume file" if not cands
                                          else "the resume file on their newest application is not on disk"})
            continue
        c, r, fp = pick
        with open(fp, "rb") as f:
            blob = f.read()
        sha = hashlib.sha256(blob).hexdigest()
        recorded = str(r.get("sha256") or "")
        row = {"client": cid, "name": name_of, "capture": c.get("id"), "receipt": rno.get(c.get("id"), ""),
               "fileName": str(r.get("name") or os.path.basename(fp)), "sha256": sha[:12], "bytes": len(blob),
               "recordedSha256": recorded[:12], "matches": (not recorded) or recorded[:12] == sha[:12]}
        if not row["matches"]:
            out["skipped"].append(dict(row, why="the file on disk no longer matches the fingerprint on the capture"))
            continue
        if blob[:5] != b"%PDF-":
            out["skipped"].append(dict(row, why="that file is not a PDF"))
            continue
        text = ""
        try:
            text = srv.extract_resume_text(fp) or ""
        except Exception as e:
            print("promote: text extraction failed for", cid, e)
        if not text.strip():
            out["skipped"].append(dict(row, why="the PDF has no text that can be read, so nothing could be scored against it"))
            continue
        row["textChars"] = len(text)
        if dry:
            row["version"] = int((prof.get("baseResume") or {}).get("version") or 0) + 1
            out["done"].append(row)
            continue
        base = cv_portal._set_base(srv, cid, row["fileName"], blob, text,
                                   "the resume that went out on %s%s" % (c.get("id"), (" (receipt %s)" % rno[c.get("id")]) if rno.get(c.get("id")) else ""))
        row["version"] = base.get("version")
        row["storedAs"] = base.get("file")
        out["done"].append(row)
    return out


def _staff_creds(srv):
    if getattr(srv, "HOSTED", False):
        return {srv.STAFF_USER.lower(): srv.STAFF_PASSWORD}
    return STAFF


STAFF_FILE = "staff.json"
RESET_FILE = "resets.json"


def _accounts(srv):
    return srv.jread(STAFF_FILE, {})


def _staff_login(srv, un, pw):
    """Per-person staff account first; the STAFF_USER/STAFF_PASSWORD setting is the built-in admin (recovery login)."""
    a = _accounts(srv).get(un)
    if a:
        if a.get("active", True) and check_pw(a, pw, True):
            return {"sub": un, "name": a.get("name") or un, "admin": a.get("role") == "admin", "v": int(a.get("tokenVersion", 0))}
        return None
    creds = _staff_creds(srv)
    if un in creds and hmac.compare_digest(creds[un], pw):
        return {"sub": un, "name": "Y-Axis admin (built-in)", "admin": True, "v": 0}
    return None


AUDIT_FILE = "staff_audit.json"


def _keep_resume_file(srv, cap, prof, name, data64):
    """One resume file given for one application after it was filed: fingerprinted, read, and kept when the client
    allows copies and it is under 2 MB, else only its text. {"entry", "text"}, or {"error"} in words."""
    import base64 as _b64
    import hashlib
    try:
        blob = _b64.b64decode(data64)
    except Exception:
        blob = b""
    if not blob or len(blob) > 8 * 1024 * 1024:
        return {"error": "send the file, up to 8 MB"}
    text = srv.resume_text_from_b64(data64, name)
    if not text:
        return {"error": srv.unreadable_why(name)}
    entry = {"name": name, "sha256": hashlib.sha256(blob).hexdigest(), "size": len(blob), "stored": False}
    consented = bool(prof.get("resumeConsent", prof.get("consent")))
    if consented and len(blob) <= 2 * 1024 * 1024:
        cl = cap.get("clientId") or "unassigned"
        rdir = os.path.join(srv.ROOT, "data", "resumes", cl)
        os.makedirs(rdir, exist_ok=True)
        fn = "%s_att_%s" % (cap.get("id"), re.sub(r"[^A-Za-z0-9_.-]+", "_", name))
        with open(os.path.join(rdir, fn), "wb") as f:
            f.write(blob)
        entry.update({"stored": True, "path": "data/resumes/%s/%s" % (cl, fn)})
        cap.pop("resumeText", None)
    else:
        entry["notStoredWhy"] = ("copy-keeping is off on this client's profile" if not consented else
                                 "the file was over the 2 MB copy limit") + ", so its text was kept for the comparison and the file was not"
        cap["resumeText"] = text[:20000]
    return {"entry": entry, "text": text}


def _own_resume_path(client_id, path):
    """A resume path a request may set: only a stored copy under data/resumes/<this client>/, else ""."""
    p = str(path or "").strip().replace("\\", "/")
    cid = re.sub(r"[^A-Za-z0-9_-]", "", str(client_id or ""))
    if not p or not cid or len(p) > 300:
        return ""
    norm = os.path.normpath(p).replace("\\", "/")
    prefix = "data/resumes/%s/" % cid
    if norm.startswith(prefix) and ".." not in norm.split("/") and not os.path.isabs(norm):
        return norm
    return ""


def _write_capture(srv, cap):
    """Write one changed capture back without losing changes other requests made to other captures meanwhile:
    the list is re-read under the lock and only this record is replaced."""
    with srv.LOCK:
        fresh = srv.jread("captures.json", []) or []
        for i, c in enumerate(fresh):
            if c.get("id") == cap.get("id"):
                fresh[i] = cap
                break
        srv.jwrite("captures.json", fresh)


def _audit(srv, actor, action, subject, detail=""):
    """One line for every change to a password or a session version: who, what, to whom, when. Never the password
    itself, and never a hash of it: the fact and the actor are what a person asking "who did that" needs."""
    try:
        rows = srv.jread(AUDIT_FILE, []) or []
        if not isinstance(rows, list):
            rows = []
        rows.append({"at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                     "actor": str(actor or "unknown")[:60], "action": str(action or "")[:40],
                     "subject": str(subject or "")[:60], "detail": str(detail or "")[:160]})
        srv.jwrite(AUDIT_FILE, rows[-500:])
    except Exception as e:
        print("audit write failed:", e)


def _staff_token(srv, who, role="staff", ext=False):
    p = {"role": role, "sub": who["sub"], "adm": bool(who["admin"]), "v": who["v"], "exp": time.time() + (EXT_TTL if ext else _ttl(srv))}
    if role == "consultant":
        p["cv"] = int(srv.jread("meta.json", {}).get("consultantV", 0))
    return _sign(srv, p)


REFRESH_FILE = "ext_refresh.json"
REFRESH_TTL = 90 * 24 * 3600


def _refresh_hash(srv, refresh):
    return hashlib.sha256(_secret(srv) + str(refresh or "").encode()).hexdigest()


def _issue_refresh(srv, sub, v):
    """A long-lived refresh credential for the extension's consultant sign-in. Only its hash is stored, with the
    account's token version and the consultant version at issue: a password change, a deactivation or a "sign
    every extension out" makes it useless at once."""
    refresh = secrets.token_urlsafe(32)
    now = time.time()
    with srv.LOCK:
        rows = srv.jread(REFRESH_FILE, {}) or {}
        if not isinstance(rows, dict):
            rows = {}
        rows = {k: r for k, r in rows.items() if isinstance(r, dict) and float(r.get("exp", 0)) > now}
        rows[_refresh_hash(srv, refresh)] = {"sub": sub, "role": "consultant", "v": int(v or 0),
                                             "cv": int(srv.jread("meta.json", {}).get("consultantV", 0)),
                                             "created": now, "lastUsed": now, "exp": now + REFRESH_TTL}
        srv.jwrite(REFRESH_FILE, rows)
    return refresh


def _use_refresh(srv, refresh):
    """The staff member a refresh credential still speaks for, or None."""
    if not refresh or len(refresh) > 200:
        return None
    h = _refresh_hash(srv, refresh)
    now = time.time()
    with srv.LOCK:
        rows = srv.jread(REFRESH_FILE, {}) or {}
        r = rows.get(h) if isinstance(rows, dict) else None
        if not isinstance(r, dict) or float(r.get("exp", 0)) <= now or r.get("role") != "consultant":
            return None
        sub = str(r.get("sub") or "")
        a = _accounts(srv).get(sub)
        if a:
            if not a.get("active", True) or int(a.get("tokenVersion", 0)) != int(r.get("v", -1)):
                return None
            who = {"sub": sub, "name": a.get("name") or sub, "admin": a.get("role") == "admin", "v": int(a.get("tokenVersion", 0))}
        elif sub and sub in _staff_creds(srv) and int(r.get("v", -1)) == 0:
            who = {"sub": sub, "name": "Y-Axis admin (built-in)", "admin": True, "v": 0}
        else:
            return None
        if int(srv.jread("meta.json", {}).get("consultantV", 0)) != int(r.get("cv", -1)):
            return None
        r["lastUsed"] = now
        srv.jwrite(REFRESH_FILE, {k: x for k, x in rows.items() if isinstance(x, dict) and float(x.get("exp", 0)) > now})
    return who


def _hash_code(srv, code):
    return hashlib.sha256(_secret(srv) + b"|reset|" + code.encode()).hexdigest()


def _ttl(srv):
    return 12 * 3600 if getattr(srv, "HOSTED", False) else TTL


def hash_pw(pw):
    salt = secrets.token_hex(12)
    h = hashlib.pbkdf2_hmac("sha256", pw.encode(), salt.encode(), 200000).hex()
    return "pbkdf2_sha256$200000$%s$%s" % (salt, h)


def check_pw(prof, pw, hosted):
    ph = prof.get("passwordHash")
    if ph:
        try:
            _, it, salt, h = ph.split("$")
            return hmac.compare_digest(h, hashlib.pbkdf2_hmac("sha256", pw.encode(), salt.encode(), int(it)).hex())
        except Exception:
            return False
    plain = prof.get("password")
    return bool(plain) and not hosted and hmac.compare_digest(plain, pw)


def _client_ip(h):
    """The caller's address. Hosted, the server sits behind one proxy (Render, Caddy) that appends the real
    address as the LAST X-Forwarded-For entry; earlier entries are whatever the caller sent and are not trusted.
    Without this every request looked like it came from the proxy."""
    ip = h.client_address[0] if getattr(h, "client_address", None) else "?"
    if os.environ.get("HOSTED", "").lower() in ("1", "true", "yes") or os.environ.get("TRUST_PROXY") == "1":
        xff = ""
        try:
            xff = h.headers.get("X-Forwarded-For") or ""
        except Exception:
            pass
        last = [p.strip() for p in xff.split(",") if p.strip()]
        if last:
            ip = last[-1][:64]
    return ip


# failed sign-ins in 15 minutes before refusing: per address+name, per address (one machine trying many names),
# and per name from anywhere (many machines on one account)
_LIMITS = (("ipun", 8), ("ip", 30), ("un", 20))


def _throttled(h, un):
    ip = _client_ip(h)
    keys = (("ipun", ip, un), ("ip", ip), ("un", un))
    now = time.time()
    hit = False
    for k, (_, lim) in zip(keys, _LIMITS):
        FAILS[k] = [t for t in FAILS.get(k, []) if now - t < 900]
        if not FAILS[k]:
            FAILS.pop(k, None)
        elif len(FAILS[k]) >= lim:
            hit = True
    return hit, keys


def _fail(keys):
    for k in (keys if isinstance(keys, tuple) and keys and isinstance(keys[0], tuple) else (keys,)):
        FAILS.setdefault(k, []).append(time.time())


def _secret(srv):
    if os.environ.get("SECRET_KEY"):
        return os.environ["SECRET_KEY"].encode()
    p = os.path.join(srv.DATA, "secret.key")
    if not os.path.exists(p):
        with open(p, "w") as f:
            f.write(secrets.token_hex(32))
    return open(p).read().encode()


def _sign(srv, payload):
    body = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
    sig = hmac.new(_secret(srv), body.encode(), hashlib.sha256).hexdigest()
    return body + "." + sig


def _verify(srv, tok):
    try:
        body, sig = tok.split(".")
        if not hmac.compare_digest(sig, hmac.new(_secret(srv), body.encode(), hashlib.sha256).hexdigest()):
            return None
        p = json.loads(base64.urlsafe_b64decode(body + "=" * (-len(body) % 4)))
        return p if p.get("exp", 0) > time.time() else None
    except Exception:
        return None


def _valid(srv, p):
    """a client token only works while the profile exists and its token version is unchanged (staff can revoke)"""
    if not p:
        return None
    if p.get("role") == "client":
        prof = srv.profiles().get(p.get("sub"))
        if not prof or int(prof.get("tokenVersion", 0)) != int(p.get("v", 0)):
            return None
    if p.get("role") in ("staff", "consultant"):
        a = _accounts(srv).get(p.get("sub"))
        if a:
            if not a.get("active", True) or int(a.get("tokenVersion", 0)) != int(p.get("v", 0)):
                return None
        elif p.get("sub") not in _staff_creds(srv):
            return None
    if p.get("role") == "consultant":
        if int(srv.jread("meta.json", {}).get("consultantV", 0)) != int(p.get("cv", 0)):
            return None
    return p


# The applying time (first field, or page seen, to submit) is for staff only, decided 21 Dec: a few minutes per
# form reads to a client as little work. Clients and shared-link viewers get every reply without it, including the
# raw start times it could be worked out from. Done where replies leave, so no endpoint can forget it.
_STAFF_ONLY_KEYS = frozenset(("durationSeconds", "durationBasis", "secondsToSubmit", "formStartedAt", "pageSeenAt"))


def _without_staff_only(o):
    if isinstance(o, dict):
        return {k: _without_staff_only(v) for k, v in o.items() if k not in _STAFF_ONLY_KEYS}
    if isinstance(o, list):
        return [_without_staff_only(v) for v in o]
    return o


def _hide_time_from_clients(h, srv):
    if getattr(h, "_time_filter_on", False):
        return
    h._time_filter_on = True
    send = h._json

    def _json(obj, code=200):
        try:
            staff = (_who(h, srv) or {}).get("role") in ("staff", "consultant")
        except Exception:
            staff = False
        return send(obj if staff else _without_staff_only(obj), code)
    h._json = _json


def _who(h, srv):
    """API calls use the Authorization header only (never a cookie), so a forged cross-site request cannot act as a user"""
    a = h.headers.get("Authorization", "")
    return _valid(srv, _verify(srv, a[7:])) if a.startswith("Bearer ") else None


def who_for_files(h, srv):
    """file downloads (screenshots, receipts, resumes) are opened by the browser, so they may also use the sign-in cookie"""
    w = _who(h, srv)
    if w:
        return w
    for part in (h.headers.get("Cookie") or "").split(";"):
        k, _, v = part.strip().partition("=")
        if k == "jss":
            return _valid(srv, _verify(srv, v))
    return None


def _client_token(srv, pid, prof, ext=False):
    return _sign(srv, {"role": "client", "sub": pid, "v": int(prof.get("tokenVersion", 0)), "ext": 1 if ext else 0,
                       "exp": time.time() + (EXT_TTL if ext else _ttl(srv))})


def _cookie(h, srv, tok):
    sec = "; Secure" if str(getattr(srv, "PUBLIC_URL", "")).startswith("https") else ""
    h._cookie = "jss=%s; Path=/; HttpOnly; SameSite=Lax; Max-Age=%d%s" % (tok, _ttl(srv), sec)


def _body(h):
    try:
        return json.loads(h.rfile.read(int(h.headers.get("Content-Length", "0"))) or b"{}")
    except Exception:
        return {}


OUTCOMES = {"rejected": "Rejected", "shortlisted": "Shortlisted", "interview": "Interview", "offer": "Offer", "withdrawn": "Withdrawn"}


# One staff page asks for the same four files dozens of times: the overview builds every client's job list,
# and each job asks for its mail. Reading them once per request instead of once per job is what makes the
# page load. A one-second window is short enough that a write is seen immediately after it lands.
_READ_CACHE = {}
_READ_TTL = 1.0
# the assembled staff page: expensive to build, identical for every staff member, and ten seconds of
# staleness on a list of counts is nothing. Cleared by every write, so a change shows up immediately.
_OVER_CACHE = {}
_OVER_TTL = 10.0


def _cache_clear():
    _READ_CACHE.clear()
    _OVER_CACHE.clear()


def _rj(srv, name, default=None):
    now = time.time()
    hit = _READ_CACHE.get(name)
    if hit and now - hit[0] < _READ_TTL:
        return hit[1]
    val = srv.jread(name, {} if default is None else default)
    _READ_CACHE[name] = (now, val)
    return val


def _outcomes(srv):
    return _rj(srv, "outcomes.json", [])


def _add_days(iso, n):
    try:
        t = time.strptime((iso or "")[:10], "%Y-%m-%d")
        return time.strftime("%Y-%m-%d", time.localtime(time.mktime(t) + n * 86400))
    except Exception:
        return ""


def _days_since(iso):
    try:
        t = time.mktime(time.strptime((iso or "")[:10], "%Y-%m-%d"))
        return int((time.mktime(time.strptime(time.strftime("%Y-%m-%d"), "%Y-%m-%d")) - t) // 86400)
    except Exception:
        return None


def _pretty(d):
    try:
        return time.strftime("%d %b %Y", time.strptime(d, "%Y-%m-%d"))
    except Exception:
        return d or ""


def _next_step(stage, when):
    """What happens next on one application, and when. Read from the record only: no invented deadlines."""
    d = (when or "")[:10]
    due, what = "", ""
    if stage == "Offer":
        what = "Your consultant walks you through the offer and its terms."
    elif stage == "Interview":
        what = "Interview stage: your consultant confirms the date and time with the employer and sends you the preparation notes."
    elif stage == "Rejected":
        # a rejection is a closed door, and the client should be told what that means rather than "nothing further"
        what = ("The employer ended this one, so nothing is due. It stays on your record with its receipt, and your "
                "consultant compares this resume with the ad before the next application.")
    elif stage == "Withdrawn":
        what = "Withdrawn at your request. Nothing is due."
    elif stage == "Submit clicked, unconfirmed":
        # no date: nothing in the system schedules this check, so a date here would be a promise nobody keeps
        what = "Your consultant checks with the employer, or in your inbox, whether this one actually went through."
    elif stage == "Needs review":
        what = "Your consultant is checking this record. It does not count as an application until that check is done."
    elif stage == "Job page seen":
        what = "Only the job page was saved. No application was made, so nothing is due."
    else:
        age = _days_since(d)
        if age is None or age < 7:
            # nothing in this system runs a follow-up on a date, so the line promises nothing and names no date
            what = "Waiting on the employer's reply. Nothing is due from you; your consultant can tell you where it stands."
        elif age < 21:
            # the follow-up is the consultant's to make; the system schedules none, so it names no date
            what = "No reply after %d days. Your consultant can follow up with the employer." % age
        else:
            what = "No reply after %d days. Your consultant marks it dormant and stops counting on it." % age
    return {"what": what, "due": due,
            "label": ("Next check due %s" % _pretty(due)) if due else "Nothing due"}


def _tailored_summary(c):
    t = c.get("tailored") or {}
    if not t:
        return None
    return {"ready": True, "count": int(t.get("count") or 0), "builtAt": t.get("builtAt"),
            "jdCoveragePct": t.get("jdCoveragePct"), "mode": t.get("mode"), "note": t.get("note") or "",
            "hasPdf": bool(t.get("pdf")), "changes": t.get("changes") or []}


def _clean_evidence(text):
    """The extension used to write a promise into the evidence line ("screenshot pending: ... it is added when the
    tab is shown again"). Nothing ever adds it later, so every surface says what happened instead."""
    t = str(text or "")
    if not t:
        return t
    t = re.sub(r";?\s*screenshot pending:\s*the tab was not on screen;?\s*it is added when the tab is shown again\.?",
               "; no screenshot was taken: the tab was not on screen at submit, and a shot is not recovered later", t,
               flags=re.I)
    t = re.sub(r"\s*it is added when the tab is shown again\.?", "", t, flags=re.I)
    return t.strip()


def _shot_reason(cap):
    """Why a capture has no screenshot, in the words the record holds. Never a cause the record does not carry."""
    blocked = str(cap.get("proofBlocked") or "").strip()
    if blocked:
        return blocked
    ev = str(cap.get("evidence") or "")
    if re.search(r"tab was not on screen|screenshot pending", ev, re.I):
        return "the tab was not on screen at submit, so no screenshot was taken then"
    if cap.get("kind") == "confirmation":
        return "no screenshot was recorded with this capture"
    return ""


def _evidence(c):
    """What proves this application, in one line: what was seen on the page, plus the site's own answer to
    its apply request when the extension saw one (that is the stronger of the two)."""
    ev = _clean_evidence(c.get("evidence"))
    net = c.get("net") or {}
    if net.get("status"):
        ev = (ev + ". " if ev else "") + "The site's own server answered %s %s with HTTP %s." % (
            net.get("method") or "POST", net.get("path") or "", net.get("status"))
    if net.get("ids"):
        ev += " Ids the site sent: %s." % ", ".join(net["ids"][:4])
    if isinstance(c.get("staffConfirmed"), dict) and str(c.get("shotStrategy") or "").lower().startswith("the viewport"):
        ev += " The screenshot is the whole screen; a Y-Axis consultant checked it and confirmed the application."
    elif c.get("shotStrategy"):
        ev += " The screenshot frames %s." % c["shotStrategy"]
    if c.get("proofBlocked"):
        ev += " Doubtful proof: %s." % c["proofBlocked"]
    return ev or "not recorded"



# ---- reconciling a client's status letter against what was actually captured ----
# A letter says an application happened; a capture is proof one did. Where they disagree the client is told
# the wrong number, so the two are put side by side, and a row that only the letter knows can be added by
# hand - marked as typed in by staff, never as captured, because nobody watched that one happen.
MONTHS = {m: i + 1 for i, m in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"))}


def _letter_date(line):
    m = re.search(r"\b(\d{1,2})\s*(?:st|nd|rd|th)?\s*[-/. ]?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s*(?:[-/. ]\s*)?(\d{2,4})?\b", line, re.I)
    if m:
        y = m.group(3)
        y = (int(y) + 2000 if len(y) == 2 else int(y)) if y else 0
        return "%04d-%02d-%02d" % (y, MONTHS[m.group(2)[:3].lower()], int(m.group(1))), m.group(0)
    m = re.search(r"\b(\d{4})-(\d{2})-(\d{2})\b", line)
    if m:
        return m.group(0), m.group(0)
    return "", ""


def parse_letter_rows(text):
    """One application per line. The Y-Axis status letter prints each row as "Occupation ... click here to
    view the link ... Name of the employer", so that marker is used when it is there; otherwise employer,
    role and date are taken in any order, split on a tab, a pipe, a comma, a semicolon or two spaces. A
    serial number at the start is dropped, and prose around the table is ignored rather than guessed at."""
    lines = [" ".join(l.split()) for l in (text or "").splitlines()]
    lines = [l for l in lines if len(l) >= 4]
    marker = re.compile(r"^(.*?)\s*click here\s*(?:to view)?\s*(?:the\s*)?(?:job\s*)?link\s*(.*)$", re.I)
    marked = []
    for l in lines:
        m = marker.match(l)
        if m:
            marked.append((m.group(1).strip(" -\u2013\u2014"), m.group(2).strip(" -\u2013\u2014"), l))
    rows = []
    if marked:
        for role, emp, raw in marked:
            d, _ = _letter_date(raw)
            rows.append({"employer": emp[:80], "role": role[:120], "date": d, "raw": raw[:200]})
        return rows[:200]
    for ln in lines:
        if ln.endswith(".") and not re.search(r"\d", ln):
            continue                      # a sentence of the covering note, not a row
        if not rows and re.match(r"^(s\.?\s*no|sr|#|occupation|employer|company|role|position|date)\b", ln, re.I):
            continue
        date, date_raw = _letter_date(ln)
        body = ln.replace(date_raw, " ") if date_raw else ln
        parts = [x.strip(" -\u2013\u2014\t") for x in re.split(r"\t|\||,|;|\s{2,}", body)]
        parts = [x for x in parts if x]
        if parts and re.match(r"^\d{1,3}[.)]?$", parts[0]):
            parts = parts[1:]
        rows.append({"employer": (parts[0] if parts else "")[:80], "role": " ".join(parts[1:])[:120],
                     "date": date, "raw": ln[:200]})
    return rows[:200]


def letter_period(text):
    """The dates the letter says it covers ("08/Dec/2026 to 15/Dec/2026"), so a row with no date of its own
    can be dated honestly: from the period the letter covers, not from a guess."""
    m = re.search(r"(\d{1,2}\s*[/-]\s*[A-Za-z]{3,9}\s*[/-]\s*\d{2,4})\s*(?:to|-|until)\s*(\d{1,2}\s*[/-]\s*[A-Za-z]{3,9}\s*[/-]\s*\d{2,4})", text or "", re.I)
    if not m:
        return {"start": "", "end": "", "text": ""}
    def one(x):
        d, _ = _letter_date(x)
        return d
    return {"start": one(m.group(1)), "end": one(m.group(2)), "text": m.group(0)}


def _nrm(s):
    return re.sub(r"[^a-z0-9 ]+", " ", (s or "").lower()).strip()


def _overlap(a, b):
    A, B = set(_nrm(a).split()), set(_nrm(b).split())
    if not A or not B:
        return 0.0
    return len(A & B) / float(min(len(A), len(B)))


def _day_gap(a, b):
    try:
        from datetime import date
        ya, ma, da = [int(x) for x in a[:10].split("-")]
        yb, mb, db = [int(x) for x in b[:10].split("-")]
        return abs((date(ya, ma, da) - date(yb, mb, db)).days)
    except Exception:
        return None


def _reconcile(srv, cid, text):
    rows = parse_letter_rows(text)
    caps = [c for c in srv.jread("captures.json", [])
            if str(c.get("clientId") or "") == cid and c.get("kind") in ("confirmation", "manual", "job") and not c.get("duplicateOf")]
    used, out = set(), []
    for r in rows:
        best, bestscore, why = None, 0.0, ""
        for c in caps:
            if c["id"] in used:
                continue
            m = c.get("meta") or {}
            comp = m.get("company") or ""
            role = m.get("jobTitle") or c.get("title") or ""
            page = (c.get("pageText") or "")[:4000]
            score, bits = 0.0, []
            if _nrm(r["employer"]) and (_nrm(r["employer"]) in _nrm(comp) or _nrm(r["employer"]) in _nrm(page)):
                score += 2.0
                bits.append("same employer")
            ov = _overlap(r["role"], role)
            if ov >= 0.5:
                score += 1.0 + ov
                bits.append("same role")
            elif _nrm(r["role"]) and _nrm(r["role"]) in _nrm(page):
                score += 0.5
                bits.append("role named on the captured page")
            gap = _day_gap(r["date"], str(c.get("time") or "")[:10]) if r["date"] else None
            if gap is not None and gap <= 45:
                score += 1.0 if gap <= 10 else 0.5
                bits.append("date %s" % ("within a day" if gap <= 1 else "within %d days" % gap))
            if score > bestscore:
                best, bestscore, why = c, score, ", ".join(bits)
        if best is not None and bestscore >= 1.5:
            used.add(best["id"])
            bm = best.get("meta") or {}
            out.append({"employer": r["employer"], "role": r["role"], "date": r["date"], "raw": r["raw"],
                        "match": {"id": best["id"], "company": bm.get("company") or "", "title": bm.get("jobTitle") or best.get("title") or "",
                                  "date": best.get("time") or "", "kind": best.get("kind") or "", "why": why}})
        else:
            out.append({"employer": r["employer"], "role": r["role"], "date": r["date"], "raw": r["raw"], "match": None})
    extras = []
    for c in caps:
        if c["id"] in used or c.get("kind") != "confirmation":
            continue
        m = c.get("meta") or {}
        extras.append({"id": c["id"], "company": m.get("company") or "", "title": m.get("jobTitle") or c.get("title") or "",
                       "date": c.get("time") or "", "kind": c.get("kind")})
    return {"rows": out, "extras": extras, "letterRows": len(rows), "period": letter_period(text),
            "matched": sum(1 for x in out if x["match"]), "missing": sum(1 for x in out if not x["match"])}


def _company_or_nothing(value):
    """A page title split into words ("Careers", "Jobs", "Home") is not an employer. When the only thing captured is
    one of those words the record says the employer was not read rather than printing a heading fragment."""
    v = str(value or "").strip()
    if not v:
        return "company not read"
    if re.match(r"^(careers?|jobs?|home|apply|search|dashboard|login|sign in|welcome|index)$", v, re.I):
        return "company not read"
    return v


def _job(srv, c, rc, outs):
    m = c.get("meta") or {}
    status, why = srv.cap_status(c)
    ok, vwhy = srv.capture_verdict(c)
    mine = [o for o in outs if o["captureId"] == c["id"]]
    def _ot(o):
        try:
            return srv._parse_time(o.get("at"))
        except Exception:
            return 0
    mine.sort(key=_ot)
    last = mine[-1] if mine else None
    if last:
        stage = OUTCOMES.get(last["outcome"], last["outcome"])
    elif not ok:
        stage = "Needs review"
    elif c.get("unconfirmed"):
        stage = "Not submitted"          # a submit was clicked and no confirmation page was ever seen
    elif c.get("kind") == "confirmation":
        stage = "Applied"
    else:
        stage = "Job page seen"
    host = ""
    try:
        host = urlparse(c.get("url", "")).hostname or ""
        import jobs as _jobs
        if _jobs.is_board(host.lower()):
            host = ""      # "www.naukri.com" is where it was applied, never the employer
    except Exception:
        pass
    r = c.get("resume") or {}
    t = c.get("tailoring")
    _profs = getattr(_job, "_pc", None)
    if not _profs or time.time() - _profs[0] > 5:
        _profs = (time.time(), srv.profiles() or {})
        _job._pc = _profs
    # a resume that went and was never measured: its card shows no score rather than the base resume's
    _nc = _resume_not_compared(c, _profs[1].get(c.get("clientId")) or {})
    effort = {
        "howApplied": ("automatically detected on the confirmation page" if c.get("trigger") == "auto" else "captured by hand by the consultant"),
        "site": host,
        "evidence": _evidence(c),
        "shotStrategy": c.get("shotStrategy") or "",
        "proofBlocked": c.get("proofBlocked") or "",
        # why there is no picture, in the record's own words, so a card never invents a cause
        "shotWhy": _shot_reason(c),
        "confirmedBy": c.get("confirmedBy") or ("state" if c.get("kind") == "confirmation" else ""),
        "net": c.get("net") or None,
        # answers actually given: an empty field, and the board's own search bar ("Enter keyword, designation, or
        # companies"), are not answers - they made a Naukri one-click apply read "3 answered"
        "answers": sum(1 for f in (c.get("fields") or []) if isinstance(f, dict) and str(f.get("value") or "").strip()
                       and not re.search(r"^(enter )?(keyword|designation|skills?, designations?|location|search)|^select experience$",
                                         str(f.get("label") or "").strip(), re.I)),
        # the ad's skills found in the resume that went, and in the base resume when a different one went
        "skills": (lambda m: {"total": len(m.get("terms") or []), "sent": len(m.get("matched") or []), "pct": m.get("pct"),
                              "base": (len((m.get("base") or {}).get("matched") or []) if m.get("base") else None),
                              "basePct": ((m.get("base") or {}).get("pct") if m.get("base") else None)}
                   if (m.get("terms") or []) and not _nc else None)(c.get("match") or {}),
        # which resume went, for the card's step and the filter: "tailored" only when a file other than the base one
        # was measured (match.base) or the resume builder made one; "base" when the base resume or the same file went
        # a resume picked from those saved on the site, under another name, is "other": not known to be the base
        "resumeKind": ("pending" if _nc else "tailored" if (c.get("match") or {}).get("base") or c.get("tailored")
                       else "other" if (c.get("resume") or {}).get("fromSite") and not (c.get("resume") or {}).get("matchesBase")
                       else "base" if ((c.get("resume") or {}).get("name") or c.get("resumeSource")) else ""),
        # answers written for this job (a cover letter, "why this company"): the label and how long, not the text
        "written": [{"label": str(f.get("label") or f.get("name") or "")[:60], "words": len(str(f.get("value") or "").split())}
                    for f in (c.get("fields") or []) if isinstance(f, dict) and len(str(f.get("value") or "").split()) >= 25
                    or (isinstance(f, dict) and re.search(srv.FREE_TEXT_LAB, " ".join(str(f.get(k) or "") for k in ("label", "name")).lower())
                        and len(str(f.get("value") or "").split()) >= 8)],
        "resumeFile": c.get("resumeFile") or r.get("name") or "not recorded",
        "resumeVersion": r.get("version"),
        "resumeFingerprint": (r.get("sha256") or "")[:12] or None,
        "resumeCopyStored": bool(r.get("stored")),
        "tailoring": ({"linesAdded": len(t.get("added") or []), "linesRemoved": len(t.get("removed") or []),
                       "skillsEmphasised": t.get("skillsEmphasised") or [], "jdCoveragePct": t.get("jdCoveragePct")}
                      if t and not t.get("unavailable") else None),
        # the record's own match first - the one the card's score is - so the overview's skills can't disagree with
        # the cards while a receipt is being remade; the receipt's lists only for a record with no match of its own
        "keywordsMatched": [] if _nc else ((c.get("match") or {}).get("matched") if (c.get("match") or {}).get("terms") else (rc or {}).get("matched")) or [],
        "keywordsMissing": [] if _nc else ((c.get("match") or {}).get("missing") if (c.get("match") or {}).get("terms") else (rc or {}).get("gaps")) or [],
        "matchPct": None if _nc else (c.get("match") or {}).get("pct") if (c.get("match") or {}).get("terms") is not None else ((rc or {}).get("pct") if rc else None),
        "matchNote": "rules-based match of the job description's skill terms against the resume (not an AI judgement)" if rc else "no receipt yet",
        # how long this application took, when the capture recorded it. Absent means not recorded, and the
        # client page then says so instead of showing a figure that was never measured.
        # the same measurement the record shows: first field touched (or page seen) to submit
        "durationSeconds": _duration_seconds(c),
    }
    events = [{"at": c.get("time"), "kind": "applied", "label": ("Submit clicked, no confirmation page seen" if c.get("unconfirmed") else "Application captured"),
               "detail": ("no confirmation page seen" if c.get("unconfirmed") else "automatically on the confirmation page" if c.get("trigger") == "auto" else "by hand")}]
    if rc and rc.get("createdAt"):
        events.append({"at": rc.get("createdAt"), "kind": "proof", "label": "Receipt filed", "detail": rc.get("receiptNo") or ""})
    for o in mine:
        events.append({"at": o["at"], "kind": o["outcome"], "label": OUTCOMES.get(o["outcome"], o["outcome"]), "detail": ("from the employer's email in Gmail" if o.get("mailId") else "notice text on file") if o.get("noticeText") else "reason not given"})
    events.sort(key=lambda e: e["at"] or "")
    # who the form says this was for, and the file that was actually uploaded, so the client page never
    # shows the profile's default resume in place of a file they really sent.
    person = srv.detected_person(c.get("fields"))
    seen_file = c.get("resumeFile") or r.get("name") or ""
    if r.get("stored"):
        resume_view = {"kind": "uploaded", "name": seen_file or "the file that was uploaded",
                       "size": r.get("size"), "why": "", "download": True}
    elif c.get("resumeBuiltOnSite"):
        # the site asked for experience, education and skills in its own fields and built the resume itself: what is
        # kept is those answers, and the proof is the picture of the page. "No file uploaded" alone reads like a gap
        # in the record when it is a different way of applying.
        built = [{"label": f.get("label") or f.get("name") or "", "value": str(f.get("value") or "")[:400]}
                 for f in (c.get("fields") or [])
                 if re.search(r"\b(experience|employment|work history|education|qualification|skills?|summary|profile|achievements?)\b",
                              str(f.get("label") or f.get("name") or ""), re.I) and str(f.get("value") or "").strip()]
        resume_view = {"kind": "built-on-site", "name": "built on the site", "size": None, "download": False,
                       "fields": built[:12],
                       "why": "this form has no resume upload: the site built the resume from the answers typed into its own fields, and the picture of the page is the proof. No file was sent."}
    elif seen_file:
        resume_view = {"kind": "not-kept", "name": seen_file, "size": r.get("size"),
                       "why": r.get("notStoredWhy") or r.get("note") or "a copy of the file was not kept", "download": False}
    else:
        prof_r = (srv.profiles() or {}).get(c.get("clientId")) or {}
        # the portal applied with the resume on the client's profile: that file is on record, so the record can
        # open it. The name is the one the record holds, and the page says it is the file on the profile.
        base_r = prof_r.get("baseResume") or {}
        if not (prof_r.get("resumeFile") or base_r.get("fileName") or prof_r.get("resume")):
            # no file in the form and none on the profile: say exactly that, once, instead of pointing at a profile
            # resume that does not exist
            resume_view = {"kind": "none", "name": "", "size": None, "download": False,
                           "why": "no resume file was recorded with this application"}
        else:
            resume_view = {"kind": "profile-resume", "name": prof_r.get("resumeFile") or base_r.get("fileName") or "",
                               "size": None, "download": bool(base_r.get("file") or prof_r.get("resume")),
                               "why": "this portal applies with the resume on your profile. No file was uploaded in the form, so this is the file on your profile, not a separate copy filed with the application"}
    return {
        "events": events,
        "id": c["id"], "clientId": c.get("clientId"),
        "company": _company_or_nothing(m.get("company") or (rc or {}).get("company") or host),
        "logo": company_logo.url(srv, m.get("company") or (rc or {}).get("company")),   # "" = the card shows initials
        "title": m.get("jobTitle") or (rc or {}).get("role") or "Role not captured yet",
        "mails": gmail_sync.mails_for(srv, c["id"]),
        "titleKnown": bool(m.get("jobTitle") or (rc or {}).get("role")),
        "titleSource": m.get("jobTitleSource") or ("job page" if m.get("jobTitle") else ""),
        "applicant": person,
        "applicantSource": ("the application form" if (person.get("name") or person.get("email") or person.get("phone")) else "not on the form"),
        "resume": resume_view,
        "companySource": m.get("companySource") or "",
        "reapplyOf": c.get("reapplyOf") or "", "reapplyFirstAt": c.get("reapplyFirstAt") or "",
        # details the model read from the stored page text, each with the words it was read from (ai_fill.py)
        "aiFilled": {f: str((x or {}).get("quote") or "")[:240] for f, x in (m.get("aiFilled") or {}).items()},
        "aiFilledFrom": {f: ("the job posting link" if (x or {}).get("from") == "link" else "the saved job page") for f, x in (m.get("aiFilled") or {}).items()},
        "fieldSources": c.get("fieldSources") or {},
        "fieldConflicts": c.get("fieldConflicts") or [],
        # a record holds a receipt when it carries a receipt number: the stored proof file is a separate thing,
        # and reading "no html file" as "no receipt" made a record contradict its own receipt number and event
        "missing": [x for x, ok in (("role", m.get("jobTitle") or (rc or {}).get("role")), ("company", m.get("company") or (rc or {}).get("company")),
                                    ("email on form", srv.detected_person(c.get("fields")).get("email")), ("phone on form", srv.detected_person(c.get("fields")).get("phone")),
                                    ("time", c.get("time")), ("screenshot", c.get("screenshot") or c.get("gmailMails")),
                                    ("receipt", (rc or {}).get("receiptNo") or ((rc or {}).get("proof") or {}).get("html"))) if not ok],
        "location": m.get("location") or "", "jobId": m.get("jobId") or "",
        "sf": c.get("sf") or {}, "by": c.get("by") or "",
        "date": c.get("time"), "stage": stage, "status": status, "statusWhy": why,
        "real": srv.receipt_scope(c) == "REAL",   # one definition of REAL, shared with the receipt
        # the posting itself when it is known; the "thank you" page (naukri.com/myapply/saveApply) is only where it ended
        "url": ((c.get("job") or {}).get("url") or c.get("url")), "appliedAtUrl": c.get("url"), "receiptNo": (rc or {}).get("receiptNo"),
        "proof": {"screenshot": c.get("screenshot"), "receipt": ((rc or {}).get("proof") or {}).get("html"),
                  "receiptNo": (rc or {}).get("receiptNo") or "",
                  "receiptStored": bool((rc or {}).get("proof") or {}),
                  "pdf": ((rc or {}).get("proof") or {}).get("pdf")},
        "outcomes": [{"outcome": OUTCOMES.get(o["outcome"], o["outcome"]), "notice": o.get("noticeText") or "",
                      "source": o.get("source") or "", "at": o["at"]} for o in mine],
        "rejectionReason": (last["noticeText"] if last and last["outcome"] == "rejected" and last.get("noticeText") else
                            ("reason not given" if last and last["outcome"] == "rejected" else None)),
        "effort": effort,
        "reviewWhy": vwhy or None,
        "next": _next_step(stage, c.get("time")),
        "tailored": _tailored_summary(c),
    }


def _people(srv):
    """Staff side: every staff member who filed an application or logged a job, plus every staff account."""
    caps = [c for c in srv.jread("captures.json", []) if c.get("kind") in ("confirmation", "job", "manual") and not c.get("duplicateOf")]
    ps = srv.profiles()
    accts = _accounts(srv)
    builtin = set(_staff_creds(srv).keys())
    seen = {}
    for u, a in accts.items():
        seen[u] = {"username": u, "name": a.get("name") or u, "role": a.get("role") or "staff",
                   "active": a.get("active", True), "captures": 0, "jobs": 0, "_clients": {}}
    for u in builtin:
        seen.setdefault(u, {"username": u, "name": "Y-Axis admin (built-in)", "role": "admin (built-in)",
                            "active": True, "captures": 0, "jobs": 0, "_clients": {}})
    for c in caps:
        u = str(c.get("by") or "")
        if not u:
            continue
        p = seen.setdefault(u, {"username": u, "name": (accts.get(u) or {}).get("name") or ("Y-Axis admin (built-in)" if u in builtin else u),
                                "role": "not recorded", "active": None, "captures": 0, "jobs": 0, "_clients": {}})
        if c.get("kind") == "job":      # a job the consultant logged on purpose: no application behind it
            p["jobs"] += 1
            continue
        if c.get("kind") == "manual":   # an application typed in by hand: no capture behind it
            p["manual"] = p.get("manual", 0) + 1
            cid_m = c.get("clientId") or "unassigned"
            p["_clients"][cid_m] = p["_clients"].get(cid_m, 0) + 1
            continue
        p["captures"] += 1
        cid = c.get("clientId") or "unassigned"
        p["_clients"][cid] = p["_clients"].get(cid, 0) + 1
    out = []
    for p in seen.values():
        p["clientList"] = [{"id": k, "name": ps.get(k, {}).get("name") or ("Unassigned" if k == "unassigned" else k), "captures": v}
                           for k, v in sorted(p["_clients"].items(), key=lambda kv: -kv[1])]
        p.pop("_clients", None)
        out.append(p)
    out.sort(key=lambda x: (-(x["captures"] + x["jobs"]), x["username"]))
    return {"people": out, "capturesWithoutStaff": sum(1 for c in caps if not c.get("by"))}


def _person_jobs(srv, un):
    """One staff member's applications, each with the Salesforce fields read off that job page and the client it was for."""
    caps = [c for c in srv.jread("captures.json", []) if c.get("kind") in ("confirmation", "job", "manual") and not c.get("duplicateOf") and str(c.get("by") or "") == un]
    ps = srv.profiles()
    rcs = srv.jread("receipts.json", [])
    outs = _outcomes(srv)
    rows = []
    for c in caps:
        j = _job(srv, c, next((r for r in rcs if r.get("captureId") == c["id"]), None), outs)
        rows.append({"id": c["id"], "kind": c.get("kind") or "confirmation", "clientId": c.get("clientId"),
                     "manualHow": c.get("manualHow") or "", "match": c.get("match") or None,
                     "client": ps.get(c.get("clientId"), {}).get("name") or ("Unassigned" if c.get("clientId") == "unassigned" else str(c.get("clientId") or "")),
                     "date": j["date"], "stage": j["stage"], "url": j["url"], "real": j["real"],
                     "company": j["company"], "title": j["title"], "receiptNo": j.get("receiptNo"),
                     "proof": j.get("proof") or {}, "sf": j.get("sf") or {}})
    rows.sort(key=lambda r: r["date"] or "", reverse=True)
    acct = _accounts(srv).get(un) or {}
    return {"username": un, "name": acct.get("name") or un, "count": len(rows),
            "applications": sum(1 for r in rows if r["kind"] == "confirmation"),
            "manual": sum(1 for r in rows if r["kind"] == "manual"),
            "logged": sum(1 for r in rows if r["kind"] == "job"),
            "fields": list(getattr(srv, "SF_KEYS", []) or []),
            "emptyByDesign": list(getattr(srv, "SF_EMPTY_BY_DESIGN", []) or []), "jobs": rows}


def _jobs_for(srv, cid):
    caps = [c for c in _rj(srv, "captures.json", []) if c.get("clientId") == cid and c.get("kind") == "confirmation" and not c.get("duplicateOf")]
    rcs = _rj(srv, "receipts.json", [])
    outs = _outcomes(srv)
    jobs = []
    for c in caps:
        ok, _vwhy = srv.capture_verdict(c)
        if not ok:
            continue          # junk waits in the staff Needs review queue and is never shown to a client
        if c.get("unconfirmed"):
            continue          # no confirmation page was seen: never shown to a client as an application
        if c.get("accountMismatch") and not c.get("accountCleared"):
            continue          # filed from someone else's LinkedIn account: held for staff until they say it was the client's
        rc = next((r for r in rcs if r.get("captureId") == c["id"]), None)
        jobs.append(_job(srv, c, rc, outs))
    jobs.sort(key=lambda j: j["date"] or "", reverse=True)
    return jobs


def _summary(jobs):
    by = {}
    for j in jobs:
        by[j["stage"]] = by.get(j["stage"], 0) + 1
    wk = {}
    for j in jobs:
        try:
            d = time.strptime((j["date"] or "")[:10], "%Y-%m-%d")
            key = time.strftime("%Y-W%W", d)
        except Exception:
            continue
        wk[key] = wk.get(key, 0) + 1
    day = {}
    for j in jobs:
        d = (j["date"] or "")[:10]
        if d:
            day[d] = day.get(d, 0) + 1
    kw, miss = {}, {}
    pcts = []
    for j in jobs:
        e = j["effort"]
        for k in e["keywordsMatched"]:
            kw[k] = kw.get(k, 0) + 1
        for k in e["keywordsMissing"]:
            miss[k] = miss.get(k, 0) + 1
        if e["matchPct"] is not None:
            pcts.append(e["matchPct"])
    proofs = sum(1 for j in jobs if j["proof"].get("receipt") or j["proof"].get("receiptNo") or j.get("receiptNo"))
    shots = sum(1 for j in jobs if j["proof"]["screenshot"])
    vers = sorted({(j["effort"]["resumeFile"], j["effort"]["resumeFingerprint"]) for j in jobs if j["effort"]["resumeFile"] != "not recorded"})
    return {"byDay": sorted(day.items()), "kwMatched": sorted(kw.items(), key=lambda x: -x[1])[:12], "kwMissing": sorted(miss.items(), key=lambda x: -x[1])[:12],
            "matchAvg": round(sum(pcts) / len(pcts)) if pcts else None, "withReceipt": proofs, "withShot": shots, "resumeVersions": len(vers),
            "total": len(jobs), "byStage": by, "byWeek": sorted(wk.items()),
            "real": sum(1 for j in jobs if j["real"]), "sample": sum(1 for j in jobs if not j["real"])}


KB_FILE = "kb.json"
KB_SEED = [
    {"id": "kb1", "topic": "rejection", "text": "Common reasons a first screen ends in rejection: the resume does not show the skills named in the job description, the experience range does not match, or the role was filled. A rejection notice does not always say which.", "label": "SAMPLE general knowledge, not about any client"},
    {"id": "kb2", "topic": "rejection", "text": "When a notice gives no reason, the useful next step is to compare the job description's skill terms with the resume version that was sent and ask the consultant to adjust the next application.", "label": "SAMPLE general knowledge, not about any client"},
    {"id": "kb3", "topic": "no-response", "text": "Many employers do not reply for two to four weeks. No reply is not the same as a rejection.", "label": "SAMPLE general knowledge, not about any client"},
]


def _kb(srv):
    kb = srv.jread(KB_FILE, None)
    if kb is None:
        kb = KB_SEED
        srv.jwrite(KB_FILE, kb)
    return kb


_IST = __import__("datetime").timezone(__import__("datetime").timedelta(hours=5, minutes=30))


def _local_day(srv, iso):
    import datetime
    try:
        return datetime.datetime.fromtimestamp(srv._parse_time(iso), _IST).date()
    except Exception:
        return None


def _scope(ql):
    """today / yesterday / this week / this month / last N days -> (label, first_day, last_day) in India time, or None."""
    import datetime
    t = datetime.datetime.now(_IST).date()
    if re.search(r"\btoday\b|\btodays\b|today's", ql):
        return "today", t, t
    if "yesterday" in ql:
        y = t - datetime.timedelta(days=1)
        return "yesterday", y, y
    m = re.search(r"(?:last|past)\s+(\d{1,2})\s+days?", ql)
    if m:
        return "in the last %s days" % m.group(1), t - datetime.timedelta(days=int(m.group(1)) - 1), t
    if re.search(r"this week", ql):
        return "this week", t - datetime.timedelta(days=t.weekday()), t
    if re.search(r"last week", ql):
        s = t - datetime.timedelta(days=t.weekday() + 7)
        return "last week", s, s + datetime.timedelta(days=6)
    if re.search(r"this month", ql):
        return "this month", t.replace(day=1), t
    return None


def _jl(j):
    return "%s, %s (%s%s)" % (j["company"], j["title"], j["stage"].lower(), "" if j["real"] else ", SAMPLE")


# ---------------------------------------------------------------- the Ask chat: intents, context, retrieval
# Rules answer first, from the client's own records - every number in an answer is read off a record. The AI path,
# when a key is set, only re-words or answers from the records RETRIEVED for the question, and is refused when it
# writes a number those records do not hold. Follow-ups ("and the lowest?", "what about Mobikwik") are read with the
# last turns the page sends, so a short question keeps the topic of the one before it.

_SCORE_Q = re.compile(r"\bscore|\bmatch|\bfit\b|\bjd\b|job description|percent|%|how well", re.I)
_SKILL_Q = re.compile(r"\bskill|keyword|\bneed|requir|ask(s|ed)? for|mention|\bnames?\b", re.I)
_FOLLOW = re.compile(r"^(and|also|what about|how about|same for|for|then|ok and|and the|the)\b|\b(it|that|this one|those|them|same)\b", re.I)


def _intent(ql):
    if _SCORE_Q.search(ql):
        return "score"
    if re.search(r"reject|declin|not selected", ql):
        return "reject"
    if re.search(r"interview|offer|shortlist", ql):
        return "stage"
    if re.search(r"resume|\bcv\b", ql):
        return "resume"
    if _SKILL_Q.search(ql):
        return "skill"
    if re.search(r"how many|count|total|this week|last week|today|yesterday|month|latest|recent|status|proof|receipt", ql):
        return "record"
    return ""


def _with_context(q, history):
    """A follow-up keeps the topic of the turn before it: a short question with no topic of its own, or one that
    starts "and ..."/"what about ...", is read together with the last question asked."""
    hist = [h for h in (history or []) if isinstance(h, dict) and str(h.get("q") or "").strip()][-4:]
    if not hist:
        return q
    ql = q.lower().strip()
    # the topic is the latest earlier question that had one: "jd score" -> "and the lowest?" -> "what about X" stays on scores
    last = next((str(h.get("q") or "") for h in reversed(hist) if _intent(str(h.get("q") or "").lower())), "")
    if last and not _intent(ql) and (len(ql.split()) <= 5 or _FOLLOW.search(ql)):
        return q + " (" + last + ")"
    return q


def _score_of(j):
    e = j.get("effort") or {}
    k = e.get("skills") or {}
    if e.get("resumeKind") == "pending" or not k or (k.get("total") or 0) < 3 or k.get("pct") is None:
        return None
    return k


def _score_line(j):
    k = _score_of(j)
    if not k:
        why = ("the resume sent has not been compared yet" if (j.get("effort") or {}).get("resumeKind") == "pending"
               else "its ad named too few known skills to score")
        return "%s, %s: no score - %s." % (j["company"] or "Company not recorded", j["title"], why)
    line = "%s, %s: %d%% match - %d of the %d skills the ad names are in the resume sent" % (
        j["company"] or "Company not recorded", j["title"], k["pct"], k["sent"], k["total"])
    if k.get("base") is not None and k.get("basePct") is not None and k["base"] != k["sent"]:
        line += " (tailored: the base resume had %d%%)" % k["basePct"]
    return line + "."


def _ask_score(ql, jobs):
    """Scores, from the records: highest, lowest, average, one company's, or all of them ranked."""
    scored = [j for j in jobs if _score_of(j)]
    R = {"answer": None, "sources": ["your applications", "rules-based keyword match"], "labels": ["REAL record"]}
    # the client's own words decide "highest"/"lowest"/a company; the earlier question carried along only sets the topic
    own = ql.split(" (")[0] if " (" in ql else ql
    named = [j for j in jobs if j["company"] and len(j["company"]) > 2 and j["company"].lower() in own] or \
            ([j for j in jobs if j["company"] and len(j["company"]) > 2 and j["company"].lower() in ql] if own == ql else [])
    ql = own if re.search(r"highest|best|top|most|strongest|max|lowest|worst|least|weakest|min|poor|average|avg|mean|overall", own) else ql
    if named:
        R["answer"] = "\n".join(_score_line(j) for j in named)
        return R
    if not scored:
        R["answer"] = ("None of your %d application%s has a match score yet: a score needs the job ad to name at least three skills "
                       "from the checker list." % (len(jobs), "" if len(jobs) == 1 else "s")) if jobs else "You have no applications on file yet."
        return R
    srt = sorted(scored, key=lambda j: (-_score_of(j)["pct"], -_score_of(j)["total"]))
    note = "The score is a keyword count: the skills the job ad names that also appear in the resume sent, not a verdict."
    if re.search(r"highest|best|top|most|strongest|max", ql):
        top = _score_of(srt[0])["pct"]
        ties = [j for j in srt if _score_of(j)["pct"] == top]
        R["answer"] = ("Highest match: " if len(ties) == 1 else "Highest match, a tie:\n") + "\n".join(_score_line(j) for j in ties) + "\n" + note
    elif re.search(r"lowest|worst|least|weakest|min|poor", ql):
        low = _score_of(srt[-1])["pct"]
        ties = [j for j in srt if _score_of(j)["pct"] == low]
        R["answer"] = ("Lowest match: " if len(ties) == 1 else "Lowest match, a tie:\n") + "\n".join(_score_line(j) for j in ties)
        miss = sorted({k for j in ties for k in ((j.get("effort") or {}).get("keywordsMissing") or [])})
        if miss:
            R["answer"] += "\nSkills those ads name that the resume does not show: %s." % ", ".join(miss)
    elif re.search(r"average|avg|mean|overall", ql):
        avg = round(sum(_score_of(j)["pct"] for j in scored) / len(scored))
        R["answer"] = "Average match across %d scored application%s: %d%%. %s" % (len(scored), "" if len(scored) == 1 else "s", avg, note)
    else:
        R["answer"] = "Your applications by match score:\n" + "\n".join("- " + _score_line(j) for j in srt)
        rest = [j for j in jobs if not _score_of(j)]
        if rest:
            R["answer"] += "\nNot scored:\n" + "\n".join("- " + _score_line(j) for j in rest)
    return R


def _ask_skill(ql, jobs):
    """Which jobs name a given skill, and whether the resume shows it - from each record's own skill lists."""
    terms = sorted({k for j in jobs for k in (((j.get("effort") or {}).get("keywordsMatched") or []) + ((j.get("effort") or {}).get("keywordsMissing") or []))},
                   key=len, reverse=True)
    asked = [t for t in terms if re.search(r"(?<![a-z])" + re.escape(t) + r"(?![a-z])", ql)]
    if not asked:
        return None
    out = []
    for t in asked[:3]:
        hit = [j for j in jobs if t in (((j.get("effort") or {}).get("keywordsMatched") or []) + ((j.get("effort") or {}).get("keywordsMissing") or []))]
        have = [j for j in hit if t in ((j.get("effort") or {}).get("keywordsMatched") or [])]
        out.append("%s is named by %d job ad%s: %s. The resume sent shows it for %s." % (
            t.upper() if len(t) <= 4 else t.capitalize(), len(hit), "" if len(hit) == 1 else "s",
            ", ".join(j["company"] or j["title"] for j in hit),
            ", ".join(j["company"] or j["title"] for j in have) if have else "none of them"))
    return {"answer": "\n".join(out), "sources": ["your applications", "rules-based keyword match"], "labels": ["REAL record"]}


def _retrieve(q, jobs, k=6):
    """The records a question is about, for the AI path: a word-overlap rank over each record's company, role,
    place, stage and the ad's skills, with a named company always first. Only these go to the model."""
    words = {w for w in re.findall(r"[a-z0-9+#.]{2,}", q.lower()) if w not in ("the", "my", "is", "of", "and", "for", "which", "what", "has", "have", "with", "job", "jobs")}
    def text(j):
        e = j.get("effort") or {}
        return " ".join([j.get("company") or "", j.get("title") or "", j.get("location") or "", j.get("stage") or "",
                         " ".join(e.get("keywordsMatched") or []), " ".join(e.get("keywordsMissing") or [])]).lower()
    ranked = sorted(jobs, key=lambda j: (-(10 if j.get("company") and j["company"].lower() in q.lower() else 0)
                                         - sum(1 for w in words if w in text(j))))
    hits = [j for j in ranked if any(w in text(j) for w in words) or (j.get("company") or "").lower() in q.lower()]
    return (hits or ranked)[:k]


def _ask_more(srv, ql, jobs):
    """Extra rules on the client's own jobs: date ranges, stages, a named company, lists. None when no rule fits."""
    R = {"answer": None, "sources": ["your applications"], "labels": ["REAL record"]}
    if not jobs:
        if re.search(r"appl|job|status|interview|offer|reject|compan|proof|resume", ql):
            return {"answer": "You have no applications on file yet.", "sources": ["your applications"], "labels": ["REAL record"]}
        return None
    sc = _scope(ql)
    if sc and re.search(r"how many|count|which|what|list|show|appl|number|did i", ql):
        lab, a, b = sc
        hit = [j for j in jobs if (lambda d: d and a <= d <= b)(_local_day(srv, j["date"]))]
        if not hit:
            R["answer"] = "No applications are recorded for %s (India time)." % lab
        else:
            R["answer"] = "%d application%s %s:\n%s" % (len(hit), "" if len(hit) == 1 else "s", lab, "\n".join("- " + _jl(j) for j in hit))
        return R
    stages = [("interview", "Interview"), ("offer", "Offer"), ("withdr", "Withdrawn"), ("reject", None), ("pending|awaiting|waiting|no reply|no response|haven't heard|not heard|applied", "Applied")]
    for pat, st in stages:
        if st and re.search(pat, ql) and re.search(r"which|what|list|show|any|who|where|how many", ql):
            hit = [j for j in jobs if j["stage"] == st]
            R["answer"] = ("%d application%s at '%s':\n%s" % (len(hit), "" if len(hit) == 1 else "s", st.lower(), "\n".join("- " + _jl(j) for j in hit))) if hit else "No applications are shown as '%s' on your file." % st.lower()
            return R
    named = [j for j in jobs if j["company"] and len(j["company"]) > 2 and j["company"].lower() in ql]
    if named:
        out = []
        for j in named:
            ev = "; ".join("%s on %s" % (e["label"], (e["at"] or "")[:10]) for e in j["events"])
            out.append("%s, %s: %s. Applied %s. Events: %s. Resume: %s." % (j["company"], j["title"], j["stage"].lower(), (j["date"] or "")[:10], ev or "none", j["effort"]["resumeFile"]))
        R["answer"] = "\n".join(out) + "\nNo reply from the employer is on file." if all(j["stage"] in ("Applied", "Submit clicked, unconfirmed") for j in named) and re.search(r"repl|respon|heard|update|status", ql) else "\n".join(out)
        return R
    if re.search(r"compan|which jobs|what jobs|list|all (my )?(jobs|applications)|where (did|have) i appl|show (me )?(my )?(jobs|applications)", ql):
        R["answer"] = "%d application%s:\n%s" % (len(jobs), "" if len(jobs) == 1 else "s", "\n".join("- %s on %s" % (_jl(j), (j["date"] or "")[:10]) for j in jobs[:25]))
        return R
    if re.search(r"repl(y|ied)|respon|heard|news|outcome|feedback|anyone|any body", ql):
        got = [(j, o) for j in jobs for o in j["outcomes"]]
        if got:
            lines = []
            for j, o in got:
                lines.append("%s (%s): %s%s" % (j["company"], j["title"], o["outcome"].lower(),
                                                (", their notice said: \"%s\"" % o["notice"]) if o["notice"] else " (no notice text)"))
            R["answer"] = "Replies on file: %d.\n%s" % (len(got), "\n".join(lines))
        else:
            R["answer"] = "No reply from any employer is on file yet. %d application%s still waiting." % (
                sum(1 for j in jobs if j["stage"] in ("Applied", "Submit clicked, unconfirmed")),
                "" if sum(1 for j in jobs if j["stage"] in ("Applied", "Submit clicked, unconfirmed")) == 1 else "s")
        return R
    if re.search(r"status|update|progress|where do i stand|summary|overview", ql):
        s = _summary(jobs)
        R["answer"] = "You have %d application%s: %s." % (s["total"], "" if s["total"] == 1 else "s", ", ".join("%d %s" % (v, k.lower()) for k, v in s["byStage"].items()))
        return R
    return None


def _ask0(srv, cid, q):
    ql = q.lower()
    jobs = _jobs_for(srv, cid)
    src = []
    if _SCORE_Q.search(ql) and not re.search(r"\bwhy\b|reject", ql):
        return _ask_score(ql, jobs)
    if _SKILL_Q.search(ql) and jobs:
        sk = _ask_skill(ql, jobs)
        if sk:
            return sk
    if re.search(r"\bsend\b|\bshare\b|\bforward\b", ql) and re.search(r"resume|cv", ql):
        return {"answer": "Sending your resume is your consultant's job, not mine: ask them and they will send the version you want." +
                          ((" The resume on your latest application was %s." % jobs[0]["effort"]["resumeFile"]) if jobs and jobs[0]["effort"]["resumeFile"] else ""),
                "sources": ["your applications"], "labels": ["REAL record"]}
    if not re.search(r"reject|why|declin|not selected|turned down|resume|\bcv\b|version|keyword|skill|tailor|effort", ql):
        m = _ask_more(srv, ql, jobs)
        if m:
            return m
    if re.search(r"reject|why|declin|not selected|turned down", ql):
        rej = [j for j in jobs if j["stage"] == "Rejected"]
        if not rej:
            ans = "No rejection is recorded on your file. "
            if jobs:
                ans += "Your %d application%s %s currently shown as %s." % (len(jobs), "" if len(jobs) == 1 else "s", "is" if len(jobs) == 1 else "are", ", ".join(sorted({j["stage"] for j in jobs})).lower())
            else:
                ans += "You have no applications on file yet."
            return {"answer": ans, "sources": ["your applications"], "labels": ["REAL record"]}
        lines = []
        for j in rej:
            lines.append("%s (%s): %s" % (j["company"], j["title"], ("the employer's notice says: \"%s\"" % j["rejectionReason"]) if j["rejectionReason"] != "reason not given" else "reason not given in the notice"))
            miss = j["effort"]["keywordsMissing"]
            if miss:
                lines.append("   For reference, the job description named these skill terms that the resume did not show: %s. This is a keyword comparison, not the employer's stated reason." % ", ".join(miss))
        return {"answer": "\n".join(lines), "sources": ["your applications", "outcome notices logged by your consultant"],
                "labels": ["REAL record"]}
    if re.search(r"how many|count|total|applied", ql):
        s = _summary(jobs)
        return {"answer": "You have %d application%s on file: %s." % (s["total"], "" if s["total"] == 1 else "s", ", ".join("%d %s" % (v, k.lower()) for k, v in s["byStage"].items()) or "none"), "sources": ["your applications"], "labels": ["REAL record"]}
    if re.search(r"proof|receipt|screenshot|evidence", ql) and not re.search(r"where|come from|source", ql):
        if not jobs:
            return {"answer": "There is no proof on file yet, because nothing has been applied for.", "sources": [], "labels": []}
        j = jobs[0]
        p = j.get("proof") or {}
        bits = []
        if j.get("receiptNo"):
            bits.append("receipt number %s" % j["receiptNo"])
        bits.append("a screenshot %s" % ("saved and checked at submit" if p.get("screenshot") else "not saved, so the page link is kept instead"))
        bits.append("a proof page %s" % ("on file" if p.get("receipt") else "not built yet"))
        return {"answer": "For your latest application, %s at %s: %s. All %d application%s on file carry the same proof, and your consultant can open it for you." % (
                    j["title"], j["company"], ", ".join(bits), len(jobs), "" if len(jobs) == 1 else "s"),
                "sources": ["your applications"], "labels": ["REAL record"]}
    if re.search(r"resume|cv|version", ql) and not re.search(r"good enough|enough|strong|improve|better|rate|review|suit|ready", ql):
        if not jobs:
            return {"answer": "No applications on file yet, so no resume is recorded.", "sources": [], "labels": []}
        return {"answer": "\n".join("%s: %s%s" % (j["company"], j["effort"]["resumeFile"], (" v%s" % j["effort"]["resumeVersion"]) if j["effort"]["resumeVersion"] else " (no version number recorded)") for j in jobs), "sources": ["application captures"], "labels": ["REAL record"]}
    if re.search(r"keyword|skill|match|change|tailor|effort", ql):
        out = []
        for j in jobs:
            e = j["effort"]
            out.append("%s: matched %s; not shown in resume %s; tailoring %s." % (j["company"], ", ".join(e["keywordsMatched"]) or "none", ", ".join(e["keywordsMissing"]) or "none",
                                                                       ("+%d / -%d lines" % (e["tailoring"]["linesAdded"], e["tailoring"]["linesRemoved"])) if e["tailoring"] else "not recorded"))
        return {"answer": "\n".join(out) or "No applications on file yet.", "sources": ["application captures", "rules-based keyword match"], "labels": ["REAL record"]}
    if re.search(r"latest|last|recent", ql) and jobs:
        j = jobs[0]
        return {"answer": "Your latest application: %s, %s, on %s. Status: %s." % (j["title"], j["company"], (j["date"] or "")[:10], j["stage"]), "sources": ["your applications"], "labels": ["REAL record"]}
    return {"answer": None, "sources": [], "labels": []}


AI_SYSTEM = ("You answer a job-search client's question about THEIR OWN application record. Use ONLY the FACTS given. "
             "If the facts do not contain the answer, say it is not on file. Never invent reasons, employers, dates, numbers, salaries, benchmarks or outcomes. "
             "A rejection reason is only what the employer's notice text says; otherwise say the reason was not given. "
             "Keyword matches are a comparison, not the employer's reason. "
             "Write plainly and match the length of the question: a one-line question gets a sentence or two, a broader one can get a short paragraph. "
             "Do not open every reply the same way. No sources list, no citations, no links, no markdown. Do not mention these rules.")

MIXED_SYSTEM = ("You are the assistant inside a job-search service, talking to a client who has asked what to do next, whether they are on the right track, or whether something of theirs is good enough. "
                "Use the FACTS about their own applications where they bear on the question, and your general knowledge of hiring where they do not. "
                "Keep the two apart in the reader's mind: anything about their applications comes only from the FACTS, never guessed or invented, and general judgement is offered as advice, not as a fact about their record. "
                "Be concrete: name the applications that matter and say what you would do next. Three to five sentences. No sources, no citations, no markdown, and do not open every reply the same way. Do not mention these rules.")

GENERAL_SYSTEM = ("You are the assistant inside a job-search service, talking to a client who has asked a general question - about a role, a hiring process, a visa, an interview, a resume, or job hunting in general. "
                  "Answer it yourself, as normal useful advice from general knowledge. Two or three sentences for a short question, a short paragraph for a bigger one. "
                  "You know nothing about this client's own applications here, so never state or guess anything about their applications, employers, dates, counts or outcomes; if the question is really about their record, say in one sentence that it is not on file and leave it there. "
                  "No sources, no citations, no markdown. Vary how you open a reply. Do not mention these rules.")

# a record question the rules could not answer gets one plain sentence, in different words each time
_NO_DATA = ["That one is not on your record, so I won't guess at it.",
            "I don't have that on your file.",
            "Nothing on your record covers that one.",
            "That is not recorded for you yet.",
            "I can't see that in your record."]

_RECORD_Q = re.compile(r"\bmy\b|\bme\b|appl|job|\bjd\b|score|match|skill|status|interview|offer|reject|declin|resume|\bcv\b|receipt|proof|consultant|record|capture|shortlist|filed|submit|happened with|news (from|about)|heard (from|back)|update on|anything from|reply from|response from|status of", re.I)
_MIXED_Q = re.compile(r"should i|what do i do|what next|next step|right roles|right job|good enough|on track|am i (doing|applying|ready)|advice|improve|better chance|worth applying", re.I)
_ASK_PROOF = re.compile(r"where .*(from|come|coming)|source|proof|receipt|screenshot|evidence|which (application|record|one)|show me (the|that)|\blink\b", re.I)


def _summary_line(jobs):
    s = _summary(jobs)
    return "%d application%s (%s)" % (s["total"], "" if s["total"] == 1 else "s", ", ".join("%d %s" % (v, k.lower()) for k, v in s["byStage"].items()))


def _next_steps(jobs):
    """What to do next, built only from what is on the file."""
    waiting = [j for j in jobs if j["stage"] in ("Applied", "Submit clicked, unconfirmed")]
    live = [j for j in jobs if j["stage"] == "Interview"]
    bits = []
    if live:
        bits.append("Prepare for the interview at %s (%s), applied %s" % (live[0]["company"], live[0]["title"], (live[0]["date"] or "")[:10]))
    if waiting:
        bits.append("Follow up with %s (%s), waiting since %s" % (waiting[0]["company"], waiting[0]["title"], (waiting[0]["date"] or "")[:10]))
    if not bits:
        bits.append("Nothing is waiting on an employer right now: of %d application%s, %s" % (
            len(jobs), "" if len(jobs) == 1 else "s", ", ".join(sorted({j["stage"].lower() for j in jobs}))))
    return ". ".join(bits) + ". Your consultant sets what goes out next."


def _no_data(q):
    n = int(hashlib.md5(q.lower().strip().encode("utf-8")).hexdigest(), 16)
    return _NO_DATA[n % len(_NO_DATA)]


def _general(srv, q):
    """A general question, answered as advice. Never touches the client's record."""
    for _ in range(2):
        t = _llm_text(srv, GENERAL_SYSTEM, "QUESTION: %s" % q[:600], temp=0.7)
        if t and t[0]:
            return t
    return (None, None)


def _cites(srv, cid, q, jobs):
    """No sources on ordinary answers. A chip only when the client asks where something came from
    or asks to see the proof, and then only for the record they named (or their latest one)."""
    if not _ASK_PROOF.search(q.lower()) or not jobs:
        return []
    named = [j for j in jobs if j["company"] and len(j["company"]) > 2 and j["company"].lower() in q.lower()]
    out = []
    for j in (named[:3] if named else jobs[:1]):
        out.append({"type": "record", "real": j["real"], "title": "%s \u00b7 %s" % (j["company"], j["title"]),
                    "ref": j.get("receiptNo") or ("capture " + str(j["id"])[:8]), "jid": j["id"]})
    return out


def _facts(srv, cid, q=None):
    out = []
    jobs = _jobs_for(srv, cid)
    for j in (_retrieve(q, jobs) if q else jobs):
        e = j["effort"]
        k = _score_of(j)
        out.append({"matchPct": k["pct"] if k else None, "skillsInAd": k["total"] if k else None, "skillsInResumeSent": k["sent"] if k else None,
                    "baseResumeMatchPct": (k or {}).get("basePct"), "resumeKind": e.get("resumeKind") or "",
                    "location": j.get("location") or "", "receiptNo": j.get("receiptNo") or "",
                    "company": j["company"], "title": j["title"], "stage": j["stage"], "date": (j["date"] or "")[:10], "rejectionReason": j["rejectionReason"],
                    "keywordsMatched": e["keywordsMatched"], "keywordsMissing": e["keywordsMissing"], "resumeFile": e["resumeFile"],
                    "dataIsReal": bool(j["real"]), "appliedAt": j["date"], "events": [{"label": e["label"], "at": (e["at"] or "")[:10]} for e in j["events"]]})
    if q:
        # retrieved records only, with the whole file's totals so a question about all of them is not answered from a few
        return {"allApplications": _summary_line(jobs) if jobs else "none", "retrievedForThisQuestion": out}
    return out


def _llm_text(srv, system, user, temp=0.1):
    """Gemini first, then Grok. Returns (text, model) or (None, None). Never raises."""
    import urllib.request
    tries = []
    if getattr(srv, "GEMINI_KEY", ""):
        tries.append("gemini")
    if getattr(srv, "GROQ_KEY", ""):
        tries.append("groq")
    if getattr(srv, "XAI_KEY", ""):
        tries.append("grok")
    for who in tries:
        try:
            if who == "gemini":
                body = json.dumps({"systemInstruction": {"parts": [{"text": system}]}, "contents": [{"parts": [{"text": user}]}],
                                   "generationConfig": {"temperature": temp}}).encode()
                req = urllib.request.Request("https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent" % srv.GEMINI_MODEL, data=body,
                                             headers={"Content-Type": "application/json", "x-goog-api-key": srv.GEMINI_KEY})
                r = json.loads(urllib.request.urlopen(req, timeout=25).read())
                return r["candidates"][0]["content"]["parts"][0]["text"].strip(), srv.GEMINI_MODEL
            url, key, model = (("https://api.groq.com/openai/v1/chat/completions", srv.GROQ_KEY, srv.GROQ_MODEL) if who == "groq"
                               else ("https://api.x.ai/v1/chat/completions", srv.XAI_KEY, srv.XAI_MODEL))
            body = json.dumps({"model": model, "temperature": temp,
                               "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}]}).encode()
            req = urllib.request.Request(url, data=body, headers={"Content-Type": "application/json", "Authorization": "Bearer " + key,
                                                                   "User-Agent": "yaxis-status/1.0"})
            r = json.loads(urllib.request.urlopen(req, timeout=25).read())
            return r["choices"][0]["message"]["content"].strip(), model
        except Exception:
            continue
    return None, None


def _ai_word(srv, cid, q, a):
    """Re-word the rules answer from the client's own facts. The rules answer stays as the fallback and keeps its source chips.
    Rejected (fallback used) when the model's text contains a number that is not in the facts."""
    facts = json.dumps(_facts(srv, cid, q), ensure_ascii=False)
    txt, model = _llm_text(srv, AI_SYSTEM, "FACTS:\n%s\n\nRULES ANSWER (checked against the record):\n%s\n\nQUESTION: %s" % (facts, a["answer"], q))
    if not txt:
        return None
    allowed = set(re.findall(r"\d+", facts + a["answer"] + q))
    if any(n not in allowed for n in re.findall(r"\d+", txt)):
        return None
    return txt, model


def _ask(srv, cid, q, history=None):
    """Three ways in: the rules answer from the client's own record, a record question the rules missed
    (answered only from the facts, or said plainly to be missing), and a general question answered as advice.
    Sources are attached only when the client asks where something came from."""
    asked = q
    q = _with_context(q, history)
    ql = q.lower()
    a = _ask0(srv, cid, q)
    convo = "\n".join("Client: %s\nAssistant: %s" % (str(h.get("q") or "")[:200], str(h.get("a") or "")[:300])
                       for h in (history or [])[-3:] if isinstance(h, dict))
    has_llm = bool(getattr(srv, "GEMINI_KEY", "") or getattr(srv, "GROQ_KEY", "") or getattr(srv, "XAI_KEY", ""))
    jobs = _jobs_for(srv, cid)
    if a.get("answer"):
        a["mode"] = "rules"
        if has_llm and a.get("sources"):
            w = _ai_word(srv, cid, q, a)
            if w:
                a["rulesAnswer"], a["answer"], a["mode"], a["model"] = a["answer"], w[0], "ai", w[1]
        a["answered"] = True
    elif _MIXED_Q.search(ql):
        txt, model = None, None
        if has_llm:
            facts = json.dumps(_facts(srv, cid), ensure_ascii=False) if jobs else "[]"
            for _try in range(2):
                txt, model = _llm_text(srv, MIXED_SYSTEM, "FACTS (today is %s, India time):\n%s\n\nQUESTION: %s" % (time.strftime("%Y-%m-%d"), facts, q[:600]), temp=0.4)
                if txt:
                    break
            if txt and any(n not in set(re.findall(r"\d+", facts + q + time.strftime("%Y-%m-%d"))) for n in re.findall(r"\d+", txt)):
                txt = None
        if txt:
            a = {"answer": txt, "sources": ["your applications"], "labels": ["REAL record"], "mode": "ai", "model": model, "answered": True}
        else:
            if not jobs:
                a = {"answer": _no_data(q), "sources": [], "labels": [], "mode": "rules", "answered": False}
            elif re.search(r"next|what do i do|should i do now|from here", ql):
                a = {"answer": _next_steps(jobs), "sources": ["your applications"], "labels": ["REAL record"], "mode": "rules", "answered": True}
            else:
                a = {"answer": "I can tell you what is on your file: %s. Judging whether that is enough for a particular role is your consultant's call, and they can look at the job description with you." % _summary_line(jobs),
                     "sources": ["your applications"], "labels": ["REAL record"], "mode": "rules", "answered": True}
    elif _RECORD_Q.search(ql):
        txt, model = None, None
        if has_llm:
            facts = json.dumps(_facts(srv, cid, q), ensure_ascii=False) if jobs else "[]"
            today = time.strftime("%Y-%m-%d")
            for _try in range(2):
                txt, model = _llm_text(srv, AI_SYSTEM + " If the FACTS do not answer it, reply with exactly NOT_ON_FILE and nothing else.",
                                       "FACTS (today is %s, India time):\n%s\n\n%sQUESTION: %s" % (
                                           today, facts, ("CONVERSATION SO FAR (for what the question refers to; facts come only from FACTS):\n" + convo + "\n\n") if convo else "", asked[:600]))
                if txt:
                    break
            if txt and ("NOT_ON_FILE" in txt or any(n not in set(re.findall(r"\d+", facts + q + today)) for n in re.findall(r"\d+", txt))):
                txt = None
        if txt:
            a = {"answer": txt, "sources": ["your applications"], "labels": ["REAL record"], "mode": "ai", "model": model, "answered": True}
        else:
            a = {"answer": _no_data(q), "sources": [], "labels": [], "mode": "rules", "answered": False}
    else:
        txt, model = (_general(srv, q) if has_llm else (None, None))
        if txt:
            a = {"answer": txt, "sources": [], "labels": [], "mode": "general", "model": model, "answered": True}
        else:
            a = {"answer": "I can answer questions about your own applications - for example \"which job has the highest match?\", "
                           "\"which jobs ask for SQL?\", \"how many applications this week?\" - and general questions about roles, interviews and applying.",
                 "sources": [], "labels": [], "mode": "rules", "answered": False}
    a["cites"] = _cites(srv, cid, q, jobs)
    return a

def handle(h, method, srv):
    p = urlparse(h.path).path
    if p.startswith("/api/p/"):
        _hide_time_from_clients(h, srv)
    if p == "/api/telegram/webhook" and method == "POST":
        got = h.headers.get("X-Telegram-Bot-Api-Secret-Token", "")
        if not telegram_notify.enabled(srv) or not hmac.compare_digest(got, telegram_notify.webhook_secret(srv)):
            h._json({"error": "not found"}, 404)
            return True
        try:
            telegram_notify.handle_update(srv, _body(h))
        except Exception as e:
            print("telegram webhook error:", e)
        h._json({"ok": True})
        return True
    if p == "/api/p/gmail/callback" and method == "GET":
        w = who_for_files(h, srv) or {}
        dest = gmail_sync.handle_callback(srv, urlparse(h.path).query,
                                          signed_in=str(w.get("sub") or "") if w.get("role") == "client" else "")
        h.send_response(302)
        h.send_header("Location", dest)
        h.end_headers()
        return True
    if p == "/api/cron/gmail" and method in ("GET", "POST"):
        key = parse_qs(urlparse(h.path).query).get("key", [""])[0]
        if not hmac.compare_digest(key, telegram_notify.cron_secret(srv)):
            h._json({"error": "not found"}, 404)
            return True
        threading.Thread(target=gmail_sync.sync_all, args=(srv,), daemon=True).start()
        h._json({"ok": True})
        return True
    if p == "/api/cron/summaries" and method in ("GET", "POST"):
        key = parse_qs(urlparse(h.path).query).get("key", [""])[0]
        if not hmac.compare_digest(key, telegram_notify.cron_secret(srv)):
            h._json({"error": "not found"}, 404)
            return True
        h._json({"ok": True, "sent": telegram_notify.run_summaries(srv)})
        return True
    if p == "/api/ext/login" and method == "POST":
        b = _body(h)
        un, pw = str(b.get("username", "")).strip().lower(), str(b.get("password", ""))
        lock, key = _throttled(h, un)
        if lock:
            h._json({"error": "Too many attempts. Wait 15 minutes and try again."}, 429)
            return True
        if b.get("kind") != "consultant":
            h._json({"error": "The extension is for Y-Axis staff only. Sign in with a staff login."}, 403)
            return True
        if b.get("kind") == "consultant":
            sw = _staff_login(srv, un, pw)
            if sw:
                tok = _staff_token(srv, sw, "consultant", ext=True)
                h._json({"token": tok, "refresh": _issue_refresh(srv, sw["sub"], sw["v"]),
                         "clientId": "unassigned", "name": "Consultant (%s)" % un, "consultant": True, "resumeConsent": False,
                         "server": getattr(srv, "PUBLIC_URL", "")})
                return True
            _fail(key)
            h._json({"error": "Those credentials do not match an account."}, 401)
            return True
        for pid, prof in srv.profiles().items():
            if un and un in (prof.get("username", "").lower(), prof.get("email", "").lower()) and check_pw(prof, pw, getattr(srv, "HOSTED", False)):
                h._json({"token": _client_token(srv, pid, prof, ext=True), "clientId": pid, "name": prof.get("name", ""),
                         "resumeConsent": bool(prof.get("resumeConsent")), "server": getattr(srv, "PUBLIC_URL", "")})
                return True
        _fail(key)
        h._json({"error": "Those credentials do not match an account."}, 401)
        return True
    if p == "/api/ext/refresh" and method == "POST":
        # a new consultant token for the extension from its refresh credential. Any Bearer header is ignored: the
        # whole point is that the old token has lapsed. Throttled per address like a sign-in.
        b = _body(h)
        lock, key = _throttled(h, "#refresh")
        if lock:
            h._json({"error": "Too many attempts. Wait 15 minutes and try again."}, 429)
            return True
        sw = _use_refresh(srv, str(b.get("refresh") or ""))
        if not sw:
            _fail((key[0], key[1]))    # per address only: a refresh that failed elsewhere must not lock everyone out
            h._json({"error": "That sign-in has expired or was withdrawn. Sign the extension in again."}, 401)
            return True
        h._json({"token": _staff_token(srv, sw, "consultant", ext=True), "clientId": "unassigned",
                 "name": "Consultant (%s)" % sw["sub"], "consultant": True, "resumeConsent": False,
                 "server": getattr(srv, "PUBLIC_URL", "")})
        return True
    if p == "/api/ext/clients" and method == "GET":
        w = _who(h, srv)
        if not w or w.get("role") != "consultant":
            h._json({"error": "sign in required"}, 401)
            return True
        out = {}
        for cid, pr in srv.profiles().items():
            if "(sample)" in str(pr.get("name", "")).lower():
                continue
            out[cid] = {"id": pr.get("id", cid), "name": pr.get("name", ""), "email": pr.get("email", ""), "phone": pr.get("phone", ""),
                        "resumeConsent": bool(pr.get("resumeConsent", pr.get("consent")))}
        h._json(out)
        return True
    if p in ("/api/p/jobs-intent", "/api/ext/jobs-intent") and method == "POST":
        """The person pressed Apply and went to the original posting. That is all this records: a timestamp
        and who pressed it. Nothing is submitted on anyone's behalf - that needs his consent model first."""
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        b = _body(h)
        jid = str(b.get("jobId") or "")[:60]
        if not jid:
            h._json({"error": "jobId required"}, 400)
            return True
        if w.get("role") in ("consultant", "staff", "admin"):
            cid = str(b.get("clientId") or "")[:40]
            if cid and cid not in (srv.profiles() or {}):
                h._json({"error": "unknown client"}, 400)
                return True
        else:
            cid = str(w.get("sub") or "")      # a client only ever records an intent for themselves
        with srv.LOCK:
            intents = srv.jread("job_intents.json", []) or []
            intents.append({"jobId": jid, "clientId": cid, "by": str(w.get("sub") or ""), "role": str(w.get("role") or ""),
                            "url": str(b.get("url") or "")[:300], "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})
            srv.jwrite("job_intents.json", intents[-5000:])
        h._json({"ok": True, "at": intents[-1]["at"], "clientId": cid})
        return True
    if p == "/api/p/whoami" and method == "GET":
        """Who this token belongs to, for any signed-in role. The extension's own health check used a staff-only
        endpoint, so a consultant - the account the whole capture workflow runs on - was signed out by its own
        check the moment it ran."""
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        h._json({"ok": True, "username": str(w.get("sub") or ""), "role": str(w.get("role") or ""),
                 "admin": bool(w.get("adm"))})
        return True
    if p == "/api/p/extension-version" and method == "GET":
        """Which version of the extension this server serves, so a consultant can tell whether the fix is in the zip
        they downloaded. The version actually installed in their browser is on the popup header. It sits under
        /api/p/ because the hosted allowlist serves nothing else, and that list is not mine to widen."""
        if not _who(h, srv):
            h._json({"error": "sign in required"}, 401)
            return True
        ver = ""
        try:
            import json as _json
            with open(os.path.join(getattr(srv, "ROOT", "."), "extension", "manifest.json")) as f:
                ver = str(_json.load(f).get("version") or "")
        except Exception:
            ver = ""
        h._json({"ok": True, "version": ver})
        return True
    if p == "/api/p/receipt-audit" and method == "GET":
        """One number per capture, checked across the whole store: how many applications carry a number, how many
        carry more than one, and whether any number sits on two captures. Read-only, and open to the consultant who
        files the captures as well as to staff."""
        w = _who(h, srv)
        if not w or (str(w.get("role") or "") not in ("consultant", "staff", "admin") and not w.get("adm")):
            h._json({"error": "staff sign-in required"}, 401)
            return True
        caps = [c for c in (srv.jread("captures.json", []) or [])
                if isinstance(c, dict) and c.get("kind") and c.get("kind") != "job" and not c.get("duplicateOf")]
        by_capture, problems = srv.receipt_index()
        numbered = [c["id"] for c in caps if (by_capture.get(c["id"]) or {}).get("receiptNo")]
        unnumbered = [c["id"] for c in caps if not (by_capture.get(c["id"]) or {}).get("receiptNo")]
        h._json({"ok": True, "applications": len(caps), "withNumber": len(numbered), "withoutNumber": len(unnumbered),
                 "capturesWithSeveral": problems["capturesWithSeveral"],
                 "numbersOnTwoCaptures": problems["numbersOnTwoCaptures"],
                 "withoutNumberIds": unnumbered[:50]})
        return True
    if p == "/api/p/shot-audit" and method == "GET":
        """Read-only: for every capture that says it has a screenshot, is the file on disk, in the archive, or gone.
        Counts only, no client and no capture id, because the question is where the pictures live, not whose they are."""
        w = _who(h, srv)
        if not w or (str(w.get("role") or "") not in ("consultant", "staff", "admin") and not w.get("adm")):
            h._json({"error": "staff sign-in required"}, 401)
            return True
        caps = [c for c in (srv.jread("captures.json", []) or []) if isinstance(c, dict)]
        try:
            archived = srv.blob_paths()
        except Exception:
            archived = set()
        on_disk = in_archive = nowhere = without = 0
        for c in caps:
            rel = str(c.get("screenshot") or "").lstrip("/")
            if not rel:
                without += 1
                continue
            full = os.path.normpath(os.path.join(getattr(srv, "ROOT", ""), rel))
            if os.path.exists(full) and os.path.getsize(full) > 0:
                on_disk += 1
            elif rel in archived:
                in_archive += 1
            else:
                nowhere += 1
        out = {"ok": True, "captures": len(caps), "withScreenshot": len(caps) - without, "withoutScreenshot": without,
               "onDisk": on_disk, "onlyInArchive": in_archive, "nowhere": nowhere,
               "archiveFiles": len(archived), "restore": getattr(srv, "RESTORE", {})}
        if (parse_qs(urlparse(h.path).query).get("ids") or [""])[0] == "1":
            # the pictures that are in neither place, named: someone has to know which records to re-shoot
            lost = []
            for c in caps:
                rel = str(c.get("screenshot") or "").lstrip("/")
                if not rel:
                    continue
                full = os.path.normpath(os.path.join(getattr(srv, "ROOT", ""), rel))
                if not (os.path.exists(full) and os.path.getsize(full) > 0) and rel not in archived:
                    lost.append({"captureId": c.get("id"), "clientId": c.get("clientId") or "", "path": rel})
            out["missing"] = lost[:50]
        h._json(out)
        return True
    if p == "/api/p/label-audit" and method == "GET":
        """Read-only: how many recorded answers carry a form's instruction where a field name belongs ("Type phone
        number"). Counts and label spellings only - no client, no capture id - because the question is how big the
        sweep is, not whose records they are."""
        w = _who(h, srv)
        if not w or (str(w.get("role") or "") not in ("consultant", "staff", "admin") and not w.get("adm")):
            h._json({"error": "staff sign-in required"}, 401)
            return True
        caps = [c for c in (srv.jread("captures.json", []) or []) if isinstance(c, dict)]
        pairs, affected, answers = {}, set(), 0
        for c in caps:
            for a in (c.get("fields") or []):
                if not isinstance(a, dict):
                    continue
                lab = str(a.get("label") or a.get("name") or "").strip()
                if not lab:
                    continue
                answers += 1
                fixed = _answer_label(lab)
                if fixed != lab:
                    affected.add(str(c.get("id") or ""))
                    pairs[(lab[:80], fixed[:80])] = pairs.get((lab[:80], fixed[:80]), 0) + 1
            m = c.get("meta") or {}
            raw = m.get("fieldsMissing")
            items = []
            if isinstance(raw, list):
                items = [str((x.get("label") if isinstance(x, dict) else x) or "") for x in raw]
            elif isinstance(raw, str):
                items = [x.strip() for x in raw.split(";")]
            for lab in items:
                if not lab.strip():
                    continue
                answers += 1
                fixed = _answer_label(lab)
                if fixed != lab:
                    affected.add(str(c.get("id") or ""))
                    pairs[(lab.strip()[:80], fixed[:80])] = pairs.get((lab.strip()[:80], fixed[:80]), 0) + 1
        # [as recorded, as it reads, how many]
        top = sorted(([a, b, n] for (a, b), n in pairs.items()), key=lambda r: -r[2])[:40]
        h._json({"ok": True, "captures": len(caps), "answersScanned": answers,
                 "answersWithInstruction": sum(pairs.values()), "capturesAffected": len(affected),
                 "distinctLabels": len(pairs), "top": top})
        return True
    if p == "/api/p/resume-memory/forget" and method == "POST":
        """Undo this client's resume decision for one site (a Skip pressed by mistake, or the wrong file). Staff and
        the extension may do it for any existing client; a client only for themselves."""
        import resume_memory
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        b = _body(h)
        if str(w.get("role") or "") in ("consultant", "staff", "admin"):
            cid = str(b.get("clientId") or "")[:40]
            if cid not in (srv.profiles() or {}):
                h._json({"error": "unknown client"}, 400)
                return True
        else:
            cid = str(w.get("sub") or "")
        host = resume_memory.host_of(b.get("host") or b.get("url") or "")
        if not host:
            h._json({"error": "which site?"}, 400)
            return True
        out = resume_memory.forget(srv, cid, host, by=str(w.get("sub") or ""))
        h._json(dict(out, ok=True, clientId=cid))
        return True
    if p == "/api/p/applied-before" and method == "GET":
        """Has this client applied to this job before? Asked by the extension when a job page opens, so a consultant
        sees it before applying a second time. Read-only."""
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        q = parse_qs(urlparse(h.path).query)
        cid = str((q.get("client") or [""])[0] or "")
        if str(w.get("role") or "") not in ("consultant", "staff", "admin"):
            cid = str(w.get("sub") or "")
        url = str((q.get("url") or [""])[0] or "")[:600]
        jid = str((q.get("jobId") or [""])[0] or "")[:60]
        key = srv.job_key_of({"meta": {"jobId": jid}, "job": {"url": url}}) if (cid and (url or jid)) else ""
        h._json({"ok": True, "clientId": cid, "applied": srv.applied_before(cid, key)[:3]})
        return True
    if p == "/api/p/resume-memory" and method == "GET":
        """What was already decided for this client on this site, so the extension can stay quiet instead of asking a
        question that was answered once. Read-only: the answers are recorded by capture-resume."""
        import resume_memory
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        q = parse_qs(urlparse(h.path).query)
        cid = str((q.get("client") or [""])[0] or "")
        if str(w.get("role") or "") not in ("consultant", "staff", "admin"):
            cid = str(w.get("sub") or "")
        host = resume_memory.host_of((q.get("host") or [""])[0])
        rec = resume_memory.get(srv, cid, host) if (cid and host) else {}
        h._json({"ok": True, "clientId": cid, "host": host, "remembered": (rec or None),
                 "label": resume_memory.label_for(host) if host else ""})
        return True
    if p == "/api/p/staff/attach-resume" and method == "POST":
        """Staff attach the file that went for one application, when the extension could not keep or read it:
        the file is fingerprinted, read, kept when the client allows copies and it is under 2 MB (else its text
        only), and the ad is measured against it and against the base resume - the same comparison as at save."""
        w = _who(h, srv)
        if not w or str(w.get("role") or "") not in ("consultant", "staff", "admin"):
            h._json({"error": "staff only"}, 403)
            return True
        b = _body(h)
        cid = str(b.get("captureId") or "")
        name = re.sub(r"[^\w .()\-]", "_", str(b.get("name") or "resume.pdf"))[:120] or "resume.pdf"
        data64 = str(b.get("dataB64") or "")
        with srv.LOCK:
            caps = srv.jread("captures.json", [])
            cap = next((c for c in caps if c.get("id") == cid), None)
            prof = (srv.profiles() or {}).get((cap or {}).get("clientId")) or {}
        if not cap:
            h._json({"error": "no such capture"}, 404)
            return True
        e = _keep_resume_file(srv, cap, prof, name, data64)
        if e.get("error"):
            big = e["error"].startswith("send the file")
            h._json({"error": e["error"]} if big else {"ok": False, "unreadable": True, "why": e["error"]}, 400 if big else 422)
            return True
        entry, text = e["entry"], e["text"]
        entry.update({"attachedBy": str(w.get("sub") or ""), "attachedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                      "note": "attached by staff after the application"})
        cap["resume"] = entry
        cap["resumeSource"] = "attached by staff for this application"
        cap["resumeChanges"] = srv.resume_changes(prof.get("resume", ""), text)
        for k in ("resumeGap", "resumeUnreadable", "resumeUnknown"):
            cap.pop(k, None)
        m = srv.measure_resume(cap, text, "the resume attached by staff for this application")
        _write_capture(srv, cap)
        h._json({"ok": True, "stored": entry["stored"], "match": {"pct": (m or {}).get("pct"),
                 "base": ((m or {}).get("base") or {}).get("pct")} if m else None})
        return True
    if p == "/api/p/capture-resume" and method == "POST":
        """The two actions on a capture whose page gave us no resume: use the base resume on the client's
        record, or upload the file that was used. Either way the choice is remembered for that client and
        site, so the question is asked once per site, ever, and the capture records which it was."""
        import hashlib, resume_memory
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        b = _body(h)
        cid = str(b.get("captureId") or "")
        caps = srv.jread("captures.json", [])
        cap = next((c for c in caps if c.get("id") == cid), None)
        if not cap:
            h._json({"error": "no such capture"}, 404)
            return True
        role = str(w.get("role") or "")
        if role not in ("consultant", "staff", "admin") and cap.get("clientId") != str(w.get("sub") or ""):
            h._json({"error": "that capture belongs to someone else"}, 403)
            return True
        host = resume_memory.host_of(cap.get("url") or "")
        mode = str(b.get("mode") or "")
        prof = (srv.profiles() or {}).get(cap.get("clientId")) or {}
        if mode == "base":
            text = str(prof.get("resume") or "")
            if not text:
                h._json({"error": "there is no base resume on this client's record yet"}, 400)
                return True
            # the fingerprint has to be the base FILE's, not a hash of the resume text: the receipt compares this with
            # the file on the record, and hashing the text made every "use the base resume" application look like a
            # different resume had gone out
            _base = prof.get("baseResume") or {}
            _sha = str(_base.get("sha256") or "") or hashlib.sha256(text.encode("utf-8")).hexdigest()[:64]
            entry = {"name": _base.get("fileName") or "the base resume on the client's record", "sha256": _sha,
                     "stored": bool(_base.get("path")), "path": _base.get("path") or "",
                     "note": "the base resume on the client's record, not a file uploaded here"}
            cap["resume"] = entry
            cap["resumeSource"] = "the base resume on the client's record"
        elif mode == "upload":
            r = b.get("resume") or {}
            if not (r.get("name") or r.get("sha256")):
                h._json({"error": "a file name or fingerprint is needed"}, 400)
                return True
            # a path is only accepted when it is a stored copy under this client's own resume folder; anything
            # else (another client's file, "../", an absolute path) is dropped, so it can never be opened later
            data64 = str(r.get("dataB64") or "")
            if data64:
                # the file itself came with the answer: read, kept when the client allows copies, and the ad measured on it
                name = re.sub(r"[^\w .()\-]", "_", str(r.get("name") or "resume.pdf"))[:120] or "resume.pdf"
                e = _keep_resume_file(srv, cap, prof, name, data64)
                if e.get("error"):
                    h._json({"error": e["error"]}, 422)
                    return True
                r = {"name": name, "sha256": e["entry"]["sha256"], "stored": e["entry"]["stored"], "path": e["entry"].get("path") or ""}
            _rp = _own_resume_path(cap.get("clientId") or "", r.get("path"))
            cap["resume"] = {"name": str(r.get("name") or "")[:120], "sha256": str(r.get("sha256") or "")[:64],
                             "stored": bool(r.get("stored")) and bool(_rp), "path": _rp,
                             "note": "uploaded for this capture"}
            cap["resumeSource"] = "uploaded for this capture"
            if data64:
                cap["resume"].update({k: v for k, v in e["entry"].items() if k in ("size", "notStoredWhy")})
                cap["resumeChanges"] = srv.resume_changes(prof.get("resume", ""), e["text"])
                srv.measure_resume(cap, e["text"], "the resume added for this application after it was sent")
        elif mode == "skip":
            # the decision he asked for: filed without a resume, the site was asked and skipped, and it is
            # honoured per client per site so the next capture there does not ask again
            cap["resume"] = {}
            cap["resumeSource"] = "filed without a resume - the site was asked and skipped"
            cap["resumeSkipped"] = {"host": host, "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
            cap.pop("resumeGap", None)
            mem = resume_memory.put(srv, cap.get("clientId") or "", host,
                                    {"name": "skipped", "sha256": "skipped:" + (host or ""), "path": "", "skipped": True},
                                    "skipped on " + host)
            _write_capture(srv, cap)
            h._json({"ok": True, "resumeSource": cap["resumeSource"], "rememberedFor": host, "memory": mem})
            return True
        else:
            h._json({"error": "mode must be base, upload or skip"}, 400)
            return True
        for k in ("resumeGap", "resumeUnknown", "resumeUnreadable"):
            cap.pop(k, None)
        mem = resume_memory.put(srv, cap.get("clientId") or "", host, cap.get("resume") or {}, cap.get("resumeSource") or "")
        _write_capture(srv, cap)
        h._json({"ok": True, "resume": cap.get("resume"), "resumeSource": cap.get("resumeSource"),
                 "rememberedFor": host, "memory": mem})
        return True
    if p == "/api/p/resume-for-host" and method in ("GET", "POST"):
        """The resume remembered for one client on one site, and the replace action for it."""
        import resume_memory
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        role = str(w.get("role") or "")
        if method == "GET":
            q = parse_qs(urlparse(h.path).query)
            cid = str((q.get("client") or [""])[0] or "")
            if role not in ("consultant", "staff", "admin"):
                cid = str(w.get("sub") or "")
            all_ = srv.jread(resume_memory.FILE, {}) or {}
            rows = [v for v in all_.values() if v.get("clientId") == cid] if cid else list(all_.values())
            h._json({"clientId": cid, "resumes": rows})
            return True
        b = _body(h)
        cid = str(b.get("clientId") or "")[:40]
        if role not in ("consultant", "staff", "admin"):
            cid = str(w.get("sub") or "")
        host = resume_memory.host_of(b.get("host") or b.get("url") or "")
        r = b.get("resume") or {}
        if not (cid and host and (r.get("sha256") or r.get("name"))):
            h._json({"error": "client, host and a resume are needed"}, 400)
            return True
        h._json({"ok": True, "remembered": resume_memory.replace(srv, cid, host, r)})
        return True
    if p == "/api/p/capture.pdf" and method == "GET":
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        cid = (parse_qs(urlparse(h.path).query).get("id") or [""])[0]
        cap = next((c for c in srv.jread("captures.json", []) if c.get("id") == cid), None)
        if not cap:
            h._json({"error": "no such capture"}, 404)
            return True
        role = str(w.get("role") or "")
        if role not in ("consultant", "staff", "admin") and cap.get("clientId") != str(w.get("sub") or ""):
            h._json({"error": "that capture belongs to someone else"}, 403)
            return True
        # one canonical number per capture, from the one place that decides it, so the record and the catalogue agree
        try:
            rc = (srv.receipt_index()[0] or {}).get(cid) or {}
        except Exception:
            receipts = srv.jread("receipts.json", {}) or {}
            rlist = receipts.values() if isinstance(receipts, dict) else receipts
            rc = next((r for r in rlist if isinstance(r, dict) and r.get("captureId") == cid), None) or {}
        # A later step of an application carries no number of its own: the number belongs to the capture the
        # application was filed on. Rather than tell the client this page has no receipt while the record offers
        # one, the page shows that number and says which capture it was filed with.
        receipt_from = ""
        if not (rc or {}).get("receiptNo") and cap.get("duplicateOf"):
            parent_id = str(cap.get("duplicateOf") or "")
            try:
                srv.ensure_receipt_no(parent_id)
                prc = (srv.receipt_index()[0] or {}).get(parent_id) or {}
            except Exception:
                prc = {}
            if (prc or {}).get("receiptNo"):
                rc, receipt_from = prc, parent_id
        prof = (srv.profiles() or {}).get(cap.get("clientId")) or {}
        payload = _capture_payload(srv, cap, prof, rc, receipt_from)
        # a rendered receipt is kept and served from disk: headless Chromium takes about 40 seconds a page and this
        # server answers one request at a time, so re-rendering the same receipt made the whole site look down.
        # The fingerprint is of the payload, so a capture that changed renders once more and never serves a stale one.
        # the fingerprint must cover the picture as well as the text: a receipt rendered while the proof image was
        # missing must not be served for ever once the image is back. _pdf_path owns the name.
        pdir = os.path.join(getattr(srv, "DATA", ""), "pdf")
        ppath = _pdf_path(srv, cap, payload)
        pdf = _pdf_ready(srv, cap, payload)
        if not pdf:
            # never hold the request for a twenty-second render the host cuts off at about twenty-three: start it,
            # answer at once, and let the page ask again. A 502 on the one button a client presses for their proof is
            # the worst failure this product has; "about twenty seconds" is not.
            try:
                pass  # threading is imported at the top; a local import here made it local to all of handle()
                threading.Thread(target=_pdf_warm, args=(srv, cap, payload), daemon=True).start()
            except Exception:
                pass
            h._json({"preparing": True, "retryInSeconds": 20,
                     "note": "the proof document is being prepared; ask again in about twenty seconds"}, 202)
            return True
        h.send_response(200)
        h.send_header("Content-Type", "application/pdf")
        h.send_header("Content-Disposition", 'attachment; filename="%s.pdf"' % cid)
        h.send_header("Content-Length", str(len(pdf)))
        h.end_headers()
        h.wfile.write(pdf)
        return True
    if p in ("/api/p/share", "/api/p/share/revoke"):
        """A 7-day read-only link to one application's proof. A client shares and withdraws only their own; staff
        may do either for any application."""
        import share_link
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        staff = str(w.get("role") or "") in ("consultant", "staff", "admin")
        mine = None if staff else str(w.get("sub") or "")
        if p == "/api/p/share/revoke" and method == "POST":
            ok = share_link.revoke(srv, str(_body(h).get("id") or ""), client_id=mine)
            h._json({"ok": ok} if ok else {"error": "no such link"}, 200 if ok else 404)
            return True
        q = parse_qs(urlparse(h.path).query)
        cap_id = str((_body(h).get("captureId") if method == "POST" else (q.get("captureId") or [""])[0]) or "")
        cap = next((c for c in srv.jread("captures.json", []) if c.get("id") == cap_id), None)
        if not cap or (mine is not None and cap.get("clientId") != mine):
            h._json({"error": "no such application"}, 404)
            return True
        if method == "POST":
            if cap.get("unconfirmed"):
                h._json({"error": "this application is not confirmed yet, so it cannot be shared as proof"}, 400)
                return True
            rec = share_link.create(srv, cap, w.get("sub"))
            h._json({"ok": True, "id": rec["id"], "url": share_link.url_for(srv, rec["id"], h), "exp": rec["exp"]})
            return True
        rows = share_link.active_for(srv, cap_id)
        h._json({"links": [{"id": r["id"], "url": share_link.url_for(srv, r["id"], h), "exp": r["exp"], "views": r.get("views", 0)} for r in rows]})
        return True
    if p == "/api/p/capture" and method == "GET":
        """One capture in full, for its own page: the proof, the receipt, the job, the answers that were
        filled in, and the resume that actually went out. Staff see any capture; a client sees only their own."""
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        cid = (parse_qs(urlparse(h.path).query).get("id") or [""])[0]
        cap = next((c for c in srv.jread("captures.json", []) if c.get("id") == cid), None)
        if not cap:
            h._json({"error": "no such capture"}, 404)
            return True
        role = str(w.get("role") or "")
        if role not in ("consultant", "staff", "admin") and cap.get("clientId") != str(w.get("sub") or ""):
            h._json({"error": "that capture belongs to someone else"}, 403)
            return True
        # every capture that carries an application gets a receipt number, including the older ones: assigned here,
        # once, the first time the record is opened, so the client's proof always has an artefact to name
        try:
            srv.ensure_receipt_no(cid)
        except Exception:
            pass
        # the record reads the canonical number, the same one the catalogue and the PDF read
        try:
            rc = (srv.receipt_index()[0] or {}).get(cid) or {}
        except Exception:
            receipts = srv.jread("receipts.json", {}) or {}
            rlist = receipts.values() if isinstance(receipts, dict) else receipts
            rc = next((r for r in rlist if isinstance(r, dict) and r.get("captureId") == cid), None) or {}
        # A later step of an application carries no number of its own: the number belongs to the capture the
        # application was filed on. Rather than tell the client this page has no receipt while the record offers
        # one, the page shows that number and says which capture it was filed with.
        receipt_from = ""
        if not (rc or {}).get("receiptNo") and cap.get("duplicateOf"):
            parent_id = str(cap.get("duplicateOf") or "")
            try:
                srv.ensure_receipt_no(parent_id)
                prc = (srv.receipt_index()[0] or {}).get(parent_id) or {}
            except Exception:
                prc = {}
            if (prc or {}).get("receiptNo"):
                rc, receipt_from = prc, parent_id
        prof = (srv.profiles() or {}).get(cap.get("clientId")) or {}
        answers = []
        for f in cap.get("fields") or []:
            t = str(f.get("type") or "").lower()
            if t in ("password", "hidden") or re.search(r"password|csrf|token|otp", str(f.get("name") or ""), re.I):
                continue        # a password is never shown back, not even on a detail page
            answers.append({"label": f.get("label") or f.get("name") or "", "value": str(f.get("value") or "")[:6000]})
        _payload = _capture_payload(srv, cap, prof, rc, receipt_from)
        # readiness goes on the reply, never on the payload the file is named after: a flag added here would rename
        # the cached file and every later request would miss the render it had just done
        ready = bool(_pdf_ready(srv, cap, _payload))
        # the record is open, so the document is about to be asked for: render it now, off the request
        if not ready:
            try:
                pass  # threading is imported at the top; a local import here made it local to all of handle()
                threading.Thread(target=_pdf_warm, args=(srv, cap, _payload), daemon=True).start()
            except Exception:
                pass
        _reply = dict(_payload)
        _reply["pdfReady"] = ready
        # the page shows staff tasks (the resume question, what the page refused) to staff only, and a client never
        # receives the login name of whoever filed it
        _reply["viewer"] = "staff" if role in ("consultant", "staff", "admin") else "client"
        if _reply["viewer"] == "client":
            _reply["capture"] = dict(_reply.get("capture") or {}, by=_reply.get("filedBy") or "")
        h._json(_reply)
        return True
        h._json({"capture": {k: cap.get(k) for k in ("id", "clientId", "kind", "url", "title", "time", "evidence", "trigger",
                                                     "shotStrategy", "proofBlocked", "unconfirmed", "meta", "job", "by", "duplicateOf", "resumeBuiltOnSite", "accountMismatch", "accountCleared")},
                 "shotUrl": ("/" + cap["screenshot"]) if cap.get("screenshot") else "",
                 "fullShotUrl": ("/" + cap["fullScreenshot"]) if cap.get("fullScreenshot") else "",
                 "shotCheck": cap.get("shotCheck") or {},
                 "receiptNo": rc.get("receiptNo") or "",
                 "proofPage": ("/p/" + rc["receiptNo"]) if rc.get("receiptNo") else "",
                 "answers": answers,
                 "resume": cap.get("resume") or {},
                 "baseResumeOnFile": bool(prof.get("resume")),
                 "whatChanged": _what_changed_for(srv, cap, prof),
                 "clientName": prof.get("name") or cap.get("clientId") or ""})
        return True
    if p == "/api/p/jobs" and method == "GET":
        """The board's data, under the /api/p/ prefix the hosted allowlist already serves. Staff see every job,
        a client sees the board with only their own applications on it, and nobody signed in gets a 401."""
        import jobs as _jobcat
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        q = parse_qs(urlparse(h.path).query)
        role = str(w.get("role") or "")
        staff_role = role in ("consultant", "staff", "admin")
        only = None if staff_role else str(w.get("sub") or "")
        skin = "staff" if staff_role else "client"
        if not getattr(srv, "HOSTED", False) and (q.get("skin") or [""])[0] == "client":
            skin, only = "client", (q.get("client") or [""])[0] or None
        fit = _jobcat.fit_for((srv.profiles() or {}).get(only) or {}) if skin == "client" else None
        h._json(_jobcat.search(_jobcat.build(srv), q, client=only, skin=skin, fit=fit))
        return True
    if p == "/api/p/job-blocked" and method == "POST":
        """Record that a job could not be taken to an application, and why: captcha, sign-in, an account to create, a
        form the extension cannot drive, a posting that no longer opens, or a resume choice waiting on the person.
        The capture and the link stay. An empty kind clears it, because the person finished it."""
        w = _who(h, srv)
        if not w or (w.get("role") not in ("consultant", "staff", "admin") and not w.get("adm")):
            h._json({"error": "staff sign-in required"}, 401)
            return True
        import jobs as _jobcat
        b = _body(h)
        res = _jobcat.set_blocked(srv, str(b.get("id") or ""), str(b.get("kind") or ""),
                                  str(b.get("reason") or ""), str(b.get("ask") or ""), str(w.get("sub") or "staff"),
                                  str(b.get("url") or ""))
        h._json(res, 200 if res.get("ok") else 400)
        return True
    if p == "/api/p/capture-fix" and method == "POST":
        """A held capture, completed by the person who was there: which client it belongs to, and any of the name,
        email, phone or role the page never showed. Updated in place, receipt written again, so a held record becomes
        a real one instead of sitting in a list waiting for someone to guess."""
        w = _who(h, srv)
        if not w or (w.get("role") not in ("consultant", "staff", "admin") and not w.get("adm")):
            h._json({"error": "staff sign-in required"}, 401)
            return True
        b = _body(h)
        cid_in = str(b.get("captureId") or "")
        caps = srv.jread("captures.json", [])
        cap = next((c for c in caps if c.get("id") == cid_in), None)
        if not cap:
            h._json({"error": "no such capture"}, 404)
            return True
        fields = list(cap.get("fields") or [])
        for f in (b.get("fields") or []):
            label = str((f or {}).get("label") or "").strip()[:80]
            val = str((f or {}).get("value") or "").strip()[:400]
            if not label or not val:
                continue
            hit = next((x for x in fields if str(x.get("label") or "").strip().lower() == label.lower()), None)
            if hit is not None:
                hit["value"] = val
            else:
                fields.append({"label": label, "name": "", "value": val})
        cap["fields"] = fields
        cid = str(b.get("clientId") or "").strip()
        if cid and cid != "unassigned" and cid not in (srv.profiles() or {}):
            h._json({"error": "unknown client"}, 400)
            return True
        if cid and cid != cap.get("clientId"):
            cap["clientId"] = cid
            cap["assignedBasis"] = "completed in the extension by " + str(w.get("sub") or "staff")
            cap.pop("duplicateOf", None)
        cap["completedBy"] = str(w.get("sub") or "staff")
        cap["completedAt"] = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
        _write_capture(srv, cap)
        rc, err = (None, "")
        if cap.get("clientId") not in ("", "unassigned"):
            try:
                rc, err = srv.make_receipt(cap["id"])
            except Exception as x:
                err = str(x)
        h._json({"ok": True, "id": cap["id"], "clientId": cap.get("clientId"), "fields": len(cap["fields"]),
                 "receiptNo": (rc or {}).get("receiptNo") or "", "receiptError": str(err or "")[:200]})
        return True
    if p == "/api/p/needs-you" and method == "GET":
        """What is waiting on a person: every blocked job with its reason and its link. A client sees their own; staff
        see every one, which is what a consultant shows when asked what needed a human."""
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        import jobs as _jobcat
        role = str(w.get("role") or "")
        cid = None if role in ("consultant", "staff", "admin") or w.get("adm") else str(w.get("sub") or "")
        rows = _jobcat.needs_you(srv, client=cid)
        h._json({"count": len(rows), "jobs": rows})
        return True
    if p == "/api/p/job-hide" and method == "POST":
        """Take a posting off the board, or put it back. A dead link carrying a score is worse than one row fewer, and
        the capture behind the row is kept: a flag with a reason, never a delete. Sits outside the /api/p/staff block
        because a consultant files the captures and has to be able to take one off again."""
        w = _who(h, srv)
        if not w or (w.get("role") not in ("consultant", "staff", "admin") and not w.get("adm")):
            h._json({"error": "staff sign-in required"}, 401)
            return True
        import jobs as _jobcat
        b = _body(h)
        res = _jobcat.set_hidden(srv, str(b.get("id") or ""), bool(b.get("hidden", True)),
                                 str(b.get("why") or ""), str(w.get("sub") or "staff"))
        h._json(res, 200 if res.get("ok") else 400)
        return True
    if p == "/api/p/jobs-fit" and method == "GET":
        """Fit scores for the rows on screen, one per client per job, cached against the resume and the job
        text. Rules only - it reuses the platform's own resume-vs-JD checker, so no model call and nothing
        frozen is touched."""
        w = _who(h, srv)
        if not w:
            h._json({"error": "sign in required"}, 401)
            return True
        q = parse_qs(urlparse(h.path).query)
        role = str(w.get("role") or "")
        cid = str((q.get("client") or [""])[0] or "")
        if role not in ("consultant", "staff", "admin"):
            cid = str(w.get("sub") or "")
        if not cid:
            h._json({"scores": [], "computed": 0, "asked": 0})
            return True
        import jobs as _jobcat, jobs_fit
        ids = [x for x in str((q.get("ids") or [""])[0]).split(",") if x]
        h._json(jobs_fit.score_rows(srv, _jobcat.build(srv), cid, ids=ids))
        return True
    if p == "/api/ext/jobs-seen" and method == "POST":
        """A job page the extension read on open, with no application behind it. The only route that may
        describe a LinkedIn or Naukri role: the person's own browser read a page they already had open.
        The server never fetches a board. Quiet by design: a failure here must not disturb the page."""
        w = _who(h, srv)
        if not w or w.get("role") != "consultant":
            h._json({"error": "sign in required"}, 401)
            return True
        import jobs as _jobcat
        seen = _body(h)
        row = _jobcat.add_seen(srv, seen)
        co = str((seen.get("meta") or {}).get("company") or "") if isinstance(seen.get("meta"), dict) else ""
        if row and co and not srv.board_own_name(co, str(seen.get("url") or "")):
            company_logo.save(srv, co, seen.get("companyLogo"))
        if not row:
            h._json({"ok": False, "why": "not a job page worth keeping"}, 200)
            return True
        h._json({"ok": True, "id": row.get("id"), "entry": row.get("entry"), "missing": row.get("missing")})
        return True
    if p == "/api/ext/me" and method == "GET":
        w = _who(h, srv)
        if w and w.get("role") == "consultant":
            h._json({"clientId": "unassigned", "name": "Consultant (%s)" % w["sub"], "consultant": True, "resumeConsent": False})
            return True
        if not w or w.get("role") != "client":
            h._json({"error": "sign in required"}, 401)
            return True
        prof = srv.profiles().get(w["sub"], {})
        h._json({"clientId": w["sub"], "name": prof.get("name", ""), "resumeConsent": bool(prof.get("resumeConsent"))})
        return True
    if not p.startswith("/api/p/"):
        return False
    if method == "POST" and p == "/api/p/login":
        b = _body(h)
        kind = b.get("kind")
        un, pw = str(b.get("username", "")).strip().lower(), str(b.get("password", ""))
        hosted = getattr(srv, "HOSTED", False)
        lock, key = _throttled(h, un)
        if lock:
            h._json({"error": "Too many attempts. Wait 15 minutes and try again."}, 429)
            return True
        if kind == "staff":
            sw = _staff_login(srv, un, pw)
            if sw:
                tok = _staff_token(srv, sw)
                _cookie(h, srv, tok)
                h._json({"token": tok, "role": "staff", "name": sw["name"] + ("" if hosted else " (demo login)"), "admin": sw["admin"]})
                return True
        else:
            for pid, prof in srv.profiles().items():
                if prof.get("archived"):
                    continue                      # an archived client has no account until it is restored
                if un and un in (prof.get("username", "").lower(), prof.get("email", "").lower()) and check_pw(prof, pw, hosted):
                    tok = _client_token(srv, pid, prof)
                    _cookie(h, srv, tok)
                    h._json({"token": tok, "role": "client", "clientId": pid, "name": prof.get("name", "")})
                    return True
        _fail(key)
        h._json({"error": "Those credentials do not match an account."}, 401)
        return True
    if method == "POST" and p == "/api/p/forgot":
        b = _body(h)
        ident = str(b.get("identifier", "")).strip().lower()[:80]
        lock, key = _throttled(h, "forgot:" + ident)
        _fail(key)
        generic = {"ok": True, "message": "If this client account has Telegram linked, a 6-digit code was sent there (valid 10 minutes). If nothing arrives, ask your consultant to reset your password."}
        if lock:
            h._json({"error": "Too many attempts. Wait 15 minutes and try again."}, 429)
            return True
        if b.get("kind") == "staff":
            h._json({"ok": True, "message": "Staff passwords are reset by an admin (Staff tab). The built-in admin password is changed in the server settings (STAFF_PASSWORD)."})
            return True
        for pid, prof in srv.profiles().items():
            if ident and ident in (prof.get("username", "").lower(), prof.get("email", "").lower()):
                t = prof.get("telegram") or {}
                if t.get("chatId") and telegram_notify.enabled(srv):
                    code = "%06d" % secrets.randbelow(10**6)
                    with srv.LOCK:
                        rs = srv.jread(RESET_FILE, {})
                        rs[pid] = {"h": _hash_code(srv, code), "exp": time.time() + 600, "tries": 0}
                        srv.jwrite(RESET_FILE, rs)
                    telegram_notify.send(srv, t["chatId"], "Your Y-Axis password reset code is %s. It works for 10 minutes. If you did not ask for it, ignore this message." % code)
                break
        h._json(generic)
        return True
    if method == "POST" and p == "/api/p/reset":
        b = _body(h)
        ident, code, npw = str(b.get("identifier", "")).strip().lower()[:80], str(b.get("code", "")).strip(), str(b.get("password", ""))
        lock, key = _throttled(h, "reset:" + ident)
        if lock:
            h._json({"error": "Too many attempts. Wait 15 minutes and try again."}, 429)
            return True
        if len(npw) < 8:
            h._json({"error": "Password needs at least 8 characters."}, 400)
            return True
        bad = {"error": "That code is not valid or has expired. Ask for a new one."}
        with srv.LOCK:
            pid = next((i for i, pf in srv.profiles().items() if ident and ident in (pf.get("username", "").lower(), pf.get("email", "").lower())), None)
            rs = srv.jread(RESET_FILE, {})
            r = rs.get(pid) if pid else None
            if not r or r["exp"] < time.time() or r["tries"] >= 5:
                _fail(key)
                h._json(bad, 400)
                return True
            if not hmac.compare_digest(r["h"], _hash_code(srv, code)):
                r["tries"] += 1
                srv.jwrite(RESET_FILE, rs)
                _fail(key)
                h._json(bad, 400)
                return True
            ps = srv.profiles()
            ps[pid]["passwordHash"] = hash_pw(npw)
            ps[pid].pop("password", None)
            ps[pid]["tokenVersion"] = int(ps[pid].get("tokenVersion", 0)) + 1
            srv.jwrite("profiles.json", ps)
            # the code is used up first, so a failure after this point can never leave it reusable
            rs.pop(pid, None)
            srv.jwrite(RESET_FILE, rs)
            _audit(srv, ps[pid].get("username") or pid, "reset their password with a Telegram code", pid, "every session signed out")
            t = ps[pid].get("telegram") or {}
        if t.get("chatId") and telegram_notify.enabled(srv):
            telegram_notify.send(srv, t["chatId"], "Your Y-Axis password was just changed. If this was not you, tell your consultant now.")
        h._json({"ok": True})
        return True
    if method == "POST" and p == "/api/p/logout":
        h._cookie = "jss=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0"
        h._json({"ok": True})
        return True
    if p.startswith("/api/p/logo/") and method == "GET":
        data = company_logo.read(srv, p.rsplit("/", 1)[1]) if who_for_files(h, srv) else None
        if not data:
            h._json({"error": "not found"}, 404)
            return True
        h.send_response(200)
        h.send_header("Content-Type", "image/png")
        h.send_header("Content-Length", str(len(data)))
        h.send_header("X-Content-Type-Options", "nosniff")
        h.end_headers()
        h.wfile.write(data)
        return True
    if p.startswith("/api/p/mail/") and method == "GET":
        wf = who_for_files(h, srv)
        page = gmail_sync.mail_page(srv, p.rsplit("/", 1)[1], wf) if wf else None
        if not page:
            h._json({"error": "not found"}, 404)
            return True
        data = page.encode()
        h.send_response(200)
        h.send_header("Content-Type", "text/html; charset=utf-8")
        h.send_header("Content-Length", str(len(data)))
        h.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
        h.end_headers()
        h.wfile.write(data)
        return True
    who = _who(h, srv)
    if not who:
        h._json({"error": "sign in required"}, 401)
        return True
    if p.startswith("/api/p/me"):
        if who["role"] != "client":
            h._json({"error": "client accounts only"}, 403)
            return True
        cid = who["sub"]
        prof = srv.profiles().get(cid, {})
        if p == "/api/p/me/dashboard" and method == "GET":
            jobs = _jobs_for(srv, cid)
            plan = prof.get("plan") or {}
            # A sample preview row is never counted and never listed on a client's page. It is named once,
            # in the header line, so the client knows why a demo row exists in the account at all.
            real = [j for j in jobs if j["real"]]
            sm = _summary(real)
            sm["sample"] = sum(1 for j in jobs if not j["real"])
            h._json({"client": {"id": cid, "name": prof.get("name", ""), "targetRole": prof.get("targetRole", ""), "plan": plan},
                     "summary": sm, "jobs": real})
            return True
        if p == "/api/p/me/setup" and method == "GET":
            h._json({"username": prof.get("username", ""), "server": getattr(srv, "PUBLIC_URL", "") or "", "resumeConsent": bool(prof.get("resumeConsent")),
                     "hosted": bool(getattr(srv, "HOSTED", False)), "captures": len(_jobs_for(srv, cid))})
            return True
        if p == "/api/p/me/ext-token" and method == "POST":
            """Hand the extension a sign-in for whoever is signed in here - a client as well as staff. This is what
            lets the extension re-take its own sign-in from an open dashboard session instead of sending the person
            to the Setup page. The token is the same extension credential the staff action mints, scoped to the
            account that is signed in, and it is never written into the page's own storage."""
            h._json({"ok": True, "token": _client_token(srv, cid, prof, ext=True), "clientId": cid,
                     "name": prof.get("name", ""), "server": getattr(srv, "PUBLIC_URL", "")})
            return True
        if p == "/api/p/me/consent" and method == "POST":
            on = bool(_body(h).get("resumeConsent"))
            with srv.LOCK:
                ps = srv.profiles()
                ps[cid]["resumeConsent"] = on
                srv.jwrite("profiles.json", ps)
            h._json({"ok": True, "resumeConsent": on})
            return True
        if p.startswith("/api/p/me/telegram"):
            if p == "/api/p/me/telegram" and method == "GET":
                h._json(telegram_notify.status(srv, cid))
                return True
            if not telegram_notify.enabled(srv):
                h._json({"error": "Telegram is not set up on this server yet (the owner has to add the bot token)."}, 503)
                return True
            if p == "/api/p/me/telegram/link" and method == "POST":
                code = telegram_notify.new_code(srv, cid)
                bot = telegram_notify.bot_name(srv)
                h._json({"code": code, "link": "https://t.me/%s?start=%s" % (bot, code), "bot": bot, "expiresMin": telegram_notify.CODE_TTL // 60})
                return True
            if p == "/api/p/me/telegram/mode" and method == "POST":
                ok = telegram_notify.set_mode(srv, cid, str(_body(h).get("mode", "")))
                h._json(telegram_notify.status(srv, cid) if ok else {"error": "Link Telegram first, then pick a setting."}, 200 if ok else 400)
                return True
            if p == "/api/p/me/telegram/unlink" and method == "POST":
                telegram_notify.unlink(srv, cid)
                h._json(telegram_notify.status(srv, cid))
                return True
            if p == "/api/p/me/telegram/test" and method == "POST":
                t = (srv.profiles().get(cid, {}).get("telegram") or {})
                if not t.get("chatId"):
                    h._json({"error": "Link Telegram first."}, 400)
                    return True
                r = telegram_notify.send(srv, t["chatId"], "Test message from Y-Axis. Your notifications are working.")
                h._json({"ok": bool(r.get("ok")), "error": "" if r.get("ok") else "Telegram did not accept the message."})
                return True
        if p == "/api/p/me/prep" and method == "GET":
            q = parse_qs(urlparse(h.path).query)
            co, role = q.get("company", [""])[0].strip()[:60], q.get("role", [""])[0].strip()[:60]
            if not co:
                h._json({"error": "company needed"}, 400)
                return True
            h._json(interview_prep.build(srv, cid, co, role))
            return True
        if p == "/api/p/me/prep/mine" and method == "GET":
            h._json({"notes": [{"id": n["id"], "company": n["company"], "role": n["role"], "round": n.get("round"), "questions": n["questions"], "share": n["share"]} for n in interview_prep.my_notes(srv, cid)]})
            return True
        if p == "/api/p/me/prep/share" and method == "POST":
            b = _body(h)
            qs = b.get("questions") or []
            if isinstance(qs, str):
                qs = [x for x in re.split(r"\n|;", qs) if x.strip()]
            n, err = interview_prep.add_note(srv, cid, b.get("company"), b.get("role"), qs, bool(b.get("share")), b.get("round"))
            h._json({"error": err} if err else {"ok": True, "id": n["id"]}, 400 if err else 200)
            return True
        if p == "/api/p/me/prep/set-share" and method == "POST":
            b = _body(h)
            h._json({"ok": interview_prep.set_share(srv, cid, str(b.get("id", "")), bool(b.get("share")))})
            return True
        if p == "/api/p/me/prep/delete" and method == "POST":
            h._json({"ok": interview_prep.delete_note(srv, str(_body(h).get("id", "")), cid)})
            return True
        if p == "/api/p/me/gmail" and method == "GET":
            h._json(gmail_sync.status(srv, cid))
            return True
        if p == "/api/p/me/gmail/connect" and method == "POST":
            if not gmail_sync.configured(srv):
                h._json({"error": "Gmail connect is not set up on this server yet."}, 400)
                return True
            h._json({"url": gmail_sync.auth_url(srv, cid)})
            return True
        if p == "/api/p/me/gmail/sync" and method == "POST":
            threading.Thread(target=gmail_sync.sync_client, args=(srv, cid), daemon=True).start()
            h._json({"ok": True})
            return True
        if p == "/api/p/me/gmail/disconnect" and method == "POST":
            gmail_sync.disconnect(srv, cid, bool(_body(h).get("purge")))
            h._json({"ok": True})
            return True
        if p == "/api/p/me/password" and method == "POST":
            b = _body(h)
            npw = str(b.get("new", ""))
            if len(npw) < 8:
                h._json({"error": "New password needs at least 8 characters."}, 400)
                return True
            if not check_pw(prof, str(b.get("old", "")), getattr(srv, "HOSTED", False)):
                h._json({"error": "Current password is not right."}, 403)
                return True
            with srv.LOCK:
                ps = srv.profiles()
                ps[cid]["passwordHash"] = hash_pw(npw)
                ps[cid].pop("password", None)
                ps[cid]["tokenVersion"] = int(ps[cid].get("tokenVersion", 0)) + 1
                srv.jwrite("profiles.json", ps)
                _audit(srv, ps[cid].get("username") or cid, "changed their own password", cid, "every session signed out")
                tok = _client_token(srv, cid, ps[cid])
            h._json({"ok": True, "token": tok})
            return True
        if p == "/api/p/me/ask" and method == "POST":
            _b = _body(h)
            _hist = [{"q": str(x.get("q") or "")[:300], "a": str(x.get("a") or "")[:600]}
                     for x in (_b.get("history") or [])[-6:] if isinstance(x, dict)]
            h._json(_ask(srv, cid, str(_b.get("q", ""))[:300], _hist))
            return True
        if p == "/api/p/me/tailor" and method == "POST":
            out, err = srv.tailor_capture(str(_body(h).get("captureId", "")), cid)
            h._json({"error": err} if err else out, 400 if err else 200)
            return True
    if p == "/api/p/jobs-merge" and method == "POST":
        """Fold one capture into another as a later step of the same application: the pair must agree on role and
        employer, the older capture stays the application, and the later one stays visible on its row as a step with
        its own receipt. Old values go to data/jobs_merge_log.json, and deleting the mapping entry plus the
        duplicateOf flag puts the two captures back where they were."""
        role0 = str(who.get("role") or "")
        if not who.get("adm") and role0 not in ("consultant", "staff", "admin"):
            h._json({"error": "sign in required"}, 401)
            return True
        b = _body(h)
        pid, sid = str(b.get("primary") or ""), str(b.get("step") or "")
        if not pid or not sid or pid == sid:
            h._json({"error": "name the two captures"}, 400)
            return True
        import jobs as _jobcat
        with srv.LOCK:
            caps = srv.jread("captures.json", [])
            by_id = {str(c.get("id")): c for c in caps}
            pc, sc = by_id.get(pid), by_id.get(sid)
            if not pc or not sc:
                h._json({"error": "no such capture"}, 404)
                return True
            if pc.get("clientId") != sc.get("clientId"):
                h._json({"error": "the two captures belong to different clients"}, 403)
                return True
            if str(pc.get("kind") or "") != str(sc.get("kind") or ""):
                h._json({"error": "one is a %s and the other a %s" % (pc.get("kind"), sc.get("kind"))}, 400)
                return True
            pm, sm = (pc.get("meta") or {}), (sc.get("meta") or {})
            pr, sr = str(pm.get("jobTitle") or "").strip(), str(sm.get("jobTitle") or "").strip()
            pco, sco = str(pm.get("company") or "").strip(), str(sm.get("company") or "").strip()
            if not pr or not pco or not sr or not sco:
                h._json({"error": "both captures must name a role and an employer before they can be called one job"}, 400)
                return True
            if _flat_s(pr) != _flat_s(sr) or _flat_s(pco) != _flat_s(sco):
                h._json({"error": "the two captures do not name the same role and employer: %s / %s against %s / %s"
                                    % (pr, pco, sr, sco)}, 400)
                return True
            if str(sc.get("time") or "") < str(pc.get("time") or ""):
                pid, sid, pc, sc = sid, pid, sc, pc      # the older capture is the application
            rows = _jobcat.build(srv)
            prow = next((jid for jid, r in rows.items()
                         if any((a or {}).get("captureId") == pid for a in (r.get("applications") or []))), "")
            srow = next((jid for jid, r in rows.items()
                         if any((a or {}).get("captureId") == sid for a in (r.get("applications") or [])
                                + (r.get("steps") or []))), "")
            if not prow:
                h._json({"error": "the older capture is on no row, so there is nothing to fold it into"}, 409)
                return True
            run = "merge-" + time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
            now = time.strftime("%Y-%m-%dT%H:%M:%S%z")
            log = [{"captureId": sid, "field": "duplicateOf", "old": str(sc.get("duplicateOf") or ""), "new": pid,
                    "at": now, "run": run}]
            sc["duplicateOf"] = pid
            sc.setdefault("history", []).append({"time": now, "edit": "folded into " + pid + " as a later step of the same application",
                                                 "by": run})
            d = srv.jread(_jobcat.SPLIT_FILE, {}) or {}
            if not isinstance(d, dict):
                d = {}
            splits = d.get("splits") if isinstance(d.get("splits"), dict) else {}
            log.append({"captureId": sid, "field": "splitEntry", "old": splits.get(sid) or {}, "new": {"jobId": prow},
                        "at": now, "run": run})
            splits[sid] = {"jobId": prow, "role": sr, "company": sco, "from": srow or "", "at": now, "by": run,
                           "merge": True, "application": pid}
            d["splits"] = splits
            d.setdefault("history", []).append({"at": now, "run": run, "merge": [sid, pid], "row": prow})
            srv.jwrite("captures.json", caps)
            srv.jwrite(_jobcat.SPLIT_FILE, d)
            old_log = srv.jread("jobs_merge_log.json", [])
            if not isinstance(old_log, list):
                old_log = []
            old_log.extend(log)
            srv.jwrite("jobs_merge_log.json", old_log[-2000:])
            _cache_clear()
        h._json({"ok": True, "run": run, "primary": pid, "step": sid, "row": prow, "wasOn": srow, "log": log})
        return True
    if p == "/api/p/jobs-split" and method in ("GET", "POST"):
        """Split one listing row into the jobs its captures actually name. GET is the dry run: the row each capture
        would become, and the ones that stay together because the capture names no job. POST with apply true writes
        the mapping to data/jobs_split.json, which is both what makes the split happen and the record of it, so
        deleting the entries puts the row back."""
        role0 = str(who.get("role") or "")
        if not who.get("adm") and role0 not in ("consultant", "staff", "admin"):
            h._json({"error": "sign in required"}, 401)
            return True
        b = _body(h) if method == "POST" else {}
        from_id = str(b.get("from") or (parse_qs(urlparse(h.path).query).get("from") or [""])[0])
        if not from_id:
            h._json({"error": "name the row to split"}, 400)
            return True
        import jobs as _jobcat
        if method == "POST" and b.get("apply"):
            # the same sign-in that files the captures can split a row: the write is one mapping entry per capture,
            # it changes no capture and no receipt, and deleting the entries puts the row back
            run = "split-" + time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
            with srv.LOCK:
                out = _jobcat.split_apply(srv, from_id, run=run)
                _cache_clear()
            h._json(out, 400 if out.get("error") else 200)
            return True
        h._json(_jobcat.split_plan(srv, from_id))
        return True
    if p == "/api/p/recover-apply" and method == "POST":
        """Write back the role or employer a capture's own stored page text supports, and clear a company field that
        holds a role. Only the captures named in the request, only for the one client named, only fields that are
        empty, and every old value is logged so the write reverses. The consultant who files the captures and staff
        can both run it; nothing else in the store is touched."""
        role0 = str(who.get("role") or "")
        if not who.get("adm") and role0 not in ("consultant", "staff", "admin"):
            h._json({"error": "sign in required"}, 401)
            return True
        b = _body(h)
        client = str(b.get("client") or "")
        ids = [str(x) for x in (b.get("captures") or []) if str(x).strip()]
        clear = [str(x) for x in (b.get("clear") or []) if str(x).strip()]
        if not client or not (ids or clear):
            h._json({"error": "name the client and the captures to write"}, 400)
            return True
        with srv.LOCK:
            caps = srv.jread("captures.json", [])
            by_id = {str(c.get("id")): c for c in caps}
            for i in ids + clear:
                c = by_id.get(i)
                if not c:
                    h._json({"error": "no such capture: " + i}, 404)
                    return True
                if c.get("clientId") != client:
                    h._json({"error": "capture " + i + " belongs to " + str(c.get("clientId") or "nobody") +
                                      ", not to " + client}, 403)
                    return True
            run = "recover-" + time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
            rows, log = srv.recover_apply(caps, client, ids, clear, run=run,
                                          clear_kind=str(b.get("kind") or "role"))
            if log:
                srv.jwrite("captures.json", caps)
                old_log = srv.jread(srv.RECOVER_LOG, [])
                if not isinstance(old_log, list):
                    old_log = []
                old_log.extend(log)
                srv.jwrite(srv.RECOVER_LOG, old_log[-5000:])
                _cache_clear()
        h._json({"ok": True, "client": client, "run": run, "written": len(log), "rows": rows})
        return True
    if p == "/api/p/recover-preview" and method == "GET":
        """Dry run of the page-text recovery: what a capture's own stored text would give back for a role or an
        employer, with the lines it came from, and nothing written. The consultant who files the captures can read
        it; only staff can write the values back (see /api/p/staff/recover-from-text)."""
        role0 = str(who.get("role") or "")
        if not who.get("adm") and role0 not in ("consultant", "staff", "admin"):
            h._json({"error": "sign in required"}, 401)
            return True
        client = str((parse_qs(urlparse(h.path).query).get("client") or [""])[0])
        rows = srv.recover_from_text(srv.jread("captures.json", []), client=client, apply=False)
        h._json({"applied": False, "client": client, "count": len(rows),
                 "roles": len([r for r in rows if "role" in (r.get("fields") or [])]),
                 "companies": len([r for r in rows if "company" in (r.get("fields") or [])]), "rows": rows})
        return True
    if p.startswith("/api/p/staff"):
        if who["role"] != "staff":
            h._json({"error": "staff accounts only"}, 403)
            return True
        if p == "/api/p/staff/workboard" and method == "GET":
            key = (srv.ENV.get("WORKBOARD_KEY") or os.environ.get("WORKBOARD_KEY") or "")
            base = (srv.ENV.get("WORKBOARD_URL") or os.environ.get("WORKBOARD_URL") or "https://yaxis-work-board.onrender.com").rstrip("/")
            h._json({"url": "%s/?key=%s" % (base, key) if key else "", "configured": bool(key)})
            return True
        if p == "/api/p/staff/base-resume-promote" and method == "POST":
            """Give every real client a base resume file that provably went out for them: the file from their most
            recent real capture, already fingerprinted on that capture. Nothing is invented and nothing is chosen
            by hand. A dry run reports the plan and writes nothing."""
            body = _body(h)
            h._json(_promote_base_resumes(srv, body.get("clients") or [], bool(body.get("dryRun"))))
            return True
        if p == "/api/p/staff/me" and method == "GET":
            h._json({"username": who["sub"], "admin": bool(who.get("adm")), "builtin": who["sub"] not in _accounts(srv)})
            return True
        if p == "/api/p/staff/password" and method == "POST":
            b = _body(h)
            npw = str(b.get("new", ""))
            with srv.LOCK:
                accts = _accounts(srv)
                a = accts.get(who["sub"])
                if not a:
                    h._json({"error": "This is the built-in admin login. Change STAFF_PASSWORD in the server settings instead."}, 400)
                    return True
                if len(npw) < 12 or not check_pw(a, str(b.get("old", "")), True):
                    h._json({"error": "Current password is not right, or the new one is shorter than 12 characters."}, 400)
                    return True
                a["passwordHash"] = hash_pw(npw)
                a["tokenVersion"] = int(a.get("tokenVersion", 0)) + 1
                _audit(srv, who.get("sub"), "changed their own password", who.get("sub"), "every session signed out")
                srv.jwrite(STAFF_FILE, accts)
                tok = _staff_token(srv, {"sub": who["sub"], "admin": a.get("role") == "admin", "v": a["tokenVersion"]})
            h._json({"ok": True, "token": tok})
            return True
        if p.startswith("/api/p/staff/account"):
            if not who.get("adm"):
                h._json({"error": "Admin only."}, 403)
                return True
            if p == "/api/p/staff/accounts" and method == "GET":
                rows = [{"username": u, "name": a.get("name"), "email": a.get("email"), "role": a.get("role"), "active": a.get("active", True),
                         "createdAt": a.get("createdAt"), "createdBy": a.get("createdBy")} for u, a in _accounts(srv).items()]
                h._json({"accounts": rows, "builtin": sorted(_staff_creds(srv).keys())})
                return True
            if p == "/api/p/staff/accounts" and method == "POST":
                b = _body(h)
                name = str(b.get("name", "")).strip()[:80]
                email = str(b.get("email", "")).strip().lower()[:120]
                un = re.sub(r"[^a-z0-9._-]", "", str(b.get("username", "")).strip().lower())[:30]
                role = "admin" if b.get("role") == "admin" else "staff"
                if not name or not un:
                    h._json({"error": "Name and a username (letters, numbers, . _ -) are required."}, 400)
                    return True
                pw = str(b.get("password", "")).strip() or secrets.token_urlsafe(12)
                if len(pw) < 12:
                    h._json({"error": "Staff passwords need at least 12 characters."}, 400)
                    return True
                with srv.LOCK:
                    accts = _accounts(srv)
                    if un in accts or un in _staff_creds(srv):
                        h._json({"error": "That username is taken."}, 409)
                        return True
                    if any(str(x.get("username", "")).lower() == un for x in srv.profiles().values()):
                        # one name, one person: a staff login that equals a client's let the browser tab decide who you were
                        h._json({"error": "That username belongs to a client. Staff and client usernames must differ."}, 409)
                        return True
                    accts[un] = {"name": name, "email": email, "role": role, "passwordHash": hash_pw(pw), "tokenVersion": 0, "active": True,
                                 "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "createdBy": who["sub"]}
                    srv.jwrite(STAFF_FILE, accts)
                h._json({"ok": True, "username": un, "password": pw, "name": name, "role": role})
                return True
            if p == "/api/p/staff/account-action" and method == "POST":
                b = _body(h)
                un, act = str(b.get("username", "")), b.get("action")
                with srv.LOCK:
                    accts = _accounts(srv)
                    a = accts.get(un)
                    if not a:
                        h._json({"error": "unknown staff account"}, 404)
                        return True
                    out = {"ok": True}
                    if act == "reset-password":
                        pw = secrets.token_urlsafe(12)
                        a["passwordHash"] = hash_pw(pw)
                        _audit(srv, who.get("sub"), "reset a staff password", un, "")
                        a["tokenVersion"] = int(a.get("tokenVersion", 0)) + 1
                        out["password"] = pw
                    elif act in ("deactivate", "activate"):
                        if act == "deactivate" and un == who["sub"]:
                            h._json({"error": "You cannot deactivate yourself."}, 400)
                            return True
                        a["active"] = act == "activate"
                        a["tokenVersion"] = int(a.get("tokenVersion", 0)) + 1
                    elif act == "set-role":
                        if un == who["sub"]:
                            h._json({"error": "You cannot change your own role."}, 400)
                            return True
                        a["role"] = "admin" if b.get("role") == "admin" else "staff"
                        a["tokenVersion"] = int(a.get("tokenVersion", 0)) + 1
                    else:
                        h._json({"error": "unknown action"}, 400)
                        return True
                    srv.jwrite(STAFF_FILE, accts)
                h._json(out)
                return True
        if p == "/api/p/staff/client-edit" and method == "GET":
            q = parse_qs(urlparse(h.path).query)
            cid = str((q.get("id") or [""])[0] or "")
            prof = (srv.profiles() or {}).get(cid)
            if not prof:
                h._json({"error": "unknown client"}, 404)
                return True
            b = prof.get("baseResume") or {}
            h._json({"id": cid, "name": prof.get("name", ""), "email": prof.get("email", ""), "phone": prof.get("phone", ""),
                     "username": prof.get("username", ""), "targetRole": prof.get("targetRole", ""),
                     "targetCountry": prof.get("targetCountry", ""), "skills": prof.get("skills") or [],
                     "resume": prof.get("resume") or "",
                     "baseResume": {"fileName": b.get("fileName") or "", "version": b.get("version") or 0,
                                    "sha256": (b.get("sha256") or "")[:12], "uploadedAt": b.get("uploadedAt") or "",
                                    "source": b.get("source") or ""},
                     "handEdited": prof.get("handEdited") or [], "archived": bool(prof.get("archived"))})
            return True
        if p == "/api/p/staff/client-edit" and method == "POST":
            """A field a person typed is theirs: it is recorded in handEdited and no later parse overwrites it."""
            b = _body(h)
            cid = str(b.get("id") or "")
            fields = b.get("fields") or {}
            with srv.LOCK:
                ps = srv.profiles()
                prof = ps.get(cid)
                if not prof:
                    h._json({"error": "unknown client"}, 404)
                    return True
                changed = []
                for k in ("name", "email", "phone", "targetRole", "targetCountry"):
                    if k in fields:
                        if k == "phone" and not phone_ok(fields.get(k)):
                            h._json({"error": "That phone number does not look like one. Use digits with an optional "
                                              "leading +, 7 to 15 digits - spaces and dashes are fine."}, 400)
                            return True
                        v = str(fields[k] or "").strip()[:120]
                        if v != str(prof.get(k) or ""):
                            prof[k] = v
                            changed.append(k)
                if "skills" in fields:
                    sk = fields["skills"]
                    if isinstance(sk, str):
                        sk = [x.strip() for x in sk.split(",") if x.strip()]
                    sk = [str(x).strip()[:60] for x in (sk or []) if str(x).strip()][:40]
                    if sk != (prof.get("skills") or []):
                        prof["skills"] = sk
                        changed.append("skills")
                prof["handEdited"] = sorted(set(prof.get("handEdited") or []) | set(changed))
                srv.jwrite("profiles.json", ps)
            h._json({"ok": True, "changed": changed, "handEdited": prof["handEdited"]})
            return True
        if p == "/api/p/staff/client-resume" and method == "POST":
            """Upload a resume on the client's edit page: the single parser reads it, the base resume on record is
            replaced with this file at the next version, and only fields a person has not typed over are filled."""
            import base64 as _b64
            import cv_portal as _cvp
            import cvparse_api
            b = _body(h)
            cid = str(b.get("id") or "")
            data = str(b.get("data") or "")
            filename = str(b.get("filename") or "cv.pdf")[:120]
            code, body = cvparse_api.cv_parse({"filename": filename, "data": data}, True)
            if code != 200:
                h._json(body, code)
                return True
            try:
                raw = _b64.b64decode(data, validate=True)
            except Exception:
                h._json({"error": "That file could not be read."}, 400)
                return True
            text = str(body.get("text") or "")
            if not (srv.profiles() or {}).get(cid):
                h._json({"error": "unknown client"}, 404)
                return True
            # _set_base takes the lock itself, so it is called on its own and the fields are filled after it
            _cvp._set_base(srv, cid, filename, raw, text, "uploaded on the client edit page")
            typed = [str(k) for k in (b.get("typed") or []) if str(k) in ("name", "email", "phone", "targetRole", "targetCountry", "skills")]
            with srv.LOCK:
                ps = srv.profiles()
                prof = ps.get(cid) or {}
                base = prof.get("baseResume") or {}
                # a field typed on the page but not saved yet is still the person's word, not the parser's
                hand = set(prof.get("handEdited") or []) | set(typed)
                if typed:
                    prof["handEdited"] = sorted(hand)
                filled, kept = [], []
                typed_values = b.get("values") or {}
                for k in ("name", "email", "phone", "targetRole", "targetCountry", "skills"):
                    if k in hand:
                        # typed by a person: the parse never touches it, and what they typed is what is saved
                        tv = typed_values.get(k)
                        if tv not in (None, ""):
                            if k == "skills":
                                prof[k] = [x.strip() for x in str(tv).split(",") if x.strip()][:40]
                            else:
                                prof[k] = str(tv)[:120]
                        kept.append(k)
                        continue
                    v = (body.get("fields") or {}).get(k, {}).get("value")
                    if v in (None, "", []):
                        continue
                    prof[k] = v if k == "skills" else str(v)[:120]
                    filled.append(k)
                prof["resume"] = text[:20000] or prof.get("resume") or ""
                ps[cid] = prof
                srv.jwrite("profiles.json", ps)
            h._json({"ok": True, "baseResume": {"fileName": base.get("fileName") or filename, "version": base.get("version") or 0,
                                                "sha256": (base.get("sha256") or "")[:12]},
                     "parsed": body.get("fields") or {}, "missing": body.get("missing") or [],
                     "filled": filled, "keptHandEdited": kept, "chars": body.get("chars") or 0,
                     "extractor": body.get("extractor") or "", "notes": body.get("notes") or []})
            return True
        if p == "/api/p/staff/client-counts" and method == "GET":
            """What goes with a client if their record is archived: the numbers the confirm step has to name."""
            q = parse_qs(urlparse(h.path).query)
            cid = str((q.get("id") or [""])[0] or "")
            prof = (srv.profiles() or {}).get(cid)
            if not prof:
                h._json({"error": "unknown client"}, 404)
                return True
            caps = [c for c in (srv.jread("captures.json", []) or []) if c.get("clientId") == cid]
            capids = {c.get("id") for c in caps}
            rcs = srv.jread("receipts.json", []) or []
            receipts = [r for r in (rcs.values() if isinstance(rcs, dict) else rcs)
                        if isinstance(r, dict) and r.get("captureId") in capids]
            import resume_memory
            rmem = srv.jread(resume_memory.FILE, {}) or {}
            # resume memory is keyed "client|host", each entry carrying its clientId
            resumes = [v for v in (rmem.values() if isinstance(rmem, dict) else rmem)
                       if isinstance(v, dict) and v.get("clientId") == cid]
            review = 0
            for c in caps:
                try:
                    st, _why = srv.cap_status(c)
                except Exception:
                    st = ""
                if st != "confirmed":
                    review += 1
            h._json({"id": cid, "name": prof.get("name", ""), "username": prof.get("username", ""),
                     "archived": bool(prof.get("archived")), "jobs": len(_jobs_for(srv, cid)),
                     "captures": len(caps), "receipts": len(receipts), "resumes": len(resumes), "review": review})
            return True

        if p == "/api/p/staff/audit" and method == "GET":
            """Who changed whose password or session, and when. Newest first. Never contains a password."""
            rows = srv.jread(AUDIT_FILE, []) or []
            rows = rows if isinstance(rows, list) else []
            h._json({"count": len(rows), "entries": list(reversed(rows))[:200]})
            return True
        if p == "/api/p/staff/receipt-backfill" and method == "POST":
            """Give every capture that carries an application a receipt number. Idempotent: a capture that already
            has one keeps it, and a job page that was only read gets none."""
            done, skipped, had = [], 0, 0
            for c in srv.jread("captures.json", []) or []:
                if not isinstance(c, dict) or not c.get("id"):
                    continue
                if c.get("kind") == "job":
                    skipped += 1
                    continue
                before = next((r.get("receiptNo") for r in (srv.jread("receipts.json", []) or [])
                               if isinstance(r, dict) and r.get("captureId") == c["id"] and r.get("receiptNo")), "")
                no = srv.ensure_receipt_no(c["id"])
                if no and not before:
                    done.append({"captureId": c["id"], "receiptNo": no})
                elif no:
                    had += 1
            h._json({"ok": True, "assigned": len(done), "alreadyHad": had, "notAnApplication": skipped, "numbers": done[:50]})
            return True
        if p == "/api/p/staff/record" and method == "GET":
            """Read-only staff view of one client's application record, opened by capture id: the same rows the client
            sees, plus whose record it is. Staff can read any client's record; a client still cannot read another's."""
            if not who or str(who.get("role") or "") not in ("consultant", "staff", "admin"):
                h._json({"error": "staff sign-in required"}, 401)
                return True
            want = (parse_qs(urlparse(h.path).query).get("id") or [""])[0]
            caps = srv.jread("captures.json", []) or []
            cap = next((c for c in caps if c.get("id") == want), None)
            if not cap:
                h._json({"error": "no such capture"}, 404)
                return True
            client_id = cap.get("clientId") or ""
            prof = (srv.profiles() or {}).get(client_id) or {}
            name = prof.get("name") or client_id or "an unassigned capture"
            jobs = _jobs_for(srv, client_id) if client_id and client_id != "unassigned" else []
            job = next((x for x in jobs if x.get("id") == want), None)
            why = ""
            if not job:
                if cap.get("duplicateOf"):
                    why = "this capture is a later step of an application filed as %s; open that one" % cap.get("duplicateOf")
                elif cap.get("unconfirmed"):
                    why = "no confirmation page was seen after the submit, so this is not shown as an application"
                elif cap.get("kind") == "job":
                    why = "this capture is the job page, not an application"
                else:
                    why = "this capture is not in the client's list of applications"
            h._json({"staffView": True, "client": {"id": client_id, "name": name}, "job": job, "why": why,
                     "dashboard": {"client": {"id": client_id, "name": name}, "jobs": jobs}})
            return True
        if p == "/api/p/staff/field-audit" and method == "GET":
            """Read-only: captures whose recorded answers include the form's own navigation chrome (a page counter,
            a step indicator) rather than an answer the person gave, and captures that carry a proof but no receipt
            number. Counts first; nothing is changed here."""
            import re as _re
            pat = _re.compile(r"^\s*(current page|page|page number|step|step number|progress)\s*$"
                              r"|^\s*(current page|page|step)\s*\d+\s*$"
                              r"|^\s*\d+\s*(of|/)\s*\d+\s*$", _re.I)
            caps = srv.jread("captures.json", []) or []
            receipts = srv.jread("receipts.json", []) or []
            rlist = receipts.values() if isinstance(receipts, dict) else receipts
            bycap = {}
            for r in rlist:
                if isinstance(r, dict) and r.get("captureId"):
                    bycap[r["captureId"]] = r
            arts, bylabel = [], {}
            for c in caps:
                hit = None
                for a in (c.get("fields") or []):
                    lab = str((a or {}).get("label") or (a or {}).get("name") or "").strip()
                    if lab and pat.search(lab):
                        hit = (lab, str((a or {}).get("value") or "").strip())
                        break
                if hit:
                    bylabel[hit[0]] = bylabel.get(hit[0], 0) + 1
                    arts.append({"captureId": c.get("id"), "clientId": c.get("clientId") or "",
                                 "label": hit[0], "value": hit[1], "url": str(c.get("url") or "")[:140],
                                 "kind": c.get("kind") or ""})
            no_no = {"duplicate": 0, "jobPage": 0, "other": 0}
            withproof = []
            for c in caps:
                r = bycap.get(c.get("id")) or {}
                if r.get("receiptNo"):
                    continue
                if c.get("duplicateOf"):
                    no_no["duplicate"] += 1
                elif c.get("kind") == "job":
                    no_no["jobPage"] += 1
                else:
                    no_no["other"] += 1
                pr = r.get("proof") or {}
                if pr.get("html") or pr.get("png") or pr.get("pdf"):
                    withproof.append({"captureId": c.get("id"), "clientId": c.get("clientId") or ""})
            h._json({"captures": len(caps), "artifacts": len(arts), "byLabel": bylabel,
                     "rows": arts[:300], "noReceipt": no_no, "noReceiptWithProof": len(withproof),
                     "noReceiptWithProofRows": withproof[:100]})
            return True
        if p == "/api/p/staff/proof-rebuild" and method == "POST":
            """File the proof for every receipt that carries a number but no proof file, from what the record already
            holds: the snapshot when one was taken, and the designed receipt card plus receipt.json always. A capture
            that recorded no screenshot gets a card that says so; nothing is invented to fill the gap."""
            b = _body(h) if method == "POST" else {}
            dry = bool(b.get("dry"))
            try:
                limit = max(1, min(60, int(b.get("limit") or 6)))
            except Exception:
                limit = 6
            with srv.LOCK:
                rcs = srv.jread("receipts.json", []) or []
                caps = {c.get("id"): c for c in (srv.jread("captures.json", []) or []) if isinstance(c, dict)}
                ps = srv.profiles()
            rows, done = [], 0
            for r in (rcs if isinstance(rcs, list) else []):
                if not isinstance(r, dict) or not str(r.get("receiptNo") or ""):
                    continue
                if ((r.get("proof") or {}).get("html") or ""):
                    continue                      # already has its proof file
                cap = caps.get(r.get("captureId"))
                if not cap:
                    rows.append({"receiptNo": r.get("receiptNo"), "captureId": r.get("captureId") or "",
                                 "error": "the capture is not in the store"})
                    continue
                cid = r.get("clientId") or cap.get("clientId") or ""
                prof = ps.get(cid)
                if not prof:
                    rows.append({"receiptNo": r.get("receiptNo"), "captureId": r.get("captureId") or "",
                                 "error": "no client record for %s" % (cid or "an empty client id")})
                    continue
                if dry:
                    rows.append({"receiptNo": r.get("receiptNo"), "captureId": r.get("captureId") or "",
                                 "screenshot": bool(cap.get("screenshot")), "wouldBuild": True})
                    continue
                if not r.get("clientId"):
                    r["clientId"] = cid
                pr = srv.build_proof(r, cap, prof, fast=not bool(b.get("chrome")))
                if pr.get("error"):
                    rows.append({"receiptNo": r.get("receiptNo"), "captureId": r.get("captureId") or "",
                                 "error": pr["error"]})
                    continue
                r["proof"] = pr
                done += 1
                # written one at a time: a batch that is cut short still leaves every finished proof filed
                with srv.LOCK:
                    srv.jwrite("receipts.json", rcs)
                rows.append({"receiptNo": r.get("receiptNo"), "captureId": r.get("captureId") or "",
                             "png": bool(pr.get("png")), "pdf": bool(pr.get("pdf")), "card": bool(pr.get("card")),
                             "html": pr.get("html") or ""})
                if done >= limit:
                    break
            h._json({"ok": True, "dry": dry, "built": done, "remaining": sum(1 for x in rcs if isinstance(x, dict) and str(x.get("receiptNo") or "") and not ((x.get("proof") or {}).get("html") or "")), "count": len(rows), "rows": rows[:200]})
            return True
        if p == "/api/p/staff/overview" and method == "GET":
            _q = parse_qs(urlparse(h.path).query)
            want_archived = (_q.get("archived") or [""])[0] == "1"
            key = "archived" if want_archived else "live"
            _hit = _OVER_CACHE.get(key)
            if _hit and time.time() - _hit[0] < _OVER_TTL:
                h._json(_hit[1])
                return True
            caps = srv.jread("captures.json", [])
            rows = []
            for cid, prof in srv.profiles().items():
                if bool(prof.get("archived")) != want_archived:
                    continue
                jobs = _jobs_for(srv, cid)
                if not jobs and cid in ("c2", "c3"):
                    pass
                _b = prof.get("baseResume") or {}
                rows.append({"id": cid, "name": prof.get("name", cid), "username": prof.get("username", ""), "email": prof.get("email", ""),
                             "resumeConsent": bool(prof.get("resumeConsent")), "createdAt": prof.get("createdAt"),
                             "sample": bool(prof.get("sample")) or "(sample)" in prof.get("name", "").lower(),
                             "archived": bool(prof.get("archived")), "archivedAt": prof.get("archivedAt") or "",
                             # the one base resume this person's applications are sent with, as the candidate
                             # portal stores it: the file it came from and which version is current. Read from
                             # profile.baseResume, never a second copy of it.
                             "baseResume": {"fileName": _b.get("fileName") or "", "version": _b.get("version") or 0,
                                            "sha256": _b.get("sha256") or "", "uploadedAt": _b.get("uploadedAt") or "",
                                            "source": _b.get("source") or ""},
                             "summary": _summary(jobs), "needsReview": sum(1 for j in jobs if j["status"] != "confirmed"),
                             "lastActivity": max([j["date"] for j in jobs] or [""]) or None})
            un = [c for c in caps if c.get("clientId") == "unassigned"]
            review = []
            for c in caps:
                if c.get("duplicateOf"):
                    continue          # the same application filed twice: the first row is already in the queue
                st, why = srv.cap_status(c)
                if st != "confirmed":
                    m = c.get("meta") or {}
                    review.append({"shot": c["screenshot"] if srv.picture_can_settle(c) else "", "detected": c.get("detected"), "match": c.get("match"), "suggest": srv.name_suggestions(c.get("detected")) if c.get("clientId") == "unassigned" else [], "id": c["id"], "clientId": c.get("clientId"), "clientName": (srv.profiles().get(c.get("clientId"), {}) or {}).get("name") or ("Unassigned" if c.get("clientId") == "unassigned" else c.get("clientId")), "status": st, "why": why, "company": m.get("company"), "title": m.get("jobTitle"), "url": c.get("url"), "date": c.get("time"), "account": m.get("account") or ""})
            auto = [{"id": c["id"], "clientName": (srv.profiles().get(c.get("clientId"), {}) or {}).get("name", c.get("clientId")), "match": c.get("match"),
                     "company": (c.get("meta") or {}).get("company"), "title": (c.get("meta") or {}).get("jobTitle"), "date": c.get("time")}
                    for c in caps if c.get("match") and c.get("clientId") != "unassigned"]
            payload = {"mailReview": gmail_sync.review_list(srv), "autoMatched": auto, "clients": rows, "unassigned": len(un), "review": review, "outcomes": len(_outcomes(srv)),
                       "capturesTotal": len(caps)}
            _OVER_CACHE[key] = (time.time(), payload)
            h._json(payload)
            return True
        if p == "/api/p/staff/cv-parse" and method == "POST":
            """Read a CV PDF into the fields the Create-client form needs. Staff only. Rules over the PDF's own
            text, never a model call, so an account created this way can honestly record "0 calls, no model
            used". A PDF with no text layer (a scan) comes back with chars 0 and a message a person can act on,
            never with invented fields: what the CV does not support stays empty and is marked for the candidate."""
            if who.get("role") not in ("staff", "consultant"):
                h._json({"error": "staff sign-in required"}, 401)
                return True
            import cvparse_api
            code, body = cvparse_api.cv_parse(_body(h), True)
            h._json(body, code)
            return True
        if p == "/api/p/staff/phone-audit" and method == "GET":
            """Clients whose stored phone would not pass the create rule. Read-only: they are listed, not changed."""
            bad = []
            for cid, pr in (srv.profiles() or {}).items():
                ph = str(pr.get("phone") or "")
                if ph and not phone_ok(ph):
                    bad.append({"id": cid, "name": pr.get("name") or "", "phone": ph,
                                "sample": bool(pr.get("sample")), "archived": bool(pr.get("archived"))})
            h._json({"clients": len(srv.profiles() or {}), "bad": len(bad), "rows": bad[:200]})
            return True
        if p == "/api/p/staff/clients" and method == "POST":
            b = _body(h)
            name = str(b.get("name", "")).strip()[:80]
            email = str(b.get("email", "")).strip().lower()[:120]
            un = re.sub(r"[^a-z0-9._-]", "", str(b.get("username", "")).strip().lower())[:30]
            if not name or not un or not re.match(r"^[^@\s]+@[^@\s]+\.[^@\s]+$", email):
                h._json({"error": "Name, a valid email and a username (letters, numbers, . _ -) are required."}, 400)
                return True
            if not b.get("recordConsent"):
                h._json({"error": "Tick the box to confirm the client agreed to have their applications recorded."}, 400)
                return True
            if not phone_ok(b.get("phone")):
                h._json({"error": "That phone number does not look like one. Use digits with an optional leading +, "
                                  "7 to 15 digits - spaces and dashes are fine. Leave it empty if you do not have it."}, 400)
                return True
            pw = str(b.get("password", "")).strip() or secrets.token_urlsafe(9)
            if len(pw) < 8:
                h._json({"error": "Password needs at least 8 characters."}, 400)
                return True
            with srv.LOCK:
                ps = srv.profiles()
                if any(x.get("username", "").lower() == un or x.get("email", "").lower() == email for x in ps.values()):
                    h._json({"error": "That username or email already exists."}, 409)
                    return True
                if un in {str(k).lower() for k in _accounts(srv)} | {str(k).lower() for k in _staff_creds(srv)}:
                    h._json({"error": "That username belongs to a staff account. Staff and client usernames must differ."}, 409)
                    return True
                pid = "u" + secrets.token_hex(4)
                # a client created to try the platform out is a sample, decided here and not by the list:
                # sample clients are left out of the counts, so a test record can never inflate a number
                is_sample = bool(re.search(r"\b(test|sample|demo|dummy|qa|throwaway|example)\b", (name + " " + un).lower()))
                # a field a person typed on this page is theirs: recorded as hand-edited, so no later parse replaces it
                typed = [str(k) for k in (b.get("typed") or [])
                         if str(k) in ("name", "email", "phone", "targetRole", "targetCountry", "skills")]
                ps[pid] = {"id": pid, "name": name, "email": email, "phone": str(b.get("phone", "")).strip()[:20], "username": un,
                           "handEdited": sorted(set(typed)),
                           "sample": is_sample,
                           "passwordHash": hash_pw(pw), "tokenVersion": 0, "targetRole": str(b.get("targetRole", "")).strip()[:80],
                           "targetCountry": str(b.get("targetCountry", "")).strip()[:60], "visa": "Not recorded",
                           "resumeConsent": bool(b.get("resumeConsent")), "consent": True,
                           "skills": [x.strip()[:60] for x in str(b.get("skills", "")).split(",") if x.strip()][:40],
                           "resume": str(b.get("resume", ""))[:20000],
                           "createdAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "createdBy": who["sub"]}
                srv.jwrite("profiles.json", ps)
            # the PDF uploaded on this page becomes the base resume when the client allowed a copy to be kept
            base_ok = False
            if b.get("resumePdf") and ps[pid].get("resumeConsent"):
                try:
                    import base64 as _b64
                    import cv_portal as _cvp
                    raw = _b64.b64decode(str(b.get("resumePdf")), validate=True)
                    if raw[:5] == b"%PDF-":
                        _cvp._set_base(srv, pid, str(b.get("resumeName") or "cv.pdf"), raw,
                                       str(b.get("resume") or "")[:20000], "the CV uploaded when the client was created")
                        base_ok = True
                except Exception as e:
                    print("create: base resume not stored:", e)
            held = srv.attach_held(pid, str(b.get("fromCapture", "")))
            h._json({"ok": True, "id": pid, "username": un, "password": pw, "server": getattr(srv, "PUBLIC_URL", ""), "name": name, "sample": is_sample, "baseResumeStored": base_ok,
                     "attached": held["attached"], "suggested": held["suggested"]})
            return True
        if p == "/api/p/staff/revoke-consultants" and method == "POST":
            with srv.LOCK:
                m = srv.jread("meta.json", {"seq": 0})
                m["consultantV"] = int(m.get("consultantV", 0)) + 1
                srv.jwrite("meta.json", m)
            h._json({"ok": True})
            return True
        if p == "/api/p/staff/client-action" and method == "POST":
            b = _body(h)
            pid, act = str(b.get("id", "")), b.get("action")
            with srv.LOCK:
                ps = srv.profiles()
                prof = ps.get(pid)
                if not prof or not prof.get("username"):
                    h._json({"error": "unknown client"}, 404)
                    return True
                out = {"ok": True}
                # a client's password and their sessions are the admin's to touch, not any staff session's: the
                # account that files captures must not be able to lock a client out of their own record
                if act in ("reset-password", "set-password", "revoke-tokens") and not who.get("adm"):
                    h._json({"error": "only an admin can reset a client's password or sign them out"}, 403)
                    return True
                if act == "reset-password":
                    pw = secrets.token_urlsafe(9)
                    prof["passwordHash"] = hash_pw(pw)
                    prof.pop("password", None)
                    prof["tokenVersion"] = int(prof.get("tokenVersion", 0)) + 1   # signs out every browser and extension
                    _audit(srv, who.get("sub"), "reset a client password", pid, "every session signed out")
                    out["password"] = pw
                elif act == "set-password":
                    # staff sets the password the client will use. The value is never echoed back and never
                    # logged: only its hash is stored, and every old session is signed out.
                    pw = str(b.get("password") or "")
                    if len(pw) < 8:
                        h._json({"error": "Use at least 8 characters."}, 400)
                        return True
                    prof["passwordHash"] = hash_pw(pw)
                    prof.pop("password", None)
                    prof["tokenVersion"] = int(prof.get("tokenVersion", 0)) + 1
                    _audit(srv, who.get("sub"), "set a client password", pid, "every session signed out")
                    out["set"] = True
                elif act == "revoke-tokens":
                    prof["tokenVersion"] = int(prof.get("tokenVersion", 0)) + 1

                    _audit(srv, who.get("sub"), "signed a client out everywhere", pid, "")
                elif act in ("archive", "restore"):
                    # The record is archived, not shredded: captures and receipts are the evidence a client is
                    # shown, and destroying it on a click is not something this screen may do. Archived means
                    # hidden from every list, signed out everywhere, and unable to sign in until restored.
                    prof["archived"] = (act == "archive")
                    if act == "archive":
                        prof["archivedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
                        prof["archivedBy"] = who["sub"]
                        # a capture must never point at a client nobody can open: it moves to the named
                        # unassigned state, keeps its record and stays in the review queue
                        caps_all = srv.jread("captures.json", []) or []
                        moved = 0
                        for c in caps_all:
                            if c.get("clientId") == pid:
                                c["clientId"] = "unassigned"
                                c["unassignedFrom"] = pid
                                moved += 1
                        if moved:
                            srv.jwrite("captures.json", caps_all)
                        out["capturesMoved"] = moved
                    else:
                        prof.pop("archivedAt", None)
                        prof.pop("archivedBy", None)
                    prof["tokenVersion"] = int(prof.get("tokenVersion", 0)) + 1
                    out["archived"] = prof["archived"]
                elif act == "ext-token":
                    out["token"] = _client_token(srv, pid, prof, ext=True)
                else:
                    h._json({"error": "unknown action"}, 400)
                    return True
                srv.jwrite("profiles.json", ps)
            h._json(out)
            return True
        if p == "/api/p/staff/prep-sample" and method == "POST":
            h._json({"ok": True, "added": interview_prep.seed_sample(srv)})
            return True
        if p == "/api/p/staff/prep-delete" and method == "POST":
            h._json({"ok": interview_prep.delete_note(srv, str(_body(h).get("id", "")))})
            return True
        if p == "/api/p/staff/gmail-resolve" and method == "POST":
            b = _body(h)
            rec, err = gmail_sync.resolve(srv, str(b.get("mailId", "")), str(b.get("action", "")), str(b.get("captureId", "")), who["sub"], b.get("kind"))
            h._json({"error": err} if err else rec, 400 if err else 200)
            return True
        if p == "/api/p/staff/account-ok" and method == "POST":
            # staff checked a capture held for "applied from another LinkedIn account" (a nickname, a maiden name)
            # and confirm it was the client's own account: it then shows on the client's list
            cid_ = str(_body(h).get("captureId") or "")
            with srv.LOCK:
                caps = srv.jread("captures.json", []) or []
                cap = next((c for c in caps if c.get("id") == cid_), None)
                if not cap or not cap.get("accountMismatch"):
                    h._json({"error": "no held capture with that id"}, 404)
                    return True
                cap["accountCleared"] = {"by": who.get("sub"), "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
                srv.jwrite("captures.json", caps)
            _audit(srv, who.get("sub"), "confirmed the LinkedIn account was the client's", cid_, (cap["accountMismatch"] or {}).get("account", ""))
            h._json({"ok": True})
            return True
        if p == "/api/p/staff/capture-meta" and method == "POST":
            b = _body(h)
            rec, err = srv.edit_capture_meta(str(b.get("captureId", "")), b.get("title"), b.get("company"), who["sub"])
            if not err:
                srv.remake_receipt_later(str(b.get("captureId", "")))
            h._json({"error": err} if err else {"ok": True}, 400 if err else 200)
            return True
        if p == "/api/p/staff/confirm-capture" and method == "POST":
            b = _body(h)
            rec, err = srv.staff_confirm_capture(str(b.get("captureId", "")), b.get("evidence"), who["sub"])
            if not err:
                _audit(srv, who["sub"], "confirmed a capture", str(b.get("captureId", "")), str(b.get("evidence", ""))[:200])
                srv.remake_receipt_later(str(b.get("captureId", "")))
            h._json({"error": err} if err else {"ok": True}, 400 if err else 200)
            return True
        if p == "/api/p/staff/receipt-audit" and method == "GET":
            """Records that carried a receipt number while their proof file was missing - the shape that made a
            record contradict itself ("Receipt filed JSS-...", and "receipt" in missing[]). Read-only."""
            rcs = srv.jread("receipts.json", []) or []
            caps = {c.get("id"): c for c in (srv.jread("captures.json", []) or [])}
            rows, withno = [], 0
            for r in (rcs if isinstance(rcs, list) else []):
                if not isinstance(r, dict):
                    continue
                no = str(r.get("receiptNo") or "")
                if not no:
                    continue
                withno += 1
                html = ((r.get("proof") or {}).get("html") or "")
                if html:
                    continue
                c = caps.get(r.get("captureId")) or {}
                rows.append({"receiptNo": no, "captureId": r.get("captureId") or "",
                             "clientId": c.get("clientId") or "", "kind": c.get("kind") or "",
                             "at": r.get("createdAt") or ""})
            h._json({"receipts": len(rcs) if isinstance(rcs, list) else 0, "withNumber": withno,
                     "contradictions": len(rows), "rows": rows[:300]})
            return True
        if p == "/api/p/staff/recover-from-text" and method in ("GET", "POST"):
            """Read a role or an employer back out of the page text a capture already stored, for the rows where the
            capture never got one. One posting header in the text is the evidence; two or more means the text is a
            list and supplies nothing. Every value written says on the row that it came from the stored page text,
            not from the employer's page live. Dry run unless apply is true."""
            role0 = str(who.get("role") or "")
            if not who.get("adm") and role0 not in ("consultant", "staff", "admin"):
                h._json({"error": "sign in required"}, 401)
                return True
            b = _body(h) if method == "POST" else {}
            client = str(b.get("client") or (parse_qs(urlparse(h.path).query).get("client") or [""])[0])
            do = bool(b.get("apply"))
            if do and not who.get("adm") and role0 not in ("staff", "admin"):
                # a dry run reads the capture the consultant already files; writing a record is staff work
                h._json({"error": "staff sign-in required to write"}, 403)
                return True
            run = "recover-" + time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
            with srv.LOCK:
                caps = srv.jread("captures.json", [])
                rows = srv.recover_from_text(caps, client=client, apply=do, run=run)
                if do and rows:
                    srv.jwrite("captures.json", caps)
                    _cache_clear()
            h._json({"applied": do, "client": client, "count": len(rows),
                     "roles": len([r for r in rows if "role" in (r.get("fields") or [])]),
                     "companies": len([r for r in rows if "company" in (r.get("fields") or [])]), "rows": rows})
            return True
        if p == "/api/p/staff/sf-clear-search" and method == "POST":
            """Clear the pay and experience a capture read off a search page instead of the job's own page.
            Every cleared field is logged with its old value in data/sf_cleared.json, so it can be put back."""
            run = "run-" + time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
            with srv.LOCK:
                caps = srv.jread("captures.json", [])
                rows, touched = [], 0
                for c in caps:
                    got = srv.clear_search_page_facts(c, run=run)
                    # a company field holding the job board's own name is wrong on any capture, not just a listing
                    got += srv.clear_site_name_company(c, run=run)
                    if got:
                        touched += 1
                        rows.extend(got)
                if rows:
                    srv.jwrite("captures.json", caps)
            srv.log_sf_cleared(rows)
            h._json({"ok": True, "run": run, "captures": touched, "fields": len(rows),
                     "log": getattr(srv, "SF_CLEARED_LOG", "sf_cleared.json"), "rows": rows[:300]})
            return True
        if p == "/api/p/staff/sf-clear-fields" and method == "POST":
            """Clear named fields on named captures, for facts a person has checked and found wrong (a band read
            from a neighbouring card on a job page, say). Same log as the search-page sweep: capture id, field,
            old value, why, run id - so every cleared value can be put back."""
            b = _body(h)
            ids = [str(x) for x in (b.get("captures") or []) if str(x).strip()]
            fields = [str(x) for x in (b.get("fields") or []) if str(x) in srv.SF_SCRAPED]
            why = str(b.get("why") or "checked by a person and found not to be this posting's own fact")[:200]
            if not ids or not fields:
                h._json({"error": "send the capture ids and the field names to clear"}, 400)
                return True
            run = "run-" + time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())
            rows, touched = [], 0
            with srv.LOCK:
                caps = srv.jread("captures.json", [])
                for c in caps:
                    if str(c.get("id") or "") not in ids:
                        continue
                    sf = c.get("sf") if isinstance(c.get("sf"), dict) else {}
                    got = []
                    for k in fields:
                        v = sf.get(k)
                        if v in (None, ""):
                            continue
                        got.append({"captureId": c.get("id"), "url": str(c.get("url") or "")[:300], "field": k,
                                    "old": str(v)[:200], "why": why, "run": run,
                                    "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
                        sf.pop(k, None)
                    if got:
                        sf["review"] = sorted(set([str(x) for x in (sf.get("review") or []) if str(x).strip()] + [r["field"] for r in got]))
                        c["sf"] = sf
                        c["sfCleared"] = sorted(set((c.get("sfCleared") or []) + [r["field"] for r in got]))
                        touched += 1
                        rows.extend(got)
                if rows:
                    srv.jwrite("captures.json", caps)
            srv.log_sf_cleared(rows)
            h._json({"ok": True, "run": run, "captures": touched, "fields": len(rows), "rows": rows[:300]})
            return True
        if p == "/api/p/staff/sf-clear-search" and method == "GET":
            """The audit trail of every field cleared from a search-page capture, newest last."""
            rows = srv.jread(getattr(srv, "SF_CLEARED_LOG", "sf_cleared.json"), []) or []
            h._json({"count": len(rows) if isinstance(rows, list) else 0,
                     "rows": (rows[-300:] if isinstance(rows, list) else [])})
            return True
        if p == "/api/p/staff/backfill-meta" and method == "POST":
            # re-read role and company for captures filed before a reading rule improved
            h._json({"ok": True, "changed": srv.backfill_meta()})
            return True
        if p == "/api/p/staff/tailor" and method == "POST":
            b = _body(h)
            out, err = srv.tailor_capture(str(b.get("captureId", "")), str(b.get("clientId") or "") or None)
            h._json({"error": err} if err else out, 400 if err else 200)
            return True
        if p == "/api/p/staff/capture-delete" and method == "POST":
            b = _body(h)
            rec, err = srv.delete_capture(str(b.get("captureId", "")))
            h._json({"error": err} if err else {"ok": True, "removed": rec}, 400 if err else 200)
            return True
        if p == "/api/p/staff/assign" and method == "POST":
            b = _body(h)
            rec, err = srv.assign_capture(str(b.get("captureId", "")), str(b.get("clientId", "")),
                                          {"basis": "staff confirmed" + (" (name suggestion)" if b.get("fromSuggestion") else ""), "by": who["sub"]})
            h._json({"error": err} if err else {"ok": True}, 400 if err else 200)
            return True
        if p == "/api/p/staff/trace" and method == "GET":
            """The recorder lines the extension posts: what a page did after an apply click, and whether a
            capture was saved or held. Staff only; the file is the server's own, never a client's."""
            rows = []
            try:
                with open(os.path.join(getattr(srv, "DATA", "."), "trace.jsonl"), "r", encoding="utf-8") as f:
                    for line in f.readlines()[-400:]:
                        try:
                            rows.append(json.loads(line))
                        except Exception:
                            pass
            except Exception:
                pass
            rows.reverse()
            h._json({"lines": rows[:200], "count": len(rows)})
            return True
        if p == "/api/p/staff/people" and method == "GET":
            h._json(_people(srv))
            return True
        if p == "/api/p/staff/person" and method == "GET":
            un = parse_qs(urlparse(h.path).query).get("id", [""])[0]
            h._json(_person_jobs(srv, un))
            return True
        if p == "/api/p/staff/client" and method == "GET":
            cid = parse_qs(urlparse(h.path).query).get("id", [""])[0]
            jobs = _jobs_for(srv, cid)
            h._json({"client": srv.profiles().get(cid, {}).get("name", cid), "summary": _summary(jobs), "jobs": jobs})
            return True
        if p == "/api/p/staff/client-captures" and method == "GET":
            # read-only: every capture stored against one client, exactly as stored, so a count on a page
            # can be checked against the rows behind it (including duplicates and refused ones)
            cid = parse_qs(urlparse(h.path).query).get("id", [""])[0]
            caps = [c for c in srv.jread("captures.json", []) if c.get("clientId") == cid]
            rows = []
            for c in sorted(caps, key=lambda x: x.get("time") or ""):
                ok, vwhy = srv.capture_verdict(c)
                status, why = srv.cap_status(c)
                rows.append({"id": c["id"], "time": c.get("time"), "kind": c.get("kind"), "url": c.get("url"),
                             "title": c.get("title"), "company": (c.get("meta") or {}).get("company"),
                             "role": (c.get("meta") or {}).get("jobTitle"), "duplicateOf": c.get("duplicateOf"),
                             "unconfirmed": bool(c.get("unconfirmed")), "screenshot": bool(c.get("screenshot")),
                             "verdictOk": ok, "verdictWhy": vwhy, "status": status, "statusWhy": why,
                             "hasJobRecord": bool((c.get("job") or {}).get("url")), "by": c.get("by") or ""})
            h._json({"clientId": cid, "count": len(rows), "rows": rows})
            return True
        if p == "/api/p/staff/receipt" and method == "POST":
            """(Re)write the receipt for one capture, the same writer the assign path uses. For a row that
            was matched to a client before the writer ran on matching, and for a receipt that failed."""
            cid0 = str(_body(h).get("captureId") or "")
            cap0 = next((c for c in srv.jread("captures.json", []) if c["id"] == cid0), None)
            if not cap0:
                h._json({"error": "no such capture"}, 404)
                return True
            rc, err = srv.make_receipt(cid0)
            h._json({"error": err} if err else {"ok": True, "receiptNo": (rc or {}).get("receiptNo"),
                                                "clientId": (rc or {}).get("clientId")}, 400 if err else 200)
            return True
        if p == "/api/p/staff/jobs-enrich" and method == "POST":
            """Fill the fields a capture never carried, from the two routes that are allowed: the job's own
            page when it is a company page, and what the extension read off the page it was on. Boards are
            never fetched here; their fields come from the extension or stay missing."""
            if who.get("role") not in ("staff", "consultant"):
                h._json({"error": "staff sign-in required"}, 401)
                return True
            import jobs as _jobcat, jobs_enrich
            rows = _jobcat.build(srv)
            b = _body(h)
            try:
                lim = int(b.get("limit") or jobs_enrich.ENRICH_MAX)
            except (TypeError, ValueError):
                lim = jobs_enrich.ENRICH_MAX
            h._json(jobs_enrich.enrich_rows(srv, rows, limit=max(1, min(lim, jobs_enrich.ENRICH_MAX))))
            return True
        if p == "/api/p/staff/jobs-edit" and method == "POST":
            """A person correcting a catalogue row by hand: role, company, where, pay, posting address. The
            correction is stored beside the captures and applied after every rebuild, so a later re-capture
            cannot overwrite it, and the reply carries the value the board now serves."""
            if who.get("role") not in ("staff", "consultant"):
                h._json({"error": "staff sign-in required"}, 401)
                return True
            import jobs as _jobcat
            b = _body(h)
            res = _jobcat.save_edit(srv, str(b.get("id") or ""), b.get("fields") or {},
                                    str(who.get("name") or who.get("sub") or "staff"))
            h._json(res, 200 if res.get("ok") else 400)
            return True
        if p == "/api/p/staff/evidence" and method == "GET":
            """The evidence sheet: one row per captured application, with what the page allowed, how many fields it
            asked for and how many were filled, how long it took, and what it cost in model calls. This is the
            proving-run record a budget conversation is argued from, so anything not recorded says so in words
            rather than being filled with a zero that looks like a measurement."""
            if who.get("role") not in ("staff", "consultant"):
                h._json({"error": "staff sign-in required"}, 401)
                return True
            import csv, io as _io
            from urllib.parse import urlsplit as _us
            caps = srv.jread("captures.json", []) or []
            receipts = srv.jread("receipts.json", {}) or {}
            rlist = receipts.values() if isinstance(receipts, dict) else receipts
            bycap = {}
            for r in rlist:
                if isinstance(r, dict) and r.get("captureId"):
                    bycap[r["captureId"]] = r.get("receiptNo") or ""
            profs = srv.profiles() or {}
            rows = []
            for c in caps:
                if c.get("kind") == "job" or c.get("duplicateOf"):
                    continue
                meta = c.get("meta") or {}
                ans = c.get("fields") or c.get("answers") or []   # captures store the answers as "fields"
                asked = len(ans)
                filled = len([a for a in ans if str((a or {}).get("value") or "").strip()])
                missing = [str((a or {}).get("label") or "") for a in ans if not str((a or {}).get("value") or "").strip()]
                if c.get("proofBlocked"):
                    fill, why = "blocked", str(c.get("proofBlocked"))[:200]
                elif c.get("unconfirmed"):
                    fill, why = "partial", "no confirmation page appeared after the submit"
                else:
                    fill, why = "allowed", ""
                dur = _duration_seconds(c)
                dur = "" if dur is None else dur
                rows.append({
                    "captureId": c.get("id"), "receiptNo": bycap.get(c.get("id"), ""),
                    "date": str(c.get("time") or "")[:19].replace("T", " "),
                    "client": (profs.get(c.get("clientId")) or {}).get("name") or c.get("clientId") or "",
                    "clientId": c.get("clientId") or "",
                    "site": (_us(c.get("url") or "").hostname or "").lower(),
                    "role": meta.get("jobTitle") or c.get("title") or "",
                    "company": meta.get("company") or "",
                    "fill": fill, "fillWhy": why,
                    "fieldsAsked": asked, "fieldsFilled": filled, "fieldsMissing": "; ".join(missing),
                    "fieldsNote": "" if asked else "no fields recorded by the extension for this application",
                    "durationSeconds": dur if dur != "" else "not recorded",
                    "modelCalls": 0, "tokens": 0, "modelCostUsd": 0.0,
                    "modelNote": "no model call: the rules engine did the work",
                    "proof": "yes" if c.get("screenshot") or c.get("shot") else "no",
                })
            rows.sort(key=lambda r: r["date"], reverse=True)
            if str((parse_qs(urlparse(h.path).query).get("format") or [""])[0]) == "csv":
                cols = ["date", "client", "clientId", "site", "role", "company", "fill", "fillWhy",
                        "fieldsAsked", "fieldsFilled", "fieldsMissing", "fieldsNote", "durationSeconds",
                        "modelCalls", "tokens", "modelCostUsd", "modelNote", "proof", "receiptNo", "captureId"]
                buf = _io.StringIO()
                w = csv.DictWriter(buf, fieldnames=cols)
                w.writeheader()
                for r in rows:
                    w.writerow({k: r.get(k, "") for k in cols})
                body = buf.getvalue().encode("utf-8")
                h.send_response(200)
                h.send_header("Content-Type", "text/csv; charset=utf-8")
                h.send_header("Content-Disposition", 'attachment; filename="yaxis-evidence.csv"')
                h.send_header("Content-Length", str(len(body)))
                h.end_headers()
                h.wfile.write(body)
                return True
            h._json({"count": len(rows), "rows": rows, "note": "logged from 2026-12-16; earlier captures carry what the page recorded at the time"})
            return True
        if p == "/api/p/staff/mem" and method == "GET":
            """What this process is really using, and how much data sits behind it, so a memory ceiling is a number
            instead of a guess. Staff only; nothing here is a credential."""
            if who.get("role") not in ("staff", "consultant"):
                h._json({"error": "staff sign-in required"}, 401)
                return True
            rss = None
            try:
                for line in open("/proc/self/status"):
                    if line.startswith("VmRSS:"):
                        rss = round(int(line.split()[1]) / 1024.0, 1)
                        break
            except Exception:
                pass
            docs, blobs = {}, {}
            for nm in ("captures.json", "jobs.json", "receipts.json", "profiles.json", "job_scores.json"):
                try:
                    v = srv.jread(nm, None)
                    docs[nm] = len(v) if hasattr(v, "__len__") else None
                except Exception:
                    docs[nm] = "error"
            try:
                if getattr(srv, "DATABASE_URL", ""):
                    with srv.LOCK, srv._pg().cursor() as c:
                        c.execute("SELECT count(*), coalesce(sum(size),0) FROM blobs")
                        n, b = c.fetchone()
                        blobs = {"count": n, "mb": round(int(b) / 1048576.0, 1)}
            except Exception as e:
                blobs = {"error": str(e)[:80]}
            disk = {}
            for sub in ("shots", "proof", "receipts", "resumes", "pdf"):
                d = os.path.join(getattr(srv, "DATA", ""), sub)
                n = b = 0
                if os.path.isdir(d):
                    for dp, _, fns in os.walk(d):
                        for fn in fns:
                            try:
                                b += os.path.getsize(os.path.join(dp, fn))
                                n += 1
                            except OSError:
                                pass
                disk[sub] = {"files": n, "mb": round(b / 1048576.0, 2)}
            byprefix = {}
            try:
                if getattr(srv, "DATABASE_URL", ""):
                    with srv.LOCK, srv._pg().cursor() as c:
                        c.execute("SELECT split_part(path,'/',1) || '/' || split_part(path,'/',2) AS p, count(*), coalesce(sum(size),0) "
                                  "FROM blobs GROUP BY 1 ORDER BY 2 DESC")
                        for pfx, cnt, sz in c.fetchall():
                            byprefix[pfx] = {"count": cnt, "mb": round(int(sz) / 1048576.0, 2)}
            except Exception as e:
                byprefix = {"error": str(e)[:80]}
            st = dict(getattr(srv, "RESTORE", {}) or {})
            # the guard the whole archive depends on: what the database says it holds, against what is on disk
            try:
                want = int((blobs or {}).get("count") or 0)
                # every non-document file under data/ is a blob row, so that is what the count must compare
                have = 0
                for dp, _dn, fns in os.walk(getattr(srv, "DATA", "")):
                    for fn in fns:
                        if fn.endswith((".json", ".tmp")):
                            continue
                        have += 1
                st["blobRows"], st["filesOnDisk"] = want, have
                st["short"] = max(0, want - have)
                st["selfRepair"] = "the archive is checked every minute: a lost file is put back from the table on its own, so this clears without anyone pressing restore"
                if want and have < want:
                    st["alarm"] = ("the archive is short: %d row(s) in the blob table, %d file(s) on disk. It repairs itself within a minute." % (want, have))
                elif not st.get("ok"):
                    st["alarm"] = "the restore did not complete: " + str(st.get("error") or "no reason recorded")
                else:
                    st["alarm"] = ""
            except Exception as e:
                st["alarm"] = "could not compare the archive: " + str(e)[:80]
            rerun = str((parse_qs(urlparse(h.path).query).get("restore") or [""])[0]) == "1"
            if rerun:
                try:
                    srv.restore_blobs()
                except Exception as e:
                    st = {"error": str(e)[:120]}
                st = getattr(srv, "RESTORE", {}) or {}
            h._json({"rssMb": rss, "docs": docs, "blobs": blobs, "disk": disk, "blobsByPrefix": byprefix, "restore": st})
            return True
        if p == "/api/p/staff/jobs-report" and method == "GET":
            """How complete the catalogue actually is: per-field filled and missing counts, and every row
            that is still thin with the reason each field is empty."""
            if who.get("role") not in ("staff", "consultant"):
                h._json({"error": "staff sign-in required"}, 401)
                return True
            import jobs as _jobcat, jobs_enrich
            h._json(jobs_enrich.report(_jobcat.build(srv)))
            return True
        if p == "/api/p/staff/ext-token" and method == "POST":
            """The extension's own token, minted for the staff member who is signed in here. The site session
            token is a different credential and the extension API refuses it, so this is the only way the
            page can hand the extension something it can use. Staff sessions only."""
            sub = str(who.get("sub") or "")
            acct = _accounts(srv).get(sub) or {}
            nm = acct.get("name") or ("Y-Axis admin" if sub in _staff_creds(srv) else sub)
            h._json({"ok": True, "token": _staff_token(srv, {"sub": sub, "admin": bool(who.get("adm")), "v": int(who.get("v", 0))}, "consultant", ext=True),
                     "refresh": _issue_refresh(srv, sub, int(who.get("v", 0))),
                     "name": nm, "server": getattr(srv, "PUBLIC_URL", "")})
            return True
        if p == "/api/p/staff/reconcile" and method == "POST":
            b = _body(h)
            cid = str(b.get("clientId") or "")
            if not cid:
                h._json({"error": "pick a client first"}, 400)
                return True
            h._json(_reconcile(srv, cid, str(b.get("text") or "")))
            return True
        if p == "/api/p/staff/reconcile-add" and method == "POST":
            """A letter row with no capture behind it: typed in by staff, and marked as such, so the client
            is never told we watched an application happen when nobody did."""
            b = _body(h)
            cid = str(b.get("clientId") or "")
            emp = str(b.get("employer") or "").strip()[:80]
            role = str(b.get("role") or "").strip()[:120]
            if not cid or not (emp or role):
                h._json({"error": "a client and at least an employer or a role are needed"}, 400)
                return True
            day = str(b.get("date") or "")[:10]
            date_note = str(b.get("dateNote") or "")[:120]
            when = (day + "T09:00:00+0530") if re.match(r"^\d{4}-\d{2}-\d{2}$", day) else time.strftime("%Y-%m-%dT%H:%M:%S%z")
            rec = srv.save_capture({"kind": "manual", "clientId": cid, "url": "",
                                    "title": ((role + " - " + emp) if role and emp else (role or emp))[:200],
                                    "time": when, "fields": [], "pageText": "", "trigger": "manual",
                                    "by": (who or {}).get("sub") or "",
                                    "manualHow": ("typed by staff from the client's status letter" + (": " + date_note if date_note else ""))[:80],
                                    "meta": {"company": emp, "jobTitle": role,
                                             "companySource": "typed by staff from the status letter",
                                             "jobTitleSource": "typed by staff from the status letter"},
                                    "evidence": "entered by staff from the client's status letter. No screenshot and no confirmation page was captured, so this is not proof of a submission."})
            h._json({"ok": True, "id": (rec or {}).get("id")})
            return True
        if p == "/api/p/staff/outcome" and method == "POST":
            b = _body(h)
            cap = next((c for c in srv.jread("captures.json", []) if c["id"] == b.get("captureId")), None)
            if not cap or b.get("outcome") not in OUTCOMES:
                h._json({"error": "unknown capture or outcome"}, 400)
                return True
            with srv.LOCK:
                outs = _outcomes(srv)
                outs.append({"captureId": cap["id"], "outcome": b["outcome"], "noticeText": str(b.get("noticeText", ""))[:1500],
                             "source": str(b.get("source", ""))[:200] or "logged by staff", "loggedBy": who["sub"],
                             "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")})
                srv.jwrite("outcomes.json", outs)
            threading.Thread(target=telegram_notify.notify_outcome, args=(srv, cap["id"]), daemon=True).start()
            h._json({"ok": True})
            return True
    h._json({"error": "not found"}, 404)
    return True
