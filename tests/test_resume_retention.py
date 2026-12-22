"""resume_retention deletes old resume copies and never a base resume, a remembered one, or a file a newer
application still uses. No network, no real files outside a temporary folder."""
import os
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import resume_retention  # noqa: E402


def iso(days_ago):
    return time.strftime("%Y-%m-%dT%H:%M:%S+0000", time.gmtime(time.time() - days_ago * 86400))


class FakeServer:
    def __init__(self, caps, profiles=None, memory=None):
        self.ROOT = tempfile.mkdtemp(prefix="yx-ret-")
        self.LOCK = threading.RLock()
        self.store = {"captures.json": caps, "resume_by_host.json": memory or {}}
        self._profiles = profiles or {}
        self.forgotten = []
        for c in caps:
            p = (c.get("resume") or {}).get("path")
            if p:
                full = os.path.join(self.ROOT, p)
                os.makedirs(os.path.dirname(full), exist_ok=True)
                open(full, "wb").write(b"%PDF test")

    def jread(self, n, d):
        return self.store.get(n, d)

    def jwrite(self, n, o):
        self.store[n] = o

    def profiles(self):
        return self._profiles

    def forget_blobs(self, paths):
        self.forgotten += list(paths)


def cap(cid, days, path):
    return {"id": cid, "clientId": "p1", "time": iso(days), "resume": {"name": "cv.pdf", "sha256": "ab" * 32, "path": path, "stored": True}}


class RetentionTest(unittest.TestCase):
    def test_old_copy_goes_and_the_record_keeps_name_and_changes(self):
        srv = FakeServer([dict(cap("a", 120, "data/resumes/p1/a_v1_cv.pdf"), resumeChanges={"changed": 2})])
        gone = resume_retention.sweep(srv, days=90)
        self.assertEqual(gone, ["data/resumes/p1/a_v1_cv.pdf"])
        r = srv.store["captures.json"][0]["resume"]
        self.assertFalse(r["stored"])
        self.assertEqual(r["path"], "")
        self.assertEqual(r["sha256"], "ab" * 32)
        self.assertTrue(r["deletedAt"])
        self.assertEqual(srv.store["captures.json"][0]["resumeChanges"], {"changed": 2})
        self.assertFalse(os.path.exists(os.path.join(srv.ROOT, "data/resumes/p1/a_v1_cv.pdf")))
        self.assertEqual(srv.forgotten, gone)

    def test_recent_copy_stays(self):
        srv = FakeServer([cap("a", 10, "data/resumes/p1/a_v1_cv.pdf")])
        self.assertEqual(resume_retention.sweep(srv, days=90), [])

    def test_a_file_reused_by_a_newer_application_stays(self):
        p = "data/resumes/p1/a_v1_cv.pdf"
        srv = FakeServer([cap("a", 200, p), cap("b", 5, p)])
        self.assertEqual(resume_retention.sweep(srv, days=90), [])

    def test_base_resume_and_remembered_file_are_never_deleted(self):
        base, mem = "data/resumes/p1/base_cv.pdf", "data/resumes/p1/linkedin_cv.pdf"
        srv = FakeServer([cap("a", 200, base), cap("b", 200, mem)],
                         profiles={"p1": {"baseResume": {"file": base}}},
                         memory={"p1|linkedin.com": {"path": mem}})
        self.assertEqual(resume_retention.sweep(srv, days=90), [])

    def test_only_resume_copies_are_touched(self):
        srv = FakeServer([cap("a", 200, "data/cv/base.pdf")])
        self.assertEqual(resume_retention.sweep(srv, days=90), [])

    def test_zero_days_keeps_everything(self):
        srv = FakeServer([cap("a", 999, "data/resumes/p1/a_v1_cv.pdf")])
        self.assertEqual(resume_retention.sweep(srv, days=0), [])


if __name__ == "__main__":
    unittest.main()
