"""Which resume went out, remembered once per client per site, so the question is asked once and never again.

The rule, in the user's words: ask once per site, ever. A resume supplied for a client on linkedin.com is
reused silently for every later capture from linkedin.com for that client, and the row says so in plain words.
A file that arrives with a capture always wins for that capture, and it replaces the remembered one for that
site, with the change recorded.

Nothing here invents a resume: if no file is known for that client and site, the capture carries a gap and the
person is asked once. The memory is a fact about what they already told us, not a guess.
"""
import hashlib
import time
from urllib.parse import urlsplit

FILE = "resume_by_host.json"


def host_of(url):
    u = str(url or "").strip()
    if u and "//" not in u:
        u = "https://" + u          # a bare host is still a host
    try:
        h = (urlsplit(u).hostname or "").lower()
    except ValueError:
        return ""
    return h[4:] if h.startswith("www.") else h


def label_for(host):
    names = {"linkedin.com": "LinkedIn", "naukri.com": "Naukri", "naukrigulf.com": "Naukri Gulf",
             "indeed.com": "Indeed", "instahyre.com": "Instahyre", "wellfound.com": "Wellfound",
             "greenhouse.io": "Greenhouse", "lever.co": "Lever", "myworkdayjobs.com": "Workday",
             "keka.com": "Keka", "zohorecruit.com": "Zoho Recruit", "smartrecruiters.com": "SmartRecruiters"}
    h = host_of("https://" + host) if host else ""
    for k, v in names.items():
        if h == k or h.endswith("." + k):
            return v
    return host or "this site"


def key(client_id, host):
    return "%s|%s" % (client_id or "", host or "")


def get(srv, client_id, host):
    return (srv.jread(FILE, {}) or {}).get(key(client_id, host)) or {}


def put(srv, client_id, host, resume, how):
    """Remember a resume for this client and site. A change is recorded rather than overwritten silently."""
    if not client_id or not host or not resume:
        return None
    all_ = srv.jread(FILE, {}) or {}
    k = key(client_id, host)
    prev = all_.get(k) or {}
    rec = {"clientId": client_id, "host": host, "name": resume.get("name") or prev.get("name") or "",
           "sha256": resume.get("sha256") or prev.get("sha256") or "",
           "path": resume.get("path") or prev.get("path") or "",
           "firstAt": prev.get("firstAt") or time.strftime("%Y-%m-%dT%H:%M:%S%z"),
           "changedAt": (time.strftime("%Y-%m-%dT%H:%M:%S%z") if prev and (prev.get("sha256") != resume.get("sha256")) else prev.get("changedAt") or ""),
           "how": how, "times": int(prev.get("times") or 0) + 1,
           "skipped": bool(resume.get("skipped"))}
    all_[k] = rec
    srv.jwrite(FILE, all_)
    return rec


def apply_to_capture(srv, rec):
    """Called when a capture is saved: a file that came with it wins and is remembered; otherwise the
    remembered file is attached to the capture, labelled; otherwise the capture carries the gap."""
    # a site that builds the resume from the answers typed into its own fields never had a file go out, so no
    # remembered file may be attached to it: this flag wins over anything chosen for this client and site before
    if rec.get("resumeBuiltOnSite"):
        rec.pop("resume", None)
        rec.pop("resumeGap", None)
        rec.pop("resumeFromMemory", None)
        rec["resumeSource"] = "built on the site from the answers typed into its own fields"
        return rec
    host = host_of(rec.get("url") or (rec.get("job") or {}).get("url") or "")
    cid = rec.get("clientId") or ""
    if not host:
        return rec
    came = rec.get("resume") or {}
    if came.get("sha256"):
        # the capture carried its own file: it wins for this capture, and it becomes the one for this site
        mem = put(srv, cid, host, came, "uploaded with a capture from " + host)
        rec["resumeSource"] = "uploaded with this capture"
        if mem:
            rec["resumeRememberedFor"] = host
        return rec
    known = get(srv, cid, host)
    if known and known.get("skipped"):
        # the person already said "no resume" for this client on this site: do not ask again, say what happened
        rec["resumeSource"] = "filed without a resume - you skipped this site's resume question before"
        rec["resumeFromMemory"] = host
        return rec
    if known and (known.get("sha256") or known.get("name")):
        rec["resume"] = {"name": known.get("name") or "", "sha256": known.get("sha256") or "",
                         "stored": bool(known.get("path")), "path": known.get("path") or "",
                         "note": "remembered for this site"}
        rec["resumeSource"] = "using the resume you gave for " + label_for(host)
        rec["resumeFromMemory"] = host
        return rec
    rec["resumeGap"] = {"host": host, "site": label_for(host),
                        "ask": "Which resume went with this application? " + label_for(host) + " did not show it. The base resume on file, or one tailored for this kind of job? Asked once: every " + label_for(host) + " application for this client after this uses the same answer."}
    return rec


def replace(srv, client_id, host, resume):
    return put(srv, client_id, host, resume, "set by hand for " + host)


def forget(srv, client_id, host, by=""):
    """Undo a decision for this client and site - most often a Skip pressed by mistake. The remembered entry is
    removed, and every capture of this client on this site that was filed "without a resume" because of that skip
    gets its question back, so the person can answer it properly. Returns how many captures were reopened."""
    host = host_of(host)
    if not client_id or not host:
        return {"forgotten": False, "reopened": 0}
    with srv.LOCK:
        all_ = srv.jread(FILE, {}) or {}
        prev = all_.pop(key(client_id, host), None)
        srv.jwrite(FILE, all_)
        caps = srv.jread("captures.json", []) or []
        n = 0
        for c in caps:
            if c.get("clientId") != client_id:
                continue
            if host_of(c.get("url") or (c.get("job") or {}).get("url") or "") != host:
                continue
            skipped_here = c.get("resumeSkipped") or (c.get("resumeFromMemory") == host and not (c.get("resume") or {}).get("sha256"))
            if not skipped_here:
                continue
            c.pop("resumeSkipped", None)
            c.pop("resumeFromMemory", None)
            c["resume"] = {}
            c["resumeSource"] = ""
            c["resumeGap"] = {"host": host, "site": label_for(host),
                              "ask": "The skip for " + label_for(host) + " was undone. Use the base resume on file, upload the one used here, or skip again."}
            c.setdefault("history", []).append({"at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "by": by or "",
                                                "what": "resume question reopened for " + host})
            n += 1
        if n:
            srv.jwrite("captures.json", caps)
    return {"forgotten": bool(prev), "reopened": n, "host": host}
