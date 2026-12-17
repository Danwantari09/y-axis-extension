"""POST /api/p/staff/cv-parse

Reads a CV PDF into the fields the Create-client form needs. Staff only.
No model call is made: the parsing is rules over the PDF's own text, so an
account created this way can honestly record "0 calls, no model used".

Request (JSON):
    {"filename": "cv.pdf", "data": "<base64 of the PDF bytes>"}

Response 200:
    {"ok": true, "filename", "chars", "pages", "extractor",
     "fields": {"name": {"value", "evidence", "note"}, ...},
     "username", "employers": [...], "education": [...],
     "missing": ["phone", ...], "notes": [...], "text": "<first 20000 chars>"}

When the PDF has no text layer (a scan) the response is still ok with
chars = 0 and a `message` the staff member can act on. Nothing is filled and
nothing is invented.
"""

import base64
import binascii

from cvparse import read_cv

MAX_BYTES = 8 * 1024 * 1024
MAX_TEXT = 20000

NO_TEXT_MESSAGE = (
    "This PDF has no text layer, so there is nothing to read from it. "
    "Ask the candidate for a text-based PDF or their Word file, or type the "
    "details in by hand."
)


def cv_parse(payload: dict, is_staff: bool) -> tuple[int, dict]:
    """Return (status_code, body). Wire this to the route; it does no I/O."""
    if not is_staff:
        return 403, {"error": "staff only"}

    filename = str(payload.get("filename") or "cv.pdf")[:120]
    data = payload.get("data") or ""
    if not data:
        return 400, {"error": "No file was sent."}

    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError):
        return 400, {"error": "That file could not be read. Upload the CV again."}

    if len(raw) > MAX_BYTES:
        return 413, {"error": "That PDF is %.1f MB. The limit is 8 MB."
                              % (len(raw) / 1048576.0)}
    if not raw.startswith(b"%PDF"):
        return 400, {"error": "That file is not a PDF. Upload the CV as a PDF."}

    reading = read_cv(raw)
    text, how, pages = reading["text"], reading["how"], reading["pages"]
    if not text.strip():
        return 200, {"ok": True, "filename": filename, "chars": 0,
                     "pages": pages, "extractor": how, "message": NO_TEXT_MESSAGE,
                     "fields": {}, "missing": [], "notes": [NO_TEXT_MESSAGE]}

    parsed = reading["parsed"]
    return 200, {
        "ok": True,
        "filename": filename,
        "chars": len(text),
        "pages": pages,
        "extractor": how,
        "fields": parsed["fields"],
        "username": parsed["username"],
        "employers": parsed["employers"],
        "education": parsed["education"],
        "missing": parsed["missing"],
        "notes": parsed["notes"],
        "text": text[:MAX_TEXT],
    }
