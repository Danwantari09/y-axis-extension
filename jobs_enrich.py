"""Filling the fields a capture did not carry, and recording which source filled or failed each one.

THE SOURCES, IN ORDER, AND WHY THERE ARE ONLY THESE
1. the capture's own page text - what the extension already read on the page the consultant was on.
2. the job's own page, fetched once - only when the host is a company's own site. A job board is never
   fetched by this server: their terms forbid it, they block scrapers, and a block would take the client's
   own extension down with it.
3. the same posting elsewhere - the apply address the page pointed at, when it is a different company host
   and still not a board. Same rule as 2.

Every attempt is recorded per field (jobs: fieldAttempts), so a field is only marked missing after the
sources that could have carried it were tried, and the row says which ones were tried and what each said.
Nothing is ever guessed: a blank with a reason beats a number nobody printed.
"""
import os
import re
import shutil
import subprocess
import time
import urllib.error
import urllib.request

import jobs

# the renderer lives next to this file; it needs node and playwright where the server runs
RENDERER = os.path.join(os.path.dirname(os.path.abspath(__file__)), "render_extract.mjs")


def renderer_available():
    if os.environ.get("YAX_RENDER", "").lower() in ("0", "off", "no"):
        return False
    return bool(shutil.which("node")) and os.path.exists(RENDERER)


def render_page(url):
    """The settled DOM of one page from a real Chromium. Company ATS pages draw the job in JavaScript, so a
    plain fetch returns a shell: this is the route that sees what a person would see."""
    try:
        r = subprocess.run(["node", RENDERER, url], capture_output=True, timeout=90)
        html = r.stdout.decode("utf-8", "ignore")
        if len(html) > 500:
            # the browser sometimes errors on shutdown after the page was already handed over; the page is
            # what matters, so a usable DOM counts even when the exit code is not clean
            return html, ""
        return "", (r.stderr.decode("utf-8", "ignore") or "the renderer returned nothing").strip()[:120]
    except subprocess.TimeoutExpired:
        return "", "the renderer timed out"
    except Exception as e:
        return "", "the renderer failed: " + str(e)[:100]

FETCH_TTL = 24 * 3600
UA = "Y-Axis-Status/1.0 (careers catalogue; staff tool)"
FIELDS = ("title", "company", "location", "workMode", "salary", "postedDate", "description")


def html_to_text(h):
    h = re.sub(r"(?is)<(script|style|noscript|svg|iframe)[^>]*>.*?</\1>", " ", h or "")
    h = re.sub(r"(?is)<br\s*/?>|</p>|</li>|</h[1-6]>|</tr>|</div>", "\n", h)
    h = re.sub(r"(?is)<[^>]+>", " ", h)
    for a, b in (("&nbsp;", " "), ("&amp;", "&"), ("&lt;", "<"), ("&gt;", ">"), ("&#39;", "'"), ("&quot;", '"')):
        h = h.replace(a, b)
    h = re.sub(r"[ \t\u00a0]+", " ", h)
    h = re.sub(r"\n\s*\n+", "\n", h)
    return h.strip()


def _meta(html, name):
    m = re.search(r'(?is)<meta[^>]+(?:property|name)=["\']%s["\'][^>]+content=["\']([^"\']+)' % re.escape(name), html or "")
    if not m:
        m = re.search(r'(?is)<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']%s["\']' % re.escape(name), html or "")
    return (m.group(1).strip() if m else "")


def jsonld_job(html):
    """schema.org JobPosting, when the page publishes one. This is the page's own structured statement of
    the same facts it shows a person, so it is read, never guessed: ATS pages (Trakstar, Teamtailor, Keka,
    Workday, Greenhouse) publish it for search engines and it carries the location, the pay, the posting
    date and the description in full."""
    import json as _json
    out = {}
    for m in re.finditer(r'(?is)<script[^>]+type=["\']application/ld\+json["\'][^>]*>(.*?)</script>', html or ""):
        raw = m.group(1).strip()
        try:
            data = _json.loads(raw)
        except Exception:
            continue
        items = data if isinstance(data, list) else [data]
        for it in items:
            if not isinstance(it, dict):
                continue
            graph = it.get("@graph")
            if isinstance(graph, list):
                items.extend([g for g in graph if isinstance(g, dict)])
            t = it.get("@type")
            types = t if isinstance(t, list) else [t]
            if not any(str(x).lower() == "jobposting" for x in types if x):
                continue
            if it.get("title"):
                out.setdefault("title", str(it["title"])[:160])
            org = it.get("hiringOrganization")
            if isinstance(org, dict) and org.get("name"):
                out.setdefault("company", str(org["name"])[:120])
            loc = it.get("jobLocation")
            locs = loc if isinstance(loc, list) else [loc]
            for L in locs:
                if not isinstance(L, dict):
                    continue
                addr = L.get("address") or {}
                if isinstance(addr, dict):
                    bits = [addr.get("addressLocality"), addr.get("addressRegion"), addr.get("addressCountry")]
                    label = ", ".join([str(b) for b in bits if b])
                    if label:
                        out.setdefault("location", label[:120])
                elif isinstance(addr, str) and addr:
                    out.setdefault("location", addr[:120])
            if it.get("datePosted"):
                out.setdefault("postedDate", str(it["datePosted"])[:40])
            bs = it.get("baseSalary")
            if isinstance(bs, dict):
                val = bs.get("value") or {}
                cur = bs.get("currency") or (val.get("currency") if isinstance(val, dict) else "") or ""
                if isinstance(val, dict):
                    lo, hi, unit = val.get("minValue"), val.get("maxValue"), val.get("unitText") or ""
                    if lo and hi:
                        out.setdefault("salary", "%s %s-%s %s" % (cur, lo, hi, unit).strip())
                    elif val.get("value"):
                        out.setdefault("salary", "%s %s %s" % (cur, val.get("value"), unit).strip())
            if it.get("employmentType"):
                et = it["employmentType"]
                et = ", ".join(et) if isinstance(et, list) else str(et)
                out.setdefault("employmentType", et[:60])
            desc = it.get("description")
            if desc:
                plain = html_to_text(str(desc))
                if plain:
                    out.setdefault("description", jobs.describe(plain, 1600))
                    reqs = jobs.requirements_from(plain)
                    if reqs:
                        out.setdefault("requirements", reqs)
    return out


def fields_from_html(html, url=""):
    text = html_to_text(html)
    title = _meta(html, "og:title") or ""
    if not title:
        m = re.search(r"(?is)<title[^>]*>(.*?)</title>", html or "")
        title = html_to_text(m.group(1)) if m else ""
    title = re.sub(r"\s*[|\-–]\s*(linkedin|naukri|indeed|glassdoor|careers?|jobs?).*$", "", title, flags=re.I).strip()
    if re.match(r"^(jobs?|careers?|home|apply)$", title or "", re.I):
        title = ""
    h1 = re.search(r"(?is)<h1[^>]*>(.*?)</h1>", html or "")
    if not title and h1:
        title = html_to_text(h1.group(1))[:160]
    company = _meta(html, "og:site_name") or ""
    loc = ""
    m = re.search(r"(?im)^\s*(?:location|based in|city)\s*[:\-]\s*(.{2,60})$", text)
    if m:
        loc = m.group(1).strip()
    work = ""
    for label, pat in jobs.WORK_MODE:
        if re.search(pat, text, re.I):
            work = label
            break
    got = {"title": title[:160], "company": company[:120], "location": loc[:120], "workMode": work,
           "salary": jobs._find(jobs.SALARY, text)[:80], "postedDate": jobs._find(jobs.POSTED, text)[:60],
           "description": jobs.describe(_meta(html, "og:description") or text, 1600),
           "requirements": jobs.requirements_from(text)}
    # the page's own structured statement of the same facts fills whatever the visible text did not
    ld = jsonld_job(html)
    for k, v in ld.items():
        if v and not got.get(k):
            got[k] = v
    if not got.get("workMode"):
        et = (ld.get("employmentType") or "").lower()
        if et:
            got["workMode"] = ""      # employment type is not a work mode; do not pretend it is
    if not got.get("location"):
        # a city the page prints anywhere is a location it stated; nothing is inferred beyond the city name
        head = text[:1500].lower()
        for city, country in jobs.CITY_COUNTRY.items():
            if city in head:
                got["location"] = city.title() + (", " + country if country else "")
                break
    return got


class _CheckedRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is followed only to a page this server may read: a public company host, never a board,
    never a private or internal address."""
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not jobs.fetchable(newurl):
            raise urllib.error.HTTPError(newurl, code, "redirect to a page this server may not read", headers, fp)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


_OPENER = urllib.request.build_opener(_CheckedRedirect)
CACHE_MAX = 300        # pages kept in jobs_cache.json; the oldest go first
ENRICH_MAX = 25        # rows one request may enrich


def _keep_cache(srv, cache):
    if len(cache) > CACHE_MAX:
        for k in sorted(cache, key=lambda k: float((cache[k] or {}).get("at") or 0))[:len(cache) - CACHE_MAX]:
            cache.pop(k, None)
    srv.jwrite("jobs_cache.json", cache)


def fetch_page(srv, url):
    """One page, cached a day. A real browser first when one is available, because these pages are drawn
    in JavaScript; a plain fetch only as the fallback, and the cache remembers which route produced it."""
    cache = srv.jread("jobs_cache.json", {}) or {}
    ent = cache.get(url) or {}
    via = "browser" if renderer_available() else "plain"
    if ent.get("html") and ent.get("via", "plain") == via and time.time() - float(ent.get("at") or 0) < FETCH_TTL:
        return ent["html"], "cache (" + via + ")"
    if not jobs.fetchable(url):
        host = ""
        try:
            from urllib.parse import urlsplit
            host = (urlsplit(url).hostname or "").lower()
        except ValueError:
            pass
        if jobs.is_board(host):
            return "", "not fetched: a job board, and boards are read in the browser instead"
        return "", "not fetched: not a page this server may read"
    if via == "browser":
        html, err = render_page(url)
        if html:
            cache[url] = {"at": time.time(), "html": html, "via": "browser"}
            _keep_cache(srv, cache)
            return html, "rendered in a browser, kept a day"
        # a page the browser could not load still deserves the plain try before the field is called missing
        plain_note = err
    else:
        plain_note = ""
    try:
        req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html,application/xhtml+xml"})
        with _OPENER.open(req, timeout=20) as r:
            raw = r.read(600000)
            charset = r.headers.get_content_charset() or "utf-8"
        html = raw.decode(charset, "ignore")
    except Exception as e:
        cache[url] = {"at": time.time(), "html": "", "via": "plain", "error": str(e)[:120], "note": plain_note}
        _keep_cache(srv, cache)
        return "", "fetch failed: " + str(e)[:80]
    cache[url] = {"at": time.time(), "html": html, "via": "plain", "note": plain_note}
    _keep_cache(srv, cache)
    return html, "fetched once, kept a day" + (" (browser: " + plain_note + ")" if plain_note else "")


def candidate_sources(row):
    """(name, url) pairs this server is allowed to read for this job, in the order to try them."""
    out = []
    seen = set()
    for label, u in (("the job's own page", row.get("url")), ("the apply page the job pointed at", row.get("applyUrl"))):
        if u and u not in seen and jobs.fetchable(u):
            seen.add(u)
            out.append((label, u))
    return out


def enrich_rows(srv, rows, limit=200):
    """Fill what is missing, from the sources above, and say for each field what was tried."""
    out = []
    for row in sorted(rows.values(), key=lambda r: -len(r.get("missing") or [])):
        if len(out) >= limit:
            break
        before = list(row.get("missing") or [])
        if not before:
            continue
        attempts = {k: list(v) for k, v in (row.get("fieldAttempts") or {}).items()}
        for f in before:
            attempts.setdefault(f, [])
        # source 1: the capture's own page text is already on the row; if it filled the field, say so
        for f in list(before):
            if row.get(f):
                attempts[f].append({"source": "the capture's own page text", "result": "filled"})
        # sources 2 and 3: pages this server may read
        for label, url in candidate_sources(row):
            html, how = fetch_page(srv, url)
            if not html:
                for f in before:
                    attempts[f].append({"source": label, "result": how})
                continue
            got = fields_from_html(html, url)
            for f in before:
                v = got.get(f)
                if v and not row.get(f):
                    row[f] = v
                    row.setdefault("fieldRoutes", {})[f] = "%s (%s)" % (label, how)
                    attempts[f].append({"source": label, "result": "filled"})
                elif not row.get(f):
                    attempts[f].append({"source": label, "result": "not on the page"})
        row["fieldAttempts"] = attempts
        row["missing"] = [f for f in FIELDS if not row.get(f)]
        # the reason a field is still empty, in the row's own words, never a guess in its place
        row["missingWhy"] = {f: "tried " + "; ".join(sorted({a.get("result", "") for a in attempts.get(f, [])}) or ["nothing"])
                             for f in row["missing"]}
        row["roleFamily"] = row.get("roleFamily") or jobs.role_family(row.get("title"))
        row["experienceBand"] = row.get("experienceBand") or jobs.experience_band(" ".join([row.get("description") or "", " ".join(row.get("requirements") or [])]))
        row["country"] = row.get("country") or jobs.country_of(row.get("location"), row.get("description"))
        out.append({"id": row.get("id"), "url": row.get("url"), "filled": [f for f in before if row.get(f)],
                    "stillMissing": row["missing"], "why": row["missingWhy"]})
    srv.jwrite("jobs.json", rows)
    return {"checked": len(out), "rows": out}


def report(rows):
    """The completeness of the whole catalogue: what is filled, what is not, and why."""
    total = len(rows)
    per = {}
    for f in FIELDS + ("requirements",):
        filled = sum(1 for r in rows.values() if r.get(f))
        per[f] = {"filled": filled, "missing": total - filled,
                  "percent": round(100.0 * filled / total, 1) if total else 0.0}
    thin = []
    for r in sorted(rows.values(), key=lambda x: -len(x.get("missing") or [])):
        if not r.get("missing"):
            continue
        thin.append({"id": r.get("id"), "title": r.get("title") or "", "company": r.get("company") or "",
                     "source": r.get("source") or "", "missing": r["missing"],
                     "why": r.get("missingWhy") or {}, "url": r.get("url") or ""})
    by_source = {}
    for r in rows.values():
        k = r.get("source") or "unknown"
        by_source[k] = by_source.get(k, 0) + 1
    return {"total": total, "fields": per, "rowsWithMissing": len(thin), "thin": thin,
            "bySource": by_source,
            "states": {s: sum(1 for r in rows.values() if r.get("state") == s) for s in ("seen", "applied", "shortlisted")}}
