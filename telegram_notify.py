"""Telegram notifications for clients. Standard library only.
A client links their Telegram with a one-time code (/start CODE sent to the Y-Axis bot), then picks in the dashboard:
  each   = a message for every new application and every employer outcome the consultant logs
  half   = a summary at 09:00 and 21:00 (India time)
  daily  = a summary at 09:00 (India time)
  off    = nothing
Messages only repeat what is in the client's own record. Nothing is invented.
Token: TELEGRAM_BOT_TOKEN (env or .env). Webhook: POST /api/telegram/webhook, protected by a secret header."""
import hashlib, hmac, html as _html, json, os, re, secrets, threading, time, urllib.request, urllib.error
import datetime

MODES = ("off", "each", "half", "daily", "weekly")
IST = datetime.timezone(datetime.timedelta(hours=5, minutes=30))
CODE_TTL = 15 * 60
LINKS_FILE = "tglinks.json"
LOG = []   # last few send results, in memory (shown in /api/health)


def token(srv):
    return (srv.ENV.get("TELEGRAM_BOT_TOKEN") or os.environ.get("TELEGRAM_BOT_TOKEN") or "").strip()


def bot_name(srv):
    return (srv.ENV.get("TELEGRAM_BOT_USERNAME") or os.environ.get("TELEGRAM_BOT_USERNAME") or "yaxisbot").lstrip("@")


def api_base(srv):
    return (srv.ENV.get("TELEGRAM_API_BASE") or os.environ.get("TELEGRAM_API_BASE") or "https://api.telegram.org").rstrip("/")


def webhook_secret(srv):
    s = srv.ENV.get("TELEGRAM_WEBHOOK_SECRET") or os.environ.get("TELEGRAM_WEBHOOK_SECRET")
    if s:
        return s
    t = token(srv)
    # derived from the same signing secret the portal uses (SECRET_KEY, else the generated data/secret.key),
    # never from a fixed string anyone can read in the source
    key = _signing_key(srv)
    return hashlib.sha256(key + b"|tg|" + t.encode()).hexdigest()[:48]


def cron_secret(srv):
    s = srv.ENV.get("CRON_SECRET") or os.environ.get("CRON_SECRET")
    if s:
        return s
    key = _signing_key(srv)
    return hashlib.sha256(key + b"|cron").hexdigest()[:32]


def _signing_key(srv):
    k = srv.ENV.get("SECRET_KEY") or os.environ.get("SECRET_KEY")
    if k:
        return k.encode()
    import cap_portal
    return cap_portal._secret(srv)


def enabled(srv):
    return bool(token(srv))


def call(srv, method, payload):
    req = urllib.request.Request("%s/bot%s/%s" % (api_base(srv), token(srv), method), data=json.dumps(payload).encode(),
                                 headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read().decode())
        except Exception:
            return {"ok": False, "description": "HTTP %s" % e.code}
    except Exception as e:
        return {"ok": False, "description": str(e)[:200]}


def send(srv, chat_id, text, html=False, buttons=None):
    """html=True: text uses <b> only and every dynamic value is escaped by the caller (esc). buttons: rows of (label, callback_data)."""
    if not enabled(srv):
        return {"ok": False, "description": "TELEGRAM_BOT_TOKEN is not set"}
    pl = {"chat_id": chat_id, "text": text[:3900], "disable_web_page_preview": True}
    if html:
        pl["parse_mode"] = "HTML"
    if buttons:
        pl["reply_markup"] = {"inline_keyboard": [[{"text": b[0], "callback_data": b[1]} for b in row] for row in buttons]}
    r = call(srv, "sendMessage", pl)
    LOG.append({"at": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "ok": bool(r.get("ok")), "why": "" if r.get("ok") else str(r.get("description", ""))[:120]})
    del LOG[:-10]
    return r


def esc(x):
    return _html.escape(str(x or ""), quote=False)


def register_webhook(srv):
    """Tell Telegram where to POST updates. Needs the public https address (PUBLIC_URL or Render's own)."""
    base = (srv.PUBLIC_URL or os.environ.get("RENDER_EXTERNAL_URL", "")).rstrip("/")
    if not enabled(srv) or not base.startswith("https://"):
        return {"ok": False, "description": "needs TELEGRAM_BOT_TOKEN and an https public address"}
    call(srv, "setMyCommands", {"commands": [
        {"command": "snapshot", "description": "Your applications right now"},
        {"command": "updates", "description": "Choose how often I message you"},
        {"command": "status", "description": "Your current update setting"},
        {"command": "halfday", "description": "Summary at 9:00 and 21:00"},
        {"command": "daily", "description": "One summary at 9:00"},
        {"command": "weekly", "description": "One summary every Monday at 9:00"},
        {"command": "off", "description": "Stop updates"},
        {"command": "help", "description": "What I can do"}]})
    return call(srv, "setWebhook", {"url": base + "/api/telegram/webhook", "secret_token": webhook_secret(srv), "allowed_updates": ["message", "callback_query"]})


# ---- linking ----
def new_code(srv, cid):
    with srv.LOCK:
        links = srv.jread(LINKS_FILE, {})
        now = time.time()
        links = {k: v for k, v in links.items() if v.get("exp", 0) > now and v.get("cid") != cid}
        code = secrets.token_hex(4).upper()
        links[code] = {"cid": cid, "exp": now + CODE_TTL}
        srv.jwrite(LINKS_FILE, links)
    return code


def _tg(prof):
    return prof.get("telegram") or {}


def status(srv, cid):
    prof = srv.profiles().get(cid, {})
    t = _tg(prof)
    return {"enabled": enabled(srv), "bot": bot_name(srv), "linked": bool(t.get("chatId")), "mode": t.get("mode", "off") if t.get("chatId") else "off",
            "linkedAs": t.get("name", ""), "linkedAt": t.get("linkedAt", "")}


def set_mode(srv, cid, mode):
    if mode not in MODES:
        return False
    with srv.LOCK:
        ps = srv.profiles()
        t = ps[cid].get("telegram") or {}
        if not t.get("chatId"):
            return False
        t["mode"] = mode
        t["lastSlot"] = _slot_now(mode)   # start counting from now, no catch-up flood
        ps[cid]["telegram"] = t
        srv.jwrite("profiles.json", ps)
    return True


def unlink(srv, cid):
    with srv.LOCK:
        ps = srv.profiles()
        ps[cid].pop("telegram", None)
        srv.jwrite("profiles.json", ps)


MODE_TEXT = {"off": "off", "each": "every update", "half": "a summary at 9:00 and 21:00 (India time)", "daily": "one summary at 9:00 (India time)", "weekly": "one summary every Monday at 9:00 (India time)"}
GREET = re.compile(r"^\s*(hi+|hello+|hey+|hola|namaste|yo|good\s*(morning|afternoon|evening|night)|gm|start|snapshot|summary|dashboard)\W*$", re.I)
THANKS = re.compile(r"^\s*(thanks?|thank you|thx|ty|ok(ay)?|cool|great|nice|got it|bye|good ?bye|cheers)\W*$", re.I)
HELPW = re.compile(r"^\s*(help|menu|\?|what can you do|commands|options)\W*$", re.I)
ASKS = {}


def _first(prof):
    nm = (prof.get("name") or "").split()
    return nm[0].title() if nm else "there"


def _fmt(srv, iso):
    t = _pt(srv, iso)
    if not t:
        return "time not recorded"
    d = datetime.datetime.fromtimestamp(t, IST)
    return d.strftime("%-d %b, %-I:%M %p").replace("AM", "am").replace("PM", "pm")


def _role(j):
    t = j.get("title") or ""
    return "" if (not t or "not read" in t.lower()) else t


def _proof_bits(srv, j, sendable=None):
    """What proof exists. sendable='shot' or 'shot+pdf': only what the bot will actually attach."""
    pr = j.get("proof") or {}
    bits = []
    if _file_for(srv, pr.get("screenshot")):
        bits.append("screenshot")
    if sendable == "shot":
        return bits
    if _file_for(srv, pr.get("pdf")) or (sendable is None and pr.get("receipt")):
        bits.append("receipt")
    return bits


def _job_line(srv, j, n=None):
    role = _role(j)
    head = "<b>%s</b>%s" % (esc(j.get("company") or "company not captured"), (" · " + esc(role)) if role else "")
    tag = "" if j.get("real") else " (SAMPLE)"
    pb = _proof_bits(srv, j)
    if j.get("mails"):
        pb = pb + ["employer email"]
    return "%s%s%s\n   %s · %s · proof: %s" % ((str(n) + ". ") if n else "", head, tag, esc(j.get("stage")), _fmt(srv, j.get("date")), (" + ".join(pb) if pb else "none saved"))


def _employer_events(jobs):
    out = []
    for j in jobs:
        for e in j.get("events") or []:
            if e.get("kind") in ("rejected", "shortlisted", "interview", "offer", "withdrawn"):
                out.append((e.get("at") or "", j, e))
    out.sort(key=lambda x: x[0], reverse=True)
    return out


SNAP_BUTTONS = [[("Latest 5", "q:latest"), ("Awaiting a reply", "q:pending")],
                [("Employer replies", "q:replies"), ("Send latest proof", "q:proof")],
                [("Update settings", "q:mode")]]


def snapshot_text(srv, cid):
    prof = srv.profiles().get(cid, {})
    jobs = _jobs(srv, cid)
    head = "Hi %s. Here is your record right now." % esc(_first(prof))
    if not jobs:
        return head + "\n\nNo applications are on file yet. When your consultant applies for you, they show up here."
    today = datetime.datetime.now(IST).date()
    n_today = sum(1 for j in jobs if _pt(srv, j.get("date")) and datetime.datetime.fromtimestamp(_pt(srv, j["date"]), IST).date() == today)
    by = {}
    for j in jobs:
        by[j["stage"]] = by.get(j["stage"], 0) + 1
    lines = [head, "", "<b>Applications</b>", "Today: %d · Total: %d" % (n_today, len(jobs)),
             "Stages: " + ", ".join("%s %d" % (esc(k), v) for k, v in sorted(by.items())), "", "<b>Latest</b>"]
    for i, j in enumerate(jobs[:5], 1):
        lines.append(_job_line(srv, j, i))
    evs = _employer_events(jobs)
    lines.append("")
    if evs:
        _, j, e = evs[0]
        lines.append("<b>Last employer update</b>\n%s at %s · %s" % (esc(e.get("label")), esc(j.get("company") or "company not captured"), esc(_fmt(srv, e.get("at")))))
    else:
        lines.append("<b>Last employer update</b>\nNone logged yet. Your consultant adds them when an employer replies.")
    miss = sum(1 for j in jobs[:5] if not _role(j))
    if miss:
        lines.append("\nRole not captured for %d of these." % miss)
    return "\n".join(lines)


def send_snapshot(srv, chat_id, cid):
    send(srv, chat_id, snapshot_text(srv, cid), html=True, buttons=SNAP_BUTTONS)


HELP_TEXT = ("I show what is in your own Y-Axis record. I never guess.\n\n"
             "Ask me, for example:\n"
             "- How many applications do I have?\n"
             "- What did I apply for today?\n"
             "- Which are awaiting a reply?\n"
             "- Show proof for <company>\n"
             "- Why was I rejected?\n\n"
             "Interview coming up? Tell me, e.g. \"I got an interview at Redbus as APM\", or send /prep Redbus | APM. "
             "To help others, /share Redbus | APM | question one ; question two\n\n"
             "Commands: /snapshot, /prep, /share, /updates, /status, /halfday, /daily, /off, /help")
MODE_BUTTONS = [[("Every update", "mode:each")], [("Twice a day (9:00 and 21:00)", "mode:half")], [("Once a day (9:00)", "mode:daily")], [("Once a week (Monday 9:00)", "mode:weekly")], [("Off", "mode:off")]]


def _mode_prompt(srv, chat_id, cid):
    cur = status(srv, cid)["mode"]
    send(srv, chat_id, "Updates are set to: %s.\nHow often should I message you? (India time)" % MODE_TEXT[cur], buttons=MODE_BUTTONS)


def _set_mode_msg(srv, chat_id, cid, mode):
    if set_mode(srv, cid, mode):
        send(srv, chat_id, {"each": "Done. I will message you for every new application and every employer update.",
                            "half": "Done. You will get a summary at 9:00 and 21:00 (India time).",
                            "daily": "Done. You will get one summary at 9:00 (India time).",
                            "weekly": "Done. You will get one summary every Monday at 9:00 (India time), covering the week before.",
                            "off": "Done. No more automatic messages. You can still ask me anything, and /updates turns them back on."}[mode])


def _need_link(srv, chat_id):
    send(srv, chat_id, "Hi, I'm the Y-Axis updates bot. This chat is not linked to an account yet.\nOpen your Y-Axis dashboard, go to Notifications, press 'Link Telegram', then send me the code or tap the link.")


def _answer_button(srv, chat_id, cid, key):
    jobs = _jobs(srv, cid)
    if key == "mode":
        return _mode_prompt(srv, chat_id, cid)
    if not jobs and key != "replies":
        return send(srv, chat_id, "No applications are on file yet.")
    if key == "latest":
        txt = "<b>Latest applications</b>\n" + "\n".join(_job_line(srv, j, i) for i, j in enumerate(jobs[:5], 1))
        if any(not _role(j) for j in jobs[:5]):
            txt += "\n\nRole not captured for some of these."
        return send(srv, chat_id, txt, html=True)
    if key == "pending":
        wait = [j for j in jobs if j["stage"] in ("Applied", "Submit clicked, unconfirmed")]
        if not wait:
            return send(srv, chat_id, "Nothing is waiting on an employer reply right now.")
        txt = "<b>Awaiting a reply (%d)</b>\n" % len(wait) + "\n".join(_job_line(srv, j, i) for i, j in enumerate(wait[:8], 1))
        if len(wait) > 8:
            txt += "\nand %d more" % (len(wait) - 8)
        return send(srv, chat_id, txt, html=True)
    if key == "replies":
        evs = _employer_events(jobs)
        if not evs:
            return send(srv, chat_id, "No employer replies are logged yet. Your consultant adds them here when one arrives.")
        lines = ["<b>Employer updates</b>"]
        for _, j, e in evs[:8]:
            lines.append("%s · %s · %s" % (esc(j.get("company") or "company not captured"), esc(e.get("label")), esc(_fmt(srv, e.get("at")))))
        return send(srv, chat_id, "\n".join(lines), html=True)
    if key == "proof":
        j = jobs[0]
        if not send_proof(srv, chat_id, j, pdf=True):
            send(srv, chat_id, "No saved proof file exists for %s." % (j.get("company") or "your latest application"))


def _prep_thread(srv, chat_id, cid, company, role):
    try:
        import interview_prep, cap_portal
        call(srv, "sendChatAction", {"chat_id": chat_id, "action": "typing"})
        if not role:
            for j in _jobs(srv, cid):
                if interview_prep._cn(j.get("company")) == interview_prep._cn(company) and _role(j):
                    role = _role(j)
                    break
        p = interview_prep.build(srv, cid, company, role)
        parts = interview_prep.telegram_text(p)
        for i, part in enumerate(parts):
            send(srv, chat_id, part[:3900], html=True, buttons=[[("Share my interview questions", "q:sharehelp"), ("My snapshot", "q:latest")]] if i == len(parts) - 1 else None)
    except Exception as e:
        print("telegram prep failed:", e)
        send(srv, chat_id, "I could not build the prep just now. Please try again in a moment.")


def _start_prep(srv, chat_id, cid, company, role):
    now = time.time()
    hits = [x for x in ASKS.get(chat_id, []) if now - x < 3600]
    if len(hits) >= 30:
        return send(srv, chat_id, "That is a lot of requests in an hour. Please try again a little later.")
    ASKS[chat_id] = hits + [now]
    send(srv, chat_id, "Getting prep for %s%s. One moment." % (company, (" · " + role) if role else ""))
    threading.Thread(target=_prep_thread, args=(srv, chat_id, cid, company[:60], role[:60]), daemon=True).start()


SHARE_HELP = ("Help the next client. Send:\n/share Company | Role | question one ; question two ; question three\n"
              "I save it as private first, then ask if you want to share it anonymously. Your name is never shown. Emails and phone numbers are removed.")


def _share_cmd(srv, chat_id, cid, arg):
    import interview_prep
    parts = [x.strip() for x in arg.split("|")]
    if len(parts) < 3 or not parts[0] or not parts[2]:
        return send(srv, chat_id, SHARE_HELP)
    n, err = interview_prep.add_note(srv, cid, parts[0], parts[1], [q for q in re.split(r"\s*;\s*|\n", parts[2]) if q.strip()], False)
    if err:
        return send(srv, chat_id, err)
    send(srv, chat_id, "Saved as private: %s, %d question(s).\nShare it anonymously with other Y-Axis clients preparing for %s?" % (n["company"], len(n["questions"]), n["company"]),
         buttons=[[("Yes, share anonymously", "sh:y:" + n["id"]), ("Keep private", "sh:n:" + n["id"])]])


def dispatch(srv, chat_id, cid, text):
    """A linked chat: commands, buttons (as 'q:..'/'mode:..'), small talk, then real questions."""
    cmd = text.split()[0].split("@")[0].lower() if text.startswith("/") else ""
    if text == "q:sharehelp":
        return send(srv, chat_id, SHARE_HELP)
    if text.startswith("sh:"):
        import interview_prep
        _, yn, nid = (text.split(":", 2) + ["", ""])[:3]
        if interview_prep.set_share(srv, cid, nid, yn == "y"):
            return send(srv, chat_id, "Thank you. It is now shared anonymously with other clients." if yn == "y" else "Okay. It stays private to you.")
        return send(srv, chat_id, "I could not find that note.")
    if text.startswith("prep:"):
        cap = next((j for j in _jobs(srv, cid) if j["id"] == text[5:]), None)
        if not cap:
            return send(srv, chat_id, "I could not find that application.")
        return _start_prep(srv, chat_id, cid, cap.get("company") or "", _role(cap))
    if cmd == "/prep":
        import interview_prep
        arg = text[len(text.split()[0]):].strip()
        if not arg:
            return send(srv, chat_id, "Tell me the company and role, e.g. /prep Redbus | APM")
        co, role = interview_prep.parse_prep_cmd(arg)
        return _start_prep(srv, chat_id, cid, co, role)
    if cmd == "/share":
        return _share_cmd(srv, chat_id, cid, text[len(text.split()[0]):].strip())
    if not cmd:
        import interview_prep
        it = interview_prep.parse_intent(text)
        if it:
            send(srv, chat_id, "Good luck with the interview at %s. I have not changed your application stage; that comes from an employer email or your consultant." % it[0])
            return _start_prep(srv, chat_id, cid, it[0], it[1])
    if text.startswith("mode:"):
        return _set_mode_msg(srv, chat_id, cid, text[5:])
    if text.startswith("q:"):
        return _answer_button(srv, chat_id, cid, text[2:])
    if cmd in ("/start", "/snapshot", "/summary", "/latest") or (not cmd and GREET.match(text)):
        return send_snapshot(srv, chat_id, cid)
    if cmd in ("/help",) or (not cmd and HELPW.match(text)):
        return send(srv, chat_id, HELP_TEXT, buttons=[[("My snapshot", "q:latest"), ("Update settings", "q:mode")]])
    if cmd in ("/updates", "/settings", "/mode", "/notifications"):
        return _mode_prompt(srv, chat_id, cid)
    if cmd in ("/stop", "/off"):
        return _set_mode_msg(srv, chat_id, cid, "off")
    if cmd in ("/halfday", "/twiceaday"):
        return _set_mode_msg(srv, chat_id, cid, "half")
    if cmd == "/daily":
        return _set_mode_msg(srv, chat_id, cid, "daily")
    if cmd == "/weekly":
        return _set_mode_msg(srv, chat_id, cid, "weekly")
    if cmd in ("/each", "/on", "/everyupdate"):
        return _set_mode_msg(srv, chat_id, cid, "each")
    if cmd == "/status":
        s = status(srv, cid)
        return send(srv, chat_id, "Linked as %s.\nUpdates: %s." % (srv.profiles().get(cid, {}).get("name") or "your account", MODE_TEXT[s["mode"]]), buttons=[[("Change", "q:mode"), ("My snapshot", "q:latest")]])
    if not text or cmd:
        return send(srv, chat_id, HELP_TEXT, buttons=[[("Update settings", "q:mode")]])
    if THANKS.match(text):
        return send(srv, chat_id, "Anytime. Ask me about your applications whenever you like, or tap a button.", buttons=[[("My snapshot", "q:latest"), ("Update settings", "q:mode")]])
    now = time.time()
    hits = [x for x in ASKS.get(chat_id, []) if now - x < 3600]
    if len(hits) >= 30:
        return send(srv, chat_id, "That is a lot of questions in an hour. Please try again a little later.")
    ASKS[chat_id] = hits + [now]
    threading.Thread(target=_answer, args=(srv, chat_id, cid, text[:300]), daemon=True).start()


def handle_update(srv, upd):
    cb = (upd or {}).get("callback_query")
    if cb:
        chat = ((cb.get("message") or {}).get("chat")) or {}
        if chat.get("type") == "private" and chat.get("id"):
            call(srv, "answerCallbackQuery", {"callback_query_id": cb.get("id")})
            cid = _find_by_chat(srv, chat["id"])
            if cid:
                dispatch(srv, chat["id"], cid, str(cb.get("data") or "")[:60])
            else:
                _need_link(srv, chat["id"])
        return
    msg = (upd or {}).get("message") or {}
    chat = msg.get("chat") or {}
    if chat.get("type") != "private" or not chat.get("id"):
        return
    chat_id = chat["id"]
    text = str(msg.get("text") or "").strip()
    m = re.match(r"^/start(?:@\w+)?(?:\s+(\S+))?$", text)
    if m and m.group(1):
        code = m.group(1).upper()
        with srv.LOCK:
            links = srv.jread(LINKS_FILE, {})
            ent = links.pop(code, None)
            srv.jwrite(LINKS_FILE, links)
        if not ent or ent.get("exp", 0) < time.time():
            send(srv, chat_id, "That code is not valid or has expired. Press 'Link Telegram' in your dashboard for a new one.")
            return
        with srv.LOCK:
            ps = srv.profiles()
            prof = ps.get(ent["cid"])
            if not prof:
                send(srv, chat_id, "That account no longer exists.")
                return
            for p2 in ps.values():   # one Telegram chat belongs to one client only
                if (p2.get("telegram") or {}).get("chatId") == chat_id and p2 is not prof:
                    p2.pop("telegram", None)
            who = " ".join(x for x in [(msg.get("from") or {}).get("first_name"), (msg.get("from") or {}).get("last_name")] if x)
            prof["telegram"] = {"chatId": chat_id, "name": who[:60], "mode": "each", "linkedAt": time.strftime("%Y-%m-%dT%H:%M:%S%z"), "lastSlot": _slot_now("each")}
            srv.jwrite("profiles.json", ps)
        send(srv, chat_id, "Linked, %s.\nI will message you for every new application and every employer update. Change that anytime with /updates (or /halfday, /daily, /off)." % _first(prof), buttons=[[("Change update setting", "q:mode")]])
        send_snapshot(srv, chat_id, ent["cid"])
        return
    cid = _find_by_chat(srv, chat_id)
    if not cid:
        _need_link(srv, chat_id)
        return
    dispatch(srv, chat_id, cid, text)


def _clean(ans):
    """Free-text answers: say 'role not captured' once instead of 'job title not read' on every line."""
    n = len(re.findall(r"job (title )?not read", ans))
    ans = re.sub(r"\s*(?:[·,:\-]|\()?\s*job (?:title )?not read\)?", "", ans)
    ans = re.sub(r"[ \t]+\n", "\n", ans)
    if n:
        ans += "\n\nRole not captured for %s." % ("this one" if n == 1 else "some of these")
    return ans.strip()


def _answer(srv, chat_id, cid, q):
    """Same engine as the dashboard Ask page: the client's own record only, AI wording checked against the rules answer."""
    try:
        call(srv, "sendChatAction", {"chat_id": chat_id, "action": "typing"})
        import cap_portal
        r = cap_portal._ask(srv, cid, q)
        ans = str(r.get("answer") or "").strip()
        if not r.get("answered") or not ans:
            send(srv, chat_id, _no_answer_text(srv, cid), html=True, buttons=SNAP_BUTTONS)
            return
        send(srv, chat_id, _clean(ans))
        if PROOF_WORDS.search(q):
            j = _proof_job(srv, cid, q)
            if j and not send_proof(srv, chat_id, j, pdf=True):
                send(srv, chat_id, "No saved proof file exists for %s." % (j.get("company") or "that application"))
            elif not j:
                send(srv, chat_id, "You have no applications on file yet, so there is no proof to send.")
    except Exception as e:
        print("telegram ask failed:", e)
        send(srv, chat_id, "I could not look that up just now. Please try again in a moment.")


def _no_answer_text(srv, cid):
    """Fallback when a question has no answer in the client's record. Instead of a bare
    'not found', say what IS on file (counts, latest applications) and what can be asked.
    Every fact comes from the client's own record; nothing is invented."""
    jobs = _jobs(srv, cid)
    if not jobs:
        return ("That isn't on your file, and I don't guess. Nothing is recorded for you yet, "
                "so there is nothing to look up. The moment your consultant files an application, it shows here.\n\n"
                "Then you can ask things like:\n"
                "- How many applications so far?\n- Any employer replies?\n- Send me the latest proof")
    by = {}
    for j in jobs:
        by[j["stage"]] = by.get(j["stage"], 0) + 1
    lines = ["That isn't on your file, and I don't guess. Here is what <b>is</b> on file:",
             "%d application%s: %s." % (len(jobs), "" if len(jobs) == 1 else "s",
                                        esc(", ".join("%d %s" % (v, k.lower()) for k, v in sorted(by.items())))),
             "", "<b>Latest</b>"]
    for i, j in enumerate(jobs[:3], 1):
        lines.append(_job_line(srv, j, i))
    lines += ["", "Ask me things like:",
              "- What's the status of my applications?",
              "- Any employer replies?",
              "- Why was I rejected?",
              "- Which resume went to %s?" % esc(jobs[0].get("company") or "a company"),
              "Or tap a button below."]
    return "\n".join(lines)


def _find_by_chat(srv, chat_id):
    for pid, p in srv.profiles().items():
        if (p.get("telegram") or {}).get("chatId") == chat_id:
            return pid
    return None


# ---- proofs ----
def _file_for(srv, url):
    if not url or url.startswith("http"):
        return None
    full = os.path.normpath(os.path.join(srv.ROOT, str(url).split("?")[0].lstrip("/")))
    if not full.startswith(srv.DATA + os.sep) or not os.path.isfile(full):
        return None
    return full


def _upload(srv, method, field, chat_id, path, caption):
    b = "----yx" + secrets.token_hex(8)
    parts = []
    for k, v in (("chat_id", str(chat_id)), ("caption", caption[:900])):
        parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n" % (b, k, v)).encode())
    with open(path, "rb") as f:
        data = f.read()
    parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"; filename=\"%s\"\r\nContent-Type: application/octet-stream\r\n\r\n" % (b, field, os.path.basename(path))).encode() + data + b"\r\n")
    parts.append(("--%s--\r\n" % b).encode())
    req = urllib.request.Request("%s/bot%s/%s" % (api_base(srv), token(srv), method), data=b"".join(parts),
                                 headers={"Content-Type": "multipart/form-data; boundary=" + b})
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read().decode() or "{}")
    except Exception as e:
        return {"ok": False, "description": str(e)[:120]}


def send_proof(srv, chat_id, j, pdf=False):
    """Attach the client's own captured proof for a job. Returns what was sent ('' when none exists)."""
    tag = "" if j.get("real") else " (SAMPLE test page)"
    cap = "Proof: %s%s" % (j.get("company") or "application", tag)
    sent = ""
    shot = _file_for(srv, (j.get("proof") or {}).get("screenshot"))
    if shot:
        r = _upload(srv, "sendPhoto", "photo", chat_id, shot, cap + "\nScreenshot taken at capture.")
        if r.get("ok"):
            sent = "screenshot"
    if pdf:
        f = _file_for(srv, (j.get("proof") or {}).get("pdf"))
        if f:
            r = _upload(srv, "sendDocument", "document", chat_id, f, cap + "\nReceipt (PDF).")
            if r.get("ok"):
                sent = (sent + " + " if sent else "") + "pdf"
    return sent


PROOF_WORDS = re.compile(r"proof|screenshot|screen shot|receipt|evidence|confirmation page", re.I)


def _proof_job(srv, cid, q):
    jobs = _jobs(srv, cid)
    ql = q.lower()
    for j in jobs:
        if j.get("company") and j["company"].lower() in ql:
            return j
    return jobs[0] if jobs else None


# ---- messages ----
def _label(j):
    return "%s, %s" % (j.get("company") or "company not read", j.get("title") or "job not read")


def _sample_tag(j):
    return "" if j.get("real") else " (SAMPLE: test page, not a real employer)"


def _jobs(srv, cid):
    import cap_portal
    return cap_portal._jobs_for(srv, cid)


def notify_capture(srv, cap_id):
    """A new application was recorded for a client. Sent in the background; never raises."""
    try:
        if not enabled(srv):
            return
        caps = srv.jread("captures.json", [])
        cap = next((c for c in caps if c["id"] == cap_id), None)
        if not cap or cap.get("kind") != "confirmation" or cap.get("duplicateOf"):
            return
        cid = cap.get("clientId")
        t = _tg(srv.profiles().get(cid, {}))
        if not t.get("chatId") or t.get("mode") != "each":
            return
        j = next((x for x in _jobs(srv, cid) if x["id"] == cap_id), None)
        if not j:
            return
        pb = _proof_bits(srv, j, "shot")
        role = _role(j)
        line = "<b>Application recorded</b>\n<b>%s</b>%s%s\nStage: %s · %s\nProof: %s" % (
            esc(j.get("company") or "company not captured"), (" · " + esc(role)) if role else " (role not captured)",
            "" if j.get("real") else " (SAMPLE test page)", esc(j["stage"]), esc(_fmt(srv, j.get("date"))),
            ("%s attached below" % " + ".join(pb)) if pb else ("employer email (open it in your dashboard)" if j.get("mails") else "none saved"))
        send(srv, t["chatId"], line, html=True)
        send_proof(srv, t["chatId"], j)
    except Exception as e:
        print("telegram notify_capture failed:", e)


def notify_outcome(srv, cap_id):
    try:
        if not enabled(srv):
            return
        cap = next((c for c in srv.jread("captures.json", []) if c["id"] == cap_id), None)
        if not cap:
            return
        cid = cap.get("clientId")
        t = _tg(srv.profiles().get(cid, {}))
        if not t.get("chatId") or t.get("mode") != "each":
            return
        j = next((x for x in _jobs(srv, cid) if x["id"] == cap_id), None)
        if not j:
            return
        o = (j.get("outcomes") or [])[-1:] or []
        role = _role(j)
        line = "<b>Employer update</b>\n<b>%s</b>%s%s\nStage: %s%s" % (
            esc(j.get("company") or "company not captured"), (" · " + esc(role)) if role else " (role not captured)",
            "" if j.get("real") else " (SAMPLE test page)", esc(j["stage"]), (" · logged " + esc(_fmt(srv, o[0].get("at")))) if o else "")
        gm = bool(o and str(o[0].get("source") or "").startswith("Gmail"))
        if o and o[0].get("notice"):
            line += ("\nFrom the employer's email: " if gm else "\nNotice (as logged by your consultant): ") + esc(o[0]["notice"][:600])
        elif j["stage"] == "Rejected":
            line += "\nReason: not given by the employer."
        pb = _proof_bits(srv, j, "shot+pdf")
        line += "\nProof: " + (("%s attached below" % " + ".join(pb)) if pb else ("employer email (open it in your dashboard)" if j.get("mails") else "none saved"))
        if j.get("mails"):
            mm = j["mails"][-1]
            line += "\nEmail: %s · %s" % (esc((mm.get("from") or "")[:60]), esc((mm.get("subject") or "")[:90]))
        send(srv, t["chatId"], line, html=True)
        send_proof(srv, t["chatId"], j, pdf=True)
        if j["stage"] == "Interview":
            send(srv, t["chatId"], "Want help preparing for the %s interview?" % (j.get("company") or "this"), buttons=[[("Prepare me", "prep:" + cap_id)]])
    except Exception as e:
        print("telegram notify_outcome failed:", e)


def _slot_now(mode, now=None):
    """The most recent summary slot at or before now (IST), as an ISO string. None for modes without slots."""
    if mode not in ("half", "daily", "weekly"):
        return ""
    now = (now or datetime.datetime.now(IST)).astimezone(IST)
    if mode == "weekly":
        # the most recent Monday 09:00 at or before now
        d = now.date() - datetime.timedelta(days=now.weekday())
        slot = datetime.datetime(d.year, d.month, d.day, 9, 0, tzinfo=IST)
        if slot > now:
            slot -= datetime.timedelta(days=7)
        return slot.isoformat()
    hours = (9, 21) if mode == "half" else (9,)
    cands = []
    for d in (0, 1):
        day = (now - datetime.timedelta(days=d)).date()
        for h in hours:
            cands.append(datetime.datetime(day.year, day.month, day.day, h, 0, tzinfo=IST))
    cands = [c for c in cands if c <= now]
    return max(cands).isoformat()


def build_summary(srv, cid, since_iso):
    jobs = _jobs(srv, cid)
    since = _ts(since_iso)
    new = [j for j in jobs if _pt(srv, j.get("date")) > since]
    by = {}
    for j in jobs:
        by[j["stage"]] = by.get(j["stage"], 0) + 1
    evs = []
    for j in jobs:
        for e in j.get("events") or []:
            if e["kind"] in ("rejected", "shortlisted", "interview", "offer", "withdrawn") and _pt(srv, e.get("at")) > since:
                evs.append((j, e))
    lines = ["<b>Your Y-Axis summary</b>"]
    lines.append("New applications: %d" % len(new))
    for j in new[:8]:
        lines.append("- <b>%s</b>%s · %s · %s" % (esc(j.get("company") or "company not captured"), (" · " + esc(_role(j))) if _role(j) else "", esc(j["stage"]), esc(_fmt(srv, j.get("date")))))
    if len(new) > 8:
        lines.append("- and %d more" % (len(new) - 8))
    if any(not _role(j) for j in new[:8]):
        lines.append("Role not captured for some of these.")
    if evs:
        lines.append("Employer updates: %d" % len(evs))
        for j, e in evs[:8]:
            lines.append("- <b>%s</b> · %s · %s" % (esc(j.get("company") or "company not captured"), esc(e["label"]), esc(_fmt(srv, e.get("at")))))
    else:
        lines.append("Employer updates: none logged since the last summary")
    lines.append("All applications on file: %d (%s)" % (len(jobs), ", ".join("%s %d" % (esc(k), v) for k, v in sorted(by.items())) or "none yet"))
    base = str(getattr(srv, "PUBLIC_URL", "") or "").rstrip("/")
    if base.startswith("https://"):
        # every line above has its screenshot and receipt behind it: one link to the record that shows them
        lines.append('<a href="%s/dashboard.html">Open your record</a> for the proof behind each one.' % esc(base))
    return "\n".join(lines), len(new) + len(evs)


def run_summaries(srv):
    """Send any summary whose slot has passed since the last one. Safe to call often (a thread and a /api/cron URL both call it)."""
    sent = 0
    if not enabled(srv):
        return sent
    with srv.LOCK:
        due = []
        for cid, p in srv.profiles().items():
            t = p.get("telegram") or {}
            if not t.get("chatId") or t.get("mode") not in ("half", "daily", "weekly"):
                continue
            slot = _slot_now(t["mode"])
            if slot and slot > (t.get("lastSlot") or ""):
                due.append((cid, t["chatId"], t.get("lastSlot") or slot, slot))
    for cid, chat_id, last, slot in due:
        try:
            text, _n = build_summary(srv, cid, last)
            r = send(srv, chat_id, text, html=True, buttons=[[("Latest 5", "q:latest"), ("Update settings", "q:mode")]])
            if r.get("ok"):
                with srv.LOCK:
                    ps = srv.profiles()
                    if ps.get(cid, {}).get("telegram"):
                        ps[cid]["telegram"]["lastSlot"] = slot
                        srv.jwrite("profiles.json", ps)
                sent += 1
        except Exception as e:
            print("telegram summary failed:", e)
    return sent


def _ts(iso):
    try:
        return datetime.datetime.fromisoformat(iso).timestamp()
    except Exception:
        return time.time()


def _pt(srv, t):
    try:
        return srv._parse_time(t or "")
    except Exception:
        return 0


def start_scheduler(srv):
    def loop():
        while True:
            time.sleep(300)
            try:
                run_summaries(srv)
            except Exception as e:
                print("telegram scheduler:", e)
    threading.Thread(target=loop, daemon=True).start()
