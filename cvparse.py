"""Read a CV (PDF) into the fields the Create-client form needs.

Rules this module follows:
  * It never guesses. A field it cannot support from the CV's own text comes
    back as None with a reason, and the caller marks it as needing the candidate.
  * Every value it does return carries the line it came from, so the staff
    member can check it against the CV in one glance.
  * No model call. Pure rules, so the evidence sheet can honestly record
    "0 calls, no model used" for every account created this way.

Text extraction tries pypdf, then pdfminer.six, then the pdftotext binary.
If the PDF has no text layer (a scan), extraction returns "" and the caller
must say so rather than inventing anything.
"""

from __future__ import annotations

import io
import re
import shutil
import subprocess

# ---------------------------------------------------------------- text layer
#
# A PDF can be read several ways and the readings disagree: pypdf follows the
# content stream, pdftotext -layout keeps the visual columns, and a two-column
# CV comes out as two columns mashed onto one line unless they are split apart
# first. So every reading is parsed and the one that loses the least is kept.
# No reading invents a field: they all go through the same parser, which only
# reports what the text supports.

def _pdftotext(pdf_bytes: bytes, layout: bool) -> str:
    if not shutil.which("pdftotext"):
        return ""
    try:
        args = ["pdftotext"] + (["-layout"] if layout else []) + ["-", "-"]
        out = subprocess.run(args, input=pdf_bytes, capture_output=True, timeout=30)
        return out.stdout.decode("utf-8", "ignore")
    except Exception:
        return ""


def _pages_of(text: str) -> int:
    parts = [p for p in text.split("\f") if p.strip()]
    return max(1, len(parts)) if text.strip() else 0


def _uncolumn(text: str) -> str:
    """Split a layout reading into its columns, so each column reads in order."""
    cells_by_col = {}
    for line in text.splitlines():
        if not line.strip():
            continue
        for i, cell in enumerate(part.strip() for part in re.split(r"\s{2,}", line.strip())):
            if cell:
                cells_by_col.setdefault(i, []).append(cell)
    if len(cells_by_col) < 2:
        return text
    return "\n".join("\n".join(v) for _, v in sorted(cells_by_col.items()))


def _score(parsed: dict) -> float:
    """How much of a CV this reading recovered. Used only to choose a reading."""
    f = parsed["fields"]
    score = 0.0
    score += 4 if f["name"]["value"] else 0
    score += 4 if f["email"]["value"] else 0
    score += 2 if f["phone"]["value"] else 0
    role = f["targetRole"]["value"] or ""
    if role:
        score += 3 if ROLE_WORD_RE.search(role) else -2
    score += 2 if f["targetCountry"]["value"] else 0
    score += min(len(f["skills"]["value"]), 12) * 0.35
    for e in parsed["employers"]:
        if e["title"] and e["start"]:
            score += 2.5 if ROLE_WORD_RE.search(e["title"]) else 1.0
    score += 1.0 * len(parsed["education"])
    return score


def candidates(pdf_bytes: bytes) -> list:
    """Every (how, text) reading of the PDF worth parsing, best library first."""
    out = []
    try:
        from pypdf import PdfReader  # type: ignore
        reader = PdfReader(io.BytesIO(pdf_bytes))
        text = "\n".join((page.extract_text() or "") for page in reader.pages)
        if text.strip():
            out.append(("pypdf", text))
    except Exception:
        pass
    try:
        from pdfminer.high_level import extract_text as pm_extract  # type: ignore
        text = pm_extract(io.BytesIO(pdf_bytes)) or ""
        if text.strip():
            out.append(("pdfminer", text))
    except Exception:
        pass
    plain = _pdftotext(pdf_bytes, layout=False)
    if plain.strip():
        out.append(("pdftotext", plain))
    layout = _pdftotext(pdf_bytes, layout=True)
    if layout.strip():
        out.append(("pdftotext -layout", layout))
        uncol = _uncolumn(layout)
        if uncol != layout:
            out.append(("pdftotext -layout, columns split", uncol))
    return out


def read_cv(pdf_bytes: bytes) -> dict:
    """The reading of this PDF that recovers the most, plus its parse."""
    cands = candidates(pdf_bytes)
    if not cands:
        return {"text": "", "how": "no text layer", "pages": 0, "parsed": parse_cv("")}
    best = None
    for how, text in cands:
        parsed = parse_cv(text)
        score = _score(parsed)
        if best is None or score > best[0]:
            best = (score, how, text, parsed)
    _, how, text, parsed = best
    return {"text": text, "how": how, "pages": _pages_of(text), "parsed": parsed}


def extract_text(pdf_bytes: bytes):
    """Kept for callers that only want text: the best reading, its name, page count."""
    r = read_cv(pdf_bytes)
    return r["text"], r["how"], r["pages"]


# ---------------------------------------------------------------- primitives

MONTHS = {
    "jan": 1, "feb": 2, "mar": 3, "apr": 4, "may": 5, "jun": 6,
    "jul": 7, "aug": 8, "sep": 9, "sept": 9, "oct": 10, "nov": 11, "dec": 12,
}
MONTH_RE = r"(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*"
DATE = rf"(?:{MONTH_RE}\.?\s*\d{{4}}|\d{{4}}|\d{{1,2}}/\d{{4}})"
RANGE_RE = re.compile(
    rf"(?P<start>{DATE})\s*(?:-|–|—|to|until)\s*(?P<end>{DATE}|present|current|till date|ongoing)",
    re.I,
)
EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")
PHONE_RE = re.compile(r"(?:\+?\d{1,3}[\s\-.]?)?(?:\(?\d{2,5}\)?[\s\-.]?)?\d{3}[\s\-.]?\d{3,4}")
LINKEDIN_RE = re.compile(r"(?:https?://)?(?:www\.)?linkedin\.com/[A-Za-z0-9\-_/%.]+", re.I)
GITHUB_RE = re.compile(r"(?:https?://)?(?:www\.)?github\.com/[A-Za-z0-9\-_/%.]+", re.I)

HEADINGS = {
    "profile", "summary", "professional summary", "objective", "about",
    "work experience", "experience", "professional experience", "employment",
    "employment history", "work history", "career history", "career summary",
    "independent projects", "projects", "personal projects", "skills",
    "technical skills", "core skills", "key skills", "education",
    "academic background", "academics", "qualifications", "certifications",
    "certificates", "courses", "achievements", "awards", "languages",
    "interests", "hobbies", "references", "publications", "volunteering",
    "declaration", "personal details", "contact", "contact details",
    "curriculum vitae", "resume", "resumé", "cv",
}
SKILL_HEADINGS = {"skills", "technical skills", "core skills", "key skills",
                  "skills & tools", "skills and tools", "technologies"}
EDU_HEADINGS = {"education", "academic background", "academics",
                "qualifications", "educational qualifications"}
WORK_HEADINGS = {"work experience", "experience", "professional experience",
                 "employment", "employment history", "work history",
                 "career history", "professional background"}
COUNTRIES = [
    "India", "United States", "USA", "United Kingdom", "UK", "UAE",
    "United Arab Emirates", "Saudi Arabia", "Qatar", "Oman", "Kuwait",
    "Bahrain", "Singapore", "Malaysia", "Canada", "Australia", "Germany",
    "Netherlands", "Ireland", "New Zealand", "South Africa", "Kenya",
    "Nigeria", "Egypt", "Philippines", "Indonesia", "Vietnam", "Thailand",
    "Japan", "China", "Switzerland", "France", "Spain", "Italy", "Poland",
    "Portugal", "Sweden", "Norway", "Denmark", "Finland", "Belgium",
    "Austria", "Czech Republic", "Romania", "Turkey", "Israel", "Pakistan",
    "Bangladesh", "Sri Lanka", "Nepal", "Brazil", "Mexico", "Argentina",
    "Chile", "Colombia", "Peru",
]

def _clean(line: str) -> str:
    return re.sub(r"[ \t\u00a0]+", " ", line).strip()

def _is_heading(line: str) -> bool:
    core = re.sub(r"[^a-z& ]", "", line.lower()).strip()
    return core in HEADINGS and len(line) <= 40

def _split_head(head: str) -> tuple[str, str]:
    """'Associate Product Manager, Darwinbox' -> (title, company)."""
    head = head.strip(" ,|-–—")
    if not head:
        return "", ""
    if "," in head:
        title, company = [p.strip() for p in head.split(",", 1)]
        return title, company
    m = re.search(r"\s+at\s+", head, re.I)
    if m:
        return head[: m.start()].strip(), head[m.end():].strip()
    return head, ""


def _looks_like_name(line: str) -> bool:
    if not line or len(line) > 60:
        return False
    if any(ch.isdigit() for ch in line) or "@" in line or "|" in line or ":" in line:
        return False
    words = line.split()
    if not 2 <= len(words) <= 5:
        return False
    if _is_heading(line):
        return False
    if not all(re.fullmatch(r"[A-Za-z][A-Za-z.'\-]*", w) for w in words):
        return False
    letters = [c for c in line if c.isalpha()]
    if not letters:
        return False
    # A name is usually ALL CAPS or Title Case; a sentence is neither.
    upper_ratio = sum(c.isupper() for c in letters) / len(letters)
    return upper_ratio > 0.7 or all(w[0].isupper() for w in words)

def _sections(lines: list[str]) -> list[tuple[str, int]]:
    """Return (heading, line_index) for every heading found."""
    out = []
    for i, line in enumerate(lines):
        if _is_heading(line):
            out.append((re.sub(r"[^a-z& ]", "", line.lower()).strip(), i))
    return out

def _section_body(lines: list[str], heads: set[str], all_heads: list[tuple[str, int]]) -> list[str]:
    """Lines under the first heading in `heads`, up to the next heading."""
    for name, idx in all_heads:
        if name in heads:
            end = len(lines)
            for other, oidx in all_heads:
                if oidx > idx:
                    end = oidx
                    break
            return lines[idx + 1:end]
    return []

def _trim(line: str, value: str = "", width: int = 110) -> str:
    """Keep the evidence to one readable line, centred on the value."""
    line = _clean(line)
    if len(line) <= width:
        return line
    if value and value in line:
        i = line.index(value)
        start = max(0, i - (width - len(value)) // 2)
        out = line[start:start + width]
        return ("\u2026" if start else "") + out.strip() + ("\u2026" if start + width < len(line) else "")
    return line[:width].rstrip() + "\u2026"


def _trim_body(body: list[str], skills: bool) -> list[str]:
    """A section ends where the next section's content starts. In a PDF whose
    columns were split apart, that boundary can be a job entry rather than a
    heading, so stop at the first line that is plainly one."""
    out = []
    for line in body:
        if skills and RANGE_RE.search(line):
            break
        if ROLE_WORD_RE.search(line) and "," in line and len(line) > 25 \
                and "|" not in line and not EDU_LINE_RE.search(line):
            break
        out.append(line)
    return out


def _country_in(text: str) -> str | None:
    for country in sorted(COUNTRIES, key=len, reverse=True):
        if re.search(rf"\b{re.escape(country)}\b", text, re.I):
            return country
    return None

def _extend_phone(line: str, m) -> str:
    """The regex stops at the last group it can prove; a number written "+91 90000 00001" keeps its tail.
    Extend to the end of the run of digits and separators, then let the normaliser judge the length."""
    s, e = m.start(), m.end()
    while e < len(line) and (line[e].isdigit() or (line[e] in " -.()" and e + 1 < len(line) and line[e + 1].isdigit())):
        e += 1
    return line[s:e]


DATE_TAIL_RE = re.compile(r"\s*\(\s*(?:[A-Za-z]{3,9}\.?\s*)?\d{4}[^)]*\)?\s*$")
# A trailing word that ends a company name, never a place.
COMPANY_TAIL = {"inc", "ltd", "llc", "llp", "plc", "pvt", "private", "limited", "corp",
                "corporation", "company", "co", "gmbh", "group", "holdings", "technologies",
                "technology", "solutions", "services", "systems", "labs", "consulting",
                "software", "media", "ventures", "partners", "industries", "enterprises",
                "international", "global", "and", "&"}


def _tidy_place(v: str) -> str:
    """"Bengaluru (Mar 2022 - present)" and "Bengaluru (" are the same place. Drop the date
    clause and any bracket that was never closed, so a place reads as a place."""
    v = (v or "").strip(" ,|-–—")
    for _ in range(3):
        before = v
        v = DATE_TAIL_RE.sub("", v).strip(" ,|-–—")
        while v and (v.endswith("(") or v.count("(") > v.count(")")):
            v = v[:-1].strip(" ,|-–—")
        if v == before:
            break
    return v.strip(" ,|-–—")


def _as_place(part: str) -> str:
    """The trailing part of an employer line, if it reads as a place and not as more of a name."""
    p = _tidy_place(part)
    if not p or re.search(r"\d", p) or len(p.split()) > 3:
        return ""
    if p.lower().strip(".") in COMPANY_TAIL or ROLE_WORD_RE.search(p):
        return ""
    return p


def _split_place(company: str) -> tuple[str, str]:
    """"Acme Systems, Bengaluru" is a company and a place, not a company called both."""
    if "," not in (company or ""):
        return company, ""
    head, tail = company.rsplit(",", 1)
    place = _as_place(tail)
    if place and head.strip():
        return _tidy_place(head), place
    return _tidy_place(company), ""


def _norm_phone(raw: str) -> str | None:
    digits = re.sub(r"\D", "", raw)
    if len(digits) < 10 or len(digits) > 15:
        return None
    # Reject date ranges and CGPA-like strings that pass the digit test.
    if re.fullmatch(r"(19|20)\d{2}(19|20)\d{2}", digits):
        return None
    return ("+" + digits) if raw.strip().startswith("+") else digits

ROLE_WORD_RE = re.compile(
    r"\b(manager|engineer|developer|analyst|consultant|designer|director|lead|head|specialist|"
    r"executive|officer|associate|assistant|coordinator|supervisor|administrator|architect|"
    r"nurse|doctor|physician|pharmacist|technician|technologist|therapist|teacher|lecturer|"
    r"professor|accountant|auditor|clerk|operator|driver|chef|electrician|plumber|welder|"
    r"mechanic|receptionist|agent|advisor|adviser|scientist|researcher|intern|trainee|"
    r"programmer|tester|recruiter|buyer|planner|controller|treasurer|secretary|attendant|"
    r"guard|storekeeper|foreman|surveyor|draftsman|editor|writer|producer|strategist)\b", re.I)

EDU_LINE_RE = re.compile(
    r"\b(B\.?E\.?|B\.?Tech|M\.?Tech|MBA|BSc|MSc|B\.?Com|M\.?Com|B\.?A\.?|M\.?A\.?|PhD|"
    r"Bachelor|Master|Diploma|Higher Secondary|HSC|SSC|12th|10th|University|Institute|College|School|"
    r"CGPA|GPA|Graduation|Postgraduate)\b", re.I)


def _ym(token: str) -> tuple[int, int]:
    """Turn 'Jun 2025' / '2025' / 'present' into (year, month) for sorting."""
    t = token.strip().lower()
    if t.startswith(("present", "current", "till", "ongoing")):
        return (9999, 12)
    m = re.match(r"([a-z]+)\.?\s*(\d{4})", t)
    if m and m.group(1)[:3] in MONTHS:
        return (int(m.group(2)), MONTHS[m.group(1)[:3]])
    m = re.match(r"(\d{1,2})/(\d{4})", t)
    if m:
        return (int(m.group(2)), int(m.group(1)))
    m = re.search(r"(\d{4})", t)
    if m:
        return (int(m.group(1)), 0)
    return (0, 0)

# ---------------------------------------------------------------- the parser

def parse_cv(text: str) -> dict:
    raw_lines = [_clean(l) for l in text.splitlines()]
    lines = [l for l in raw_lines if l]
    heads = _sections(lines)
    fields: dict[str, dict] = {}

    def put(key, value, evidence="", note=""):
        fields[key] = {"value": value, "evidence": evidence, "note": note}

    # --- name
    name = None
    name_ev = ""
    for line in lines[:6]:
        if _looks_like_name(line):
            name = " ".join(w if w.isupper() else w for w in line.split())
            name = name.title() if name.isupper() else name
            name_ev = line
            break
    put("name", name, name_ev, "" if name else "No name line at the top of the CV.")

    # --- headline (used for current role fallback)
    headline = ""
    if name_ev:
        idx = lines.index(name_ev)
        for line in lines[idx + 1: idx + 4]:
            if "|" in line or re.search(r"\b(manager|engineer|analyst|developer|designer|consultant|lead|director|specialist|executive|officer)\b", line, re.I):
                headline = line
                break

    # --- email / phone / links
    email = EMAIL_RE.search(text)
    put("email", email.group(0) if email else None,
        _trim(next((l for l in lines if email and email.group(0) in l), ""),
              email.group(0) if email else ""),
        "" if email else "No email address found in the CV.")

    phone, phone_ev = None, ""
    for line in lines:
        if "|" in line or "@" in line or re.search(r"(phone|mobile|contact)", line, re.I):
            m = PHONE_RE.search(line)
            if m:
                cand = _norm_phone(_extend_phone(line, m))
                if cand:
                    phone, phone_ev = cand, line
                    break
    if not phone:
        for line in lines:
            m = PHONE_RE.search(line)
            if m:
                cand = _norm_phone(_extend_phone(line, m))
                if cand:
                    phone, phone_ev = cand, line
                    break
    put("phone", phone, _trim(phone_ev, phone or ""), "" if phone else "No phone number found in the CV.")

    # --- employers
    # Text order in a PDF is not reading order, so a date range can sit on its
    # own line far from its title. Pair every range with a title, and never
    # invent one: an unmatched range is reported without a title.
    work_body = _section_body(lines, WORK_HEADINGS, heads)
    edu_body_pre = _section_body(lines, EDU_HEADINGS, heads)
    skill_body_pre = _trim_body(_section_body(lines, SKILL_HEADINGS, heads), skills=True)
    skip = set(skill_body_pre)
    role_line_re = re.compile(r"^[A-Z][^•]{2,70}(?:,|\s+at\s+)")
    role_lines = [l for l in (work_body or lines) if role_line_re.match(l) and not RANGE_RE.search(l)]
    employers = []
    used_roles: set[int] = set()
    for line in (work_body or lines) + [l for l in lines if l not in (work_body or []) and l not in skip]:
        m = RANGE_RE.search(line)
        if not m:
            continue
        if line in skip or EDU_LINE_RE.search(line):
            continue
        if line.startswith(("•", "-", "–", "▪", "*")):
            continue
        head = _tidy_place(_clean(line[: m.start()]))
        tail = _clean(line[m.end():])
        location = ""
        if "|" in tail:
            _, location = [p.strip(" ,|-–—") for p in tail.split("|", 1)]
        location = _tidy_place(location)
        if not head and line in edu_body_pre:
            # A date-only line inside the education block is an education date,
            # unless it carries a work signal (a place, or an open end date) and
            # there is an employer title above it still waiting for its dates.
            work_signal = ("|" in line and "," in line.split("|", 1)[1]) or re.search(
                r"present|current|till date|ongoing", line, re.I)
            waiting = [c for j, c in enumerate(role_lines)
                       if j not in used_roles and lines.index(c) < lines.index(line)]
            if not (work_signal and waiting):
                continue
        if "|" in head:
            # "Title | Company | Bengaluru (dates)": the bars separate the parts, the date clause is already off
            parts = [_tidy_place(x) for x in head.split("|")]
            parts = [x for x in parts if x]
            if len(parts) >= 3:
                title, company = parts[0], parts[1]
                location = location or _as_place(parts[2])
                head = parts[0]
            elif len(parts) == 2:
                title, company = parts[0], parts[1]
                head = parts[0]
            else:
                title, company = _split_head(head)
        else:
            title, company = _split_head(head)
        if company and _as_place(company) and title and not ROLE_WORD_RE.search(title):
            # "Acme Systems, Bengaluru" read as a title: the first part is the employer, the second is the place,
            # and the role is on the line above.
            location = location or _as_place(company)
            ci = lines.index(line) if line in lines else -1
            prev = ""
            if ci > 0:
                for j in range(ci - 1, -1, -1):
                    cand_prev = lines[j]
                    if _is_heading(cand_prev) or RANGE_RE.search(cand_prev):
                        continue
                    prev = cand_prev
                    break
            company, title = title, prev
        if not title:
            # The nearest employer line above that has no dates of its own.
            cand_idx = None
            for j in range(len(role_lines) - 1, -1, -1):
                if j in used_roles:
                    continue
                if lines.index(role_lines[j]) < lines.index(line):
                    cand_idx = j
                    break
            if cand_idx is not None:
                used_roles.add(cand_idx)
                cand = role_lines[cand_idx]
                if ROLE_WORD_RE.search(cand):
                    title, company = _split_head(cand)
                else:
                    # "Fortis Hospital, Jaipur" is an employer, not a title:
                    # the title is the line above it.
                    ci = lines.index(cand)
                    prev = lines[ci - 1] if ci > 0 else ""
                    if prev and not _is_heading(prev) and not RANGE_RE.search(prev) \
                            and not prev.startswith(("\u2022", "-", "\u2013", "*")):
                        title = prev
                        if "," in cand:
                            company, place = [x.strip() for x in cand.split(",", 1)]
                            location = location or place
                        else:
                            company = cand
                    else:
                        title, company = _split_head(cand)
        title, company = _tidy_place(title), _tidy_place(company)
        if title and not company and not location and _as_place(title) and not ROLE_WORD_RE.search(title):
            # The place sits on the date line: "Role / Employer / Bengaluru (dates)". The two lines above say which is which.
            ci = lines.index(line) if line in lines else -1
            prevs = []
            for j in range(ci - 1, -1, -1):
                c = lines[j]
                if _is_heading(c) or RANGE_RE.search(c):
                    continue
                prevs.append(c)
                if len(prevs) == 2:
                    break
            if prevs:
                location = _as_place(title)
                if len(prevs) >= 2 and ROLE_WORD_RE.search(prevs[1]):
                    title, company = prevs[1], prevs[0]
                else:
                    title, company = prevs[0], ""
        company, place_from_company = _split_place(company)
        if not location and place_from_company:
            location = place_from_company
        employers.append({
            "title": title,
            "company": company,
            "start": m.group("start"),
            "end": m.group("end"),
            "location": _tidy_place(location),
            "line": line,
            "titleFrom": "the same line" if head else "the nearest role line above",
        })

    # A date range with no employer attached to it is not an entry: keep it out
    # of the list and say so, rather than showing a blank row.
    orphaned = [e for e in employers if not e["title"] and not e["company"]]
    employers = [e for e in employers if e["title"] or e["company"]]

    # Newest first by start date: PDF text order is not chronological.
    employers.sort(key=lambda e: _ym(e["start"]), reverse=True)

    # --- current role: newest employer, else the headline's first segment
    if employers:
        first = employers[0]
        role = first["title"] or None
        put("targetRole", role, first["line"],
            "" if role else "The CV has an experience section but no role title on its first entry.")
    elif headline:
        role = headline.split("|")[0].strip()
        put("targetRole", role or None, headline,
            "" if role else "No role title found; the CV's headline is not a role.")
    else:
        put("targetRole", None, "", "No experience section and no headline, so no current role.")

    # --- country: where the newest role is, else anywhere the CV says
    country, country_ev = None, ""
    if employers and employers[0]["location"]:
        country = _country_in(employers[0]["location"])
        country_ev = employers[0]["location"]
    if not country and headline:
        country = _country_in(headline)
        country_ev = headline if country else ""
    if not country:
        for line in lines:
            if "@" in line or "http" in line.lower() or "www." in line.lower():
                continue
            c = _country_in(line)
            if c:
                country, country_ev = c, line
                break
    put("targetCountry", country, country_ev,
        "" if country else "No country found in the CV.")

    # --- skills
    skill_body = _trim_body(_section_body(lines, SKILL_HEADINGS, heads), skills=True)
    skills: list[str] = []
    skill_ev = ""
    if skill_body:
        # A sidebar lists one skill per line; a paragraph separates with | or ,.
        with_sep = sum(1 for l in skill_body if re.search(r"[|,;\u2022\u00b7]", l))
        skill_ev = "the " + next((n for n, i in heads if n in SKILL_HEADINGS), "skills") + " section"
        if with_sep * 2 < len(skill_body):
            for l in skill_body:
                part = _clean(l)
                if 1 < len(part) <= 45:
                    skills.append(part)
            joined = ""
        else:
            joined = " ".join(skill_body)
        joined = re.sub(r"(?:^|\s)[A-Z][A-Za-z /&+]{1,30}:\s", " | ", joined)
        for part in re.split(r"[|,;•·]", joined):
            part = _clean(part)
            part = re.sub(r"\s*\((?:[^)]*)\)$", "", part)
            if part.startswith("(") or part.endswith(")"):
                continue
            if 1 < len(part) <= 45 and part.lower() not in {"and", "etc", "independent projects"}:
                skills.append(part)
    seen, uniq = set(), []
    for sk in skills:
        k = sk.lower()
        if k not in seen:
            seen.add(k)
            uniq.append(sk)
    put("skills", uniq, skill_ev,
        "" if uniq else "No skills section found in the CV.")

    # --- education
    edu_body = _trim_body(_section_body(lines, EDU_HEADINGS, heads), skills=False)
    edu_re = EDU_LINE_RE
    education = []
    for line in edu_body:
        if not line or _is_heading(line) or line.startswith(("•", "-", "–")):
            continue
        if not edu_re.search(line):
            continue
        m = RANGE_RE.search(line)
        parts = [p.strip() for p in re.split(r"\s*\|\s*", line)]
        qualification = parts[0]
        if m:
            qualification = _clean(RANGE_RE.sub("", qualification))
        institution = next(
            (p for p in parts[1:] if re.search(r"University|Institute|College|School", p, re.I)), "")
        if not institution:
            m2 = re.search(r"([A-Z][A-Za-z .&\-]*(?:University|Institute|College|School)[A-Za-z .&\-]*)", qualification)
            if m2:
                institution = _clean(m2.group(1))
                qualification = _clean(qualification.replace(m2.group(1), "")).strip(" ,|")
        qualification = re.sub(r"[,\s]+$", "", qualification).strip(" ,|") or parts[0]
        if not m and not institution and education and not education[-1]["institution"] \
                and not education[-1]["dates"]:
            education[-1]["institution"] = _clean(line)
            continue
        education.append({
            "qualification": qualification,
            "institution": institution,
            "dates": f"{m.group('start')} - {m.group('end')}" if m else "",
            "line": line,
        })

    # --- username suggestion (not from the CV's facts, a derivation the staff can edit)
    username = None
    if email:
        username = re.sub(r"[^a-z0-9._-]", "", email.group(0).split("@")[0].lower())[:40]

    missing = [k for k in ("name", "email", "phone", "targetRole", "targetCountry", "skills")
               if not fields[k]["value"]]
    notes = []
    if orphaned:
        notes.append("One date range in this CV could not be tied to an employer, so it is not listed. Check the CV.")
    if not employers:
        notes.append("No experience entries with dates were found.")
    if not education:
        notes.append("No education entries were found.")
    if text and len(text) < 400:
        notes.append("This CV carries only %d characters of text, so part of it may be an "
                     "image. Check the fields against the PDF." % len(text))

    return {
        "fields": fields,
        "username": username,
        "employers": employers,
        "education": education,
        "missing": missing,
        "notes": notes,
        "headline": headline,
        "chars": len(text),
    }


# ---------------------------------------------------------------- the candidate portal's shape
#
# The portal shows one row per field with a label and the line it came from, and marks the empty ones. This
# is the same parse, shaped for that screen, so both screens are reading the CV with one set of rules.

PORTAL_LABELS = {"name": "Full name", "email": "Email", "phone": "Phone",
                 "location": "Where you are based", "currentRole": "Current role"}


def to_portal(parsed: dict) -> dict:
    f = parsed["fields"]
    place = next((e["location"] for e in parsed["employers"] if e.get("location")), "")
    place = place or (f["targetCountry"]["value"] or "")
    rows = [
        ("name", f["name"]["value"], f["name"]["evidence"]),
        ("email", f["email"]["value"], f["email"]["evidence"]),
        ("phone", f["phone"]["value"], f["phone"]["evidence"]),
        ("location", place, f["targetCountry"]["evidence"]),
        ("currentRole", f["targetRole"]["value"], f["targetRole"]["evidence"]),
    ]
    return {
        "fields": [{"id": k, "label": PORTAL_LABELS[k], "value": v or "", "evidence": ev or "", "needs": not v}
                   for k, v, ev in rows],
        "employers": [{"title": e["title"], "company": e["company"],
                       "period": (e["start"] + " - " + e["end"]) if e["start"] else "",
                       "evidence": e["line"]} for e in parsed["employers"]],
        "education": [{"line": ", ".join([x for x in (e["qualification"], e["institution"], e["dates"]) if x]),
                       "evidence": e["line"]} for e in parsed["education"]],
        "skills": f["skills"]["value"],
        "notes": parsed["notes"],
        "missing": parsed["missing"],
    }
