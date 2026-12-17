"""Telegram bridge for the Y-Axis work board: client + consultant persona in chat.
Long-polls getUpdates, talks to the local app API. Replies only to the chat that
claimed the bot with /start (single-user demo guard: no messages to anyone else).
"""
import json
import os
import time
import urllib.request
import urllib.parse

TOKEN = os.environ.get("TELEGRAM_BOT_TOKEN", "")
if not TOKEN:
    _tp = os.environ.get("TELEGRAM_TOKEN_FILE", "")
    if _tp and os.path.exists(_tp):
        TOKEN = open(_tp).read().strip()
TG = f"https://api.telegram.org/bot{TOKEN}"
APP = os.environ.get("BOARD_APP_URL", "http://127.0.0.1:8002")
CLAIM_FILE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tg_chat.json")
INTAKE_STATE = {}  # chat_id -> {"client_id": str, "history": list}


def tg(method, **params):
    url = f"{TG}/{method}"
    data = urllib.parse.urlencode(params).encode()
    try:
        with urllib.request.urlopen(url, data=data, timeout=60) as r:
            return json.load(r)
    except Exception as e:
        return {"ok": False, "err": str(e)[:100]}


def api(path, payload=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(APP + path, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def claimed_chat():
    if os.path.exists(CLAIM_FILE):
        with open(CLAIM_FILE) as f:
            return json.load(f).get("chat_id")
    return None


def claim(chat_id):
    with open(CLAIM_FILE, "w") as f:
        json.dump({"chat_id": chat_id}, f)


def board_text():
    st = api("/api/state")
    lanes = {}
    for k, a in st["applications"].items():
        jid, cid = k.split(":")
        if not cid == "c1":
            continue
        lanes.setdefault(a["state"], []).append(f"{next(j['company'] for j in st['jobs'] if j['id']==jid)}")
    open_cards = [c for c in st["cards"] if c["status"] == "open" and c["client_id"] == "c1"]
    lines = ["Your applications (sample client):"]
    names = {"ready": "Ready", "filling": "Filling now", "review": "Review", "waiting": "Waiting on your answer",
             "needs_consultant": "Needs consultant", "done": "Done"}
    for k, label in names.items():
        if lanes.get(k):
            lines.append(f"{label}: " + ", ".join(lanes[k]))
    if open_cards:
        lines.append("")
        lines.append(f"{len(open_cards)} question(s) waiting for you - just reply with the answer:")
        for c in open_cards:
            lines.append(f"- {c['question']}")
    return "\n".join(lines)


def handle(chat_id, text):
    st = api("/api/state")
    open_cards = [c for c in st["cards"] if c["status"] == "open" and c["client_id"] == "c1"]
    low = text.strip().lower()
    if low in ("/start", "/help"):
        return ("Y-Axis agent desk. Commands:\n/board - your application lanes\n"
                "/cards - questions waiting for you\n/intake - profile interview\n"
                "Or just reply with an answer when a question is waiting.")
    if low == "/board":
        return board_text()
    if low == "/cards":
        if not open_cards:
            return "No questions waiting. You're all clear."
        return "Waiting for you:\n" + "\n".join(f"- {c['question']} (job: {c['job_id']})" for c in open_cards)
    if low == "/intake":
        INTAKE_STATE[chat_id] = {"client_id": "c1", "history": []}
        r = api("/api/intake", {"client_id": "c1", "message": "", "history": []})
        INTAKE_STATE[chat_id]["history"].append({"bot": r["message"]})
        return r["message"]
    if low == "/done":
        INTAKE_STATE.pop(chat_id, None)
        return "Interview paused."
    # in an intake session?
    if chat_id in INTAKE_STATE:
        sess = INTAKE_STATE[chat_id]
        sess["history"].append({"me": text})
        r = api("/api/intake", {"client_id": sess["client_id"], "message": text, "history": sess["history"]})
        sess["history"].append({"bot": r["message"]})
        extra = ""
        if r.get("extracted"):
            extra = "\n(saved to profile: " + ", ".join(r["extracted"]) + ")"
        if r.get("done"):
            INTAKE_STATE.pop(chat_id, None)
            extra += "\nProfile complete."
        return r["message"] + extra
    # one open card -> plain text answers it
    if len(open_cards) == 1:
        c = open_cards[0]
        api("/api/card/answer", {"card_id": c["id"], "answer": text})
        return f"Saved. \"{c['question']}\" -> {text}\nYour application can move forward now."
    if open_cards:
        return ("You have several questions waiting. Answer them one by one on the web board, "
                "or send /cards to see them here.")
    return "Nothing waiting on you. /board for status."


def main():
    offset = None
    print("telegram bridge running")
    while True:
        try:
            params = {"timeout": 40}
            if offset:
                params["offset"] = offset
            url = f"{TG}/getUpdates"
            data = urllib.parse.urlencode(params).encode()
            with urllib.request.urlopen(url, data=data, timeout=60) as r:
                res = json.load(r)
            for upd in res.get("result", []):
                offset = upd["update_id"] + 1
                msg = upd.get("message") or {}
                chat_id = (msg.get("chat") or {}).get("id")
                text = msg.get("text") or ""
                if not chat_id or not text:
                    continue
                existing = claimed_chat()
                if existing is None:
                    # verified pairing: only the person who was given the one-time code
                    # (delivered over his verified WhatsApp) can bind this bot to a chat.
                    code = open("/home/sandbox/workboard/tg_pair_code.txt").read().strip()
                    if text.strip() == code:
                        claim(chat_id)
                        tg("sendMessage", chat_id=chat_id, text="Linked. This chat is now the only one this desk answers.")
                        existing = chat_id
                    else:
                        tg("sendMessage", chat_id=chat_id, text="This is a private demo desk. Send the pairing code you were given to link your chat.")
                    continue
                if chat_id != existing:
                    continue  # single-user guard: never message anyone else
                reply = handle(chat_id, text)
                tg("sendMessage", chat_id=chat_id, text=reply[:4000])
        except Exception as e:
            print("loop error:", str(e)[:120])
            time.sleep(5)


if __name__ == "__main__":
    main()
