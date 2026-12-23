import os, sys, unittest
sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
import server as S


class ReadsRepair(unittest.TestCase):
    def test_board_keeps_the_employer_and_drops_only_its_own_name(self):
        nk = "https://www.naukri.com/myapply/saveApply"
        self.assertFalse(S.board_own_name("Urban Company (UC)", nk))
        self.assertFalse(S.board_own_name("Redbus", nk))
        self.assertTrue(S.board_own_name("Naukri", nk))
        self.assertTrue(S.board_own_name("Naukri.com", nk))
        self.assertTrue(S.board_own_name("LinkedIn", "https://www.linkedin.com/jobs/view/1/"))

    def test_company_careers_site_keeps_its_own_name(self):
        self.assertFalse(S.board_own_name("Vodafone", "https://jobs.vodafone.com/careers/apply/success"))
        self.assertTrue(S.board_own_name("LinkedIn", "https://jobs.vodafone.com/careers/apply/success"))

    def test_place_is_tidied(self):
        self.assertEqual(S.tidy_place("Bengaluru, Bengaluru, -"), "Bengaluru")
        self.assertEqual(S.tidy_place("Bengaluru,Gurugram, Bengaluru,Gurugram, -"), "Bengaluru, Gurugram")
        self.assertEqual(S.tidy_place("Pune, MH,IN, [object Object]"), "Pune, MH, IN")

    def _li(self, title, meta, page="", **kw):
        return dict({"id": "x", "clientId": "c", "kind": "confirmation", "title": title + " | LinkedIn", "meta": meta,
                     "url": "https://www.linkedin.com/jobs/view/1/", "job": {"pageText": page}}, **kw)

    def test_linkedin_title_is_the_job_not_an_answer_in_the_form(self):
        page = "Learning Sample Hotel Food & Beverage Supervisor Ajman, Ajman Emirate, United Arab Emirates \u00b7 5 hours ago \u00b7 9 applicants"
        old = self._li("Food & Beverage Supervisor | Sample Hotel", {"jobTitle": "Supervisor", "jobTitleSource": "form input"}, page)
        self.assertEqual(S.linkedin_reads(old), ["job title", "place"])
        self.assertEqual(old["meta"]["jobTitle"], "Food & Beverage Supervisor")
        self.assertEqual(old["meta"]["location"], "Ajman, Ajman Emirate, United Arab Emirates")
        self.assertEqual(S.linkedin_reads(old), [])
        new = self._li("Food & Beverage Supervisor | Sample Hotel", {"jobTitle": "Food & Beverage Supervisor"},
                       fields=[{"label": "Current role", "value": "Supervisor"}, {"label": "Role", "value": "Supervisor"}])
        S.layered_fields(new)
        self.assertEqual(new["meta"]["jobTitle"], "Food & Beverage Supervisor")

    def test_the_end_of_a_title_is_not_a_place(self):
        page = "Sample Resort Assistant Manager - Mediterranean Restaurant Dubai, Dubai, United Arab Emirates \u00b7 Reposted 2 days ago"
        a = self._li("Assistant Manager - Mediterranean Restaurant | Sample Resort",
                     {"jobTitle": "Assistant Manager - Mediterranean Restaurant", "location": "Mediterranean Restaurant"}, page)
        S.linkedin_reads(a)
        self.assertEqual(a["meta"]["location"], "Dubai, United Arab Emirates")
        b = self._li("Product Manager - Credit Card | Sample Bank", {"jobTitle": "Product Manager - Credit Card", "location": "Credit Card"}, "no place here")
        S.linkedin_reads(b)
        self.assertEqual(b["meta"]["location"], "")          # nothing to read it from: left empty, not guessed

    def test_download_button_is_not_part_of_the_resume_name(self):
        self.assertEqual(S.clean_resume_name("Download Sample_CV.pdf"), "Sample_CV.pdf")
        self.assertEqual(S.clean_resume_name("Download"), "Download")

    def test_a_record_staff_confirmed_leaves_needs_review(self):
        c = self._li("Waiter | Sample Hotel", {"jobTitle": "Waiter", "company": "Sample Hotel"}, screenshot="data/shots/x.png",
                     shotStrategy="the viewport: no element on this page carried the confirmation wording")
        self.assertEqual(S.cap_status(c)[0], "needs_review")
        c["staffConfirmed"] = {"by": "s", "at": "T", "evidence": "the picture says the application was sent"}
        self.assertEqual(S.cap_status(c)[0], "confirmed")
        self.assertEqual(S.cap_status(dict(c, screenshot=""))[0], "needs_review")

    def test_staff_can_confirm_from_the_picture_only_when_it_settles_it(self):
        base = self._li("Waiter | Sample Hotel", {"jobTitle": "Waiter", "company": "Sample Hotel"}, screenshot="data/shots/x.png",
                        evidence="submit seen", shotStrategy="the viewport: no element on this page carried the confirmation wording")
        caps = [dict(base, id="ok"), dict(base, id="nopic", screenshot=""), dict(base, id="un", clientId="unassigned"),
                dict(base, id="acct", accountMismatch={"account": "A", "client": "B"}), dict(base, id="open", unconfirmed=True)]
        self.assertEqual([c["id"] for c in caps if S.picture_can_settle(c)], ["ok"])
        store, old_r, old_w = {"captures.json": caps}, S.jread, S.jwrite
        S.jread, S.jwrite = (lambda f, d=None: store.get(f, d)), (lambda f, v: store.__setitem__(f, v))
        try:
            say = "the picture shows the application was sent"
            self.assertEqual(S.staff_confirm_capture("ok", say, "ravi"), ({"ok": True}, None))
            for i in ("ok", "nopic", "un", "acct"):
                self.assertIsNone(S.staff_confirm_capture(i, say, "ravi")[0], i)
        finally:
            S.jread, S.jwrite = old_r, old_w
        self.assertEqual(S.cap_status(caps[0])[0], "confirmed")
        self.assertEqual(caps[0]["evidence"], "submit seen")          # what the page said is kept as it was
        self.assertEqual(caps[0]["history"][-1]["by"], "ravi")

    def test_a_later_capture_confirms_the_one_that_was_waiting(self):
        j = {"jobTitle": "Waiter", "company": "Sample Hotel", "jobId": "9900000001"}
        old = self._li("Waiter | Sample Hotel", dict(j), id="old", unconfirmed=True, time="2026-12-23T10:00:00Z", fields=[{"label": "Notice", "value": "30"}], evidence="submit clicked")
        new = self._li("Waiter | Sample Hotel", dict(j), id="new", time="2026-12-23T10:20:00Z", screenshot="data/shots/cap-2.png", evidence="confirmed by staff", confirmedBy="manual")
        other = dict(new, id="other", meta=dict(j, jobId="9900000002"))
        self.assertIsNone(S.settle_waiting(other, [old]))
        self.assertIsNone(S.settle_waiting(dict(new, accountMismatch={"account": "A", "client": "B"}), [old]))
        self.assertTrue(old["unconfirmed"])
        self.assertIs(S.settle_waiting(new, [old]), old)
        self.assertFalse(old["unconfirmed"])
        self.assertEqual((old["screenshot"], old["time"], len(old["fields"])), ("data/shots/cap-2.png", "2026-12-23T10:00:00Z", 1))
        self.assertEqual(new["duplicateOf"], "old")

    def test_two_postings_on_one_thank_you_page_are_two_applications(self):
        a = {"id": "a", "clientId": "c", "kind": "confirmation", "url": "https://www.naukri.com/myapply/saveApply",
             "time": "2026-12-22T11:17:21.614Z", "meta": {"jobTitle": "Product Manager", "jobId": "171226025183"},
             "job": {"url": "https://www.naukri.com/job-listings-product-manager-redbus-171226025183"}}
        b = {"id": "b", "clientId": "c", "kind": "confirmation", "url": "https://www.naukri.com/myapply/saveApply",
             "time": "2026-12-22T11:17:52.023Z", "meta": {"jobTitle": "Product Manager", "jobId": "181226025834"},
             "job": {"url": "https://www.naukri.com/job-listings-product-manager-livspace-181226025834"}}
        self.assertIsNone(S.find_recent_duplicate(b, [a]))
        same = dict(b, meta=dict(b["meta"], jobId="171226025183"), job=dict(a["job"]))
        self.assertIsNotNone(S.find_recent_duplicate(same, [a]))

    def test_repair_puts_back_what_older_rules_dropped(self):
        nk = "https://www.naukri.com/myapply/saveApply"
        caps = [
            {"id": "a", "clientId": "c", "kind": "confirmation", "url": nk, "time": "2026-12-22T11:17:21Z",
             "meta": {"jobTitle": "Product Manager", "jobId": "1", "company": "", "location": "Bengaluru, Bengaluru, -"},
             "job": {"url": "https://www.naukri.com/job-listings-pm-redbus-1"}, "companyRefused": "Redbus",
             "companyNotRead": "the page named Redbus, which is the board it was captured on, not the employer"},
            {"id": "b", "clientId": "c", "kind": "confirmation", "url": nk, "time": "2026-12-22T11:17:52Z",
             "meta": {"jobTitle": "Product Manager", "jobId": "2", "company": ""}, "duplicateOf": "a",
             "job": {"url": "https://www.naukri.com/job-listings-pm-livspace-2"}, "companyRefused": "Livspace"},
            {"id": "v", "clientId": "c", "kind": "confirmation", "url": "https://jobs.vodafone.com/careers/apply/success",
             "time": "2026-12-22T11:16:40Z", "meta": {"jobTitle": "Product Owner", "company": "", "site": "{\"themeOptions\": 1}",
             "location": "Pune, MH,IN, [object Object]"}, "companyRefused": "Vodafone"},
            {"id": "n", "clientId": "c", "kind": "confirmation", "url": nk, "time": "2026-12-22T11:20:00Z",
             "meta": {"jobTitle": "X", "company": ""}, "companyRefused": "Naukri"},
        ]
        store = {"captures.json": caps}
        old_r, old_w = S.jread, S.jwrite
        S.jread = lambda f, d=None: store.get(f, d)
        S.jwrite = lambda f, v: store.__setitem__(f, v)
        try:
            fixed = dict(S.repair_reads(now="T"))
            again = S.repair_reads(now="T2")
        finally:
            S.jread, S.jwrite = old_r, old_w
        by = {c["id"]: c for c in store["captures.json"]}
        self.assertEqual(by["a"]["meta"]["company"], "Redbus")
        self.assertEqual(by["a"]["meta"]["location"], "Bengaluru")
        self.assertNotIn("companyNotRead", by["a"])
        self.assertEqual(by["b"]["meta"]["company"], "Livspace")
        self.assertIsNone(by["b"]["duplicateOf"])
        self.assertEqual(by["b"]["wasFoldedInto"], "a")
        self.assertEqual(by["v"]["meta"]["company"], "Vodafone")
        self.assertEqual(by["v"]["meta"]["location"], "Pune, MH, IN")
        self.assertNotIn("site", by["v"]["meta"])
        self.assertEqual(by["n"]["meta"]["company"], "")          # the board's own name stays dropped
        self.assertNotIn("n", fixed)
        self.assertEqual(again, [])                                # runs once: nothing left to repair

    def test_title_company_from_the_old_splitter_is_read_again(self):
        caps = [{"id": "m", "clientId": "c", "kind": "confirmation", "url": "https://www.naukri.com/myapply/saveApply",
                 "meta": {"jobTitle": "Product Manager - Wallet", "company": "Gurugram - Mobikwik - 3 to 5 years of experience",
                          "companySource": "saved job page title"},
                 "job": {"title": "Product Manager - Wallet - Gurugram - Mobikwik - 3 to 5 years of experience"},
                 "companyRefused": "Mobikwik", "companyNotRead": "x"}]
        store = {"captures.json": caps}
        old_r, old_w = S.jread, S.jwrite
        S.jread = lambda f, d=None: store.get(f, d)
        S.jwrite = lambda f, v: store.__setitem__(f, v)
        try:
            S.repair_reads(now="T")
            again = S.repair_reads(now="T2")
        finally:
            S.jread, S.jwrite = old_r, old_w
        c = store["captures.json"][0]
        self.assertEqual(c["meta"]["company"], "Mobikwik")
        self.assertNotIn("companyRefused", c)
        self.assertEqual(again, [])

    def test_page_titles_on_naukri_and_careers_sites(self):
        self.assertEqual(S._title_parts("Product Manager - Bengaluru - Redbus - 2 to 4 years of experience"), ("Product Manager", "Redbus"))
        self.assertEqual(S._title_parts("Product Owner - DigitalONE - SOM | Vodafone"), ("Product Owner - DigitalONE - SOM", "Vodafone"))

    PAGE = ("Jobs\nCompanies\nServices\nSearch jobs here\nProduct Manager - Wallet\nMobikwik\n3 - 5 years\nGurugram\nApply\n"
            "Job highlights\n3-6 years product management with 2+ years in fintech/payments; strong analytical skills with SQL\n"
            "Job match score\nJob description\n\nWe are looking for a Product Manager to own MobiKwik Wallet. You will write PRDs.\n"
            "Define success metrics. Comfortable using SQL and dashboards. Good understanding of APIs, webhooks.\n"
            "read more\nKey Skills\nproduct manager\nwallet\n"
            "Similar jobs\nSenior Backend Engineer - Java, AWS, Docker, Kubernetes\nData Engineer - Python, Spark\n")

    def test_the_ad_alone_names_its_skills(self):
        ad = S.jd_only(self.PAGE)
        self.assertTrue(ad.startswith("Job highlights"))
        self.assertIn("Key Skills", ad)
        self.assertNotIn("Java", ad)
        self.assertNotIn("Search jobs here", ad)
        self.assertNotIn("read more", ad)
        terms = S.jd_match(ad, "x")["terms"]
        self.assertIn("sql", terms)
        for k in ("java", "aws", "docker", "python"):
            self.assertNotIn(k, terms)
        self.assertIn("java", S.jd_match(self.PAGE, "x")["terms"])      # the old way, for contrast

    def test_the_ad_block_the_extension_read_wins(self):
        cap = {"job": {"pageText": self.PAGE, "jdText": "About the job\n" + "Own the wallet roadmap with SQL. " * 10}}
        self.assertTrue(S.jd_for(cap).startswith("About the job"))
        self.assertEqual(S.jd_for({"job": {"pageText": self.PAGE}}), S.jd_only(self.PAGE))



class ThankYouPageRepair(unittest.TestCase):
    def test_a_match_measured_on_the_thank_you_page_is_measured_on_the_ad(self):
        page = "Thank you for applying. Our analytics team will reply."
        rec = lambda i, **k: dict({"id": i, "clientId": "c", "kind": "confirmation", "url": "https://careers.example.org/done",
                                   "pageText": page, "meta": {"jobTitle": "PM", "company": "Acme"}, "skillsCheckV": S.SKILLS_CHECK_V,
                                   "sf": {"jobDescription": page}, "job": {"jdText": "We need SQL and a roadmap."},
                                   "match": {"terms": ["analytics"], "matched": [], "missing": ["analytics"], "pct": 0,
                                             "resumeSource": "the resume on the client's profile"}}, **k)
        good = "We need SQL and Jira."
        store = {"captures.json": [rec("bad"), rec("fine", sf={"jobDescription": good}),
                                   rec("gone", match={"terms": ["analytics"], "matched": [], "missing": ["analytics"], "pct": 0,
                                                      "resumeSource": "the resume file filed with this record"})],
                 "profiles.json": {"c": {"id": "c", "name": "C", "resume": "SQL reporting."}}}
        made, old = [], (S.jread, S.jwrite, S.make_receipt)
        S.jread = lambda f, d=None: store.get(f, d)
        S.jwrite = lambda f, v: store.__setitem__(f, v)
        S.make_receipt = lambda i, *a, **k: made.append(i)
        try:
            fixed = dict(S.repair_reads(now="T"))
            again = S.repair_reads(now="T2")
        finally:
            S.jread, S.jwrite, S.make_receipt = old
        bad, fine, gone = store["captures.json"]
        self.assertEqual((bad["match"]["matched"], bad["match"]["missing"]), (["sql"], ["roadmap"]))
        self.assertIn("We need SQL", bad["sf"]["jobDescription"])
        self.assertEqual(fine["sf"]["jobDescription"], good)
        self.assertEqual(gone["match"]["terms"], ["analytics"], "its resume is gone: not measured with another one")
        self.assertEqual(set(fixed), {"bad", "gone"})
        self.assertEqual((made, again), (["bad"], []))


if __name__ == "__main__":
    unittest.main()


class HeadingIsNotASkill(unittest.TestCase):
    def test_a_requirements_heading_is_not_the_skill(self):
        import server as srv
        m = srv.jd_match("About the role\nRequirements\n- SQL\nKey Requirements:\n- Roadmap ownership", "sql")
        self.assertEqual(m["terms"], ["sql", "roadmap"])
        m = srv.jd_match("Requirements\n- requirements gathering with stakeholders", "")
        self.assertIn("requirements gathering", m["terms"])
        # boilerplate is not the skill: "as per requirement", "the role requirements"
        m = srv.jd_match("Interview as per requirement. If your experience aligns with the role requirements, apply.", "")
        self.assertEqual(m["terms"], [])


class HeadingSkillRepair(unittest.TestCase):
    def test_a_record_checked_once_drops_a_heading_skill(self):
        caps = [{"id": "h", "clientId": "c", "kind": "confirmation", "url": "https://careers.example.org/done",
                 "meta": {"jobTitle": "PM", "company": "Acme"}, "jdOnlyAt": "earlier",
                 "job": {"jdText": "About the role\nRequirements\n- SQL\n- Analytics\n- Roadmap\n"},
                 "match": {"terms": ["sql", "requirements", "roadmap", "analytics"],
                           "matched": ["sql", "requirements", "roadmap"], "missing": ["analytics"], "pct": 75}}]
        store = {"captures.json": caps}
        old_r, old_w, old_m = S.jread, S.jwrite, S.make_receipt
        S.jread = lambda f, d=None: store.get(f, d)
        S.jwrite = lambda f, v: store.__setitem__(f, v)
        S.make_receipt = lambda *a, **k: None
        try:
            fixed = dict(S.repair_reads(now="T"))
            again = S.repair_reads(now="T2")
        finally:
            S.jread, S.jwrite, S.make_receipt = old_r, old_w, old_m
        m = store["captures.json"][0]["match"]
        self.assertEqual(m["matched"], ["sql", "roadmap"])
        self.assertEqual(m["pct"], 67)
        self.assertIn("h", fixed)
        self.assertEqual(again, [])
