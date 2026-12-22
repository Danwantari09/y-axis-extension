"""ai_fill keeps a value only when the model quotes words that are really in the saved page and the value is in
those words. No network: the model call is replaced by a function that returns what a model might say."""
import os
import sys
import threading
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import ai_fill  # noqa: E402

PAGE = ("Senior Product Manager - Lucerne Care AG\nZurich, Switzerland · Hybrid · Full-time\n"
        "Salary: CHF 120,000 - 140,000 a year. We ask for 6+ years of product experience.\n"
        "Apply with LinkedIn or upload your CV.")


class FakeServer:
    GEMINI_KEY = "test"
    GROQ_KEY = ""
    GEMINI_MODEL = "test-model"

    def __init__(self, meta=None, **extra):
        self.LOCK = threading.RLock()
        cap = {"id": "cap-1", "kind": "confirmation", "pageText": PAGE, "meta": dict(meta or {}), "sf": {}}
        cap.update(extra)
        self.store = {"captures.json": [cap]}

    def jread(self, name, default):
        return self.store.get(name, default)

    def jwrite(self, name, obj):
        self.store[name] = obj

    def derive_sf(self, rec):
        return rec.get("sf") or {}

    def cap(self):
        return self.store["captures.json"][0]


def model(answer):
    return lambda prompt: answer


class AiFillTest(unittest.TestCase):
    def test_keeps_values_quoted_from_the_page(self):
        srv = FakeServer()
        kept = ai_fill.fill_one(srv, "cap-1", ask=model({
            "company": {"value": "Lucerne Care AG", "quote": "Senior Product Manager - Lucerne Care AG"},
            "location": {"value": "Zurich, Switzerland", "quote": "Zurich, Switzerland · Hybrid"},
            "salary": {"value": "CHF 120,000 - 140,000", "quote": "Salary: CHF 120,000 - 140,000 a year."},
        }))
        self.assertEqual(set(kept), {"company", "location", "salary"})
        m = srv.cap()["meta"]
        self.assertEqual(m["company"], "Lucerne Care AG")
        self.assertEqual(m["companySource"], ai_fill.SOURCE)
        self.assertIn("Lucerne Care AG", m["aiFilled"]["company"]["quote"])
        self.assertTrue(m["aiTriedAt"])
        self.assertEqual(srv.cap()["sf"]["salary"], "CHF 120,000 - 140,000")

    def test_drops_a_quote_that_is_not_on_the_page(self):
        srv = FakeServer()
        kept = ai_fill.fill_one(srv, "cap-1", ask=model({
            "salary": {"value": "CHF 150,000", "quote": "Salary: CHF 150,000"}}))
        self.assertEqual(kept, {})
        self.assertNotIn("salary", srv.cap()["meta"])

    def test_drops_a_value_that_is_not_in_its_quote(self):
        srv = FakeServer()
        kept = ai_fill.fill_one(srv, "cap-1", ask=model({
            "workMode": {"value": "Remote", "quote": "Zurich, Switzerland · Hybrid"}}))
        self.assertEqual(kept, {})

    def test_never_takes_a_job_board_as_the_company(self):
        srv = FakeServer()
        kept = ai_fill.fill_one(srv, "cap-1", ask=model({
            "company": {"value": "LinkedIn", "quote": "Apply with LinkedIn"}}))
        self.assertEqual(kept, {})

    def test_does_not_overwrite_a_captured_value(self):
        srv = FakeServer(meta={"location": "Basel"})
        kept = ai_fill.fill_one(srv, "cap-1", ask=model({
            "location": {"value": "Zurich, Switzerland", "quote": "Zurich, Switzerland"}}))
        self.assertNotIn("location", kept)
        self.assertEqual(srv.cap()["meta"]["location"], "Basel")

    def test_a_page_read_replaces_a_name_taken_from_the_site_address(self):
        srv = FakeServer(meta={"company": "Boards", "companySource": "url"})
        kept = ai_fill.fill_one(srv, "cap-1", ask=model({
            "company": {"value": "Lucerne Care AG", "quote": "Lucerne Care AG"}}))
        self.assertIn("company", kept)
        self.assertEqual(srv.cap()["meta"]["company"], "Lucerne Care AG")

    def test_a_failed_model_call_changes_nothing(self):
        srv = FakeServer()

        def boom(prompt):
            raise RuntimeError("busy")
        self.assertEqual(ai_fill.fill_one(srv, "cap-1", ask=boom), {})
        self.assertNotIn("aiTriedAt", srv.cap()["meta"])

    def test_off_without_a_model_key(self):
        srv = FakeServer()
        srv.GEMINI_KEY = ""
        self.assertEqual(ai_fill.sweep(srv, pause=0), 0)


if __name__ == "__main__":
    unittest.main()
