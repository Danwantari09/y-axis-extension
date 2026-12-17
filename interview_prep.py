"""Interview preparation. Three clearly separated sources, each labelled, none invented:

 A. Questions earlier Y-Axis clients chose to share (consent ticked, name never shown, personal details scrubbed).
 B. Public interview-review pages, found through Google Search grounding. Only sentences that Google ties to a source are shown,
    each with its link. We do not scrape AmbitionBox, Glassdoor or any other site. Plus direct search links to open yourself.
 C. General practice questions for the role, written by AI, labelled as not coming from the company.
"""
import json, re, time, urllib.parse, urllib.request

CACHE = {}


def _cn(s):
    import gmail_sync
    return gmail_sync._cn(s)


def _scrub(q):
    q = re.sub(r"[\w.+-]+@[\w-]+\.[\w.]+", "[email removed]", str(q))
    q = re.sub(r"\+?\d[\d\s().-]{7,}\d", "[number removed]", q)
    return re.sub(r"\s+", " ", q).strip()[:300]


def add_note(srv, cid, company, role, questions, share, rnd="", sample=False):
    company, role = str(company or "").strip()[:80], str(role or "").strip()[:80]
    qs = [_scrub(q) for q in (questions or []) if str(q).strip()][:15]
    if not company or not qs:
        return None, "company and at least one question are needed"
    with srv.LOCK:
        L = srv.jread("interview_notes.json", [])
        n = {"id": "in%d" % int(time.time() * 1000), "clientId": cid, "company": company, "role": role, "round": str(rnd or "")[:40], "questions": qs,
             "share": bool(share), "sample": bool(sample), "at": time.strftime("%Y-%m-%dT%H:%M:%S%z")}
        L.append(n)
        srv.jwrite("interview_notes.json", L)
    CACHE.clear()
    return n, None


def set_share(srv, cid, nid, share):
    with srv.LOCK:
        L = srv.jread("interview_notes.json", [])
        n = next((x for x in L if x["id"] == nid and x.get("clientId") == cid), None)
        if not n:
            return False
        n["share"] = bool(share)
        srv.jwrite("interview_notes.json", L)
    CACHE.clear()
    return True


def delete_note(srv, nid, cid=None):
    with srv.LOCK:
        L = srv.jread("interview_notes.json", [])
        keep = [x for x in L if not (x["id"] == nid and (cid is None or x.get("clientId") == cid))]
        srv.jwrite("interview_notes.json", keep)
    CACHE.clear()
    return len(keep) != len(L)


def seed_sample(srv):
    if any(x.get("sample") for x in srv.jread("interview_notes.json", [])):
        return 0
    add_note(srv, "sample", "Redbus", "Associate Product Manager", ["Walk me through a product you use daily and how you would improve it.",
             "How would you decide whether to add a new payment option to a bus-booking app?", "Tell me about a time you used data to change a decision."], True, "Round 1", True)
    add_note(srv, "sample", "Redbus", "Associate Product Manager", ["Estimate how many bus tickets are booked in India on a festival weekend.",
             "Which metric would you track to know if a new search filter works?"], True, "Round 2", True)
    return 2


def my_notes(srv, cid):
    return [n for n in srv.jread("interview_notes.json", []) if n.get("clientId") == cid]


def shared(srv, company, role, own_cid=None):
    want = _cn(company)
    out = []
    if not want:
        return out
    r = re.sub(r"[^a-z0-9 ]", " ", role.lower()).split() if role else []
    for n in srv.jread("interview_notes.json", []):
        if not (n.get("share") or n.get("clientId") == own_cid):
            continue
        have = _cn(n.get("company"))
        if have and (have == want or (len(want) >= 4 and (want in have or have in want))):
            nr = set(re.sub(r"[^a-z0-9 ]", " ", (n.get("role") or "").lower()).split())
            out.append((len(nr & set(r)), n))
    out.sort(key=lambda x: -x[0])
    return [n for _, n in out]


def search_links(company, role):
    q = urllib.parse.quote_plus(("%s %s interview questions" % (company, role)).strip())
    base = "https://www.google.com/search?q=" + q
    return [("AmbitionBox", base + "+site%3Aambitionbox.com"), ("Glassdoor", base + "+site%3Aglassdoor.co.in+OR+site%3Aglassdoor.com"),
            ("Reddit and others", base)]


def public_grounded(srv, company, role):
    """Sentences about real interview questions that Google Search grounding ties to a web source. Returns (items, error)."""
    key = getattr(srv, "GEMINI_KEY", "")
    if not key:
        return [], "no AI key"
    prompt = ("List interview questions that candidates have reported being asked at %s for %s, using public interview-review pages. "
              "One question per line, starting with '- '. Only questions found in the sources. If you find none, answer exactly NONE." % (company, role or "any role"))
    body = json.dumps({"contents": [{"parts": [{"text": prompt}]}], "tools": [{"google_search": {}}], "generationConfig": {"temperature": 0}}).encode()
    try:
        req = urllib.request.Request("https://generativelanguage.googleapis.com/v1beta/models/%s:generateContent" % srv.GEMINI_MODEL, data=body,
                                     headers={"Content-Type": "application/json", "x-goog-api-key": key})
        r = json.loads(urllib.request.urlopen(req, timeout=40).read())
        cand = r["candidates"][0]
        gm = cand.get("groundingMetadata") or {}
        chunks = gm.get("groundingChunks") or []
        items, seen = [], set()
        for sup in gm.get("groundingSupports") or []:
            seg = (sup.get("segment") or {}).get("text", "").strip()
            for line in seg.split("\n"):
                line = line.strip().lstrip("-*\u2022 ").strip()
                if len(line) < 12 or line.upper() == "NONE" or line in seen:
                    continue
                srcs = []
                for i in sup.get("groundingChunkIndices") or []:
                    if i < len(chunks) and chunks[i].get("web"):
                        w = chunks[i]["web"]
                        srcs.append({"title": w.get("title") or "source", "url": w.get("uri")})
                if srcs:
                    seen.add(line)
                    items.append({"q": line[:300], "sources": srcs[:2]})
        return items[:10], ""
    except Exception as e:
        return [], type(e).__name__


FALLBACK = ["Tell me about yourself and why this role.", "Why do you want to work at this company?", "Describe a project you are proud of and your part in it.",
            "Tell me about a time you disagreed with someone and how you handled it.", "What is your biggest weakness, and what are you doing about it?",
            "Where do you see yourself in three years?", "How do you prioritise when everything is urgent?", "Do you have questions for us?"]


def general(srv, company, role):
    import cap_portal
    txt, model = cap_portal._llm_text(srv, "You write interview practice questions. Reply with 8 lines, one question each, starting with '- '. No answers, no company facts.",
                                      "Role: %s. Company: %s. Mix role-specific, behavioural and one case or estimation question." % (role or "general", company))
    qs = [l.strip().lstrip("-*\u2022 ").strip() for l in (txt or "").split("\n") if l.strip().startswith(("-", "*", "\u2022"))]
    qs = [q[:240] for q in qs if len(q) > 12][:8]
    return (qs, "AI-written") if qs else (FALLBACK, "standard list")


def build(srv, cid, company, role):
    """Everything for one company and role, as plain data. Cached 6 hours for the public and general parts."""
    key = (_cn(company), re.sub(r"\W+", "", (role or "").lower()))
    c = CACHE.get(key)
    if not c or time.time() - c["t"] > 6 * 3600:
        pub, err = public_grounded(srv, company, role)
        gen, how = general(srv, company, role)
        c = CACHE[key] = {"t": time.time(), "pub": pub, "err": err, "gen": gen, "how": how}
    notes = shared(srv, company, role, cid)
    return {"company": company, "role": role, "shared": [{"id": n["id"], "role": n.get("role"), "round": n.get("round"), "questions": n["questions"], "sample": bool(n.get("sample")),
                                                           "mine": n.get("clientId") == cid, "shared": bool(n.get("share"))} for n in notes],
            "public": c["pub"], "publicError": c["err"], "links": search_links(company, role), "general": c["gen"], "generalHow": c["how"]}


def telegram_text(p):
    """Message parts (HTML, <b> only; every value escaped) for Telegram."""
    from telegram_notify import esc
    head = "<b>Interview prep: %s%s</b>" % (esc(p["company"]), (" · " + esc(p["role"])) if p["role"] else "")
    a = ["<b>1. Shared by earlier Y-Axis clients</b> (anonymised, shared with consent)"]
    if p["shared"]:
        for n in p["shared"][:3]:
            a.append("%s%s" % ("[SAMPLE] " if n["sample"] else "", esc(n.get("role") or "role not stated")) + ((" · " + esc(n["round"])) if n.get("round") else ""))
            a += ["- " + esc(q) for q in n["questions"][:5]]
    else:
        a.append("None shared yet for this company.")
    b = ["<b>2. Public interview reviews</b> (found via web search, each with its link)"]
    if p["public"]:
        for it in p["public"][:6]:
            b.append("- %s\n  Source: %s" % (esc(it["q"]), esc(" , ".join("%s %s" % (s["title"], s["url"]) for s in it["sources"]))))
    else:
        b.append("No sourced questions found right now%s. Open the reviews yourself:" % ((" (" + esc(p["publicError"]) + ")") if p["publicError"] else ""))
    b += ["- %s: %s" % (esc(n), esc(u)) for n, u in p["links"]]
    c = ["<b>3. General practice</b> (%s, not from this company)" % esc(p["generalHow"])] + ["- " + esc(q) for q in p["general"][:8]]
    c.append("Nothing here is a promise of what you will be asked.")
    return [head + "\n\n" + "\n".join(a), "\n".join(b), "\n".join(c)]


INTENT = re.compile(r"interview\s+(?:at|with|from|for|in)\s+(?P<co>[A-Za-z0-9][\w &.\-]{1,40}?)(?:\s+(?:as|for|in)\s+(?:an?\s+|the\s+)?(?P<role>[A-Za-z][\w &/.\-]{1,50}?))?\s*[.!?]*$", re.I)


def parse_intent(text):
    if not re.search(r"\binterview", text, re.I) or not re.search(r"\b(got|have|having|scheduled|received|invited|called|selected|shortlisted|lined up|attend|prepare|prep)\b", text, re.I):
        return None
    m = INTENT.search(text.strip())
    if not m:
        return None
    return m.group("co").strip(), (m.group("role") or "").strip()


def parse_prep_cmd(arg):
    arg = arg.strip()
    if "|" in arg:
        a, b = arg.split("|", 1)
        return a.strip(), b.strip()
    m = re.match(r"^(.+?)\s+as\s+(.+)$", arg, re.I)
    return (m.group(1).strip(), m.group(2).strip()) if m else (arg, "")
