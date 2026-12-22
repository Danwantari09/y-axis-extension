"""How long a copy of the exact resume file sent with an application is kept.

What is kept for good, on the record itself: the file's name, its fingerprint (SHA-256) and what changed against the
client's base resume (resumeChanges, tailoring). That is what the pages show. The file copy itself is kept for
RESUME_KEEP_DAYS days (90 by default; 0 keeps it for ever) and then deleted from disk and from the archive.

Never deleted, whatever its age:
- a client's base resume or CV (profiles: baseResume.file, cv.file),
- a file the once-per-site resume answer still points at (resume_by_host.json),
- a file an application newer than the cut-off still names (the same file reused for later applications).
"""
import os
import time

PREFIX = "data/resumes/"


def keep_days():
    try:
        return max(0, int(os.environ.get("RESUME_KEEP_DAYS", "90")))
    except ValueError:
        return 90


def _ts(s):
    try:
        return time.mktime(time.strptime(str(s or "")[:19], "%Y-%m-%dT%H:%M:%S"))
    except Exception:
        return 0.0


def protected(srv):
    keep = set()
    for prof in (srv.profiles() or {}).values():
        for k in ("baseResume", "cv"):
            f = str(((prof or {}).get(k) or {}).get("file") or "").lstrip("/")
            if f:
                keep.add(f)
    mem = srv.jread("resume_by_host.json", {}) or {}
    for v in (mem.values() if isinstance(mem, dict) else []):
        f = str((v or {}).get("path") or "").lstrip("/")
        if f:
            keep.add(f)
    return keep


def sweep(srv, now=None, days=None, dry=False):
    """Delete resume copies older than the cut-off that nothing else needs. Returns the paths removed."""
    days = keep_days() if days is None else days
    if days <= 0:
        return []
    now = now or time.time()
    cutoff = now - days * 86400
    with srv.LOCK:
        caps = srv.jread("captures.json", []) or []
        keep = protected(srv)
        newest = {}
        for c in caps:
            p = str((c.get("resume") or {}).get("path") or "").lstrip("/")
            if p:
                newest[p] = max(newest.get(p, 0.0), _ts(c.get("time")))
        gone = sorted(p for p, t in newest.items()
                      if p.startswith(PREFIX) and ".." not in p and p not in keep and 0 < t < cutoff)
        if not gone or dry:
            return gone
        stamp = time.strftime("%Y-%m-%dT%H:%M:%S%z")
        why = ("the file copy was deleted after %d days, as set; its name, fingerprint and what changed for this job "
               "are kept on this record" % days)
        for c in caps:
            r = c.get("resume") or {}
            if str(r.get("path") or "").lstrip("/") in gone:
                r = dict(r)
                r.update({"path": "", "stored": False, "deletedAt": stamp, "notStoredWhy": why})
                c["resume"] = r
        srv.jwrite("captures.json", caps)
    for p in gone:
        try:
            os.remove(os.path.join(srv.ROOT, p))
        except OSError:
            pass
    try:
        srv.forget_blobs(gone)
    except Exception as e:
        print("  resume retention: archive clean-up failed:", e)
    print("  resume retention: deleted %d resume cop%s older than %d days" % (len(gone), "y" if len(gone) == 1 else "ies", days))
    return gone


def loop(srv):
    while True:
        try:
            sweep(srv)
        except Exception as e:
            print("  resume retention failed:", e)
        time.sleep(24 * 3600)
