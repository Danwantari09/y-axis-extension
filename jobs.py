"""The jobs catalogue: one row per job, built from what the extension already saw.

WHERE THE ROWS COME FROM, AND WHERE THEY NEVER WILL
Every capture already carries the address of the job it was filed against. Those addresses, and the
pages the extension was actually open on, are the source of this catalogue. Company career pages may
also be fetched by this server, because they are published to be read.

LinkedIn, Naukri and the other job boards are NOT fetched by this server, not for enrichment, not for
"just the title", not ever. Their terms forbid it, they answer scrapers with blocks, and a block would
take the client's own extension down with it. If somebody later wants to "optimise" this into a board
crawler: that is the thing this paragraph exists to stop. The extension reads the board page the
consultant is already on, in their own browser, as a person would; the server does not.

HONESTY
A job page usually does not say the salary, the work mode or the posting date. Every field is
optional, and whatever is absent is listed in the row's `missing` list so a page can say "not shown on
the page" instead of showing a blank that looks like a zero.
"""
import hashlib
import re
import time
from urllib.parse import urlsplit, urlunsplit, parse_qsl

# Hosts this server must never fetch. Read the module docstring before touching this list.
BOARD_HOSTS = (
    "linkedin.com", "naukri.com", "naukrigulf.com", "indeed.com", "glassdoor.com", "glassdoor.co.in",
    "foundit.in", "monster.com", "monsterindia.com", "timesjobs.com", "shine.com", "hirist.com",
    "instahyre.com", "wellfound.com", "angel.co", "cutshort.io", "ziprecruiter.com", "simplyhired.com",
    "dice.com", "bayt.com", "naukri", "upwork.com", "freelancer.com",
)
TRACKING = (
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content", "trk", "trackingid",
    "refid", "ref", "src", "source", "originalSubdomain", "position", "pageNum", "eb", "gh_src",
)

WORK_MODE = (
    ("remote", r"\b(fully remote|remote|work from home|wfh|anywhere)\b"),
    ("hybrid", r"\bhybrid\b"),
    ("on-site", r"\b(on-?site|in-?office|from office|work from office)\b"),
)
# a salary needs real digits behind it: "rs," is not pay, and a fragment is worse than a blank
SALARY = (
    r"(?:₹|rs\.?|inr|usd|\$)\s?\d[\d,.]*(?:\s?(?:-|–|to)\s?(?:₹|rs\.?|inr|usd|\$)?\s?\d[\d,.]*)?\s?(?:lpa|lakhs?|lakh|per annum|p\.a\.|k|/yr|a year)?",
    r"\b\d+(?:\.\d+)?\s?(?:-|–|to)\s?\d+(?:\.\d+)?\s?(?:lpa|lakhs?)\b",
)
POSTED = (
    r"posted\s+(?:on\s+)?(\d{1,2}\s+\w+\s+20\d\d|\w+\s+\d{1,2},?\s+20\d\d)",
    r"(\d+)\s+(hour|day|week|month)s?\s+ago",
    r"posted\s+(\d+)\s+(hour|day|week|month)s?\s+ago",
)
FAMILIES = (
    ("product", r"\b(product (manager|owner|lead)|pm|product)\b"),
    ("engineering", r"\b(engineer|developer|sde|swe|architect|devops|mechanical|civil|electrical|design engineer)\b"),
    ("data", r"\b(data (scientist|analyst|engineer)|analytics|ml|machine learning|bi)\b"),
    ("design", r"\b(designer|ux|ui|user experience|graphic)\b"),
    ("sales", r"\b(sales|business development|account (manager|executive)|bdm)\b"),
    ("marketing", r"\b(marketing|growth|content|seo|brand|social media)\b"),
    ("operations", r"\b(operations|ops|supply chain|logistics|program manager|project manager)\b"),
    ("finance", r"\b(finance|accountant|accounting|audit|tax|controller)\b"),
    ("people", r"\b(hr|human resources|recruit|talent|people)\b"),
    ("support", r"\b(support|customer success|customer service|helpdesk)\b"),
)
BANDS = ((0, 2, "0-2 years"), (3, 5, "3-5 years"), (6, 9, "6-9 years"), (10, 99, "10+ years"))
# pages that are not job pages at all: a capture filed from a mailbox or a search page is a record of
# something that went wrong, not a job. They stay out of the catalogue and stay visible in the capture list.
SKIP_HOSTS = ("mail.google.com", "google.com", "accounts.google.com", "outlook.com", "outlook.office.com",
              "mail.yahoo.com", "web.whatsapp.com")
GENERIC_TITLE = re.compile(r"^(jobs?|careers?|job search|search|home|linkedin|naukri|indeed|apply|application|"
                           r"job application|openings?|opportunities)$", re.I)

# A page that names a board, or a screen that confirms an application, is not one job. Refused when it arrives,
# and the refusal is written down with the page it came from, so a real posting is never dropped silently.
REJECT_FILE = "job_rejected.json"
_LISTING_WORD = re.compile(r"\b(jobs?|openings?|vacanc(?:y|ies)|careers?|job\s+listings?)\b", re.I)
_PAGE_WORD = re.compile(r"^(review the contents|your application|application (received|submitted|complete|summary|form|status)"
                        r"|thank you|thanks for applying|confirm)", re.I)
_ROLE_WORD = re.compile(r"\b(advis|coach|counsel|guidance|services?|develop|pathway|relations)\b", re.I)


DEMO_ROLE_WORD = re.compile(r"\b(manager|engineer|developer|analyst|consultant|designer|director|lead|head|"
                             r"specialist|executive|officer|associate|assistant|coordinator|architect|scientist|"
                             r"intern|trainee|recruiter|accountant|auditor|planner|strategist|administrator)\b", re.I)


# Names that are placeholders in every test fixture ever written, including this product's own extension tests.
PLACEHOLDER_COMPANIES = {"acme", "acme corp", "acme co", "acme inc", "contoso", "contoso ltd", "fabrikam",
                         "northwind", "example co", "example company", "test company", "demo company"}


def _own_host(srv):
    try:
        return (urlsplit(getattr(srv, "PUBLIC_URL", "") or "").netloc or "").lower().split(":")[0]
    except Exception:
        return ""


def company_is_the_site(company, url):
    """One rule for "this employer is the site itself", shared with the capture side (server.company_is_the_site)."""
    try:
        import server as _srv
        return bool(_srv.company_is_the_site(company, url))
    except Exception:
        return False


def employer_from_site(url, page_name):
    """Shared with the capture side: the site's own name as the employer, only when page and domain agree."""
    try:
        import server as _srv
        return _srv.employer_from_site(url, page_name)
    except Exception:
        return ""


def is_example_row(row, own_host=""):
    """A demo row is a demo row wherever its address ended up: the reserved example domains, the app's own
    demo and test pages, or a title/company that says sample or demo. The capture sometimes files the site's
    hostname as the company, so the address is not the only place the evidence sits."""
    url = str(row.get("url") or row.get("applyUrl") or "")
    u = urlsplit(url)
    host = (u.netloc or "").lower().split(":")[0]
    path = (u.path or "").lower()
    text = " ".join(str(row.get(k) or "") for k in ("url", "applyUrl", "company", "title")).lower()
    if host in ("localhost", "127.0.0.1") or host.endswith((".test", ".invalid", ".localhost")):
        return True
    if "example.com" in text or "example.org" in text or "example.net" in text or re.search(r"\.example\b", text):
        return True
    if own_host and host == own_host and path.startswith(("/demo", "/testpages", "/test-proof")):
        return True
    if re.sub(r"\s+", " ", str(row.get("company") or "")).strip().lower().strip(".,") in PLACEHOLDER_COMPANIES:
        return True
    return bool(re.search(r"\b(sample|demo)\b", str(row.get("title") or "") + " " + str(row.get("company") or ""), re.I))


def company_is_a_role(company, title=""):
    """A company field holding "Associate Product Manager" is the page's title read into the wrong box."""
    c = re.sub(r"\s+", " ", str(company or "")).strip()
    if not c or re.search(r"\d", c) or len(c.split()) > 6:
        return False
    if not DEMO_ROLE_WORD.search(c):
        return False
    t = str(title or "").strip().lower()
    return c.lower() == t or DEMO_ROLE_WORD.search(c) is not None


def not_a_role(title, company=""):
    """True when the page title names a board or a confirmation screen instead of a single role."""
    t = re.sub(r"\s+", " ", str(title or "")).strip()
    if not t:
        return False
    if _PAGE_WORD.match(t):
        return True
    if not _LISTING_WORD.search(t):
        return False
    sep = bool(re.search(r"[|\u00b7\u2022]|\s[-\u2013\u2014]\s", t))
    if _ROLE_WORD.search(t) and not sep:
        return False          # "Career Coach", "Careers Adviser" are roles, not boards
    return sep or not str(company or "").strip()


def note_rejected(srv, url, title, why):
    """Keep the last 100 refused pages, so a posting we turned away can be found and checked."""
    try:
        rows = srv.jread(REJECT_FILE, []) or []
        if not isinstance(rows, list):
            rows = []
        rows.append({"url": str(url or "")[:400], "title": str(title or "")[:200], "why": why,
                     "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
        srv.jwrite(REJECT_FILE, rows[-100:])
    except Exception:
        pass


def canon_url(u):
    """The same job posted with a tracking parameter is the same job."""
    u = (u or "").strip()
    if not u:
        return ""
    try:
        s = urlsplit(u if "//" in u else "https://" + u)
    except ValueError:
        return u
    host = (s.hostname or "").lower()
    if host.startswith("www."):
        host = host[4:]
    q = [(k, v) for k, v in parse_qsl(s.query, keep_blank_values=False) if k.lower() not in TRACKING]
    path = re.sub(r"/+$", "", s.path or "/") or "/"
    return urlunsplit((s.scheme or "https", host, path, "&".join("%s=%s" % (k, v) for k, v in q), ""))


# ---------- normalising once, so no page has to guess ----------
# city -> country. Only what the catalogue actually meets, plus the cities a multi-country board needs.
CITY_COUNTRY = {
    "pune": "India", "bengaluru": "India", "bangalore": "India", "hyderabad": "India", "mumbai": "India",
    "delhi": "India", "new delhi": "India", "gurugram": "India", "gurgaon": "India", "noida": "India",
    "chennai": "India", "kolkata": "India", "ahmedabad": "India", "jaipur": "India", "indore": "India",
    "coimbatore": "India", "kochi": "India", "chandigarh": "India",
    "london": "United Kingdom", "manchester": "United Kingdom", "edinburgh": "United Kingdom",
    "dublin": "Ireland", "berlin": "Germany", "munich": "Germany", "amsterdam": "Netherlands",
    "paris": "France", "madrid": "Spain", "zurich": "Switzerland", "stockholm": "Sweden",
    "new york": "United States", "san francisco": "United States", "seattle": "United States",
    "austin": "United States", "boston": "United States", "chicago": "United States",
    "toronto": "Canada", "vancouver": "Canada", "dubai": "United Arab Emirates",
    "abu dhabi": "United Arab Emirates", "singapore": "Singapore", "sydney": "Australia",
    "melbourne": "Australia", "auckland": "New Zealand", "tokyo": "Japan",
}
COUNTRY_WORDS = {v.lower(): v for v in set(CITY_COUNTRY.values())}
COUNTRY_WORDS.update({"india": "India", "usa": "United States", "us": "United States",
                      "united states": "United States", "uk": "United Kingdom",
                      "united kingdom": "United Kingdom", "uae": "United Arab Emirates"})
CURRENCY = {"\u20b9": "INR", "rs": "INR", "rs.": "INR", "inr": "INR", "$": "USD", "usd": "USD",
            "\u00a3": "GBP", "gbp": "GBP", "\u20ac": "EUR", "eur": "EUR", "aed": "AED", "sgd": "SGD"}
SALARY_BANDS = ((0, 500000, "under 5 lakh"), (500000, 1000000, "5-10 lakh"), (1000000, 2000000, "10-20 lakh"),
                (2000000, 4000000, "20-40 lakh"), (4000000, 10 ** 12, "40 lakh and above"))


def country_of(location, text=""):
    """A country from the city, or from the page's own words. Never invented from a host name."""
    hay = ((location or "") + " " + (text or "")[:400]).lower()
    for city, country in CITY_COUNTRY.items():
        if city in hay:
            return country
    for word, country in COUNTRY_WORDS.items():
        if re.search(r"\b%s\b" % re.escape(word), hay):
            return country
    return ""


def salary_parsed(salary):
    """{amount, amountMax, currency, period, label}: the currency named on every amount."""
    s0 = str(salary or "").strip()
    if not s0 or not re.search(r"\d", s0):
        return None
    low = s0.lower()
    cur = ""
    for sym, code in CURRENCY.items():
        if sym in low:
            cur = code
            break
    nums = re.findall(r"\d[\d,]*(?:\.\d+)?", s0)
    vals = []
    for n in nums:
        try:
            vals.append(float(n.replace(",", "")))
        except ValueError:
            pass
    if not vals:
        return None
    mult = 1
    if re.search(r"lpa|lakh", low):
        mult = 100000
        cur = cur or "INR"
    elif re.search(r"\bk\b", low):
        mult = 1000
    amount = [v * mult for v in vals]
    label = s0
    if cur and cur not in s0.upper():
        label = s0 + " (" + cur + ")"
    return {"amount": amount[0], "amountMax": amount[1] if len(amount) > 1 else amount[0],
            "currency": cur or "",
            "period": "a year" if re.search(r"lpa|lakh|per annum|p\.a\.|a year|/yr", low) else "",
            "label": label}


def salary_band(row):
    sp = salary_parsed(row.get("salary"))
    if not sp:
        return ""
    for lo, hi, label in SALARY_BANDS:
        if lo <= sp["amount"] < hi:
            return label
    return ""


def posted_iso(row):
    """The posting date as an ISO stamp when the page gave one, so a page renders it in the viewer's zone."""
    v = str(row.get("postedDate") or "")
    if not v:
        return ""
    import datetime
    m = re.search(r"(\d{1,2})\s+(\w+)\s+(20\d\d)", v)
    if m:
        try:
            dt = datetime.datetime.strptime("%s %s %s" % (m.group(1), m.group(2)[:3], m.group(3)), "%d %b %Y")
            return dt.strftime("%Y-%m-%dT00:00:00")
        except ValueError:
            return ""
    m = re.search(r"(\d+)\s+(hour|day|week|month)s?\s+ago", v, re.I)
    if m:
        n = int(m.group(1))
        unit = m.group(2).lower()
        days = {"hour": 0, "day": 1, "week": 7, "month": 30}[unit] * n
        return (datetime.datetime.utcnow() - datetime.timedelta(days=days)).strftime("%Y-%m-%dT00:00:00")
    return ""


def slug_title(url):
    """A readable label from the address when the page itself never named the role. Display only: the raw
    truth stays in the row's title, which is empty, and in the staff view."""
    try:
        path = urlsplit(url or "").path or ""
    except ValueError:
        return ""
    seg = [x for x in path.split("/") if x]
    for part in reversed(seg):
        part = re.sub(r"\.(html?|php|aspx?)$", "", part)
        if not re.search(r"[a-z]", part, re.I):
            continue
        if re.fullmatch(r"[0-9a-f-]{6,}", part, re.I):
            continue
        words = [w for w in re.split(r"[-_+]+", part) if w and not re.fullmatch(r"\d+", w)]
        if len(words) < 2:
            continue
        label = " ".join(words)[:80].strip()
        return label[:1].upper() + label[1:]
    return ""


def state_of(row):
    """seen, went to apply, applied, shortlisted, or blocked - the one state a row shows.

    A blocked row is never applied, whatever else it carries: an application that could not be sent has not been
    sent, and no receipt may exist for it."""
    if (row or {}).get("blocked"):
        return "blocked"
    if row.get("shortlisted"):
        return "shortlisted"
    if row.get("applied"):
        return "applied"
    return "went-to-apply" if row.get("intents") else "seen"


SPLIT_FILE = "jobs_split.json"


def split_map(srv):
    """capture id -> the row it was split onto, written once by split_apply and read on every rebuild. It is the
    record of the split and the only thing that makes it happen, so putting the row back is deleting the entry."""
    d = srv.jread(SPLIT_FILE, {}) or {}
    return (d.get("splits") or {}) if isinstance(d, dict) else {}


def job_id(url):
    return "job-" + hashlib.sha1(canon_url(url).encode("utf-8")).hexdigest()[:12]


def job_id_for(url, title="", company="", own=""):
    """What makes two captures the same job.

    A posting address does. An application-form step does not: every screen of one application has its own
    address, and the same screen address is shared by every application on that site, so keying a row on it
    either splits one application across five rows or, worse, sweeps every application that passed through
    that screen into a single row. So a form step is identified by role, company and site instead, and a
    form step that names no role is identified by itself alone - it stays its own row, because nothing
    about it says it belongs with any other."""
    u = canon_url(url)
    if u and not APPLY_STEP.search(u):
        return job_id(u)
    host = (urlsplit(u).hostname or "").lower() if u else ""
    role = _role_key({"title": title})
    if role:
        return "job-" + hashlib.sha1(("form|" + role + "|" + _company_key({"company": company}) + "|" + host)
                                     .encode("utf-8")).hexdigest()[:12]
    return "job-" + hashlib.sha1(("step|" + u + "|" + str(own)).encode("utf-8")).hexdigest()[:12]


def fetchable(url):
    """Only a company's own page may be fetched by this server. Never a board, never a mailbox."""
    try:
        sp = urlsplit(url or "")
    except ValueError:
        return False
    if (sp.scheme or "") not in ("http", "https"):
        return False
    h = (sp.hostname or "").lower()
    return bool(h) and not is_board(h) and not is_skipped(h) and public_host(h)


def public_host(host):
    """True only when every address the name resolves to is a public internet address. Stops the server being
    pointed at itself, the database, the cloud metadata service (169.254.169.254) or anything on the private
    network through a URL that arrived in a capture or a staff edit."""
    import ipaddress, socket
    h = (host or "").strip("[]").lower()
    if not h or h == "localhost" or h.endswith((".localhost", ".local", ".internal")):
        return False
    try:
        infos = socket.getaddrinfo(h, None)
    except (socket.gaierror, UnicodeError, OSError):
        return False
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0].split("%")[0])
        except ValueError:
            return False
        if not ip.is_global or ip.is_multicast:
            return False
    return bool(infos)


def is_skipped(host):
    h = (host or "").lower()
    return any(h == b or h.endswith("." + b) for b in SKIP_HOSTS)


def is_board(host):
    h = (host or "").lower()
    return any(h == b or h.endswith("." + b) for b in BOARD_HOSTS)


def source_kind(host):
    if not host:
        return "unknown"
    if is_board(host):
        return "board"
    if re.search(r"(careers?|jobs?|apply|talent|recruit|hire|workday|greenhouse|lever|ashby|smartrecruiters|keka|zoho)", host):
        return "company"
    return "company" if not is_board(host) else "board"


def _find(pats, text):
    for p in pats:
        m = re.search(p, text, re.I)
        if m:
            return m.group(0).strip()
    return ""


def role_family(title):
    t = (title or "").lower()
    for name, pat in FAMILIES:
        if re.search(pat, t):
            return name
    return ""


def experience_asked(row):
    """The experience the posting itself asks for, in its own words ("2-3 years"), or empty. Read, never inferred:
    a posting that never states a figure leaves this empty and the card says so."""
    text = " ".join([str((row or {}).get("description") or ""),
                     " ".join((row or {}).get("requirements") or [])])
    m = re.search(r"(\d{1,2}\s*(?:[-\u2013]|to)\s*\d{1,2}\s*(?:\+)?\s*(?:years?|yrs?)|\d{1,2}\+?\s*(?:years?|yrs?)\s*(?:of\s+)?(?:experience)?)", text, re.I)
    if not m:
        return ""
    return re.sub(r"\s+", " ", m.group(1)).strip()[:40]


def experience_band(text):
    m = re.search(r"(\d{1,2})\s*(?:\+|-|–|to)?\s*(\d{1,2})?\s*(?:\+)?\s*(?:years?|yrs?)", text or "", re.I)
    if not m:
        return ""
    lo = int(m.group(1))
    for a, b, label in BANDS:
        if a <= lo <= b:
            return label
    return ""


def requirements_from(text):
    """The lines under a requirements/qualifications heading, and nothing else."""
    if not text:
        return []
    lines = [l.strip(" \t•*-–—") for l in re.split(r"[\r\n]+", text)]
    out, inside = [], False
    for l in lines:
        if not l:
            continue
        if re.match(r"^(requirements?|qualifications?|what you.?ll need|must have|skills?( required)?)\b", l, re.I):
            inside = True
            continue
        if inside and re.match(r"^(responsibilities|about (us|the (company|role))|benefits|perks|how to apply)\b", l, re.I):
            break
        if inside and 3 <= len(l) <= 160:
            out.append(l)
        if len(out) >= 12:
            break
    return out


def describe(text, limit=4000):
    t = re.sub(r"\s+", " ", text or "").strip()
    return t[:limit]


# Which captures an employer has answered positively. Read once per version of the store rather than once per
# capture: on the hosted store every read is a round trip, and this one was being paid for on every capture in the
# book, which is most of the time a page of the board took.
_SHORTLIST_CACHE = {"version": None, "ids": None}


def _shortlisted_ids(srv):
    version = getattr(srv, "STORE_VERSION", None)
    if _SHORTLIST_CACHE["ids"] is not None and _SHORTLIST_CACHE["version"] == version:
        return _SHORTLIST_CACHE["ids"]
    outs = srv.jread("outcomes.json", []) or []
    ids = set()
    for o in (outs if isinstance(outs, list) else []):
        if isinstance(o, dict) and str(o.get("outcome")) in ("shortlisted", "interview", "offer"):
            ids.add(o.get("captureId"))
    _SHORTLIST_CACHE.update({"version": version, "ids": ids})
    return ids


def row_from_capture(rec, existing=None, srv=None):
    """One capture in, one job row out. An existing row keeps whatever enrichment it already has."""
    job = rec.get("job") or {}
    meta = rec.get("meta") or {}
    url = canon_url(job.get("url") or rec.get("url") or "")
    if not url:
        return None
    host0 = (urlsplit(url).hostname or "").lower()
    if is_skipped(host0):
        return None
    host = (urlsplit(url).hostname or "").lower()
    text = " ".join([str(rec.get("pageText") or ""), str(job.get("pageText") or "")]).strip()
    title = (meta.get("jobTitle") or job.get("title") or rec.get("title") or "").strip()
    title = re.sub(r"\s*[|\-–]\s*(linkedin|naukri|indeed|glassdoor).*$", "", title, flags=re.I).strip()
    # "Careers | Garena Careers" is the site's own page heading, not a role: a row that carries it names the site
    # twice and the job not at all
    if re.search(r"[|\u00b7]\s*[\w&.'\- ]+\s+careers?\s*$", title, re.I) or re.match(r"^careers?\s*[|\u00b7\-]", title, re.I):
        title = ""
    if GENERIC_TITLE.match(title or ""):
        title = ""            # "Jobs" is not a role: say so instead of filing it as one
    # only a page read on its own is refused here. A capture of a confirmation screen is the record of an
    # application that went out: whatever its title, the row it belongs to stays, because dropping it would take
    # a real application off the person's board.
    if not_a_role(title, meta.get("company")) and not existing and str(rec.get("kind") or "") == "job":
        note_rejected(srv, url, title, "the page names a board or a confirmation screen, not one role")
        return None
    row = dict(existing or {})
    row.update({
        "id": job_id_for(url, title, meta.get("company"), rec.get("id")),
        "url": url,
        "source": host,
        "sourceKind": source_kind(host),
        "title": row.get("title") or title[:160],
        "company": row.get("company") or (meta.get("company") or "")[:120],
        "location": row.get("location") or (meta.get("location") or "")[:120],
        "applyUrl": row.get("applyUrl") or url,
        "lastSeen": max(str(row.get("lastSeen") or ""), str(rec.get("time") or "")),
    })
    row["firstSeen"] = min([x for x in [row.get("firstSeen"), str(rec.get("time") or "")] if x] or [""])
    # route 2: what the extension read off the page the consultant was actually on (the only way a board
    # role is ever described, and the reason the server does not need to touch a board at all)
    jf = rec.get("jobFields") or {}
    routes = dict(row.get("fieldRoutes") or {})
    for k in ("title", "company", "location", "workMode", "salary", "postedDate", "description", "requirements"):
        v = jf.get(k)
        if v and not row.get(k):
            row[k] = v if isinstance(v, list) else str(v)[:1600]
            routes[k] = "the page the extension was on"
    if routes:
        row["fieldRoutes"] = routes
    # enrichment from the page text, once, and only when the field is still empty
    if text and not row.get("enrichedAt"):
        _extract_into(row, text, "the capture's own page text")
        row["enrichedAt"] = rec.get("time") or ""
        row["enrichment"] = "the capture's own page text"
    if str(row.get("company") or "").strip() and _flat(row.get("company")) in SITE_NAMES:
        row["company"] = ""          # the host, not an employer
    row.setdefault("requirements", [])
    row["roleFamily"] = row.get("roleFamily") or role_family(row.get("title"))
    row["experienceBand"] = row.get("experienceBand") or experience_band(" ".join([row.get("description") or "", " ".join(row.get("requirements") or [])]))
    row["missing"] = [f for f in ("title", "company", "location", "workMode", "salary", "postedDate", "description") if not row.get(f)]
    return row


def _extract_into(row, text, route):
    """Fill a row from a page's own text, recording which route supplied each field."""
    if not text:
        return row
    routes = dict(row.get("fieldRoutes") or {})
    for label, pat in WORK_MODE:
        if not row.get("workMode") and re.search(pat, text, re.I):
            row["workMode"] = label
            routes["workMode"] = route
    if not row.get("salary"):
        v = _find(SALARY, text)[:80]
        if v:
            row["salary"] = v
            routes["salary"] = route
    if not row.get("postedDate"):
        v = _find(POSTED, text)[:60]
        if v:
            row["postedDate"] = v
            routes["postedDate"] = route
    if not row.get("requirements"):
        v = requirements_from(text)
        if v:
            row["requirements"] = v
            routes["requirements"] = route
    if not row.get("description"):
        row["description"] = describe(text)
        routes["description"] = route
    row["fieldRoutes"] = routes
    return row


def row_from_seen(p, srv=None):
    """A job page the extension read on open, with no application behind it. The row enters the catalogue
    marked `seen`, and stays marked that way until somebody applies."""
    url = canon_url(p.get("url") or "")
    if not url:
        return None
    host = (urlsplit(url).hostname or "").lower()
    if is_skipped(host):
        return None
    text = str(p.get("pageText") or "")[:6000]
    meta = p.get("meta") or {}
    title = (meta.get("jobTitle") or p.get("title") or "").strip()
    title = re.sub(r"\s*[|\-–]\s*(linkedin|naukri|indeed|glassdoor).*$", "", title, flags=re.I).strip()
    if GENERIC_TITLE.match(title or ""):
        title = ""
    if not_a_role(title, meta.get("company")):
        note_rejected(srv, url, title, "the page names a board or a confirmation screen, not one role")
        return None
    now = str(p.get("time") or "")
    row = {"id": job_id_for(url, title, meta.get("company"), p.get("id")), "url": url, "applyUrl": url,
           "source": host, "sourceKind": source_kind(host),
           "title": title[:160], "company": str(meta.get("company") or "")[:120],
           "location": str(meta.get("location") or "")[:120], "entry": "seen",
           "firstSeen": now, "lastSeen": now, "applications": []}
    routes = {}
    for k in ("title", "company", "location"):
        if row.get(k):
            routes[k] = "the page the extension was on"
    row["fieldRoutes"] = routes
    _extract_into(row, text, "the page the extension was on")
    row["roleFamily"] = role_family(row.get("title"))
    row["experienceBand"] = experience_band(" ".join([row.get("description") or "", " ".join(row.get("requirements") or [])]))
    row["missing"] = [f for f in ("title", "company", "location", "workMode", "salary", "postedDate", "description") if not row.get(f)]
    return row


def add_seen(srv, payload):
    """Upsert one job the extension saw. Never overwrites a field that is already known."""
    new = row_from_seen(payload, srv)
    if not new:
        return None
    rows = srv.jread("jobs.json", {}) or {}
    cur = rows.get(new["id"]) or {}
    merged = dict(cur)
    for k, v in new.items():
        if v in ("", [], None, {}):
            continue
        if not merged.get(k):
            merged[k] = v
        elif k == "description" and len(str(v)) > len(str(merged.get(k) or "")):
            # a fuller description is a better one: the 1200-character window used to stop before the requirements,
            # so a job that named his skills further down scored as if it named none of them
            merged[k] = v
    merged.setdefault("entry", "seen")
    merged["applications"] = cur.get("applications") or []
    merged["missing"] = [f for f in ("title", "company", "location", "workMode", "salary", "postedDate", "description") if not merged.get(f)]
    merged["fieldRoutes"] = {**(new.get("fieldRoutes") or {}), **(cur.get("fieldRoutes") or {})}
    rows[new["id"]] = merged
    srv.jwrite("jobs.json", rows)
    return merged


# ---- a correction typed by a person outranks the capture ----
# Whatever the extension read off a page, a staff member looking at the row knows better. Their value is stored
# beside the captures, not in them, and it is applied after every rebuild, so a later re-capture cannot quietly
# put the old value back.
EDIT_FIELDS = ("title", "company", "location", "salary", "url")


def apply_edits(srv, rows):
    edits = srv.jread("job_edits.json", {}) or {}
    if not isinstance(edits, dict):
        return rows
    for jid, e in edits.items():
        row = rows.get(jid)
        if not row or not isinstance(e, dict):
            continue
        fields = e.get("fields") or {}
        for f in EDIT_FIELDS:
            if f in fields:
                row[f] = str(fields.get(f) or "").strip()
        row["edited"] = [f for f in EDIT_FIELDS if f in fields]
        row["editedBy"] = e.get("by") or ""
        row["editedAt"] = e.get("at") or ""
        # the values the board derives from the corrected facts follow them
        if "title" in fields:
            row["displayTitle"] = row.get("title") or (
            "Job not identified from the capture" if (row.get("applications") or row.get("applied")) else slug_title(row.get("url")))
        row["example"] = is_example_row(row, _own_host(srv))
        if "salary" in fields:
            row["salaryParsed"] = salary_parsed(row.get("salary"))
            row["salaryBand"] = salary_band(row)
        if "location" in fields:
            row["country"] = country_of(row.get("location"), row.get("description"))
        if "company" in fields or "title" in fields or "location" in fields:
            row["missing"] = [f for f in (row.get("missing") or []) if not row.get(f)]
    return rows


HIDE_FILE = "job_hidden.json"
BLOCK_FILE = "job_blocked.json"

# the only reasons a job is blocked. A specific reason, never "failed": a person reading the list has to know what to
# do next, and each one names the ask that clears it.
BLOCK_KINDS = {
    "captcha": "this site needs a captcha solved",
    "sign-in": "this site needs you signed in",
    "account-required": "this site needs an account created first",
    "form-undrivable": "this form cannot be driven by the extension",
    "dead-posting": "the posting no longer opens",
    "resume-choice": "which resume should go for this job",
}


def set_blocked(srv, jid, kind, reason="", ask="", by="", url=""):
    """Record that this job could not be taken to an application, and why. The link and the capture stay: the person
    finishes it in a minute, so this is a state, not a failure. The extension knows the page it is standing on, not
    the row's id, so an address is enough to find the row it belongs to."""
    jid = str(jid or "")
    rows = build(srv)
    if (not jid or jid not in rows) and url:
        want = canon_url(url)
        jid = next((k for k, r in rows.items() if want and canon_url(r.get("url") or "") == want), jid)
    if not jid or jid not in rows:
        return {"ok": False, "error": "no job in the catalogue with that id"}
    kind = str(kind or "").strip().lower()
    if kind and kind not in BLOCK_KINDS:
        return {"ok": False, "error": "unknown reason: " + kind + " (one of " + ", ".join(sorted(BLOCK_KINDS)) + ")"}
    blocks = srv.jread(BLOCK_FILE, {}) or {}
    if not isinstance(blocks, dict):
        blocks = {}
    if kind:
        blocks[jid] = {"kind": kind, "reason": (str(reason or "").strip() or BLOCK_KINDS[kind])[:200],
                       "ask": str(ask or "").strip()[:200] or BLOCK_KINDS[kind], "by": str(by or "staff")[:60],
                       "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    else:
        blocks.pop(jid, None)          # cleared: the person finished it
    srv.jwrite(BLOCK_FILE, blocks)
    left = build(srv)
    row = left.get(jid) or {}
    return {"ok": True, "id": jid, "blocked": bool(kind), "state": row.get("state"),
            "url": row.get("url") or rows.get("url"), "title": row.get("title"), "company": row.get("company")}


def needs_you(srv, client=None):
    """The blocked list: every job waiting on a person, with the reason and the link, newest first."""
    rows = build(srv)
    blocks = srv.jread(BLOCK_FILE, {}) or {}
    out = []
    for jid, b in (blocks or {}).items():
        row = rows.get(jid)
        if not row:
            continue
        if client and client not in (row.get("clients") or []) and not any((i or {}).get("clientId") == client for i in row.get("interest") or []):
            continue
        out.append({"id": jid, "title": row.get("title") or "", "company": row.get("company") or "",
                    "location": row.get("location") or "", "url": row.get("url") or row.get("applyUrl") or "",
                    "kind": (b or {}).get("kind") or "", "reason": (b or {}).get("reason") or "",
                    "ask": (b or {}).get("ask") or "", "at": (b or {}).get("at") or "",
                    "by": (b or {}).get("by") or ""})
    out.sort(key=lambda r: r.get("at") or "", reverse=True)
    return out


def set_hidden(srv, jid, hidden=True, why="", by=""):
    """Take a posting off the board without deleting the record. A dead link carrying a score is worse than one row
    fewer, and the capture behind it must stay: this is a flag, not a delete. A person's reason is kept with it."""
    jid = str(jid or "")
    rows = build(srv, include_hidden=True)
    if not jid or jid not in rows:
        return {"ok": False, "error": "no job in the catalogue with that id"}
    flags = srv.jread(HIDE_FILE, {}) or {}
    if not isinstance(flags, dict):
        flags = {}
    if hidden:
        flags[jid] = {"why": str(why or "")[:200], "by": by or "staff",
                      "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
    else:
        flags.pop(jid, None)
    srv.jwrite(HIDE_FILE, flags)
    left = build(srv)
    return {"ok": True, "id": jid, "hidden": hidden, "onBoard": jid in left,
            "row": {"title": rows[jid].get("title"), "company": rows[jid].get("company")}}


def save_edit(srv, jid, fields, by):
    """Write one person's correction and read it back. Returns the row as the board will serve it."""
    import time as _t
    jid = str(jid or "")
    rows = build(srv)
    if not jid or jid not in rows:
        return {"ok": False, "error": "no job in the catalogue with that id"}
    clean = {}
    for f in EDIT_FIELDS:
        if f in (fields or {}):
            v = str(fields.get(f) or "").strip()
            if f == "url" and v and not re.match(r"^https?://", v, re.I):
                return {"ok": False, "error": "the posting address must start with http:// or https://"}
            if f == "title" and not v:
                return {"ok": False, "error": "a role needs a name"}
            clean[f] = v
    if not clean:
        return {"ok": False, "error": "nothing to save"}
    edits = srv.jread("job_edits.json", {}) or {}
    if not isinstance(edits, dict):
        edits = {}
    prev = edits.get(jid) or {}
    merged = dict(prev.get("fields") or {})
    merged.update(clean)
    edits[jid] = {"fields": merged, "by": by or "staff", "at": _t.strftime("%Y-%m-%dT%H:%M:%SZ", _t.gmtime())}
    srv.jwrite("job_edits.json", edits)
    after = build(srv).get(jid) or {}
    got = {f: after.get(f) for f in clean}
    wrong = {f: v for f, v in got.items() if str(v or "") != str(clean[f] or "")}
    if wrong:
        return {"ok": False, "error": "the write did not stick: " + ", ".join(sorted(wrong)), "saved": got}
    return {"ok": True, "id": jid, "saved": got, "row": {"id": jid, "displayTitle": after.get("displayTitle"),
            "company": after.get("company"), "location": after.get("location"), "salary": after.get("salary"),
            "url": after.get("url"), "edited": after.get("edited"), "editedBy": after.get("editedBy"),
            "editedAt": after.get("editedAt")}}


# The board is derived from the whole store: every capture, the seen rows, the intents, the receipts. Rebuilding it
# per request meant reading and decoding the entire store for one page of 25 rows. It is now built once and kept
# until something is written, which is what the store version counts - a capture or a job that changes is picked up
# on the next request, with no timer and nothing to remember to clear.
_BUILD_CACHE = {"version": None, "includeHidden": None, "rows": None}


def build(srv, include_hidden=False):
    """Rebuild every row from the captures, keeping enrichment and the application links."""
    version = getattr(srv, "STORE_VERSION", None)
    if (_BUILD_CACHE["rows"] is not None and _BUILD_CACHE["version"] == version
            and _BUILD_CACHE["includeHidden"] == bool(include_hidden)):
        # one copy per caller: the board's own filter writes to the rows it is given, and a shared row would carry
        # one request's filter into the next
        return {k: dict(v) for k, v in _BUILD_CACHE["rows"].items()}
    old = srv.jread("jobs.json", {}) or {}
    _splits = split_map(srv)
    _split_sources = {str(v.get("from") or "") for v in _splits.values() if isinstance(v, dict)}
    rows = {k: dict(v) for k, v in old.items() if v.get("entry") == "seen" and not (v.get("applications") or [])}
    for rec in srv.jread("captures.json", []) or []:
        _u = canon_url((rec.get("job") or {}).get("url") or rec.get("url") or "")
        _m = rec.get("meta") or {}
        _t = (_m.get("jobTitle") or (rec.get("job") or {}).get("title") or rec.get("title") or "").strip()
        if rec.get("kind") == "job":
            # A job page read on its own is not an application, but when it was filed for a client it is
            # that client's own role to consider, and their board must not lose it to a fit filter.
            cid = rec.get("clientId") or ""
            if cid and cid != "unassigned":
                jid = job_id_for(_u, _t, _m.get("company"), rec.get("id"))
                target = rows.get(jid) or next((r for r in rows.values() if _u and r.get("url") == _u), None)
                if target is not None:
                    lst = target.setdefault("interest", [])
                    if not any((x or {}).get("captureId") == rec.get("id") for x in lst):
                        lst.append({"captureId": rec.get("id"), "clientId": cid, "at": rec.get("time")})
            continue
        _sp = (_splits.get(rec.get("id")) or {})
        # a capture that was split out of a listing row keeps the row the mapping names; every other capture keeps
        # the id row_from_capture gives it, which is the id it has always had. A split capture starts its own row and
        # inherits nothing, and a row that kept some captures while others moved off it forgets the ones that moved,
        # so no application can sit on two rows.
        _jid0 = job_id_for(_u, _t, _m.get("company"), rec.get("id"))
        _ex = None if _sp else old.get(_jid0)
        if _ex and not str(_m.get("company") or "").strip() and rec.get("companyNotRead"):
            # the employer box on this capture was cleared because it held a role or the site's own name: the row
            # must not go on showing the value the capture no longer holds
            _ex = dict(_ex)
            _ex.pop("company", None)
        if _ex and _splits:
            _ex = dict(_ex)
            _ex["applications"] = [a for a in (_ex.get("applications") or [])
                                   if (a or {}).get("captureId") not in _splits]
            if _jid0 in _split_sources:
                # the row that lost captures to a split keeps only what its remaining captures say: it cannot go on
                # wearing the heading of a job that has moved to its own row
                _ex.pop("title", None)
                _ex.pop("company", None)
                _ex.pop("description", None)
        row = row_from_capture(rec, _ex, srv)
        if not row:
            continue
        if _sp:
            row["id"] = _sp.get("jobId") or row["id"]
            row["splitKey"] = "split|" + row["id"]
            row["splitFrom"] = _sp.get("from") or ""
            # the mapping was written from the capture's own page text, so it is the row's own evidence
            if not str(row.get("title") or "").strip() and _sp.get("role"):
                row["title"] = str(_sp.get("role"))[:160]
                row.setdefault("fieldRoutes", {})["title"] = "the posting header in the capture's own page text"
            if not str(row.get("company") or "").strip() and _sp.get("company"):
                row["company"] = str(_sp.get("company"))[:120]
                row.setdefault("fieldRoutes", {})["company"] = "the posting header in the capture's own page text"
        prev = rows.get(row["id"]) or {}
        # a field this product cleared must not come back from the row it was cleared off: the old row kept
        # the employer, and the merge below treats an empty value as "nothing new" and would restore it
        cleared = [str(x) for x in (rec.get("sfCleared") or [])]
        if "company" in cleared:
            prev = {k: v for k, v in prev.items() if k != "company"}
            row["company"] = ""
        if "jobName" in cleared:
            prev = {k: v for k, v in prev.items() if k != "title"}
        merged = {**prev, **{k: v for k, v in row.items() if v not in ("", [], None)}}
        merged.setdefault("applications", [])
        if not any((a or {}).get("captureId") == rec.get("id") for a in merged["applications"]):
            if rec.get("duplicateOf"):
                # a later step of an application already on this row: it is part of that application's timeline, not
                # a second application. Nothing is dropped - the step keeps its capture and its receipt on the row.
                merged.setdefault("steps", []).append({"captureId": rec.get("id"), "clientId": rec.get("clientId"),
                                                       "time": rec.get("time"), "stepOf": rec.get("duplicateOf")})
            else:
                merged["applications"].append({"captureId": rec.get("id"), "clientId": rec.get("clientId"), "time": rec.get("time"),
                                               "kind": rec.get("kind"), "unconfirmed": bool(rec.get("unconfirmed")),
                     "by": rec.get("by") or ""})
        rows[row["id"]] = merged
    # the Apply presses: a row that was only ever opened to apply must say so, and a row that later got a
    # real capture replaces that line with the application itself. One row either way.
    intents = srv.jread("job_intents.json", []) or []
    by_job = {}
    for it in intents if isinstance(intents, list) else []:
        if not isinstance(it, dict):
            continue
        key = it.get("jobId") or ""
        if key not in rows and it.get("url"):
            key = job_id(it.get("url"))
        if key in rows:
            by_job.setdefault(key, []).append(it)
    for jid, its in by_job.items():
        row = rows[jid]
        row["intents"] = sorted(its, key=lambda x: str(x.get("at") or ""))
        row["wentToApply"] = True
    # receipts, by capture
    # the canonical number per capture: the oldest record, the same rule the record page and the PDF use, so a
    # number cannot read one way in the catalogue and another way on the client's own record
    try:
        bycap = {cid: (rec or {}).get("receiptNo") or "" for cid, rec in (srv.receipt_index()[0] or {}).items()}
    except Exception:
        receipts = srv.jread("receipts.json", {}) or {}
        rows = [r for r in (receipts.values() if isinstance(receipts, dict) else receipts) if isinstance(r, dict) and r.get("captureId")]
        rows.sort(key=lambda r: (str(r.get("createdAt") or ""), str(r.get("id") or "")))
        bycap = {}
        for r in rows:
            bycap.setdefault(r["captureId"], r.get("receiptNo") or "")
    for row in rows.values():
        for a in row.get("applications", []):
            a["receiptNo"] = bycap.get(a.get("captureId") or "", "")
        if row.get("title") and row.get("company"):
            t = re.sub(r"\s*[|\-–]\s*%s\s*$" % re.escape(str(row["company"]).strip()), "", str(row["title"]), flags=re.I).strip()
            if t:
                row["title"] = t
        # "Careers" is the site's own name, not a role: after trimming the company the remainder may be generic
        if GENERIC_TITLE.match(str(row.get("title") or "").strip()):
            row["title"] = ""
        if row.get("salary") and not re.search(r"\d", str(row["salary"])):
            row["salary"] = ""      # a stored fragment from an older, looser rule is not pay
        row["applicationCount"] = len(row.get("applications") or [])
        row["applied"] = row["applicationCount"] > 0
        row["shortlisted"] = any((a.get("captureId") in _shortlisted_ids(srv)) for a in row.get("applications") or [])
        loc = str(row.get("location") or "").strip().rstrip(",")
        loc = re.sub(r",\s*(IN|US|GB|AE|SG|CA|AU|DE|NL|FR|ES|CH|SE|IE|NZ|JP)\s*$", "", loc, flags=re.I)
        if re.match(r"^(in[- ]person|on[- ]?site|remote|hybrid|work from home|wfh)$", loc.strip(), re.I):
            # "In person" is how the job is worked, not where it is. A card must never show it as a place.
            row["workMode"] = row.get("workMode") or loc.strip().lower().replace("in person", "on-site")
            loc = ""
        row["location"] = loc
        row["country"] = row.get("country") or country_of(row.get("location"), row.get("description"))
        row["salaryParsed"] = salary_parsed(row.get("salary"))
        if row["salaryParsed"] and not re.search(r"[1-9]", str(row["salaryParsed"].get("label") or "")):
            row["salaryParsed"] = None          # "₹0" is not a pay band, and a card must not show one
        if row["salaryParsed"]:
            # a bare "INR 3" is a fragment the page cut off, not pay. Keep it only when the amount stands on
            # its own (a thousand or more) or the string names a period the reader can trust.
            stxt = str(row.get("salary") or "").lower()
            if row["salaryParsed"]["amount"] < 1000 and not re.search(r"month|year|annum|lpa|lakh|per |/|hour|hr|day|week|\bk\b", stxt):
                row["salaryParsed"] = None
        row["salaryBand"] = salary_band(row)
        row["postedIso"] = row.get("postedIso") or posted_iso(row)
        row["entry"] = "applied" if row["applied"] else "seen"
        row["state"] = state_of(row)
        if not row["applied"] and row.get("intents"):
            # they went to apply and nothing came back: say that, and let staff chase it
            row["state"] = "went-to-apply"
        row["displayTitle"] = row.get("title") or (
            "Job not identified from the capture" if (row.get("applications") or row.get("applied")) else slug_title(row.get("url")))
        row["example"] = is_example_row(row, _own_host(srv))
        if row.get("company") and company_is_the_site(row.get("company"), row.get("url")):
            fixed = employer_from_site(row.get("url"), row.get("company"))
            if fixed:
                row["company"], row["companyFrom"] = fixed, "the site's own name, corroborated by the page and the domain"
            else:
                row["companyReadAsSite"] = row.get("company")
                row["company"] = ""
        if company_is_a_role(row.get("company"), row.get("title")):
            # the page's role title was read into the company box: keep the row, say the employer is not recorded
            row["companyReadAsRole"] = row.get("company")
            row["company"] = ""
        row["clients"] = sorted({a.get("clientId") for a in row.get("applications") or [] if a.get("clientId")})
        row["consultants"] = sorted({a.get("by") for a in row.get("applications") or [] if a.get("by")})
        # where the row came from, tagged so another feed (a Salesforce export, say) can be added as one
        # more source into these same rows instead of becoming a second list
        if not row.get("sourceTag"):
            row["sourceTag"] = "career page" if row.get("enrichment") or (row.get("fieldRoutes") or {}).get("description") else (
                "extension" if row.get("applications") or row.get("entry") == "seen" else "unknown")
    # the same role at the same company from the same site is one row, however often it was opened or captured:
    # keep the earliest, merge the rest into it, and carry the strongest state
    groups = {}
    for jid, row in list(rows.items()):
        k = _dedupe_key(row)
        if k.strip("|"):
            groups.setdefault(k, []).append(jid)
    for k, ids in groups.items():
        if len(ids) < 2:
            continue
        ids.sort(key=lambda i: str(rows[i].get("firstSeen") or ""))
        keep = rows[ids[0]]
        for other in ids[1:]:
            o = rows.pop(other, None) or {}
            for a in o.get("applications") or []:
                if not any((x or {}).get("captureId") == a.get("captureId") for x in keep.get("applications") or []):
                    keep.setdefault("applications", []).append(a)
            keep["mergedFrom"] = (keep.get("mergedFrom") or []) + [other] + (o.get("mergedFrom") or [])
            keep["capturesAbsorbed"] = len(keep["mergedFrom"]) + 1
            for f in ("title", "company", "location", "workMode", "salary", "postedDate", "description"):
                if not keep.get(f) and o.get(f):
                    keep[f] = o[f]
                    keep.setdefault("fieldRoutes", {})[f] = (o.get("fieldRoutes") or {}).get(f, "a merged duplicate")
            if STATE_ORDER.get(o.get("state") or "", 0) > STATE_ORDER.get(keep.get("state") or "", 0):
                keep["state"] = o["state"]
    # a person's correction is applied after everything the capture and the enrichment decided, so it wins
    rows = apply_edits(srv, rows)
    # merging moved applications onto the row it kept, so what the row says about itself is recomputed here,
    # after the merge: otherwise a merged row reports "applied" while carrying no application of its own
    for row in rows.values():
        row["applicationCount"] = len(row.get("applications") or [])
        row["applied"] = row["applicationCount"] > 0
        if not str(row.get("title") or "").strip() and row["applicationCount"] > 1:
            # one row holding several applications that name no job cannot claim one of their employers either
            row["company"] = ""
            row["displayTitle"] = "Job not identified from the capture"
        row["clients"] = sorted({a.get("clientId") for a in row.get("applications") or [] if a.get("clientId")})
        row["consultants"] = sorted({a.get("by") for a in row.get("applications") or [] if a.get("by")})
        row["entry"] = "applied" if row["applied"] else "seen"
        row["state"] = state_of(row)
        if not row["applied"] and row.get("intents"):
            row["state"] = "went-to-apply"
    # a row that is not a posting never enters the catalogue; it stays a capture, which is where it belongs
    for jid, row in list(rows.items()):
        ok_job, why = is_job_page(row)
        if not ok_job:
            row["notAJob"] = why
    # a job that could not be taken to an application carries its reason on the row, so the board can say what is
    # waiting on a person instead of showing it as an application that went out
    blocks = srv.jread(BLOCK_FILE, {}) or {}
    if isinstance(blocks, dict):
        for jid, b in blocks.items():
            if jid in rows and isinstance(b, dict):
                rows[jid]["blocked"] = b
                rows[jid]["state"] = "blocked"
    # a posting taken off the board is gone from every list, and the flag survives every rebuild
    hidden = srv.jread(HIDE_FILE, {}) or {}
    if isinstance(hidden, dict) and not include_hidden:
        for jid in list(rows):
            if jid in hidden:
                rows.pop(jid, None)
    _BUILD_CACHE.update({"version": version, "includeHidden": bool(include_hidden),
                         "rows": {k: dict(v) for k, v in rows.items()}})
    return rows


def split_plan(srv, from_id):
    """What splitting one listing row into the jobs its captures actually name would produce. Nothing is written."""
    import server as _srv
    rows = build(srv)
    row = rows.get(from_id)
    if not row:
        return {"error": "no such row: " + str(from_id)}
    host = (urlsplit(str(row.get("url") or "")).hostname or "").lower()
    out = {"from": from_id, "url": row.get("url") or "", "rows": []}
    caps = {c.get("id"): c for c in (srv.jread("captures.json", []) or [])}
    for a in row.get("applications") or []:
        c = caps.get(a.get("captureId")) or {}
        text = " ".join([str((c.get("job") or {}).get("pageText") or ""), str(c.get("pageText") or "")])
        role, comp, why, ev = _srv.posting_header_facts(text)
        m = c.get("meta") or {}
        role = role or str(m.get("jobTitle") or "").strip()
        comp = comp or str(m.get("company") or "").strip()
        if role and comp:
            jid = "job-" + hashlib.sha1(("split|" + _flat(role) + "|" + _flat(comp) + "|" + host).encode("utf-8")).hexdigest()[:12]
            out["rows"].append({"captureId": a.get("captureId"), "clientId": a.get("clientId"), "jobId": jid,
                                "role": role, "company": comp, "evidence": ev, "why": why or "role and employer already on the capture"})
        else:
            out["rows"].append({"captureId": a.get("captureId"), "clientId": a.get("clientId"), "jobId": "",
                                "role": "", "company": "", "evidence": ev, "why": why or "the capture holds no role"})
    out["split"] = [r for r in out["rows"] if r["jobId"]]
    out["stay"] = [r for r in out["rows"] if not r["jobId"]]
    return out


def split_apply(srv, from_id, run="split"):
    """Write the mapping the plan describes, so the captures on that row become the rows their own text names and
    the ones that name nothing stay together on the old row. Every entry is kept with where it came from."""
    plan = split_plan(srv, from_id)
    if plan.get("error"):
        return plan
    d = srv.jread(SPLIT_FILE, {}) or {}
    if not isinstance(d, dict):
        d = {}
    splits = d.get("splits") if isinstance(d.get("splits"), dict) else {}
    now = time.strftime("%Y-%m-%dT%H:%M:%S%z")
    for r in plan["split"]:
        splits[r["captureId"]] = {"jobId": r["jobId"], "role": r["role"], "company": r["company"],
                                  "from": from_id, "at": now, "by": run, "evidence": r.get("evidence") or []}
    d["splits"] = splits
    d.setdefault("history", []).append({"at": now, "from": from_id, "run": run,
                                        "split": [r["captureId"] for r in plan["split"]],
                                        "stayed": [r["captureId"] for r in plan["stay"]]})
    srv.jwrite(SPLIT_FILE, d)
    return {"ok": True, "written": len(plan["split"]), "plan": plan}


def refresh(srv):
    rows = build(srv)
    srv.jwrite("jobs.json", rows)
    # the rows just written are the rows the next reader needs: keep them rather than rebuild them on the next
    # request, because this write is the one that would have invalidated them
    _BUILD_CACHE.update({"version": getattr(srv, "STORE_VERSION", None), "includeHidden": False,
                         "rows": {k: dict(v) for k, v in rows.items()}})
    return rows


def fit_for(prof):
    """What a client's catalogue is filtered by: the family of the role they want, the level their resume
    shows, and the country they are looking in. An empty family means the catalogue cannot be fitted at
    all, so nothing is shown rather than everything."""
    prof = prof or {}
    return {"family": role_family(prof.get("targetRole") or ""),
            "band": experience_band(prof.get("resume") or ""),
            "country": str(prof.get("targetCountry") or "").strip()}


def search(rows, params, client=None, skin="staff", fit=None):
    """The catalogue, filtered. Every filter is optional and an absent field never matches a filter
    that asks for it: a job whose location was never shown is not silently listed under every city."""
    def one(k, default=""):
        v = params.get(k) or []
        return (v[0] if isinstance(v, list) and v else default) or default
    want_id = one("id").strip()
    q = one("q").strip().lower()
    loc = one("loc").strip().lower()
    co = one("co").strip().lower()
    fam = one("fam").strip().lower()
    band = one("band").strip().lower()
    src = one("src").strip().lower()
    applied = one("applied").strip().lower()
    country = one("country").strip()
    city = one("city").strip().lower()
    mode = one("mode").strip().lower()
    sal = one("salary").strip().lower()
    since = one("since").strip().lower()
    state = one("state").strip().lower()
    out = []
    for row in rows.values():
        if want_id and row.get("id") != want_id:
            continue
        if client and skin != "client" and client not in (row.get("clients") or []) \
                and not any((i or {}).get("clientId") == client for i in row.get("interest") or []):
            continue
        if skin == "client":
            # A client sees the jobs that fit them, not their own applications and never the whole book:
            # the roles in their family, at their level, in their country, each with a company and a place
            # named. A demo posting is not one of them: a stand-in vacancy on a client's screen is a claim
            # about the market that nobody made.
            fit = fit or {}
            if row.get("example"):
                continue
            # a role filed for this client and not yet applied to is theirs: no family, level or country
            # filter may hide it. Their applied roles are their record, and live on My applications.
            mine = bool(client) and any((i or {}).get("clientId") == client for i in row.get("interest") or [])
            if not mine and (not fit.get("family") or (row.get("roleFamily") or "") != fit["family"]):
                continue
            # a posting that never states a level cannot be shown to be outside the client's level, so it is
            # not dropped for it; one that states a different level is
            if not mine:
                if fit.get("band") and (row.get("experienceBand") or "") and row["experienceBand"] != fit["band"]:
                    continue
                if fit.get("country") and (row.get("country") or "").lower() != fit["country"].lower():
                    continue
            # a card must name the role, who is hiring and where, whoever the row belongs to
            if not (row.get("title") or "").strip() or not (row.get("company") or "").strip() \
                    or not (row.get("location") or "").strip():
                continue
        if q:
            hay = " ".join([row.get("title") or "", row.get("company") or "", row.get("location") or "",
                            row.get("description") or "", " ".join(row.get("requirements") or [])]).lower()
            if q not in hay:
                continue
        if loc and loc not in (row.get("location") or "").lower():
            continue
        if co and co not in (row.get("company") or "").lower():
            continue
        if fam and fam != (row.get("roleFamily") or ""):
            continue
        if band and band != (row.get("experienceBand") or ""):
            continue
        if src and src != (row.get("source") or "").lower() and src != (row.get("sourceKind") or "").lower():
            continue
        if applied == "yes" and not row.get("applied"):
            continue
        if applied == "no" and row.get("applied"):
            continue
        if country and (row.get("country") or "") != country:
            continue
        if city and city not in (row.get("location") or "").lower():
            continue
        if mode and (row.get("workMode") or "").lower() != mode:
            continue
        if sal and (row.get("salaryBand") or "") != sal:
            continue
        if state and (row.get("state") or "") != state:
            continue
        if since:
            import datetime
            iso = row.get("postedIso") or ""
            days = {"24h": 1, "7d": 7, "30d": 30}.get(since)
            if days is None:
                continue
            if not iso:
                continue          # a posting with no date cannot honestly match "posted within"
            try:
                dt = datetime.datetime.strptime(iso[:10], "%Y-%m-%d")
            except ValueError:
                continue
            if (datetime.datetime.utcnow() - dt).days > days:
                continue
        if skin == "client" and client:
            # a client sees the whole board, but only their own applications on it: another client's
            # application is not theirs to read, and a count of them would leak that it exists
            row = dict(row)
            mine = [a for a in (row.get("applications") or []) if a.get("clientId") == client]
            row["applications"] = mine
            row["applicationCount"] = len(mine)
            row["applied"] = bool(mine)
            row["shortlisted"] = bool(row.get("shortlisted")) and any(a.get("clientId") == client for a in (rows.get(row["id"], {}).get("applications") or []))
            # the same goes for every other per-person list on the row: other clients' ids, their apply intents,
            # interest and steps, and the consultants who worked the job are not this client's to read
            for k in ("intents", "interest", "steps"):
                row[k] = [x for x in (row.get(k) or []) if (x or {}).get("clientId") == client]
            row["clients"] = [client] if mine else []
            row["consultants"] = []
            row.pop("mergedFrom", None)
            row["state"] = state_of(row)
            row["mine"] = bool(mine)
        row["experienceAsked"] = row.get("experienceAsked") or experience_asked(row)
        out.append(row)
    out.sort(key=lambda r: (str(r.get("lastSeen") or ""), r.get("applicationCount") or 0), reverse=True)
    try:
        page = max(1, int(one("page", "1")))
        size = min(200, max(1, int(one("size", "25"))))
    except ValueError:
        page, size = 1, 25
    total = len(out)
    return {"total": total, "page": page, "size": size, "pages": max(1, (total + size - 1) // size),
            "skin": skin,
            "jobs": out[(page - 1) * size: page * size],
            # a client's filters are counted from the rows they are allowed to see: the shape of the whole
            # book (how many postings exist, which employers, which sources) is not theirs to read
            "facets": facets({r["id"]: r for r in out} if skin == "client" else rows)}


def facets(rows):
    """Counts for the rail and the filters, so a page never offers a filter that matches nothing."""
    fam = {}
    for r in rows.values():
        f = r.get("roleFamily") or "other"
        fam[f] = fam.get(f, 0) + 1
    cities = {}
    for r in rows.values():
        c = (r.get("location") or "").strip()
        if c:
            cities.setdefault(r.get("country") or "unknown", set()).add(c)
    return {
        "families": fam,
        "familyOrder": [f for f, _ in FAMILIES] + ["other"],
        "countries": sorted({r.get("country") for r in rows.values() if r.get("country")}),
        "cities": {k: sorted(v) for k, v in cities.items()},
        "modes": sorted({r.get("workMode") for r in rows.values() if r.get("workMode")}),
        "bands": sorted({r.get("experienceBand") for r in rows.values() if r.get("experienceBand")}),
        "salaryBands": [label for _, _, label in SALARY_BANDS if any(r.get("salaryBand") == label for r in rows.values())],
        "sources": sorted({r.get("source") for r in rows.values() if r.get("source")}),
        "states": sorted({r.get("state") for r in rows.values() if r.get("state")}),
        "companies": sorted({r.get("company") for r in rows.values() if r.get("company")}),
        "total": len(rows),
    }

# ---- what is a job posting, and what only looks like one ----
# A capture lands on all sorts of pages. These are never a role: a chat, a search, a mailbox, a home page, a
# generic careers index. The extension decides at capture time and the server applies the same rule to what is
# already stored, so the catalogue holds jobs rather than everything anybody opened.
NOT_JOB_HOSTS = ("chatgpt.com", "chat.openai.com", "gemini.google.com", "claude.ai", "copilot.microsoft.com",
                 "google.com", "bing.com", "duckduckgo.com", "mail.google.com", "outlook.com", "mail.yahoo.com",
                 "web.whatsapp.com", "youtube.com", "facebook.com", "instagram.com", "x.com", "twitter.com")
NOT_JOB_PATH = re.compile(r"(^/search|/search\b|^/$|^/feed|/inbox|/mail|/home$|^/jobs/?$|^/careers/?$|^/job/?$)", re.I)
JOB_SIGNAL = re.compile(r"(responsibilit|requirements|qualifications|what you.ll do|about the role|job description|"
                        r"years? of experience|apply (now|for this)|easy apply)", re.I)
# a browser's own notice, saved as if it were the page: never a role, even when an application sits behind it
NOT_JOB_TITLE = re.compile(r"(no longer supported|page not found|access denied|just a moment|attention required|"
                           r"are you a robot|enable javascript|verify you are human|too many requests|"
                           r"\b40[134]\b|\b50[023]\b|this site can.t be reached|sorry,)", re.I)


def is_job_page(row):
    """(is a job, why not). A role needs the page to read like a posting: the site is a job site with a job-ish
    address, or the page text carries a posting's own sections. A title alone is never enough."""
    host = (row.get("source") or "").lower()
    try:
        path = urlsplit(row.get("url") or "").path or "/"
    except ValueError:
        path = "/"
    if any(host == h or host.endswith("." + h) for h in NOT_JOB_HOSTS):
        return False, "not a job site: " + (host or "unknown")
    name = str(row.get("title") or row.get("displayTitle") or "")
    if name and NOT_JOB_TITLE.search(name):
        return False, "the page title is a browser notice, not a role: " + name[:60]
    if NOT_JOB_PATH.search(path) and not re.search(r"/(job|jobs|career|careers)/[^/]+", path, re.I):
        return False, "not a posting address: " + path[:60]
    # a step of an application form that does not even say which role it was for identifies no job, and is
    # not shown as one: the application stays on the client's record and in the evidence sheet, but a row
    # called nothing at all is not a job on a jobs board
    if APPLY_STEP.search(canon_url(row.get("url") or "")) and not _role_key(row):
        return False, "an application-form step that does not name the job"
    # an application is proof the page was a posting: nobody applies from a chat window or a search page.
    # The text test below is for rows nobody applied to, where a title alone proves nothing.
    if row.get("applied"):
        return True, ""
    text = " ".join([str(row.get("description") or ""), " ".join(row.get("requirements") or [])])
    if len(text.strip()) < 60:
        return False, "the page did not carry a posting's text"
    if not JOB_SIGNAL.search(text):
        return False, "no posting sections on the page"
    return True, ""


def _flat(x):
    return re.sub(r"[^a-z0-9]+", " ", str(x or "").lower()).strip()


# an application-form step is not a posting: Indeed's smartapply, and the equivalent on other ATSs, puts a
# different address on every screen of the same application, so the address there says nothing about the job
APPLY_STEP = re.compile(r"(/indeedapply/|/application/|/applications/|/apply/|/apply$|/apply\?|smartapply\.|"
                        r"/candidate/|/applied/)", re.I)


# The name of the site is not the name of the employer. The capture puts the host it was on into the company
# field when the page never named a company, so "Smartapply" and "Indeed" arrive as employers and would make
# every application on that site look like one job.
SITE_NAMES = {"smartapply", "indeed", "linkedin", "naukri", "naukrigulf", "glassdoor", "careers", "jobs",
              "apply", "applygateway", "workday", "taleo", "smartrecruiters", "teamtailor", "csod",
              "trakstar", "keka", "peoplebank", "successfactors", "myworkdayjobs", "hire"}

# A step of the application form is not a role either.
FORM_NOISE = re.compile(r"^(review the contents of this job application|review your application|"
                        r"application (?:submitted|received|sent|complete)|post[- ]?apply|thank you\b.*|"
                        r"success\b.*|.*\bmodule|.*-module)$", re.I)


def _company_key(row):
    """The employer, or empty when the field only holds the site's own name."""
    c = _flat(row.get("company"))
    if not c or c in SITE_NAMES:
        return ""
    return c


def _role_key(row):
    """The role, or empty when the field only holds a form step or a site's generic heading."""
    t = str(row.get("title") or "").strip()
    if not t or FORM_NOISE.match(t) or GENERIC_TITLE.match(t):
        return ""
    return _flat(t)


def _dedupe_key(row):
    """Identity is the posting: one normalised posting address is one job. An application-form step never
    identifies a posting, so those rows fall back to role, company and site - the same three, one job.

    A form step that names no role identifies nothing at all, and gets no key: it stays its own row rather
    than being swept into a pile with every other nameless step on the same site. That pile is what put 68
    applications on one row and made the board's count a lie in the other direction."""
    if row.get("splitKey"):
        return str(row["splitKey"])     # a row a person has split out of a listing keeps its own identity
    u = canon_url(row.get("url") or "")
    if u and not APPLY_STEP.search(u):
        return "url|" + u
    role = _role_key(row)
    if not role:
        return ""
    return "|".join([role, _company_key(row), (row.get("source") or "").lower()])


STATE_ORDER = {"shortlisted": 4, "applied": 3, "blocked": 3, "went-to-apply": 2, "seen": 1}
