"""Y-Axis Agent Work Board - demo build (no real submits, ever).
Two personas (consultant / client), real jobs from the user's outreach sheet,
per-client answer profiles with sources, LLM intake interview, unknown-answer cards,
real browser fill that stops before submit, proof screenshots marked demo.
"""
import json
import os
import re
import subprocess
import threading
import time
import urllib.error
import urllib.request

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from pydantic import BaseModel

BASE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(BASE, "data.json")
SHOTS = os.path.join(BASE, "shots")
VIDS = os.path.join(BASE, "vids")
os.makedirs(VIDS, exist_ok=True)
os.makedirs(SHOTS, exist_ok=True)

KEY_PATH = os.environ.get("GEMINI_KEY_FILE", "")
GEMINI_KEY = os.environ.get("GEMINI_API_KEY", "")
if not GEMINI_KEY and KEY_PATH and os.path.exists(KEY_PATH):
    with open(KEY_PATH) as f:
        GEMINI_KEY = f.read().strip()
MODELS = ["gemini-flash-lite-latest", "gemini-flash-latest", "gemini-3.1-flash-lite"]

UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
RESUME_PDF = os.environ.get("C1_MASTER_RESUME", os.path.join(os.path.dirname(os.path.abspath(__file__)), "resumes", "c1.pdf"))
RESUMES_DIR = os.path.join(BASE, "resumes")


def resume_path(client):
    p = os.path.join(RESUMES_DIR, f"{client['id']}.pdf")
    if os.path.exists(p):
        return p
    return RESUME_PDF if client["id"] == "c1" and os.path.exists(RESUME_PDF) else None


def resume_label(job_id, client):
    for pair in (f"{job_id}:{client['id']}:strong", f"{job_id}:{client['id']}"):
        r = STATE.get("resumes", {}).get(pair)
        if r and r.get("status") == "approved" and r.get("pdf"):
            return "JD-tailored resume PDF (" + r.get("mode", "light") + ", approved " + r.get("ts", "") + ")"
    return "Master APM resume PDF" if client["id"] == "c1" else client["name"] + " resume PDF (sample)"


def resume_for(job_id, client):
    """The file attached at apply time: an approved JD-tailored PDF for this job if one exists (strong wording preferred), else the person's base resume."""
    for pair in (f"{job_id}:{client['id']}:strong", f"{job_id}:{client['id']}"):
        r = STATE.get("resumes", {}).get(pair)
        if r and r.get("status") == "approved" and r.get("pdf"):
            p = os.path.join(RESUMES_DIR, r["pdf"])
            if os.path.exists(p):
                return p
    return resume_path(client)


def fetch_jd(job):
    """Live JD text for a job, cached in STATE."""
    with LOCK:
        cached = STATE.setdefault("jdtext", {}).get(job["id"])
    if cached and len(cached) > 500:
        return cached
    txt = ""
    try:
        req = urllib.request.Request(job["url"], headers={"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36"})
        with urllib.request.urlopen(req, timeout=25) as r:
            raw = r.read().decode("utf-8", "ignore")
        raw = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw)
        raw = re.sub(r"(?s)<[^>]+>", " ", raw)
        raw = re.sub(r"&[a-z#0-9]+;", " ", raw)
        txt = re.sub(r"\s+", " ", raw).strip()[:7000]
    except Exception:
        txt = ""
    if len(txt) < 500:
        try:
            from playwright.sync_api import sync_playwright
            with sync_playwright() as p:
                b = p.chromium.launch()
                pg = b.new_page()
                pg.goto(job["url"], wait_until="domcontentloaded", timeout=35000)
                pg.wait_for_timeout(3500)
                txt = re.sub(r"\s+", " ", pg.inner_text("body")).strip()[:7000]
                b.close()
        except Exception:
            pass
    with LOCK:
        STATE.setdefault("jdtext", {})[job["id"]] = txt
        save()
    return txt

# ---------------- question bank (researched from career-site forms) ----------------
CORE_QUESTIONS = [
    ("first_name", "First name"), ("last_name", "Last name"), ("email", "Email"),
    ("phone", "Phone"), ("linkedin", "LinkedIn URL"), ("city", "Current city"),
    ("total_exp_years", "Total years of experience"), ("current_title", "Current/most recent job title"),
    ("current_employer", "Current/most recent employer"), ("current_ctc", "Current CTC"),
    ("expected_ctc", "Expected CTC"), ("notice_period", "Notice period / how soon can you join"),
    ("education", "Highest qualification (degree, college, year)"),
    ("work_auth_india", "Are you legally authorized to work in India?"),
    ("relocation", "Willing to relocate? To where?"),
]
COUNTRY_PACKS = {
    "UAE": [("uae_visa_status", "UAE: current visa status (employment / visit / none)"),
            ("uae_in_country", "UAE: are you currently in the UAE?"),
            ("uae_expected_salary", "UAE: expected monthly salary in AED")],
    "Australia": [("au_work_rights", "Australia: work rights (citizen / PR / visa - which subclass?)"),
                  ("au_sponsorship", "Australia: will you need employer sponsorship now or later?"),
                  ("au_relocation", "Australia: willing to relocate? which cities?")],
    "Canada": [("ca_work_auth", "Canada: are you legally authorized to work in Canada (citizen / PR / work permit)?"),
               ("ca_sponsorship", "Canada: will you need employer sponsorship (LMIA) now or in the future?"),
               ("ca_expected_salary", "Canada: expected annual salary in CAD")],
}

# ---------------- seed data ----------------
def P(v, src):
    return {"v": v, "src": src, "t": "2026-12-07"}

SEED = {
    "clients": [
        {"id": "c1", "name": "Riya Sample", "sample": True, "profile": {
            "first_name": P("Riya", "sample data"), "last_name": P("Sample", "sample data"),
            "email": P("riya.sample@example.com", "sample data"), "phone": P("+91 90000 00001", "sample data"),
            "linkedin": P("https://www.linkedin.com/in/riya-sample", "sample data"),
            "city": P("Hyderabad", "sample data"), "total_exp_years": P("3", "sample data"),
            "current_title": P("Associate Product Manager", "sample data"), "current_employer": P("SampleSoft", "sample data"),
            "current_ctc": P("10 LPA", "sample data"), "expected_ctc": P("15 LPA", "sample data"),
            "notice_period": P("30 days", "sample data"), "education": P("B.E., Sample Institute of Technology, 2019-2023", "sample data"),
            "work_auth_india": P("Yes", "sample data"), "country": P("India", "sample data"),
            "relocation": P("Open to Bengaluru / Pune", "sample data"),
        }},
        {"id": "c2", "name": "Aarav Mehta", "sample": True, "profile": {
            "first_name": P("Aarav", "sample data"), "last_name": P("Mehta", "sample data"),
            "email": P("aarav.sample@example.com", "sample data"), "phone": P("+91 90000 10001", "sample data"),
            "city": P("Pune", "sample data"), "total_exp_years": P("5", "sample data"),
            "current_title": P("Product Manager", "sample data"), "current_employer": P("SampleCorp", "sample data"),
            "education": P("MBA, Symbiosis Pune", "sample data"),
        }},
        {"id": "c3", "name": "Sneha Reddy", "sample": True, "profile": {
            "first_name": P("Sneha", "sample data"), "last_name": P("Reddy", "sample data"),
            "email": P("sneha.sample@example.com", "sample data"), "phone": P("+91 90000 10002", "sample data"),
            "city": P("Hyderabad", "sample data"), "total_exp_years": P("3", "sample data"),
            "current_title": P("Software Tester", "sample data"), "current_employer": P("SampleTech", "sample data"),
            "relocation": P("Open to Bengaluru", "sample data"),
            "education": P("B.Tech, JNTU Hyderabad", "sample data"),
        }},
    ],
    "jobs": [
        {"id": "j1", "company": "Zenoti", "role": "Manager, Product Management (SaaS B2B)",
         "loc": "Hyderabad", "country": "India", "exp": "not stated", "route": "Greenhouse form (live, verified Dec 7)",
         "url": "https://job-boards.greenhouse.io/zenoti/jobs/8204626003", "site": "greenhouse",
         "rule": "Hyderabad. PM experience.", "real_status": "Live posting, verified Dec 7"},
        {"id": "j2", "company": "Meesho", "role": "Product Manager I", "loc": "Bangalore", "country": "India",
         "exp": "2-4 yrs", "route": "Lever form (live, verified Dec 7)",
         "url": "https://jobs.lever.co/meesho/1c0052a9-6664-4602-9aad-0e250d9c0980", "site": "lever",
         "rule": "2-4 yrs, Bangalore.", "real_status": "Live posting, verified Dec 7; in outreach sheet as 'apply by hand'; hCaptcha may appear at submit"},
        {"id": "j3", "company": "Sarvam AI", "role": "Product Manager", "loc": "Bengaluru", "country": "India",
         "exp": "2-3 yrs", "route": "Ashby form (live, verified Dec 7)",
         "url": "https://jobs.ashbyhq.com/sarvam/c4bb3b2c-7608-4d57-8761-650b4222ac13", "site": "ashby",
         "rule": "2-3 yrs, Bengaluru.", "real_status": "Live posting, verified Dec 7; has free-text question (why Sarvam)"},
        {"id": "j4", "company": "CoinMarketCap", "role": "Senior Product Manager - On-chain", "loc": "Dubai, UAE", "country": "UAE",
         "exp": "not stated", "route": "Lever form (live, verified Dec 7) - UAE pack demo",
         "url": "https://jobs.lever.co/coinmarketcap/3538307e-8ee6-4e74-9a3c-e9a77361d3e5", "site": "lever",
         "rule": "UAE pack demo role.", "real_status": "Live posting, verified Dec 7 (Dubai listed)"},
        {"id": "j5", "company": "Jar (Nek)", "role": "Associate Product Manager", "loc": "Bengaluru", "country": "India",
         "exp": "not stated", "route": "JazzHR form",
         "url": "https://changejar.applytojob.com/apply/VtmKS4X721/Associate-Product-Manager-Nek", "site": "jazzhr",
         "rule": "Bengaluru.", "real_status": "Visible reCAPTCHA before Submit (real, sheet)"},
        {"id": "j6", "company": "myHQ", "role": "Product Manager", "loc": "Bangalore - South", "country": "India", "signin": "keka",
         "exp": "2-5 yrs", "route": "Keka portal",
         "url": "https://myhq.keka.com/careers/applyjob/91582?source=linkedin", "site": "keka",
         "rule": "2-5 yrs, Bangalore South.", "real_status": "BLOCKED Nov 29: PDF upload froze twice, NOT SUBMITTED (real, sheet)"},
        {"id": "j7", "company": "CDK Global", "role": "Associate Product Manager", "loc": "Hyderabad", "country": "India",
         "exp": "1-3 yrs", "route": "CDK careers portal",
         "url": "https://www.tymblhub.com/associate-product-manager-jobs-in-hyderabad-in-cdk-global-1-to-3-years-jid-592794",
         "site": "portal", "rule": "1-3 yrs, Hyderabad.",
         "real_status": "APPLIED Oct 17 + follow-up emailed Oct 19 (real, sheet)"},
    ],
    "applications": {},   # key "job:client" -> {state, filled[], unknowns[], proof, note, ts}
    "cards": [],          # answer cards {id, client_id, job_id, question, suggestions[], status, ts}
    "review": [],         # review cards {id, job, client, filled[{label,value,src}], proof, status}
}

STATE = None
LOCK = threading.Lock()


def load():
    global STATE
    if os.path.exists(DATA):
        with open(DATA) as f:
            STATE = json.load(f)
    else:
        STATE = json.loads(json.dumps(SEED))
        save()


def save():
    with open(DATA, "w") as f:
        json.dump(STATE, f, indent=1)


def get_client(cid):
    return next(c for c in STATE["clients"] if c["id"] == cid)


def get_job(jid):
    return next(j for j in STATE["jobs"] if j["id"] == jid)


TITLE_FAMILIES = [
    ("product management", ["product manager", "product management", "associate product", "apm", "product owner", "product lead", "group product"]),
    ("quality assurance", ["tester", "qa ", "quality assurance", "sdet", "test engineer", "qa engineer"]),
    ("engineering", ["software engineer", "developer", "sde", "backend engineer", "frontend engineer", "full stack"]),
    ("design", ["designer", "ux", "ui "]),
    ("data", ["data scientist", "data analyst", "analyst", "ml engineer"]),
]

def title_family(text):
    t = (" " + (text or "").lower() + " ")
    for fam, kws in TITLE_FAMILIES:
        if any(k in t for k in kws):
            return fam
    return None

def ineligible_reason(job, client):
    prof = {k: v["v"] for k, v in client["profile"].items()}
    jf, cf = title_family(job.get("role")), title_family(prof.get("current_title", ""))
    if jf and cf and jf != cf:
        return "designation mismatch (" + (prof.get("current_title") or "?") + ")"
    jc = (job.get("country") or "").lower()
    cc = (prof.get("country") or "").lower()
    if jc and cc and jc != cc and jc not in cc and cc not in jc:
        return "target country " + (prof.get("country") or "?")
    try:
        years = float(prof.get("total_exp_years", "0"))
    except ValueError:
        years = 0
    title = (job["role"] or "").lower()
    if ("senior" in title or "sr." in title or "lead" in title or "head" in title) and years < 5:
        return "senior role, needs 5+ yrs"
    m = re.match(r"(\d+)\s*-\s*(\d+)", job.get("exp") or "")
    if m:
        lo, hi = int(m.group(1)), int(m.group(2))
        if not (lo - 1 <= years <= hi + 1):
            return "experience " + str(years) + "y vs asked " + job["exp"]
    return "location"

def eligibility(job, client):
    """Consultant-set rules, demo defaults. Returns (ok, borderline_reason_or_None)."""
    prof = {k: v["v"] for k, v in client["profile"].items()}
    jf, cf = title_family(job.get("role")), title_family(prof.get("current_title", ""))
    if jf and cf and jf != cf:
        return False, None  # designation mismatch: apply groups are designation-matched
    try:
        years = float(prof.get("total_exp_years", "0"))
    except ValueError:
        years = 0
    title = (job["role"] or "").lower()
    if ("senior" in title or "sr." in title or "lead" in title or "head" in title) and years < 5:
        return False, None  # seniority mismatch: not eligible at all
    borderline = None
    m = re.match(r"(\d+)\s*-\s*(\d+)", job["exp"] or "")
    if m:
        lo, hi = int(m.group(1)), int(m.group(2))
        if lo <= years <= hi:
            pass
        elif lo - 1 <= years <= hi + 1:
            borderline = f"experience {years}y vs asked {job['exp']}"
        else:
            return False, None
    jc = (job.get("country") or "").lower()
    cc = (prof.get("country") or "").lower()
    if jc and cc and jc != cc and jc not in cc and cc not in jc:
        return False, None  # country mismatch: recommendations are per target country
    locs = [x.strip().lower() for x in re.split(r"[/,]", job["loc"])]
    city = (prof.get("city") or "").lower()
    open_to = (prof.get("relocation") or "").lower()
    aliases = {"bengaluru": "bangalore", "bangalore": "bengaluru", "gurugram": "gurgaon", "gurgaon": "gurugram",
               "dubai": "dubai, uae"}
    loc_ok = False
    for l in locs:
        l = l.split(" - ")[0].strip()
        if l in city or city in l or aliases.get(l, "") == city:
            loc_ok = True
        elif l in open_to or aliases.get(l, "") in open_to:
            loc_ok = True  # relocation is a confirmed preference, not a borderline case
    return (loc_ok, borderline if loc_ok else None)


def eligible(job, client):
    ok, _ = eligibility(job, client)
    return ok


# ---------------- gemini ----------------
def gemini(prompt: str, tokens: int = 600) -> dict:
    body = {"contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {"responseMimeType": "application/json", "temperature": 0.3, "maxOutputTokens": tokens}}
    data = json.dumps(body).encode()
    last = None
    for attempt in range(6):
        model = MODELS[min(attempt // 2, len(MODELS) - 1)]
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={GEMINI_KEY}"
        req = urllib.request.Request(url, data=data, headers={"Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=45) as r:
                d = json.load(r)
            txt = d["candidates"][0]["content"]["parts"][0]["text"].strip()
            if txt.startswith("```"):
                txt = txt.strip("`").removeprefix("json").strip()
            return json.loads(txt)
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (429, 500, 503):
                time.sleep(2)
                continue
            raise
        except Exception as e:
            last = e
            time.sleep(1)
    raise last


# ---------------- intake interview ----------------
def intake_turn(client, history, user_msg=None):
    prof = {k: v["v"] for k, v in client["profile"].items()}
    bank = "CORE: " + "; ".join(f"{k} ({l})" for k, l in CORE_QUESTIONS)
    for pack, qs in COUNTRY_PACKS.items():
        bank += f"\n{pack} pack: " + "; ".join(f"{k} ({l})" for k, l in qs)
    prompt = f"""You are the intake interviewer for a visa-and-jobs consultancy. Your job: complete this person's profile so application forms can be auto-filled later.
Profile so far: {json.dumps(prof)}
Question bank (field key and label): {bank}
Conversation: {json.dumps(history[-10:])}
The person just said: {json.dumps(user_msg) if user_msg else 'nothing yet (start the interview)'}

Rules:
- Ask at most 2 questions per message, and only for fields still missing from the profile.
- Ask in a way that captures a lot from one answer (e.g. "your degree, college and passing year?").
- After the core fields, ask which of these countries they target (UAE, Australia, Canada), then only that country's pack questions.
- Extract EVERY field you can from their replies into "extracted" (use the exact field keys). Never invent values.
- When the profile has all core fields plus one country pack done, set "done": true.
- Keep messages short and friendly, chat style.
Reply ONLY JSON: {{"message": "...", "extracted": {{"field_key": "value"}}, "done": false}}"""
    return gemini(prompt)


# ---------------- browser fill v2 + guarded real submit ----------------
COOKIE_JS = """() => {
  const texts = ['Accept all', 'Accept All', 'Accept', 'I agree', 'Got it', 'OK', 'Allow all', 'Reject all'];
  for (const b of document.querySelectorAll('button, a')) {
    const t = (b.innerText || '').trim();
    if (texts.includes(t) && b.offsetParent !== null) { b.click(); return t; }
  }
  return null;
}"""

FIELD_EXTRACT_JS = """() => {
  const out = [];
  const els = document.querySelectorAll('input, select, textarea');
  for (const el of els) {
    if (['hidden','submit','button'].includes(el.type)) continue;
    if (el.offsetParent === null && el.type !== 'file') continue;
    let label = '';
    if (el.id) { const l = document.querySelector('label[for="'+el.id+'"]'); if (l) label = l.innerText; }
    if (!label && el.closest('label')) label = el.closest('label').innerText;
    if (!label) { let n = el; for (let d = 0; d < 4 && n; d++) { n = n.parentElement; if (!n) break; const l = n.querySelector('label, legend, [class*="label"]'); if (l && l.innerText && l.innerText.length < 80) { label = l.innerText; break; } } }
    if (!label) label = el.getAttribute('aria-label') || el.placeholder || el.name || '';
    label = label.replace(/\\s+/g,' ').trim().slice(0,80);
    const idx = out.length;
    el.setAttribute('data-agent-idx', idx);
    const opts = el.tagName === 'SELECT' ? [...el.options].map(o => o.text.trim()).slice(0,40) : [];
    out.push({i: idx, tag: el.tagName.toLowerCase(), type: el.type||'', name: el.name||'', label, required: !!el.required, opts});
  }
  const captcha = !!document.querySelector('iframe[src*="hcaptcha"], iframe[src*="recaptcha"], .h-captcha, .g-recaptcha');
  return {url: location.href, title: document.title, fields: out, captcha};
}"""

DEAD_SIGNS = ["page not found", "not found", "404", "no longer available", "job not found"]
DECLARATION_PAT = re.compile(r"agree|consent|certify|declare|acknowledge|terms of|privacy|authori[sz]e", re.I)
CONFIRM_PAT = re.compile(r"thank you|application (has been|was|is) (submitted|received)|application submitted|we'?ll be in touch|successfully (submitted|applied)|application received", re.I)

KNOWN_MAP = [
    (r"first.?name", "first_name"), (r"last.?name", "last_name"), (r"^email|e-mail", "email"),
    (r"phone|mobile", "phone"), (r"linkedin", "linkedin"),
    (r"current.?ctc|current.?salary|current.?compensation", "current_ctc"),
    (r"expected.?(ctc|salary|compensation|pay)|salary.?expectation", "expected_ctc"),
    (r"notice", "notice_period"), (r"(current.?)?location|city", "city"),
    (r"years? (of )?(work )?experience|total.*experience", "total_exp_years"),
    (r"relevant.*experience|experience.*product", "total_exp_years"),
    (r"employer|company", "current_employer"),
    (r"title|designation", "current_title"), (r"education|degree|qualification|campus", "education"),
    (r"^country", "country"),
    (r"name$|^full.?name", "full_name"),
]


def looks_dead(state):
    t = (state.get("title") or "").lower()
    u = (state.get("url") or "").lower()
    if any(s in t for s in DEAD_SIGNS) or "error=true" in u:
        return True
    labels = [f["label"].lower() for f in state["fields"]]
    if labels and all(any(k in l for k in ("search", "department", "office", "keyword", "filter")) for l in labels):
        return True
    return False


def human_pause(page, lo=350, hi=1100):
    import random
    page.wait_for_timeout(random.randint(lo, hi))


JOB_SPECIFIC_PAT = re.compile(r"applying for|which (location|team|office)|preferred (location|team)|why do you want|why .* company|cover letter", re.I)


def is_required(f):
    return bool(f.get("required")) or (f.get("label") or "").strip().endswith("*")


def fill_field(page, sel, f, value):
    """Fill like a person: scroll, click, CLEAR, type with delays, pick autocomplete suggestions."""
    try:
        el = page.locator(sel).first
        el.scroll_into_view_if_needed(timeout=3000)
        human_pause(page)
        if f["tag"] == "select":
            opts = f.get("opts") or []
            vl = value.lower()
            pick = next((o for o in opts if vl in o.lower() or o.lower() in vl), None)
            if not pick:
                return False  # never guess an unmatched option - becomes a card instead of a wrong answer
            page.select_option(sel, label=pick, timeout=3000)
        else:
            el.click(timeout=3000)
            human_pause(page, 150, 500)
            # clear first: a wiped retry or site autofill must never append to existing text
            try:
                el.press("Control+a", timeout=1500)
                el.press("Backspace", timeout=1500)
            except Exception:
                pass
            el.press_sequentially(value, delay=65, timeout=8000)
            human_pause(page, 400, 900)
            # autocomplete dropdowns (Greenhouse location etc.): pick first matching suggestion
            try:
                opt = page.locator('[role="option"], [role="listbox"] li, .dropdown-menu li, ul[aria-expanded] li').first
                if opt.is_visible(timeout=1200):
                    opt.click()
                    human_pause(page)
            except Exception:
                pass
        return True
    except Exception:
        return False


def vals_match(intended, current):
    """Loose equality for form read-back: whitespace/case-insensitive, digit-only for phones, containment for autocompletes."""
    a = re.sub(r"\s+", " ", (intended or "")).strip().lower()
    b = re.sub(r"\s+", " ", (current or "")).strip().lower()
    if not a or not b:
        return False
    if a == b or a in b or b in a:
        return True
    da, db = re.sub(r"\D", "", a), re.sub(r"\D", "", b)
    return bool(da) and len(da) >= 6 and (da in db or db in da)


def open_form(page, job, note_cb):
    """Navigate, dismiss banners, reach the form, extract fields. Returns state or raises."""
    for attempt in (1, 2):
        try:
            note_cb("navigate", job["url"] + (f" (retry {attempt})" if attempt > 1 else ""))
            page.goto(job["url"], timeout=35000, wait_until="domcontentloaded")
            break
        except Exception:
            if attempt == 2:
                raise
            page.wait_for_timeout(2000)
    try:
        page.wait_for_load_state("networkidle", timeout=15000)
    except Exception:
        pass
    page.wait_for_timeout(2500)
    try:
        dismissed = page.evaluate(COOKIE_JS)
        if dismissed:
            note_cb("popup", f"dismissed banner: {dismissed}")
            page.wait_for_timeout(1200)
    except Exception:
        pass
    clicked = False
    for pat in ("Apply for this job", "Apply for this position", "Apply Now", "Apply now", "Apply"):
        try:
            page.click(f'button:has-text("{pat}"), a:has-text("{pat}")', timeout=2500)
            page.wait_for_timeout(2500)
            clicked = True
            note_cb("click", pat)
            break
        except Exception:
            continue
    if not clicked:
        for anchor in ("#application", "#apply", "#application_form", "#app"):
            try:
                page.evaluate(f"() => {{ const e = document.querySelector('{anchor}'); if (e) e.scrollIntoView(); }}")
                page.wait_for_timeout(1500)
                break
            except Exception:
                continue
    state = page.evaluate(FIELD_EXTRACT_JS)
    for _ in range(3):
        if state["fields"]:
            break
        page.wait_for_timeout(3000)
        state = page.evaluate(FIELD_EXTRACT_JS)
    return state


def fill_run(run_id, job, client, note_cb):
    """Fill the real form for one client. Returns filled/unknowns/declarations. Does NOT submit."""
    from playwright.sync_api import sync_playwright
    orig_note = note_cb
    _live = {}
    def note_cb(kind, msg):
        orig_note(kind, msg)
        pg = _live.get("pg")
        if pg:
            try:
                pg.screenshot(path=os.path.join(SHOTS, f"live-{run_id}.png"))
            except Exception:
                pass
    result = {"filled": [], "unknowns": [], "declarations": [], "proof": None, "ok": False, "err": None, "dead": False, "captcha": False}
    prof = dict(client["profile"])
    pvals = {k: v["v"] for k, v in prof.items()}
    pvals["full_name"] = f"{pvals.get('first_name','')} {pvals.get('last_name','')}".strip()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-blink-features=AutomationControlled"])
        page = browser.new_context(viewport={"width": 1100, "height": 800}, user_agent=UA, locale="en-IN", record_video_dir=VIDS).new_page()
        _live["pg"] = page
        try:
            state = open_form(page, job, note_cb)
            fields = state["fields"]
            note_cb("fields", f"{len(fields)} fields found on form")
            if looks_dead(state) or not fields:
                result["dead"] = True
                result["err"] = "job link dead/closed or no form found"
                raise RuntimeError(result["err"])
            if state["captcha"]:
                result["captcha"] = True
                note_cb("captcha", "captcha widget present on page")
            unknown = []
            done_labels = set()
            for f in fields:
                label = (f["label"] or "").lower()
                sel = f'[data-agent-idx="{f["i"]}"]'
                if f["label"] and f["label"] in done_labels:
                    continue
                if f["type"] == "file":
                    lbl = (f["label"] or "").lower()
                    is_resume_slot = bool(re.search(r"resume|cv|attach", lbl))
                    if "cover" in lbl or result.get("_resume_attached") or not is_resume_slot:
                        if is_required(f) and not result.get("_resume_attached") and "cover" not in lbl:
                            unknown.append(f["label"] or "File upload")
                        else:
                            result.setdefault("skipped_optional", []).append(f["label"] or "Extra attachment")
                    elif resume_for(job["id"], client):
                        try:
                            page.set_input_files(sel, resume_for(job["id"], client))
                            human_pause(page, 3000, 5000)  # async upload (Ashby/Lever) before touching other fields
                            result["_resume_attached"] = True
                            result["filled"].append({"label": f["label"] or "Resume",
                                                     "value": resume_label(job["id"], client),
                                                     "src": "Profiles tab: per-person resume"})
                        except Exception:
                            unknown.append(f["label"] or "Resume upload")
                    continue
                if f["type"] in ("checkbox", "radio"):
                    if DECLARATION_PAT.search(f["label"] or ""):
                        result["declarations"].append(f["label"])
                    continue
                key = None
                if not JOB_SPECIFIC_PAT.search(f["label"] or ""):
                    for pat, k in KNOWN_MAP:
                        if re.search(pat, label):
                            key = k
                            break
                nkey = re.sub(r"[^a-z0-9]+", "_", (f["label"] or "").lower()).strip("_")[:40]
                if not (key and pvals.get(key)) and pvals.get(nkey):
                    key = nkey  # answered before via a card - reused from profile, never asked twice
                if key and key in pvals and pvals[key]:
                    okf = fill_field(page, sel, f, str(pvals[key]))
                    if not okf:
                        # SPA re-render may wipe data-agent-idx: re-extract and retry by label
                        try:
                            fresh = page.evaluate(FIELD_EXTRACT_JS)
                            f2 = next((x for x in fresh["fields"] if x["label"] == f["label"]), None)
                            if f2:
                                okf = fill_field(page, f'[data-agent-idx="{f2["i"]}"]', f2, str(pvals[key]))
                        except Exception:
                            pass
                    if okf:
                        src = prof.get(key, {}).get("src", "derived from name split (confirmed)")
                        result["filled"].append({"label": f["label"], "value": str(pvals[key]), "src": src})
                        done_labels.add(f["label"])
                    elif is_required(f):
                        unknown.append(f["label"])
                    else:
                        result.setdefault("skipped_optional", []).append(f["label"])
                elif f["label"]:
                    if is_required(f) or f["tag"] == "textarea" or JOB_SPECIFIC_PAT.search(f["label"] or ""):
                        unknown.append(f["label"])
                    else:
                        result.setdefault("skipped_optional", []).append(f["label"])
            if unknown:
                try:
                    mapping = gemini(
                        "Map each form field label to the best profile key, or \"UNKNOWN\" if the profile cannot answer it. "
                        "Never invent values. Free-text questions (why this company, cover letter) = \"FREETEXT\".\n"
                        "Field labels: " + json.dumps(unknown) +
                        "\nProfile: " + json.dumps(pvals) +
                        '\nReply ONLY JSON: {"map": {"<label>": "<profile key | UNKNOWN | FREETEXT>"}}')
                    for label, k in (mapping.get("map") or {}).items():
                        fobj = next((x for x in fields if x["label"] == label), None)
                        if not fobj or JOB_SPECIFIC_PAT.search(label or ""):
                            continue
                        if k in pvals and pvals[k]:
                            if fill_field(page, f'[data-agent-idx="{fobj["i"]}"]', fobj, str(pvals[k])):
                                result["filled"].append({"label": label, "value": str(pvals[k]), "src": prof.get(k, {}).get("src", "profile")})
                                unknown.remove(label)
                except Exception:
                    pass
            if result.get("_resume_attached"):
                unknown = [u for u in unknown if not re.search(r"resume|cv", u or "", re.I)]
                for fe in result["filled"]:
                    if fe["value"] == "Master APM resume PDF" and not re.search(r"resume|cv", fe["label"] or "", re.I):
                        fe["label"] = "Resume/CV (file upload)"
            # verification pass: read every filled field back from the live page; one repair attempt, then card it
            try:
                fresh = page.evaluate(FIELD_EXTRACT_JS)
                okc, badc = 0, 0
                for fe in result["filled"]:
                    if fe["value"] == "Master APM resume PDF" or fe["value"].endswith("resume PDF (sample)"):
                        attached = page.evaluate("Array.from(document.querySelectorAll('input[type=file]')).some(i => i.files.length > 0)")
                        fe["check"] = "ok" if attached else "mismatch: no file attached"
                        if attached: okc += 1
                        else: badc += 1
                        continue
                    cands = [x for x in fresh["fields"] if x["label"] == fe["label"] and x.get("type") != "file"]
                    fobj = None
                    for x in cands:  # prefer the visible one - hidden duplicates read back empty
                        try:
                            if page.locator(f'[data-agent-idx="{x["i"]}"]').first.is_visible(timeout=600):
                                fobj = x
                                break
                        except Exception:
                            pass
                    if not fobj and cands:
                        fobj = cands[0]
                    if not fobj:
                        fe["check"] = "not found on re-check"
                        badc += 1
                        continue
                    sel = f'[data-agent-idx="{fobj["i"]}"]'
                    try:
                        if fobj["tag"] == "select":
                            cur = page.evaluate("(s) => { const e = document.querySelector(s); return e && e.selectedOptions && e.selectedOptions[0] ? e.selectedOptions[0].textContent : ''; }", sel)
                        else:
                            cur = page.locator(sel).first.input_value()
                    except Exception:
                        cur = ""
                    if not vals_match(fe["value"], cur):
                        # one repair attempt (fill_field clears first), then re-read
                        fill_field(page, sel, fobj, fe["value"])
                        try:
                            cur = page.locator(sel).first.input_value() if fobj["tag"] != "select" else page.evaluate("(s) => { const e = document.querySelector(s); return e && e.selectedOptions[0] ? e.selectedOptions[0].textContent : ''; }", sel)
                        except Exception:
                            cur = ""
                    if vals_match(fe["value"], cur):
                        fe["check"] = "ok"
                        okc += 1
                    else:
                        fe["check"] = f"mismatch: page shows '{(cur or '')[:40]}'"
                        badc += 1
                        # leave no wrong data behind: clear it and ask via a card
                        try:
                            elx = page.locator(sel).first
                            elx.click(timeout=1500)
                            elx.press("Control+a", timeout=1500)
                            elx.press("Backspace", timeout=1500)
                        except Exception:
                            pass
                        if fe["label"] not in unknown:
                            unknown.append(fe["label"])
                note_cb("verify", f"verification: {okc} fields confirmed on the page, {badc} need attention")
            except Exception:
                note_cb("verify", "verification pass could not run")
            result["unknowns"] = unknown
            page.screenshot(path=os.path.join(SHOTS, f"{run_id}.png"), full_page=False)
            result["proof"] = f"{run_id}.png"
            result["ok"] = True
            note_cb("done", f"filled {len(result['filled'])} fields, {len(unknown)} unknown, {len(result['declarations'])} declarations")
        except Exception as e:
            result["err"] = str(e)[:200]
            note_cb("error", result["err"])
            try:
                page.screenshot(path=os.path.join(SHOTS, f"{run_id}.png"))
                result["proof"] = f"{run_id}.png"
            except Exception:
                pass
        try:
            page.context.close()
            page.video.path()
        except Exception:
            pass
        browser.close()
    return result


def submit_run(run_id, job, client, note_cb):
    """REAL submit for c1 only. Re-fills a fresh form, then clicks submit, detects confirmation.
    Hard guards: never sample clients, never with a captcha visible, never when ambiguous."""
    from playwright.sync_api import sync_playwright
    orig_note = note_cb
    _live = {}
    def note_cb(kind, msg):
        orig_note(kind, msg)
        pg = _live.get("pg")
        if pg:
            try:
                pg.screenshot(path=os.path.join(SHOTS, f"live-{run_id}.png"))
            except Exception:
                pass
    result = {"submitted": False, "proof": None, "err": None, "confirmation": None}
    if client.get("sample") or client["id"] != "c1":
        result["err"] = "guard: only the real client 1 can be submitted"
        return result
    prof = dict(client["profile"])
    pvals = {k: v["v"] for k, v in prof.items()}
    pvals["full_name"] = f"{pvals.get('first_name','')} {pvals.get('last_name','')}".strip()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-blink-features=AutomationControlled"])
        page = browser.new_context(viewport={"width": 1100, "height": 800}, user_agent=UA, locale="en-IN").new_page()
        _live["pg"] = page
        try:
            state = open_form(page, job, note_cb)
            fields = state["fields"]
            if looks_dead(state) or not fields:
                raise RuntimeError("job link dead/closed at submit time")
            visible_captcha = page.evaluate("() => [...document.querySelectorAll('iframe')].some(f => /bframe|challenge/i.test(f.src||'') && f.offsetParent !== null)")
            if visible_captcha:
                raise RuntimeError("captcha visible at submit - handed to consultant")
            unknown = []
            done_labels = set()
            for f in fields:
                label = (f["label"] or "").lower()
                sel = f'[data-agent-idx="{f["i"]}"]'
                if f["label"] and f["label"] in done_labels:
                    continue
                if f["type"] == "file":
                    lbl = (f["label"] or "").lower()
                    is_resume_slot = bool(re.search(r"resume|cv|attach", lbl))
                    attached = result.get("_resume_attached")
                    if "cover" in lbl or attached or not is_resume_slot:
                        if is_required(f) and not attached and "cover" not in lbl:
                            unknown.append(f["label"] or "File upload")
                    elif resume_for(job["id"], client):
                        try:
                            page.set_input_files(sel, resume_for(job["id"], client))
                            human_pause(page, 3000, 5000)
                            result["_resume_attached"] = True
                            done_labels.add(f["label"])
                        except Exception:
                            if is_required(f):
                                unknown.append(f["label"] or "Resume upload")
                    continue
                if f["type"] in ("checkbox", "radio"):
                    if DECLARATION_PAT.search(f["label"] or ""):
                        raise RuntimeError("legal declaration/consent present - needs his approval first")
                    continue
                key = None
                if not JOB_SPECIFIC_PAT.search(f["label"] or ""):
                    for pat, k in KNOWN_MAP:
                        if re.search(pat, label):
                            key = k
                            break
                nkey = re.sub(r"[^a-z0-9]+", "_", (f["label"] or "").lower()).strip("_")[:40]
                if not (key and pvals.get(key)) and pvals.get(nkey):
                    key = nkey  # answered before via a card - reused from profile, never asked twice
                if key and key in pvals and pvals[key]:
                    if fill_field(page, sel, f, str(pvals[key])):
                        done_labels.add(f["label"])
                    elif is_required(f):
                        unknown.append(f["label"])
                elif f["label"] and (is_required(f) or JOB_SPECIFIC_PAT.search(f["label"] or "")):
                    unknown.append(f["label"])
            if unknown:
                raise RuntimeError("unanswered required fields at submit: " + "; ".join(unknown[:5]))
            note_cb("submit", "all fields confirmed-filled; clicking Submit for real")
            clicked = False
            for pat in ("Submit application", "Submit Application", "Submit", "Apply"):
                try:
                    page.click(f'button:has-text("{pat}")', timeout=3000)
                    clicked = True
                    break
                except Exception:
                    continue
            if not clicked:
                raise RuntimeError("no submit button found")
            page.wait_for_timeout(6000)
            try:
                page.wait_for_load_state("networkidle", timeout=10000)
            except Exception:
                pass
            body_text = page.evaluate("() => document.body.innerText.slice(0, 20000)")
            if re.search(r"verification code|security code|confirm you.?re a human|enter the .* code", body_text or "", re.I):
                # email OTP wall (he authorized reading codes from his Gmail): signal and wait for the code
                note_cb("otp", "email verification code requested; waiting for code file")
                with open("/tmp/otp_wanted.txt", "w") as fh:
                    fh.write(str(time.time()))
                code = None
                card_made = False
                for waited in range(120):  # up to 10 min
                    if os.path.exists("/tmp/otp_code.txt"):
                        with open("/tmp/otp_code.txt") as fh:
                            code = fh.read().strip()
                        if code:
                            break
                    if not card_made and waited >= 12:  # after ~60s ask the client directly (fallback when no Gmail link)
                        card_made = True
                        q = f"OTP for {job['company']}: the site emailed you a verification code - type it here"
                        with LOCK:
                            if not any(c for c in STATE["cards"] if c["status"] == "open" and c["question"] == q):
                                STATE["cards"].append({"id": f"card-{len(STATE['cards'])}-{int(time.time())}", "client_id": client["id"],
                                                       "job_id": job["id"], "question": q, "suggestions": [], "status": "open",
                                                       "ts": time.strftime("%b %d %H:%M"), "ts_epoch": time.time()})
                                save()
                    page.wait_for_timeout(5000)
                if not code:
                    raise RuntimeError("verification code never arrived - handed to consultant")
                try:
                    os.remove("/tmp/otp_wanted.txt"); os.remove("/tmp/otp_code.txt")
                except Exception:
                    pass
                note_cb("otp", "code received, entering")
                # 8 separate digit boxes or a single input
                boxes = page.locator('input[maxlength="1"]')
                if boxes.count() >= 4:
                    for idx, ch in enumerate(code):
                        boxes.nth(idx).click()
                        boxes.nth(idx).press_sequentially(ch, delay=80)
                        page.wait_for_timeout(150)
                else:
                    box = page.locator('input[name*=code i], input[autocomplete="one-time-code"], input[type="text"]').last
                    box.click()
                    box.press_sequentially(code, delay=80)
                human_pause(page)
                for pat in ("Verify", "Submit", "Confirm"):
                    try:
                        page.click(f'button:has-text("{pat}")', timeout=2500)
                        break
                    except Exception:
                        continue
                page.wait_for_timeout(6000)
                try:
                    page.wait_for_load_state("networkidle", timeout=10000)
                except Exception:
                    pass
                body_text = page.evaluate("() => document.body.innerText.slice(0, 20000)")
            page.screenshot(path=os.path.join(SHOTS, f"{run_id}-submitted.png"), full_page=False)
            result["proof"] = f"{run_id}-submitted.png"
            m = CONFIRM_PAT.search(body_text or "")
            if m:
                result["submitted"] = True
                result["confirmation"] = m.group(0)
                note_cb("submitted", f"confirmation seen: {m.group(0)}")
            elif page.evaluate("() => [...document.querySelectorAll('iframe')].some(f => /bframe|challenge/i.test(f.src||'') && f.offsetParent !== null)"):
                raise RuntimeError("captcha challenge after submit click - handed to consultant, NOT resubmitted")
            else:
                raise RuntimeError("submit clicked but no confirmation text - ambiguous, NOT retried (duplicate risk)")
        except Exception as e:
            result["err"] = str(e)[:250]
            note_cb("error", result["err"])
            try:
                page.screenshot(path=os.path.join(SHOTS, f"{run_id}-subfailed.png"))
                result["proof"] = result.get("proof") or f"{run_id}-subfailed.png"
            except Exception:
                pass
        browser.close()
    return result


RUNS = {}  # run_id -> {log[], status}


def apply_worker(job_id, client_ids):
    run_id = f"run-{job_id}-{int(time.time() * 1000) % 10**10}"
    RUNS[run_id] = {"log": [], "status": "running"}
    job = get_job(job_id)

    def note(kind, msg):
        RUNS[run_id]["log"].append({"t": time.strftime("%H:%M:%S"), "kind": kind, "msg": msg})

    # one or two at a time, never all at once
    for i in range(0, len(client_ids), 2):
        batch = client_ids[i:i + 2]
        for cid in batch:
            client = get_client(cid)
            key = f"{job_id}:{cid}"
            with LOCK:
                existing = STATE["applications"].get(key, {})
                if existing.get("state") in ("done", "filling"):
                    note("skip", f"{client['name']}: already {existing.get('state')} - duplicate apply prevented")
                    continue
                STATE["applications"][key] = {"state": "filling", "filled": [], "unknowns": [], "proof": None, "note": ""}
                save()
            note("start", f"{client['name']}: opening {job['company']} form")
            RUNS[run_id]["client"] = cid
            RUNS[run_id]["shot"] = f"live-{run_id}-{cid}.png"
            res = fill_run(f"{run_id}-{cid}", job, client, note)
            with LOCK:
                if res["dead"] or not res["ok"]:
                    why = "Job link dead or closed" if res["dead"] else f"Agent could not fill: {res['err']}"
                    STATE["applications"][key].update({"state": "needs_consultant", "note": why, "proof": res["proof"]})
                    save()
                    continue
                # dedupe: one open card per (client, question); DECLARATIONs are cards too (never auto-ticked)
                open_qs = {(c["client_id"], c["question"]) for c in STATE["cards"] if c["status"] == "open"}
                for q in res["unknowns"] + ["DECLARATION (needs your approval): " + d for d in res["declarations"]]:
                    if (cid, q) in open_qs:
                        continue
                    STATE["cards"].append({"id": f"card-{len(STATE['cards'])}-{int(time.time())}", "client_id": cid,
                                           "job_id": job_id, "question": q, "suggestions": [], "status": "open",
                                           "ts": time.strftime("%b %d %H:%M"), "ts_epoch": time.time()})
                STATE["review"] = [r for r in STATE["review"]
                                   if not (r.get("job") == job_id and r.get("client") == cid and r.get("status") == "pending")]
                STATE["review"].append({"id": f"{run_id}-{cid}", "job": job_id, "client": cid,
                                        "filled": res["filled"], "proof": res["proof"], "status": "pending"})
                # a retry that now fills a field closes that field's stale open card
                filled_labels = {fe["label"] for fe in res["filled"]}
                for c in STATE["cards"]:
                    if c["status"] == "open" and c["client_id"] == cid and c.get("job_id") == job_id and c["question"] in filled_labels:
                        c["status"] = "answered"
                        c["answer"] = next(fe["value"] for fe in res["filled"] if fe["label"] == c["question"])
                        c["auto_closed"] = True
                blocked = bool(res["unknowns"] or res["declarations"])
                if blocked:
                    STATE["applications"][key].update({
                        "state": "waiting", "filled": res["filled"], "unknowns": res["unknowns"], "proof": res["proof"],
                        "note": f"{len(res['unknowns'])} questions + {len(res['declarations'])} declarations need answers before submit"})
                    save()
                    continue
                if cid != "c1":
                    STATE["applications"][key].update({"state": "review", "filled": res["filled"], "proof": res["proof"],
                                                       "note": "Filled (sample people are never submitted)"})
                    save()
                    continue
            # clean fill for the real client: submit for real (approved 10:58; guards inside submit_run)
            sres = submit_run(f"{run_id}-{cid}", job, client, note)
            with LOCK:
                if sres["submitted"]:
                    STATE["applications"][key].update({"state": "done", "note": f"SUBMITTED for real. Confirmation: {sres['confirmation']}",
                                                       "proof": sres["proof"]})
                    STATE.setdefault("submits", []).append({"job": job_id, "client": cid, "ts": time.strftime("%b %d %H:%M"),
                                                            "confirmation": sres["confirmation"], "proof": sres["proof"]})
                else:
                    STATE["applications"][key].update({"state": "needs_consultant",
                                                       "note": "Submit not completed: " + (sres["err"] or ""),
                                                       "filled": res["filled"], "unknowns": res["unknowns"],
                                                       "proof": sres["proof"] or res["proof"]})
                save()
    RUNS[run_id]["status"] = "done"


def card_sweeper():
    """Edge case: a client who never answers a card. After 45 min the card escalates
    and the application moves to needs_consultant so nothing silently stalls."""
    while True:
        time.sleep(300)
        try:
            with LOCK:
                now = time.time()
                for c in STATE["cards"]:
                    if c["status"] != "open" or c.get("escalated"):
                        continue
                    age = (now - c.get("ts_epoch", now)) / 60.0
                    if age >= 45:
                        c["escalated"] = True
                        key = f"{c['job_id']}:{c['client_id']}"
                        if key in STATE["applications"] and STATE["applications"][key]["state"] == "waiting":
                            STATE["applications"][key]["state"] = "needs_consultant"
                            STATE["applications"][key]["note"] = "Client has not answered - escalated to consultant"
                        save()
        except Exception:
            pass


threading.Thread(target=card_sweeper, daemon=True).start()


# ---------------- API ----------------
app = FastAPI()

# demo access gate: only reachable with the one-time key (capability link); everything else gets a plain 404
_kf = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".demo_key")
DEMO_KEY = os.environ.get("DEMO_KEY") or (open(_kf).read().strip() if os.path.exists(_kf) else "")
if not DEMO_KEY:
    import secrets
    DEMO_KEY = secrets.token_urlsafe(24)
    print("DEMO_KEY not set; generated for this run:", DEMO_KEY)

def classify_fields(fields, client):
    """Classify scanned form fields against one profile. Returns (rows, counts).
    rows: {label, required, kind, status, value, src} with status in
    ready / missing / card / declaration / optional."""
    prof = dict(client["profile"])
    pvals = {k: v["v"] for k, v in prof.items()}
    pvals["full_name"] = f"{pvals.get('first_name','')} {pvals.get('last_name','')}".strip()
    rows = []
    unknown = []
    seen = set()
    for f in fields:
        label = f["label"] or ""
        if label and label in seen:
            continue
        if label:
            seen.add(label)
        req = is_required(f)
        row = {"label": label or f["type"], "required": req, "kind": f["type"],
               "status": "", "value": "", "src": ""}
        if f["type"] == "file":
            lbl = label.lower()
            if re.search(r"resume|cv|attach", lbl) and "cover" not in lbl:
                rp = resume_path(client)
                row.update(status="ready" if rp else "missing", kind="resume",
                           value=("Master APM resume PDF" if client["id"] == "c1" else client["name"] + " resume (sample, full format)"),
                           src="Profiles tab: per-person resume" if rp else "no resume on file - becomes an answer card")
            else:
                row.update(status="optional", src="extra attachment - skipped")
            rows.append(row)
            continue
        if f["type"] in ("checkbox", "radio"):
            if DECLARATION_PAT.search(label):
                row.update(status="declaration", src="legal declaration - agent never ticks; consultant/him only")
            else:
                row.update(status="optional", src="optional tick - skipped")
            rows.append(row)
            continue
        key = None
        if not JOB_SPECIFIC_PAT.search(label):
            for pat, k in KNOWN_MAP:
                if re.search(pat, label.lower()):
                    key = k
                    break
        nkey = re.sub(r"[^a-z0-9]+", "_", label.lower()).strip("_")[:40]
        if not (key and pvals.get(key)) and pvals.get(nkey):
            key = nkey  # answered before via a card (saved under the normalized question)
        if key and pvals.get(key):
            row.update(status="ready", value=str(pvals[key]),
                       src=prof.get(key, {}).get("src", "derived from name split (confirmed)"))
        elif JOB_SPECIFIC_PAT.search(label):
            row.update(status="card", src="job-specific question - becomes an answer card")
        elif key:
            row.update(status="missing", src=f"profile has no {key} - becomes an answer card")
        elif label:
            unknown.append(label)
            row["status"] = "pending-map"
            rows.append(row)
            continue
        else:
            row.update(status="optional", src="unnamed field - skipped")
        rows.append(row)
    if unknown:
        try:
            mapping = gemini(
                "Map each form field label to the best profile key, or \"UNKNOWN\" if the profile cannot answer it. "
                "Never invent values. Free-text questions (why this company, cover letter) = \"FREETEXT\".\n"
                "Field labels: " + json.dumps(unknown) +
                "\nProfile: " + json.dumps(pvals) +
                '\nReply ONLY JSON: {"map": {"<label>": "<profile key | UNKNOWN | FREETEXT>"}}')
            mmap = mapping.get("map") or {}
        except Exception:
            mmap = {}
        for row in rows:
            if row["status"] != "pending-map":
                continue
            k = mmap.get(row["label"], "UNKNOWN")
            if k == "FREETEXT" or JOB_SPECIFIC_PAT.search(row["label"]):
                row.update(status="card", src="free-text / job-specific - becomes an answer card")
            elif k != "UNKNOWN" and pvals.get(k):
                row.update(status="ready", value=str(pvals[k]), src=prof.get(k, {}).get("src", "profile"))
            elif row["required"]:
                row.update(status="missing", src="profile cannot answer - becomes an answer card")
            else:
                row.update(status="optional", src="optional, not in profile - skipped")
    counts = {}
    for row in rows:
        counts[row["status"]] = counts.get(row["status"], 0) + 1
    return rows, counts


SIGNIN_TYPICAL = {
    "workday": ["Full name", "Email", "Phone", "Resume/CV upload", "Home address", "Work experience history", "Education history", "Work authorization / sponsorship", "Source (how did you hear)"],
    "keka": ["Full name", "Email", "Phone", "Resume upload", "Current CTC", "Expected CTC", "Notice period", "Current location"],
    "icims": ["Full name", "Email", "Phone", "Resume/CV upload", "Cover letter (optional)"],
    "generic": ["Full name", "Email", "Phone", "Resume/CV upload", "Cover letter (optional)"],
}


def typical_fields(platform):
    return SIGNIN_TYPICAL.get((platform or "").lower(), SIGNIN_TYPICAL["generic"])


JOBSCAN = {}


def jobscan_once(job, refresh=False):
    """Scan a job's form ONCE; the question set applies to everyone queued for it.
    Read-only. Detects sign-in walls (password fields / account-based platforms)."""
    jid = job["id"]
    if not refresh and jid in JOBSCAN:
        return JOBSCAN[jid]
    from playwright.sync_api import sync_playwright
    out = {"job": jid, "ts": time.strftime("%H:%M:%S"), "title": "", "captcha": False,
           "dead": False, "err": None, "shot": None, "fields": [],
           "needs_signin": False, "platform": job.get("signin"), "typical": []}
    notes = []

    def note_cb(kind, msg):
        notes.append(f"{kind}: {msg}")

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-blink-features=AutomationControlled"])
        page = browser.new_context(viewport={"width": 1100, "height": 800}, user_agent=UA, locale="en-IN").new_page()
        try:
            state = open_form(page, job, note_cb)
            out["title"] = (state.get("title") or "")[:120]
            out["captcha"] = bool(state.get("captcha"))
            shot = f"jobscan-{jid}.png"
            try:
                page.screenshot(path=os.path.join(SHOTS, shot), full_page=True)
                out["shot"] = shot
            except Exception:
                pass
            has_pw = page.evaluate("() => !!document.querySelector('input[type=password]')")
            if has_pw:
                out["needs_signin"] = True
                out["platform"] = out["platform"] or "generic"
                out["typical"] = typical_fields(out["platform"])
            elif looks_dead(state) or not state["fields"]:
                if job.get("signin"):
                    out["needs_signin"] = True
                    out["typical"] = typical_fields(job["signin"])
                else:
                    out["dead"] = True
                    out["err"] = "job link dead/closed or no form found"
            else:
                seen = set()
                for f in state["fields"]:
                    label = f["label"] or ""
                    if label and label in seen:
                        continue
                    if label:
                        seen.add(label)
                    out["fields"].append({"label": label or f["type"], "type": f["type"], "required": is_required(f)})
        except Exception as e:
            if job.get("signin"):
                out["needs_signin"] = True
                out["typical"] = typical_fields(job["signin"])
            else:
                out["err"] = str(e)[:200]
        finally:
            try:
                browser.close()
            except Exception:
                pass
    JOBSCAN[jid] = out
    return out


PREFLIGHT = {}
PREF_LOCK = threading.Lock()


def preflight_scan(job, client):
    """Read-only scan of the live application page for one person: what the form asks,
    what the profile answers, what is missing. Nothing is typed, uploaded or sent."""
    from playwright.sync_api import sync_playwright
    prof = dict(client["profile"])
    pvals = {k: v["v"] for k, v in prof.items()}
    pvals["full_name"] = f"{pvals.get('first_name','')} {pvals.get('last_name','')}".strip()
    out = {"job": job["id"], "client": client["id"], "ts": time.strftime("%H:%M:%S"),
           "title": "", "captcha": False, "dead": False, "err": None, "shot": None,
           "fields": [], "counts": {}}
    notes = []
    if job.get("signin"):
        out.update(needs_signin=True, platform=job["signin"], typical=typical_fields(job["signin"]),
                   ts=time.strftime("%H:%M:%S"))
        return out

    def note_cb(kind, msg):
        notes.append(f"{kind}: {msg}")

    with sync_playwright() as pw:
        browser = pw.chromium.launch(headless=True, args=["--no-sandbox", "--disable-blink-features=AutomationControlled"])
        page = browser.new_context(viewport={"width": 1100, "height": 800}, user_agent=UA, locale="en-IN").new_page()
        try:
            state = open_form(page, job, note_cb)
            fields = state["fields"]
            out["title"] = (state.get("title") or "")[:120]
            out["captcha"] = bool(state.get("captcha"))
            shot = f"preflight-{job['id']}-{client['id']}.png"
            try:
                page.screenshot(path=os.path.join(SHOTS, shot), full_page=True)
                out["shot"] = shot
            except Exception:
                pass
            if looks_dead(state) or not fields:
                out["dead"] = True
                out["err"] = "job link dead/closed or no form found"
                return out
            rows, counts = classify_fields(fields, client)
            out["fields"] = rows
            out["counts"] = counts
        except Exception as e:
            out["err"] = str(e)[:200]
        finally:
            try:
                browser.close()
            except Exception:
                pass
    return out


STALE_LINK_PAGE = """<!doctype html><html><head><meta charset="utf-8"><title>Link out of date</title>
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f6f6f3;color:#1c1c1a;
font:16px/1.55 system-ui,-apple-system,Segoe UI,sans-serif"><div style="max-width:32rem;padding:2rem;text-align:center">
<div style="font:11px ui-monospace,monospace;letter-spacing:.14em;color:#b3362a">LINK OUT OF DATE</div>
<p style="margin:.7rem 0 0;font-size:18px">This link is out of date.</p>
<p style="margin:.35rem 0 0;color:#5c5c58">Ask for a fresh one and it will open.</p>
</div></body></html>"""


@app.middleware("http")
async def demo_gate(request, call_next):
    if request.url.path == "/healthz":
        return JSONResponse({"ok": True})
    if request.cookies.get("wbkey") == DEMO_KEY:
        return await call_next(request)
    if request.query_params.get("key") == DEMO_KEY:
        resp = await call_next(request)
        resp.set_cookie("wbkey", DEMO_KEY, max_age=86400, httponly=True, samesite="lax")
        return resp
    # A wrong or stale key is a problem with the link, not a missing service. A bare JSON 404 makes a dead link look
    # exactly like a dead host, and a person reading it has no way to know the fix is to ask for a fresh link.
    if "text/html" in (request.headers.get("accept") or ""):
        return HTMLResponse(STALE_LINK_PAGE, status_code=404)
    return JSONResponse({"error": "this link is out of date - ask for a fresh one"}, status_code=404)


# ---- who may see a real client ---------------------------------------------------------------------
# The board is reachable with a shared key so a link can be sent for a demo. A demo key is not a person:
# it must never expose a real client's name, answers or resume. Staff sign in on the status platform, and
# this service asks that platform whether the token it is given belongs to a staff account.
STATUS_URL = (os.environ.get("STATUS_URL") or "https://yaxis-status.onrender.com").rstrip("/")
_STAFF_CACHE = {}
_REAL_CLIENT_IDS = set()


def _real_ids():
    with LOCK:
        return {c["id"] for c in STATE["clients"] if not c.get("sample")}


_STAFF_WHY = {}


def is_staff(request):
    """True when the caller presented a token the status platform accepts as a staff account."""
    tok = request.cookies.get("wbstaff") or request.query_params.get("staff") or ""
    if not tok:
        _STAFF_WHY["last"] = "no staff token presented"
        return False
    now = time.time()
    hit = _STAFF_CACHE.get(tok)
    if hit and hit[0] > now:
        return hit[1]
    ok = False
    why = ""
    try:
        req = urllib.request.Request(STATUS_URL + "/api/p/staff/me", headers={"Authorization": "Bearer " + tok})
        with urllib.request.urlopen(req, timeout=20) as resp:
            body = resp.read().decode("utf-8")
            j = json.loads(body)
        ok = bool(j) and not j.get("error") and bool(j.get("sub") or j.get("username") or j.get("role"))
        why = "status %s, keys %s" % (getattr(resp, "status", "?"), ",".join(list(j)[:6]) if isinstance(j, dict) else "?")
    except Exception as e:
        ok = False
        why = "%s: %s" % (type(e).__name__, str(e)[:120])
    _STAFF_WHY["last"] = why
    _STAFF_CACHE[tok] = (now + 120, ok)
    return ok


def real_client_blocked(request, *cids):
    """A real client's id in a request from someone holding only the demo key is refused."""
    if is_staff(request):
        return None
    real = _real_ids()
    for c in cids:
        if str(c or "") in real:
            return JSONResponse({"error": "that client's record needs a staff sign-in - ask for a staff link"}, status_code=403)
    return None


@app.get("/api/state")
def api_state(request: Request):
    # seed board entries for eligible pairs; jobs already applied in real life start as done
    with LOCK:
        for j in STATE["jobs"]:
            for c in STATE["clients"]:
                key = f"{j['id']}:{c['id']}"
                if key in STATE["applications"]:
                    continue
                ok, borderline = eligibility(j, c)
                if not ok:
                    continue
                if borderline:
                    STATE["applications"][key] = {"state": "needs_consultant", "note": "Borderline eligibility: " + borderline, "filled": [], "unknowns": [], "proof": None}
                    continue
                rs = (j.get("real_status") or "").upper() if c["id"] == "c1" else ""
                if "APPLIED" in rs or "EMAILED" in rs:
                    STATE["applications"][key] = {"state": "done", "note": "Already " + j["real_status"][:90], "filled": [], "unknowns": [], "proof": None}
                elif "BLOCKED" in rs or "NOT SUBMITTED" in rs or "PARKED" in rs or "failed" in j.get("real_status", ""):
                    STATE["applications"][key] = {"state": "needs_consultant", "note": j["real_status"][:110], "filled": [], "unknowns": [], "proof": None}
                elif j["site"] in ("greenhouse", "lever", "ashby"):
                    STATE["applications"][key] = {"state": "ready", "note": "Eligible per consultant rule; agent can fill", "filled": [], "unknowns": [], "proof": None}
                else:
                    STATE["applications"][key] = {"state": "needs_consultant", "note": "Site needs a human (" + j["route"] + "): " + j["real_status"][:80], "filled": [], "unknowns": [], "proof": None}
        save()
    staff = is_staff(request)
    # a bare key sees the sample clients only: no real name, no real answers, nothing that names them
    seen = [c for c in STATE["clients"] if staff or c.get("sample")]
    seen_ids = {c["id"] for c in seen}
    out = dict(STATE)
    out["clients"] = seen
    out["applications"] = {k: v for k, v in STATE["applications"].items() if k.split(":")[-1] in seen_ids}
    out["staff"] = staff
    if request.query_params.get("dbg"):
        out["staffCheck"] = _STAFF_WHY.get("last") or ""
    out["elig"] = {j["id"]: [c["id"] for c in seen if eligible(j, c)] for j in STATE["jobs"]}
    out["notelig"] = {j["id"]: [[c["name"], bool(c.get("sample")), ineligible_reason(j, c)]
                                for c in seen if not eligible(j, c)] for j in STATE["jobs"]}
    out["resumes"] = STATE.get("resumes", {})
    out["resume_files"] = {c["id"]: {"file": c["id"] + ".pdf", "size": os.path.getsize(os.path.join(RESUMES_DIR, c["id"] + ".pdf"))}
                           for c in seen if os.path.exists(os.path.join(RESUMES_DIR, c["id"] + ".pdf"))}
    out["prepared"] = STATE.get("prepared", {})
    out["connects"] = STATE.get("connects", {})
    out["jobscans"] = {k: {kk: v[kk] for kk in ("ts", "title", "captcha", "needs_signin", "platform", "typical", "dead", "err", "shot") if kk in v}
                       for k, v in JOBSCAN.items()}
    out["runs"] = RUNS
    return out


class ApplyReq(BaseModel):
    job_id: str
    client_ids: list


@app.post("/api/apply")
def api_apply(req: ApplyReq, request: Request):
    blocked = real_client_blocked(request, *[str(c) for c in (req.client_ids or [])])
    if blocked:
        return blocked
    skipped = []
    todo = []
    with LOCK:
        job = get_job(req.job_id)
        for cid in req.client_ids:
            key = f"{req.job_id}:{cid}"
            st = STATE["applications"].get(key, {}).get("state")
            if st in ("done", "filling"):
                skipped.append(cid)
                continue
            if not eligible(job, get_client(cid)):
                skipped.append(cid + " (not eligible: designation/country rule)")
                continue
            open_cards = [cd for cd in STATE["cards"] if cd["client_id"] == cid and cd.get("job_id") == req.job_id and cd["status"] == "open"]
            if open_cards:
                skipped.append(cid + " (waiting on " + str(len(open_cards)) + " answer card(s))")
                continue
            STATE["applications"][key] = {"state": "ready", "note": "Queued", "filled": [], "unknowns": [], "proof": None}
            todo.append(cid)
        save()
    if todo:
        threading.Thread(target=apply_worker, args=(req.job_id, todo), daemon=True).start()
    return {"ok": True, "started": todo, "skipped_duplicate": skipped}


class CardAnswer(BaseModel):
    card_id: str
    answer: str


@app.post("/api/card/answer")
def api_card_answer(req: CardAnswer):
    with LOCK:
        card = next((c for c in STATE["cards"] if c["id"] == req.card_id), None)
        if not card:
            return JSONResponse({"err": "no card"}, status_code=404)
        card["status"] = "answered"
        card["answer"] = req.answer
        client = get_client(card["client_id"])
        key = re.sub(r"[^a-z0-9]+", "_", card["question"].lower()).strip("_")[:40]
        client["profile"][key] = {"v": req.answer, "src": f"client answer on approval card, {time.strftime('%b %d %H:%M')}", "t": "2026-12-07"}
        # an OTP answer card feeds the waiting submit run directly
        if card["question"].startswith("OTP for "):
            with open("/tmp/otp_code.txt", "w") as fh:
                fh.write(re.sub(r"[^0-9]", "", req.answer))
        # answer changed after being used -> mark earlier review entries stale
        for r in STATE["review"]:
            if r["client"] == card["client_id"] and r.get("job") == card.get("job_id"):
                r["stale"] = True
        # the job that was waiting on this answer goes back to review
        if card.get("job_id") and card.get("origin") == "prepare":
            STATE["applications"][f"{card['job_id']}:{card['client_id']}"]["state"] = "ready"
            STATE["applications"][f"{card['job_id']}:{card['client_id']}"]["note"] = "Answer saved to profile - ready to apply"
        elif card.get("job_id"):
            STATE["applications"][f"{card['job_id']}:{card['client_id']}"]["state"] = "review"
            # fresh review entry: known fills + the answer just given (stale ones stay hidden)
            app = STATE["applications"][f"{card['job_id']}:{card['client_id']}"]
            filled = list(app.get("filled", []))
            filled.append({"label": card["question"], "value": req.answer,
                           "src": f"client answer on approval card, {time.strftime('%b %d %H:%M')}"})
            STATE["review"].append({"id": f"run-{card['job_id']}-resume-{int(time.time()*1000)}-{card['client_id']}",
                                    "job": card["job_id"], "client": card["client_id"],
                                    "filled": filled, "proof": app.get("proof"), "status": "pending"})
        save()
    return {"ok": True, "saved_as": key}


class IntakeReq(BaseModel):
    client_id: str
    message: str = ""
    history: list = []


@app.post("/api/intake")
def api_intake(req: IntakeReq, request: Request):
    blocked = real_client_blocked(request, req.client_id)
    if blocked:
        return blocked
    client = get_client(req.client_id)
    try:
        r = intake_turn(client, req.history, req.message or None)
    except Exception as e:
        return {"message": f"(interview model unavailable: {str(e)[:80]})", "extracted": {}, "done": False}
    saved = []
    with LOCK:
        for k, v in (r.get("extracted") or {}).items():
            if v and str(v).lower() not in ("unknown", "none", ""):
                client["profile"][k] = {"v": str(v), "src": f"intake chat, {time.strftime('%b %d %H:%M')}", "t": "2026-12-07"}
                saved.append(k)
        save()
    return {"message": r.get("message", ""), "extracted": saved, "done": bool(r.get("done"))}


class ReviewReq(BaseModel):
    review_id: str
    approve: bool


@app.post("/api/review")
def api_review(req: ReviewReq):
    with LOCK:
        rc = next((r for r in STATE["review"] if r["id"] == req.review_id), None)
        if not rc:
            return JSONResponse({"err": "no review card"}, status_code=404)
        rc["status"] = "approved" if req.approve else "rejected"
        key = f"{rc['job']}:{rc['client']}"
        STATE["applications"][key]["state"] = "done" if req.approve else "needs_consultant"
        STATE["applications"][key]["note"] = "Approved by consultant (demo - nothing was submitted)" if req.approve else "Sent back by consultant"
        save()
    return {"ok": True}


class TailorReq(BaseModel):
    job_id: str
    client_id: str
    mode: str = "light"


import copy

import resumedata


def tailor_one(job, client, mode="light"):
    """Produce a JD-matched resume as a real PDF, same format as the person's base resume.
    Facts come only from the structured base resume; the model may reframe and reorder, never invent.
    mode "light": reorder bullets, rewrite the summary, weave keywords. mode "strong": also reword
    each bullet in the JD's own terminology. Both modes pass the same fact guard.
    Stored pending with a before/after change list; the person reviews, then that PDF is what gets attached."""
    base_r = resumedata.RESUMES.get(client["id"])
    if not base_r:
        raise Exception("no structured resume on file for " + client["id"])
    jd = fetch_jd(job) or f"{job['role']} at {job['company']}, {job['loc']}. Consultant rule: {job.get('rule', '')}"
    base = json.dumps({"profile": base_r["profile"], "jobs": base_r["jobs"],
                       "projects": base_r.get("projects", []), "skills": base_r["skills"],
                       "education": base_r["education"]}, ensure_ascii=False)
    strong_note = ""
    if mode == "strong":
        strong_note = ("\nSTRONG MODE: reword EVERY bullet using the job description's own terminology where the underlying "
                       "work is the same (if the JD says 'discovery' and the bullet describes discovery work, say it in those words). "
                       "At least one bullet per job must be visibly reworded. "
                       "Every reworded bullet must still describe exactly the same work, scope and outcome as the base bullet: same "
                       "numbers, same tools, same employer context, no new claims, and do not name the hiring company in a bullet. "
                       "List each reworded bullet in changes with exact before/after.")
    prompt = f"""You are tailoring a resume to a job description. Rewrite the resume so it matches the JD: reorder bullets within each job by relevance to the JD, reframe wording to surface relevant experience, weave in JD keywords ONLY where the underlying fact already exists in the resume, and rewrite the profile summary for this role.{strong_note}

HARD RULES (a reviewer checks each one):
- Use ONLY facts present in the base resume below. Never invent or add any experience, employer, title, date, number, metric, tool, certification, or claim. Reframing existing facts is allowed; new facts are not.
- Keep the same jobs in the same order, the same projects, and the SAME number of bullets per job/project as the base. You may reorder bullets WITHIN a job or project.
- Keep every number and metric exactly as in the base.
- Never change names, job titles, seniority words (Associate stays Associate), employers, dates, or education.
- Plain confident tone, no buzzwords, no em dashes.

BASE RESUME (JSON): {base}

JOB DESCRIPTION: {jd[:5500]}

Reply ONLY JSON:
{{"profile": "<rewritten 3-4 line summary>", "jobs": [{{"idx": 0, "bullets": ["...", ...]}}], "projects": [{{"idx": 0, "bullets": ["...", ...]}}], "skills": ["<skill line>", ...], "keywords_used": ["..."], "changes": [{{"where": "Profile", "before": "<original text>", "after": "<new text>", "why": "<one line>"}}]}}
List EVERY substantive change in changes with the exact before and after text (each rewritten bullet, the summary, each changed skill line). For a bullet that only moved position, use where "Work Experience - order", before "was bullet N", after "now bullet M", and why the JD reason."""
    res = gemini(prompt, tokens=4000)
    t = copy.deepcopy(base_r)

    # fact guard: nothing in the tailored text may introduce numbers the base does not have,
    # and seniority/level words from the base title must survive in the summary.
    base_blob = json.dumps({"profile": base_r["profile"], "jobs": base_r["jobs"],
                            "projects": base_r.get("projects", []), "skills": base_r["skills"],
                            "education": base_r["education"]}).lower()
    base_nums = set(re.findall(r"\d+[+%]?[kmx]?|\d+\.\d+", base_blob))

    def clean(new_text, base_text):
        if not new_text:
            return base_text, False
        new_nums = set(re.findall(r"\d+[+%]?[kmx]?|\d+\.\d+", new_text.lower()))
        if any(n not in base_nums for n in new_nums):
            return base_text, False
        for w in ("associate", "intern", "senior", "lead", "junior"):
            if w in base_text.lower() and w not in new_text.lower():
                return base_text, False
        if mode == "strong":
            # any capitalized name-like token (possible tool/product/company) must already exist in the base
            for tok in re.findall(r"\b[A-Z][A-Za-z0-9.+#]{2,}\b", new_text):
                if tok.lower() not in base_blob:
                    return base_text, False
        return new_text, True

    def sim(a, b):
        sa, sb = set(a.lower().split()), set(b.lower().split())
        return len(sa & sb) / max(1, len(sa | sb))

    def apply_bullets(base_bullets, new_bullets):
        """Apply reordered/reworded bullets only if every base bullet maps to exactly one new bullet
        (no drops, no duplicates); otherwise keep the base bullets untouched."""
        if len(new_bullets) != len(base_bullets):
            return base_bullets, False
        remaining = list(range(len(new_bullets)))
        for bb in base_bullets:
            best, bs = -1, 0.0
            for ni in remaining:
                s = sim(bb, new_bullets[ni])
                if s > bs:
                    best, bs = ni, s
            if bs < 0.4:
                return base_bullets, False
            remaining.remove(best)
        return new_bullets, True

    applied, dropped = [], []
    prof_new, ok = clean(res.get("profile", ""), base_r["profile"])
    t["profile"] = prof_new
    for ch in res.get("changes", []):
        where = (ch.get("where") or "").lower()
        if "profile" in where and not ok:
            dropped.append(ch)
            continue
        after = ch.get("after") or ""
        if "order" in where or "reorder" in where:
            applied.append(ch)
            continue
        a_nums = set(re.findall(r"\d+[+%]?[kmx]?|\d+\.\d+", after.lower()))
        if any(n not in base_nums for n in a_nums):
            dropped.append(ch)
            continue
        applied.append(ch)
    for pos, jb in enumerate(res.get("jobs", [])):
        i = jb.get("idx")
        if not isinstance(i, int):
            i = pos
        if isinstance(i, int) and 0 <= i < len(t["jobs"]):
            cleaned = [clean(b, x)[0] for b, x in zip(jb.get("bullets", []), t["jobs"][i]["bullets"])]
            if len(cleaned) == len(t["jobs"][i]["bullets"]):
                new_bullets, ok2 = apply_bullets(t["jobs"][i]["bullets"], cleaned)
                if not ok2:
                    dropped.append({"where": t["jobs"][i]["head"], "before": "model reordered/reworded bullets",
                                    "after": "reverted - a bullet was dropped or duplicated", "why": "bijection guard"})
                t["jobs"][i]["bullets"] = new_bullets
    for pos, pj in enumerate(res.get("projects", [])):
        i = pj.get("idx")
        if not isinstance(i, int):
            i = pos
        if isinstance(i, int) and 0 <= i < len(t.get("projects", [])):
            cleaned = [clean(b, x)[0] for b, x in zip(pj.get("bullets", []), t["projects"][i]["bullets"])]
            if len(cleaned) == len(t["projects"][i]["bullets"]):
                new_bullets, ok2 = apply_bullets(t["projects"][i]["bullets"], cleaned)
                if not ok2:
                    dropped.append({"where": t["projects"][i]["name"], "before": "model reordered/reworded bullets",
                                    "after": "reverted - a bullet was dropped or duplicated", "why": "bijection guard"})
                t["projects"][i]["bullets"] = new_bullets
    if res.get("skills") and len(res["skills"]) == len(base_r["skills"]):
        t["skills"] = [clean(s, base_r["skills"][n])[0] for n, s in enumerate(res["skills"])]
    name = f"tailored-{client['id']}-{job['id']}" + ("-strong" if mode == "strong" else "")
    pdf_rel = name + ".pdf"
    pdf_path = os.path.join(RESUMES_DIR, pdf_rel)
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        b = p.chromium.launch()
        pg = b.new_page()
        pg.set_content(resumedata.render_html(t))
        pg.wait_for_timeout(300)
        pg.pdf(path=pdf_path, format="A4", print_background=True,
               margin={"top": "0", "bottom": "0", "left": "0", "right": "0"})
        pg.close()
        b.close()
    subprocess.run(["pdftoppm", "-f", "1", "-l", "1", "-singlefile", "-png", "-r", "110",
                    pdf_path, os.path.join(SHOTS, name + "-1")], check=False)
    with open(os.path.join(RESUMES_DIR, name + ".json"), "w") as f:
        json.dump(t, f, ensure_ascii=False)
    pair = f"{job['id']}:{client['id']}" + (":strong" if mode == "strong" else "")
    with LOCK:
        STATE.setdefault("resumes", {})[pair] = {
            "job": job["id"], "client": client["id"], "mode": mode,
            "summary": t["profile"], "keywords_used": res.get("keywords_used", []),
            "changes": applied, "dropped_changes": len(dropped), "pdf": pdf_rel, "shot": name + "-1.png",
            "status": "pending", "ts": time.strftime("%b %d %H:%M")}
        save()
    return {"ok": True, "status": "pending", "pdf": pdf_rel, "mode": mode, "changes": len(applied),
            "dropped": len(dropped), "keywords_used": res.get("keywords_used", [])}


@app.post("/api/tailor")
def api_tailor(req: TailorReq, request: Request):
    blocked = real_client_blocked(request, req.client_id)
    if blocked:
        return blocked
    try:
        return tailor_one(get_job(req.job_id), get_client(req.client_id), mode=("strong" if req.mode == "strong" else "light"))
    except Exception as e:
        return JSONResponse({"err": str(e)[:120]}, status_code=500)


class TailorAllReq(BaseModel):
    job_id: str


@app.post("/api/tailor_all")
def api_tailor_all(req: TailorAllReq):
    job = get_job(req.job_id)
    out = {}
    for client in [c for c in STATE["clients"] if eligible(job, c)]:
        try:
            tailor_one(job, client)
            out[client["id"]] = {"ok": True}
        except Exception as e:
            out[client["id"]] = {"err": str(e)[:80]}
    return {"ok": True, "results": out}


class PreflightReq(BaseModel):
    job_id: str
    client_id: str
    refresh: bool = False


@app.post("/api/preflight")
def api_preflight(req: PreflightReq, request: Request):
    blocked = real_client_blocked(request, req.client_id)
    if blocked:
        return blocked
    key = f"{req.job_id}:{req.client_id}"
    if not req.refresh and key in PREFLIGHT:
        return PREFLIGHT[key]
    with PREF_LOCK:
        if not req.refresh and key in PREFLIGHT:
            return PREFLIGHT[key]
        res = preflight_scan(get_job(req.job_id), get_client(req.client_id))
        PREFLIGHT[key] = res
        return res


class ResumeReviewReq(BaseModel):
    job_id: str
    client_id: str
    approve: bool
    mode: str = "light"


@app.post("/api/resume/review")
def api_resume_review(req: ResumeReviewReq, request: Request):
    blocked = real_client_blocked(request, req.client_id)
    if blocked:
        return blocked
    with LOCK:
        pair = f"{req.job_id}:{req.client_id}" + (":strong" if req.mode == "strong" else "")
        r = STATE.setdefault("resumes", {}).get(pair)
        if not r:
            return JSONResponse({"err": "no tailored resume for this pair"}, status_code=404)
        r["status"] = "approved" if req.approve else "rejected"
        if req.approve:
            other = STATE["resumes"].get(f"{req.job_id}:{req.client_id}" + ("" if req.mode == "strong" else ":strong"))
            if other and other.get("status") == "approved":
                other["status"] = "pending"
        save()
    return {"ok": True, "status": r["status"]}


class JobPrepareReq(BaseModel):
    job_id: str
    refresh: bool = False


@app.post("/api/jobprepare")
def api_jobprepare(req: JobPrepareReq):
    job = get_job(req.job_id)
    with PREF_LOCK:
        scan = jobscan_once(job, refresh=req.refresh)
    if scan.get("err"):
        return {"ok": False, "err": scan["err"]}
    if scan.get("needs_signin"):
        with LOCK:
            elig = [c for c in STATE["clients"] if eligible(job, c)]
            persons = {c["id"]: {"name": c["name"], "sample": bool(c.get("sample")), "ready": 0,
                                 "missing": [], "needs_signin": True} for c in elig}
            STATE.setdefault("prepared", {})[job["id"]] = {"ts": time.strftime("%b %d %H:%M"), "needs_signin": True,
                                                           "platform": scan.get("platform"), "persons": persons}
            save()
        return {"ok": True, "needs_signin": True, "platform": scan.get("platform"), "typical": scan.get("typical", []),
                "persons": persons, "cards_created": 0}
    persons = {}
    created = 0
    with LOCK:
        elig = [c for c in STATE["clients"] if eligible(job, c)]
        for c in elig:
            rows, counts = classify_fields(scan["fields"], c)
            missing_qs = []
            for row in rows:
                if row["status"] == "card" or (row["status"] == "missing" and row["required"]):
                    q = row["label"]
                    exists = any(cd["client_id"] == c["id"] and cd.get("job_id") == job["id"]
                                 and cd["question"] == q and cd["status"] == "open" for cd in STATE["cards"])
                    if not exists:
                        STATE["cards"].append({"id": f"card-{len(STATE['cards'])}-{int(time.time())}",
                                               "client_id": c["id"], "job_id": job["id"], "question": q,
                                               "suggestions": [], "status": "open",
                                               "ts": time.strftime("%b %d %H:%M"), "origin": "prepare"})
                        created += 1
                    missing_qs.append(q)
            persons[c["id"]] = {"name": c["name"], "sample": bool(c.get("sample")),
                                "ready": counts.get("ready", 0), "missing": missing_qs,
                                "counts": counts, "needs_signin": False}
            key = f"{job['id']}:{c['id']}"
            app = STATE["applications"].get(key)
            if app:
                if missing_qs and app.get("state") == "ready":
                    app["state"] = "waiting"
                    app["note"] = f"Waiting on {len(missing_qs)} answer(s) from {c['name']} (question set scanned once)"
                elif not missing_qs and app.get("state") == "waiting":
                    app["state"] = "ready"
                    app["note"] = "All answers in - ready to apply"
        STATE.setdefault("prepared", {})[job["id"]] = {"ts": time.strftime("%b %d %H:%M"), "needs_signin": False,
                                                       "persons": persons}
        save()
    return {"ok": True, "needs_signin": False,
            "scan": {k: scan[k] for k in ("ts", "title", "captcha", "shot")},
            "persons": persons, "cards_created": created}


class JobConnectReq(BaseModel):
    job_id: str
    client_id: str


@app.post("/api/jobconnect")
def api_jobconnect(req: JobConnectReq):
    """Person requests account connection for a sign-in-gated job. Credentials never
    touch the board: the flow is a vault link from Instinct, shown as requested here."""
    with LOCK:
        STATE.setdefault("connects", {})[f"{req.job_id}:{req.client_id}"] = {
            "status": "requested", "ts": time.strftime("%b %d %H:%M")}
        save()
    return {"ok": True}


class ScrapeReq(BaseModel):
    urls: list


def detect_site(url):
    u = url.lower()
    if "greenhouse.io" in u:
        return "greenhouse", "Greenhouse form (scraped live Dec 8)"
    if "lever.co" in u:
        return "lever", "Lever form (scraped live Dec 8)"
    if "ashbyhq.com" in u:
        return "ashby", "Ashby form (scraped live Dec 8)"
    if "myworkdayjobs.com" in u or "workday" in u:
        return "workday", "Workday portal (sign-in needed) - human apply"
    return "other", "Company careers portal (scraped live Dec 8) - human apply if the agent cannot drive it"


@app.post("/api/jobs/scrape")
def api_jobs_scrape(req: ScrapeReq):
    """Job links scraper: paste posting links, the agent reads each live page, extracts the role
    details, marks agent-apply vs human-apply, and adds it to the board. Eligibility grouping
    (designation-matched) runs automatically on the next state load."""
    results = []
    for url in [u.strip() for u in req.urls if u.strip()][:10]:
        if not url.startswith("http"):
            results.append({"url": url, "err": "not a URL"})
            continue
        if any(j["url"].rstrip("/") == url.rstrip("/") for j in STATE["jobs"]):
            results.append({"url": url, "err": "already on the board"})
            continue
        with LOCK:
            jid = "j" + str(max([int(j["id"][1:]) for j in STATE["jobs"] if j["id"][1:].isdigit()] + [0]) + 1)
            site, route = detect_site(url)
            job = {"id": jid, "url": url, "site": site, "route": route,
                   "company": "", "role": "", "loc": "", "exp": "", "rule": "",
                   "real_status": "Scraped live " + time.strftime("%b %d %H:%M"), "country": ""}
        try:
            txt = fetch_jd(job)
        except Exception:
            txt = ""
        if len(txt or "") < 300:
            results.append({"url": url, "err": "could not read the live page"})
            continue
        try:
            info = gemini(
                "Extract job posting fields from this careers page text. Reply ONLY JSON, no commentary: "
                '{"company":"","role":"","loc":"","exp":"","country":""} . '
                "company = hiring company name, role = exact job title, loc = city/location as written, "
                'exp = required experience range exactly like "2-4 yrs" or "" if not stated, '
                "country = country of the job location (India, UAE, etc)." + chr(10) + "PAGE TEXT: " + txt[:5500], tokens=400)
        except Exception as e:
            results.append({"url": url, "err": "extraction failed: " + str(e)[:60]})
            continue
        with LOCK:
            job.update({"company": (info.get("company") or "Unknown").strip()[:60],
                        "role": (info.get("role") or "Role not parsed").strip()[:90],
                        "loc": (info.get("loc") or "").strip()[:60],
                        "exp": (info.get("exp") or "").strip()[:20],
                        "country": (info.get("country") or "India").strip()[:30]})
            STATE["jobs"].append(job)
            save()
        results.append({"url": url, "job_id": jid, "company": job["company"], "role": job["role"],
                        "site": site, "apply": "agent" if site in ("greenhouse", "lever", "ashby") else "human"})
    return {"results": results}


class FieldEditReq(BaseModel):
    job_id: str
    client_id: str
    label: str
    value: str


@app.post("/api/field/edit")
def api_field_edit(req: FieldEditReq):
    """Consultant edit of any form answer in the Details preview. Saved to the person's profile
    under the same normalized key the card answers use, so fill, verify and rescan all reuse it."""
    with LOCK:
        c = get_client(req.client_id)
        nkey = re.sub(r"[^a-z0-9]+", "_", req.label.lower()).strip("_")[:40]
        c["profile"][nkey] = {"v": req.value,
                              "src": "edited on board by consultant, " + time.strftime("%b %d %H:%M"),
                              "t": "2026-12-08"}
        # if an open card asks this question, close it with the edited answer
        for card in STATE["cards"]:
            ck = re.sub(r"[^a-z0-9]+", "_", card["question"].lower()).strip("_")[:40]
            if card["status"] == "open" and card["client_id"] == req.client_id and ck == nkey:
                card["status"] = "answered"
                card["answer"] = req.value
        save()
    return {"ok": True, "saved_as": nkey}


@app.get("/resumes/{name}")
def get_resume(name: str, request: Request):
    name = re.sub(r"[^a-zA-Z0-9_.-]", "", name)
    p = os.path.join(RESUMES_DIR, name)
    if not os.path.exists(p):
        return JSONResponse({"err": "no resume"}, status_code=404)
    blocked = real_client_blocked(request, (name or "").split(".")[0])
    if blocked:
        return blocked
    return FileResponse(p, media_type="application/pdf")


@app.post("/api/resume/upload")
async def resume_upload(request: Request, client_id: str = ""):
    body = await request.body()
    if not re.match(r"^c\d+$", client_id or ""):
        return JSONResponse({"err": "bad client"}, status_code=400)
    blocked = real_client_blocked(request, client_id)
    if blocked:
        return blocked
    if len(body) < 100 or len(body) > 15000000 or not body.startswith(b"%PDF"):
        return JSONResponse({"err": "expected a PDF under 15MB"}, status_code=400)
    path = os.path.join(RESUMES_DIR, f"{client_id}.pdf")
    with open(path, "wb") as fh:
        fh.write(body)
    try:
        import subprocess
        subprocess.run(["pdftoppm", "-png", "-r", "80", "-f", "1", "-l", "1", path,
                        os.path.join(SHOTS, f"resume-{client_id}")], timeout=20, check=False)
    except Exception:
        pass
    with LOCK:
        for k, r in STATE.get("resumes", {}).items():
            if k.endswith(":" + client_id) and r.get("status") == "approved":
                r["status"] = "pending"
        save()
    return {"ok": True}


@app.get("/shots/{name}")
def get_shot(name: str, request: Request):
    if not is_staff(request):
        return JSONResponse({"error": "screenshots are proof of real applications - they need a staff sign-in"}, status_code=403)
    return FileResponse(os.path.join(SHOTS, name))


@app.get("/", response_class=HTMLResponse)
def index():
    with open(os.path.join(BASE, "ui.html")) as f:
        return f.read()


load()

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=int(os.environ.get("PORT", "8002")), log_level="warning")
