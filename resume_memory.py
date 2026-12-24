"""Which resume went out, remembered once per client per site, so the question is asked once and never again.

The rule, in the user's words: ask once per site, ever. A resume supplied for a client on linkedin.com is
reused silently for every later capture from linkedin.com for that client, and the row says so in plain words.
A file that arrives with a capture always wins for that capture, and it replaces the remembered one for that
site, with the change recorded.

Nothing here invents a resume: if no file is known for that client and site, the capture carries a gap and the
person is asked once. The memory is a fact about what they already told us, not a guess.
"""
import hashlib
import re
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
    for site in ("linkedin.com", "naukri.com", "naukrigulf.com", "indeed.com"):
        if h == site or h.endswith("." + site):
            return site             # in.indeed.com and smartapply.indeed.com are one site with one saved resume
    return h[4:] if h.startswith("www.") else h


# sites that keep a person's resume and send it by themselves: an application there always sends one
KEEPS_RESUMES = ("linkedin.com", "naukri.com", "naukrigulf.com", "indeed.com", "instahyre.com", "wellfound.com",
                 "foundit.in", "founditgulf.com", "monsterindia.com", "bayt.com", "gulftalent.com", "shine.com",
                 "timesjobs.com", "iimjobs.com", "hirist.com", "hirist.tech", "glassdoor.com", "glassdoor.co.in",
                 "seek.com.au", "reed.co.uk", "totaljobs.com", "ziprecruiter.com", "stepstone.de", "careerbuilder.com",
                 "dice.com", "jobstreet.com", "dubizzle.com")


# the portals that run one site per country (de.indeed.com, glassdoor.co.uk, seek.com.au ...)
_PER_COUNTRY = re.compile(r"(?:^|\.)(?:indeed|glassdoor|monster|seek|jobstreet|stepstone|experteer|careerjet|foundit)\.[a-z]{2,3}(?:\.[a-z]{2})?$")
_PORTALS = ("careercross.com", "daijob.com", "gaijinpot.com", "jobsinjapan.com", "arbeitsagentur.de", "jobvector.com",
            "jobvector.de", "jobware.de", "xing.com", "jobs.ac.uk", "findajob.dwp.gov.uk", "jobs.theguardian.com",
            "jobagent.ch", "jobs.ch", "jobup.ch", "togetherabroad.nl", "iamexpat.nl", "snagajob.com", "hiredly.com",
            "moovijob.com", "jobfinder.lu", "akhtaboot.com", "careerbeacon.com", "duunitori.fi", "tyomarkkinatori.fi",
            "valtiolle.fi", "thehub.io", "jobsdb.com", "jobsireland.ie", "snaphunt.com", "careerone.com.au",
            "myjobspace.co.nz", "jobbsafari.se", "jobleads.com", "jora.com", "apsjobs.gov.au")


def keeps_resumes(host):
    if _PER_COUNTRY.search(host) or any(host == s or host.endswith("." + s) for s in _PORTALS):
        return True
    return any(host == s or host.endswith("." + s) for s in KEEPS_RESUMES)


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


def _plain(name):
    import re
    n = str(name or "").lower().rsplit(".", 1)[0]
    return re.sub(r"[^a-z0-9]+", "", n)


def base_name(srv, client_id):
    prof = (srv.profiles() or {}).get(client_id) or {}
    return str((prof.get("baseResume") or {}).get("fileName") or prof.get("resumeFile") or (prof.get("cv") or {}).get("fileName") or "")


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
    site = label_for(host)
    missed = rec.get("resumeUploadMissed") or None
    if missed:
        # a resume was picked for THIS application and could not be kept: the one case worth asking about after
        # sending, because it was probably changed for this job. A remembered answer for the site does not cover it.
        rec["resumeGap"] = {"host": host, "site": site, "missed": True,
                            "ask": "A resume was uploaded for this job" + (" (" + missed.get("name") + ")" if missed.get("name") else "") +
                                   " but the extension could not keep it" + (" - " + missed.get("why") if missed.get("why") else "") +
                                   ". Was it changed for this job? Upload the same file here, or say it was the base resume."}
        return rec
    picked = rec.get("siteResume") or {}
    if picked.get("name"):
        # the site's own saved resume, picked in the form: no file went through the extension, so there is no
        # fingerprint, but its name says whether it is the base resume
        base = base_name(srv, cid)
        same = bool(base) and _plain(base) == _plain(picked["name"])
        rec["resume"] = {"name": picked["name"], "sha256": "", "stored": False, "fromSite": True, "matchesBase": same,
                         "note": "saved on " + site + ", " + (picked.get("how") or "selected in the form")}
        rec["resumeSource"] = ("the base resume, as saved on " + site if same else
                               "a resume saved on " + site + (" - not the base resume's file name (" + base + ")" if base else ""))
        rec.pop("resumeGap", None)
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
    # no file went through the extension and the page did not name one: the site used the resume it already holds.
    # Asked on every site that keeps resumes, and wherever the form itself spoke of one; the answer is remembered for
    # this client on this site. A form that never mentions a resume is not asked about.
    rec["resumeUnknown"] = True
    if rec.get("kind") != "job" and (keeps_resumes(host) or rec.get("resumeWanted")):
        rec["resumeGap"] = {"host": host, "site": site,
                            "ask": "Filed. " + site + " did not show which resume was sent. Choose the same file, or say it was the base resume."}
    rec["resumeSource"] = ("the resume saved on " + site + "; the page did not show its name")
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
