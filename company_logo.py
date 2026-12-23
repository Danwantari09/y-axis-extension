"""The employer's logo for the application cards.

The only source is the job page itself: the extension sends the picture the page ties to that company's name (the
job ad's own hiringOrganization logo, or a logo image whose text is the company's name). The server never looks a
company up and never asks a logo service, so no outside service learns where a client applied and no card carries
another company's mark. No logo known means the card keeps the company's initials.

One small PNG per company, kept under data/logos and copied to the blob table like every other file.
"""
import base64
import hashlib
import os
import re
import struct

MAX_BYTES = 120 * 1024
MAX_SIDE = 256
NAME = re.compile(r"^[0-9a-f]{24}\.png$")


def _key(company):
    k = re.sub(r"[\W_]+", " ", str(company or "").lower()).strip()
    return hashlib.sha256(k.encode()).hexdigest()[:24] if len(k) >= 2 else ""


def same(a, b):
    """The same company name, whatever its capitals and punctuation."""
    return bool(_key(a)) and _key(a) == _key(b)


def _dir(srv):
    return os.path.join(srv.DATA, "logos")


def save(srv, company, data_url):
    """Keep the logo a job page showed for this company. True when one was stored."""
    k, s = _key(company), str(data_url or "")
    if not k or not s.startswith("data:image/png;base64,") or len(s) > MAX_BYTES * 2:
        return False
    try:
        raw = base64.b64decode(s.split(",", 1)[1], validate=True)
        if len(raw) > MAX_BYTES or raw[:8] != b"\x89PNG\r\n\x1a\n" or raw[12:16] != b"IHDR":
            return False
        w, h = struct.unpack(">II", raw[16:24])
        if not (16 <= w <= MAX_SIDE and 16 <= h <= MAX_SIDE):
            return False
        os.makedirs(_dir(srv), exist_ok=True)
        path = os.path.join(_dir(srv), k + ".png")
        tmp = "%s.%s.tmp" % (path, os.urandom(4).hex())
        with open(tmp, "wb") as f:
            f.write(raw)
        os.replace(tmp, path)
        return True
    except Exception as e:
        print("company logo not kept:", e)
        return False


def url(srv, company):
    """The address of the stored logo, or "" when none is known."""
    k = _key(company)
    if not k:
        return ""
    try:
        return "/api/p/logo/%s.png?v=%d" % (k, int(os.path.getmtime(os.path.join(_dir(srv), k + ".png"))))
    except OSError:
        return ""


def read(srv, name):
    if not NAME.match(name or ""):
        return None
    try:
        with open(os.path.join(_dir(srv), name), "rb") as f:
            return f.read()
    except OSError:
        return None
