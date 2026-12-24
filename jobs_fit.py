"""The JD-against-resume fit score: one per client per job, cached, with the gaps that drove it.

It reuses the platform's existing resume-vs-JD code (server.jd_match, the rules-only checker the dashboard
already shows as "Resume match"), so there is no second implementation and no model call. That matters for
two reasons: the model calls are frozen by the user's own instruction, and a rules score can be explained to
a client - it names the skills the ad asked for that the resume does not show, which is what makes the number
worth reading.

A score is cached against the resume it was scored with and the job text it was scored against. Change either
and the cached score is stale, so it is recomputed when the row is next looked at; change nothing and it is
never recomputed. Scoring happens for the rows on screen, not for the whole catalogue.
"""
import hashlib
import os
import time

import jobs


def _h(s):
    return hashlib.sha1(str(s or "").encode("utf-8")).hexdigest()[:16]


def jd_text(row):
    return " ".join([row.get("description") or "", " ".join(row.get("requirements") or [])]).strip()


def score_key(client_id, row, prof):
    # v2: a cached entry scored against a missing resume must never be served again
    # v3: the skills are read from the ad itself, for every kind of job
    return "v3|%s|%s" % (client_id, row.get("id"))


def stale(entry, row, prof):
    if not entry:
        return True
    return entry.get("jdHash") != _h(jd_text(row)) or entry.get("resumeHash") != _h((prof or {}).get("resume") or "")


def sent_resume_text(srv, row, cache=None):
    """The text of the resume that actually went to this job, when the record holds one. The score has to measure
    the file the employer received, not the base the profile happens to hold today."""
    cache = cache if cache is not None else {}
    for a in (row.get("applications") or []):
        cid = (a or {}).get("captureId")
        if not cid:
            continue
        if cid in cache:
            return cache[cid]
        cap = next((c for c in (srv.jread("captures.json", []) or []) if c.get("id") == cid), None) or {}
        r = cap.get("resume") or {}
        txt = ""
        if r.get("path"):
            try:
                txt = srv.extract_resume_text(os.path.join(srv.ROOT, r["path"])) or ""
            except Exception:
                txt = ""
        cache[cid] = txt
        if txt:
            return txt
    return ""


def score(srv, client_id, row, prof, cache, sent_text=""):
    """The cached score when it still matches the resume and the job, otherwise a fresh rules score."""
    key = score_key(client_id, row, prof)
    entry = cache.get(key) or {}
    resume = str(sent_text or "").strip() or ((prof or {}).get("resume") or "")
    # the cache is keyed on the file the score was measured against, so a different sent resume re-scores
    if entry.get("resumeHash") == _h(resume) and entry.get("jdHash") == _h(jd_text(row)) and not stale(entry, row, prof):
        entry["cached"] = True
        # an entry written before the basis existed must not come back blank: the sheet never shows a blank
        entry.setdefault("resumeBasis", "the resume that went to this job" if str(sent_text or "").strip() else "the base resume on the record")
        return entry, cache
    if not str(resume).strip():
        # no resume on file is not a 0% match: a number computed against nothing would be a lie told to a
        # client about their own chances, so the row says it has no score and why
        entry = {"clientId": client_id, "jobId": row.get("id"), "pct": None, "matched": [], "missing": [],
                 "basis": "no resume on file for this client, so there is nothing to score the job against",
                 "noResume": True, "resumeFile": "", "resumeName": (prof or {}).get("name") or "",
                 "jdHash": _h(jd_text(row)), "resumeHash": _h(""),
                 "at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "cached": False}
        cache[key] = entry
        return entry, cache
    mm = srv.jd_match(jd_text(row), resume, (prof or {}).get("skills") or [])
    entry = {"clientId": client_id, "jobId": row.get("id"), "pct": mm.get("pct"),
             "matched": mm.get("matched") or [], "missing": (mm.get("missing") or [])[:3],
             "basis": mm.get("basis"), "resumeFile": (prof or {}).get("resumeFile") or "",
             "resumeName": (prof or {}).get("name") or "",
             "jdHash": _h(jd_text(row)), "resumeHash": _h(resume),
             "resumeBasis": ("the resume that went to this job" if str(sent_text or "").strip() else "the base resume on the record"),
             "at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "cached": False}
    cache[key] = entry
    return entry, cache


def score_rows(srv, rows, client_id, ids=None, limit=25):
    """Score the rows asked for (the ones on screen). Returns scores and whether anything was computed."""
    cache = srv.jread("job_scores.json", {}) or {}
    prof = (srv.profiles() or {}).get(client_id) or {}
    out, computed = [], 0
    sent_cache = {}
    for row in rows.values():
        if ids and row.get("id") not in ids:
            continue
        if len(out) >= limit:
            break
        if not client_id:
            continue
        sent = sent_resume_text(srv, row, sent_cache)
        entry, cache = score(srv, client_id, row, prof, cache, sent)
        if not entry.get("cached"):
            computed += 1
        out.append(entry)
    if computed:
        srv.jwrite("job_scores.json", cache)
    return {"scores": out, "computed": computed, "asked": len(ids or []) or len(rows)}


# One threshold, in one place, so the copy and the number can never contradict each other.
# A score at or above FIT_HIGH means the base resume already fits this role well; at or below FIT_LOW it
# clearly does not. Between them there is nothing worth saying, so the page says nothing.
FIT_HIGH = 60
FIT_LOW = 25


def lines(text):
    return [l.strip() for l in str(text or "").replace("\r", "").split("\n") if l.strip()]


def diff_resumes(base_text, used_text, jd_keywords=None):
    """A line-level account of what tailoring changed. Only lines that are genuinely different are listed;
    nothing is described as changed when it is not."""
    b, u = lines(base_text), lines(used_text)
    if not b or not u:
        return None
    bset, uset = set(b), set(u)
    added = [l for l in u if l not in bset]
    removed = [l for l in b if l not in uset]
    if not added and not removed:
        return {"changed": 0, "unchanged": True, "pairs": [], "added": [], "removed": [], "keywordsAdded": []}
    pairs, used = [], set()
    for r in removed:
        best, bestscore = None, 0.0
        rw = set(r.lower().split())
        for a in added:
            if a in used:
                continue
            aw = set(a.lower().split())
            if not rw or not aw:
                continue
            score = len(rw & aw) / float(len(rw | aw))
            if score > bestscore:
                best, bestscore = a, score
        if best and bestscore >= 0.34:
            used.add(best)
            pairs.append({"base": r, "tailored": best})
    kw = []
    for k in (jd_keywords or []):
        if k.lower() in str(used_text or "").lower() and k.lower() not in str(base_text or "").lower():
            kw.append(k)
    return {"changed": len(pairs) + len([a for a in added if a not in used]), "unchanged": False,
            "pairs": pairs[:12], "added": [a for a in added if a not in used][:8], "removed": removed[:8],
            "keywordsAdded": kw[:8]}


def what_changed(used_text, base_text, pct, missing):
    """The one statement the page is allowed to make about the resume, and nothing else."""
    d = diff_resumes(base_text, used_text) if (base_text and used_text) else None
    if d and not d.get("unchanged"):
        return {"kind": "tailored", "diff": d,
                "line": "tailored, %d line%s changed" % (d["changed"], "" if d["changed"] == 1 else "s")}
    if pct is None:
        return {"kind": "omit"}
    if pct >= FIT_HIGH:
        return {"kind": "unchanged-high", "line": "no changes needed: the base resume already fits this role well (%d%%)" % pct}
    if pct <= FIT_LOW:
        return {"kind": "unchanged-low", "line": "the base resume was used as it is", "gaps": list(missing or [])[:3]}
    return {"kind": "omit"}
