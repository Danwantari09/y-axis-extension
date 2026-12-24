"""The skills come from the job ad, for every kind of job; nothing is counted that the ad does not ask for."""
import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import ad_skills as A

ADS = {
    "waiter": ("Take orders and serve food and beverages. Upsell specials. Knowledge of the POS system. Handle guest complaints.",
               {"food and beverage", "table service", "upselling", "pos system", "complaint handling"}),
    "nurse": ("Provide patient care, administer medication, record vital signs and wound dressing. BLS and ACLS certification required.",
              {"patient care", "medication administration", "vital signs", "wound care", "bls", "acls"}),
    "electrician": ("Install electrical wiring, read technical drawings, preventive maintenance and fault finding.",
                    {"electrical installation", "reading drawings", "preventive maintenance", "troubleshooting"}),
    "accountant": ("Accounts payable, general ledger, bank reconciliation and VAT returns. Proficiency in MS Excel and Tally.",
                   {"accounts payable", "general ledger", "bank reconciliation", "taxation", "excel", "tally"}),
    "driver": ("Heavy driver with valid UAE driving license. Plan delivery routes. Forklift license is an advantage.",
               {"driving licence", "route planning", "forklift"}),
    "teacher": ("Plan lessons, manage the classroom, assess students.", {"lesson planning", "classroom management", "student assessment"}),
    "developer": ("Microservices in Java and Spring Boot, REST APIs, SQL, Docker.", {"microservices", "java", "spring boot", "rest api", "sql", "docker"}),
}


class AdSkills(unittest.TestCase):
    def test_every_kind_of_job(self):
        for role, (ad, want) in ADS.items():
            self.assertLessEqual(want, set(A.terms(ad)), role)

    def test_a_job_on_no_list_uses_the_ads_own_words(self):
        t = A.terms("We need a beekeeper. Experience in hive inspection, honey extraction and queen rearing.")
        self.assertEqual(t, ["hive inspection", "honey extraction", "queen rearing"])
        t = A.terms("Piano technician wanted.\nKey Skills\nVoicing, String replacement, Pitch raising\nLocation\nPune")
        self.assertEqual(t, ["voicing", "string replacement", "pitch raising"])

    def test_everyday_words_are_not_skills(self):
        self.assertEqual(A.terms("You must excel in a lean team and react quickly. Salary CAD 50,000. PMs will help. Apply in English. "
                                 "Good communication skills and teamwork."), [])
        self.assertIn("excel", A.terms("Good knowledge of Excel, Word."))

    def test_benefits_blurb_and_small_print_are_not_asked_for(self):
        ad = ("About Acme\nAcme builds software for farming, logistics and payments companies, and has done so for many years across the world.\n"
              "What you'll do\nServe guests, follow HACCP, control food cost.\nBenefits\nChild care support\nStaff training\n"
              "Requirements\nFluent English\nRecruitment agencies: no unsolicited resumes.")
        self.assertEqual(A.terms(ad), ["table service", "haccp", "food cost", "english"])

    def test_other_wordings_match_and_nothing_else_does(self):
        m = A.match("F&B service, customer service, stock control, HACCP.", "Food and beverage supervisor, guest relations, inventory management.")
        self.assertEqual((m["matched"], m["missing"], m["pct"]), (["food and beverage", "guest service", "inventory management"], ["haccp"], 75))

    def test_fewer_than_three_skills_give_no_percentage(self):
        self.assertIsNone(A.match("Knowledge of SAP systems and HACCP.", "none")["pct"])
        self.assertEqual(A.match("HACCP, table service, upselling.", "none")["pct"], 0)


class WhatRealPagesLookLike(unittest.TestCase):
    def test_the_words_after_the_ad_are_not_the_ad(self):
        import server as S
        ad = ("About the job\nWe are seeking Waiters to join our cafe venues. Take accurate food and beverage orders and serve food and beverages. "
              "Explain menu items. Follow all food safety, hygiene, and health and safety standards.\nAbility to work in a team.\n")
        for tail in ("Set alert for similar jobs\nSee how you compare\nexpand the salesforce", "Similar jobs\nJava Backend Developer - CRM\nSAP Owner",
                     "Disclaimer: Naukrigulf.com is only a platform\nHousekeeping Jobs", "People Looking for Jobs also searched\nWarehouse Jobs in UAE"):
            rec = {"kind": "confirmation", "sf": {"jobDescription": ad + tail}}
            self.assertEqual(S.ad_text(rec), ad.strip())
            self.assertEqual(S.jd_match(S.ad_text(rec), "")["terms"], ["food and beverage", "table service", "menu knowledge", "food safety", "health and safety"])

    def test_requirements_after_a_salary_section_are_read(self):
        import server as S
        ad = ("Salary & Benefits:\nFree accommodation.\nRequirements:\nAbility to manage daily restaurant operations.\nGood customer service and team management skills.\n"
              "Keywords\nRestaurant SupervisorCatering ManagerInventory Control\n")
        self.assertEqual(S.jd_match(ad, "")["terms"], ["restaurant operations", "guest service", "team supervision", "banquets", "inventory management"])

    def test_a_joined_keyword_list_is_split_and_names_are_kept(self):
        self.assertEqual(A.terms("Key Skills\nPharma AnalyticsSQLPython\nEasy Apply"), ["analytics", "sql", "python"])
        self.assertEqual(A.terms("Key Skills\nJavaScriptPostgreSQLPowerPoint"), ["javascript", "sql", "powerpoint"])

    def test_holding_the_job_shows_the_skill(self):
        self.assertEqual(A.match("Product management, SQL and Jira.", "Product Manager, 4 years. SQL.")["matched"], ["product management", "sql"])

    def test_a_link_is_not_an_ask(self):
        self.assertEqual(A.terms("Apply: https://amgen.wd1.myworkdayjobs.com/workday/payroll"), [])


class EveryStoredRecordScoredAgain(unittest.TestCase):
    def test_old_scores_are_measured_again_with_the_same_resume(self):
        import server as S
        ad = "Job description\nServe food and beverages. HACCP. Upselling. Opera PMS. Cover for a SAP user."
        rec = lambda i, src: {"id": i, "clientId": "c", "kind": "confirmation", "url": "https://jobs.example.org/x", "meta": {"jobTitle": "Waiter", "company": "Sample"},
                              "job": {"jdText": ad}, "skillsCheckV": 3,
                              "match": {"terms": ["sap"], "matched": [], "missing": ["sap"], "pct": 0, "resumeSource": src}}
        store = {"captures.json": [rec("a", "the resume on the client's profile"), rec("gone", "the resume file filed with this record")],
                 "profiles.json": {"c": {"id": "c", "name": "C", "resume": "HACCP trained waiter. Food and beverage, upselling."}}}
        made, old = [], (S.jread, S.jwrite, S.make_receipt)
        S.jread = lambda f, d=None: store.get(f, d)
        S.jwrite = lambda f, v: store.__setitem__(f, v)
        S.make_receipt = lambda i, *a, **k: made.append(i)
        try:
            S.repair_reads(now="T")
            again = S.repair_reads(now="T2")
        finally:
            S.jread, S.jwrite, S.make_receipt = old
        a, gone = store["captures.json"]
        self.assertGreaterEqual(a["match"]["pct"], 50)
        self.assertIn("haccp", a["match"]["matched"])
        self.assertEqual(gone["match"]["terms"], ["sap"], "its resume is gone: never measured with another one")
        self.assertEqual((made, again), (["a"], []))


if __name__ == "__main__":
    unittest.main()
