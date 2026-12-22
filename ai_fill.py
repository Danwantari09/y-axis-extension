"""Fill the job details a capture missed by having the model read the capture's own stored page text.

The rule that keeps this honest: the model is asked for each value together with the exact words it was read
from, and a value is kept only when those words are really in the captured text and the value is really in those
words. Anything the model cannot point at is dropped, so nothing is guessed from a company's name, the site's
address or general knowledge. Each value kept is marked on the record as read by AI, with its quote, so the pages
can say so and staff can check it.

The receipt is never touched: it is the record of the moment of sending. These details show on the dashboard and
the application page, labelled.

Called with the server module (srv) so it uses the server's own storage, lock and model settings.
"""
import json
import re
import threading
import time

FIELDS = {
    "jobTitle": "the job title being hired for",
    "company": "the hiring employer's name (never a job board such as LinkedIn, Indeed or Naukri, and never the "
               "applicant's current or previous employer)",
    "location": "where the job is: city, region or country",
    "workMode": "remote, hybrid or on-site",
    "employmentType": "full-time, part-time, contract, internship or temporary",
    "salary": "the pay or salary range the posting states",
    "experienceAsked": "the years of experience the posting asks for",
}
SOURCE = "read by AI from the captured job page"
SOURCE_LINK = "read by AI from the job posting link"
BOARDS = re.compile(r"^(linkedin|indeed|naukri|glassdoor|monster|foundit|instahyre|wellfound|greenhouse|lever|workday|"
                    r"smartrecruiters|ashby|workable|shine|timesjobs|iimjobs|hirist)\b", re.I)
_busy = set()
_busy_lock = threading.Lock()


def _norm(s):
    return re.sub(r"\s+", " ", str(s or "")).strip().lower()


def page_text(cap):
    parts = [str((cap.get("job") or {}).get("pageText") or ""), str(cap.get("pageText") or ""),
             str(cap.get("title") or ""), str((cap.get("meta") or {}).get("confirmationText") or "")]
    seen, out = set(), []
    for p in parts:
        p = p.strip()
        if p and p not in seen:
            seen.add(p)
            out.append(p)
    return "\n\n".join(out)[:12000]


def posting_text(srv, cap):
    """When the capture kept no job page text: read the posting link itself, through the server's one page reader
    (public pages only: no job boards that need a sign-in, no private addresses, kept a day). Returns (text, url)."""
    try:
        import jobs_enrich
    except Exception:
        return "", ""
    seen = set()
    for u in (str((cap.get("job") or {}).get("url") or ""), str((cap.get("meta") or {}).get("postingUrl") or ""), str(cap.get("url") or "")):
        if not u.startswith(("http://", "https://")) or u in seen:
            continue
        seen.add(u)
        try:
            html, _how = jobs_enrich.fetch_page(srv, u)
        except Exception:
            html = ""
        if html:
            txt = jobs_enrich.html_to_text(html)
            if len(txt) >= 200:
                return txt[:12000], u
    return "", ""


def missing_fields(cap):
    m = cap.get("meta") or {}
    miss = []
    for f in FIELDS:
        v = str(m.get(f) or "").strip()
        if not v or m.get(f + "NotRead"):
            miss.append(f)
        elif f == "company" and (m.get("companySource") == "url" or cap.get("companySource") == "url"):
            miss.append(f)          # a name taken from the site address is the weakest source: a page read beats it
    return miss


def prompt_for(text, fields):
    want = "\n".join("- %s: %s" % (f, FIELDS[f]) for f in fields)
    return ("You read one job application page that was saved when the application was sent. Find these details "
            "ONLY if the TEXT states them:\n%s\n\n"
            "Return JSON: {\"<field>\": {\"value\": \"...\", \"quote\": \"...\"} or null}. The quote must be copied "
            "exactly, character for character, from the TEXT and must contain the value. If the TEXT does not state "
            "a detail, return null for it. Do not use outside knowledge, the website address or guesses.\n\n"
            "TEXT:\n%s" % (want, text))


def verify(found, text, fields):
    """Keep only values whose quote is in the text and whose value is in the quote."""
    t = _norm(text)
    out = {}
    for f in fields:
        x = (found or {}).get(f)
        if not isinstance(x, dict):
            continue
        v, q = str(x.get("value") or "").strip(), str(x.get("quote") or "").strip()
        if not v or not q or len(v) > 120:
            continue
        if _norm(q) not in t or _norm(v) not in _norm(q):
            continue
        if f == "company" and BOARDS.search(v):
            continue
        out[f] = {"value": v, "quote": q[:240]}
    return out


def apply(srv, cap_id, got, tried, source=SOURCE, link=""):
    """Write what was found onto the capture, under the server's lock, only into fields still empty."""
    with srv.LOCK:
        caps = srv.jread("captures.json", [])
        c = next((x for x in caps if x.get("id") == cap_id), None)
        if not c:
            return {}
        m = dict(c.get("meta") or {})
        still = set(missing_fields(c))
        kept = {}
        for f, x in got.items():
            if f not in still:
                continue
            m[f] = x["value"]
            m[f + "Source"] = source
            m.pop(f + "NotRead", None)
            kept[f] = x
        ai = dict(m.get("aiFilled") or {})
        for f, x in kept.items():
            ai[f] = {"quote": x["quote"], "model": getattr(srv, "GEMINI_MODEL", ""), "at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                     "from": "link" if link else "page", "link": link[:300]}
        if ai:
            m["aiFilled"] = ai
        m["aiTriedAt"] = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        m["aiTriedFor"] = sorted(tried)
        c["meta"] = m
        if kept:
            sf = dict(c.get("sf") or {})
            if "company" in kept:
                sf["company"] = m["company"]
                c["companySource"] = source
            if "jobTitle" in kept:
                sf["jobName"] = m["jobTitle"]
            if "salary" in kept and not sf.get("salary"):
                sf["salary"] = m["salary"]
            if "workMode" in kept and not sf.get("workType"):
                sf["workType"] = m["workMode"]
            c["sf"] = sf
            try:
                c["sf"] = srv.derive_sf(c)
            except Exception:
                pass
        srv.jwrite("captures.json", caps)
        return kept


def enabled(srv):
    return bool(getattr(srv, "GEMINI_KEY", "") or getattr(srv, "GROQ_KEY", ""))


def fill_one(srv, cap_id, ask=None, fetch=None):
    """Read one capture's page with the model and keep what can be shown in its text. Returns the fields kept.
    ask: the model call, for tests; the server's llm_json by default. fetch: the posting reader, for tests."""
    with _busy_lock:
        if cap_id in _busy:
            return {}
        _busy.add(cap_id)
    try:
        caps = srv.jread("captures.json", [])
        c = next((x for x in caps if x.get("id") == cap_id), None)
        if not c:
            return {}
        fields = missing_fields(c)
        if not fields:
            return {}
        text, link = page_text(c), ""
        if len(text) < 200:
            # the extension kept little or nothing of the job page: go and read the posting itself
            got, link = (fetch or posting_text)(srv, c)
            if got:
                text = got
        if len(text) < 40:
            return {}
        ask = ask or srv.llm_json
        try:
            found = ask(prompt_for(text, fields))
        except Exception as x:
            print("  ai fill: the model call failed for %s (%s)" % (cap_id, str(x)[:80]))
            return {}
        return apply(srv, cap_id, verify(found, text, fields), fields,
                     source=SOURCE_LINK if link else SOURCE, link=link)
    finally:
        with _busy_lock:
            _busy.discard(cap_id)


def start(srv, cap_id):
    if enabled(srv) and cap_id:
        threading.Thread(target=fill_one, args=(srv, cap_id), daemon=True).start()


def sweep(srv, limit=200, pause=1.5):
    """Once at start: every capture with a detail missing that the model has not read yet for those fields."""
    if not enabled(srv):
        return 0
    done = 0
    for c in list(srv.jread("captures.json", []))[::-1]:
        if done >= limit:
            break
        if c.get("kind") == "job":
            continue
        miss = missing_fields(c)
        if not miss or sorted(miss) == sorted((c.get("meta") or {}).get("aiTriedFor") or []):
            continue
        if fill_one(srv, c.get("id")):
            done += 1
        time.sleep(pause)
    if done:
        print("  ai fill: completed details on %d capture(s)" % done)
    return done
