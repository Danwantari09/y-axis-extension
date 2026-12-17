# Structured resume content + renderer. Base PDFs are rendered from this data;
# the tailor step rewrites bullets/summary/skills (facts unchanged) and re-renders
# with the SAME renderer, so base and tailored always share format and look.
import html as _html

CSS = """
<style>
  @page { margin: 0; }
  * { box-sizing: border-box; }
  body { font-family: Georgia, 'Times New Roman', serif; color: #1a1a1a; margin: 0; padding: 44px 54px; font-size: 10.2pt; line-height: 1.36; }
  .name { text-align: center; font-size: 16.5pt; letter-spacing: 3px; font-weight: 700; text-transform: uppercase; }
  .title { text-align: center; font-size: 10.8pt; margin-top: 2px; }
  .contact { text-align: center; font-size: 9.2pt; color: #333; margin-top: 4px; }
  .sample-strip { text-align: center; margin: 8px auto 2px; font-family: Arial, sans-serif; font-size: 7.6pt; letter-spacing: 2px; color: #a01325; border: 1px solid #e3b3bb; background: #fdf4f5; padding: 3px 0; width: 78%; border-radius: 3px; }
  h2 { font-family: Arial, sans-serif; font-size: 9.4pt; letter-spacing: 1.6px; text-transform: uppercase; border-bottom: 1px solid #999; padding-bottom: 2px; margin: 12px 0 5px; }
  p { margin: 0 0 5px; text-align: justify; }
  .job { margin-bottom: 6px; }
  .jobhead { display: flex; justify-content: space-between; font-weight: 700; font-size: 10.2pt; }
  .jobhead .when { font-weight: 400; font-style: italic; color: #333; font-size: 9.4pt; }
  ul { margin: 2px 0 4px 16px; padding: 0; }
  li { margin-bottom: 2.5px; text-align: justify; }
  .proj { margin-bottom: 5px; }
  .projname { font-weight: 700; }
  .skills p { margin-bottom: 3px; }
</style>
"""

def e(s):
    return _html.escape(str(s), quote=False)

def render_html(r):
    compact = ""
    if r.get("compact"):
        compact = ("<style>body{padding:36px 50px;font-size:9.6pt;line-height:1.3}"
                   "h2{margin:8px 0 4px}.job{margin-bottom:5px}li{margin-bottom:2px}"
                   ".skills p{margin-bottom:2px}p{margin-bottom:4px}.proj{margin-bottom:4px}</style>")
    parts = [f'<html><head><meta charset="utf-8">{CSS}{compact}</head><body>']
    parts.append(f'<div class="name">{e(r["name"])}</div><div class="title">{e(r["title"])}</div><div class="contact">{e(r["contact"])}</div>')
    if r.get("sample"):
        parts.append('<div class="sample-strip">SAMPLE RESUME &nbsp;&middot;&nbsp; DEMO PROFILE &nbsp;&middot;&nbsp; NOT A REAL PERSON</div>')
    parts.append(f'<h2>Profile</h2><p>{e(r["profile"])}</p>')
    parts.append('<h2>Work Experience</h2>')
    for j in r["jobs"]:
        parts.append(f'<div class="job"><div class="jobhead"><span>{e(j["head"])}</span><span class="when">{e(j["when"])}</span></div><ul>')
        for b in j["bullets"]:
            parts.append(f'<li>{e(b)}</li>')
        parts.append('</ul></div>')
    if r.get("projects"):
        parts.append('<h2>Relevant Projects</h2>')
        for p in r["projects"]:
            parts.append(f'<div class="proj"><span class="projname">{e(p["name"])}:</span> {e(p["desc"])}<ul>')
            for b in p["bullets"]:
                parts.append(f'<li>{e(b)}</li>')
            parts.append('</ul></div>')
    parts.append('<h2>Skills</h2><div class="skills">')
    for s in r["skills"]:
        parts.append(f'<p>&bull; {e(s)}</p>')
    parts.append('</div>')
    if r.get("certs"):
        parts.append('<h2>Certifications & Awards</h2>')
        parts.append('<p>' + e(" | ".join(r["certs"])) + '</p>')
    if r.get("languages"):
        parts.append('<h2>Languages</h2>')
        parts.append('<p>' + e(" | ".join(r["languages"])) + '</p>')
    parts.append(f'<h2>Education</h2><p>{e(r["education"])}</p>')
    parts.append('</body></html>')
    return "".join(parts)

RESUMES = {
"c1": {
  "sample": True,
  "compact": True,
  "name": "Riya Sample",
  "title": "Associate Product Manager",
  "contact": "riya.sample@example.com | 9000000001 | linkedin.com/in/riya-sample",
  "profile": "SAMPLE resume. Associate Product Manager with 3 years of experience in B2B SaaS: PRDs, backlog prioritisation, sprint planning and stakeholder management.",
  "jobs": [
    {"head": "Associate Product Manager, SampleSoft", "when": "Jun 2024 - Present | Hyderabad, India", "bullets": [
      "Owned two workflow modules end-to-end: PRD authoring, backlog grooming and stakeholder reviews",
      "Built SQL and Power BI dashboards to track product KPIs"]},
    {"head": "Product Analyst, ExampleCorp", "when": "Jul 2023 - May 2024 | Bengaluru, India", "bullets": [
      "Ran cost-benefit analyses and presented findings to leadership"]}],
  "projects": [],
  "skills": [
    "Product Management: Roadmapping | Backlog Management | PRD | User Stories | Sprint Planning",
    "Data: SQL | Power BI | Excel",
    "Tools: Jira | Figma | Postman"],
  "education": "B.E., Sample Institute of Technology | Aug 2019 - Sep 2023"},
"c2": {
  "sample": True,
  "name": "Aarav Mehta",
  "title": "Product Manager",
  "contact": "aarav.sample@example.com | +91 90000 10001 | linkedin.com/in/aarav-sample | Dubai, UAE",
  "profile": "Product Manager with 5 years of experience across e-commerce marketplaces and consumer fintech. Owned roadmap and delivery for high-traffic catalog, search, and payments surfaces; strong on SQL-driven discovery, A/B experimentation, and cross-functional execution across India and UAE markets. Relocated to Dubai in 2025; experienced with GCC marketplace operations and crypto-curious consumer products.",
  "jobs": [
    {"head": "Product Manager, SampleCorp (e-commerce marketplace)", "when": "Mar 2024 - Present | Dubai, UAE", "bullets": [
      "Own the catalog and search roadmap for a GCC marketplace serving 2M+ monthly users; shipped faceted search and Arabic localization, lifting search-to-purchase conversion by 11%",
      "Led payments reliability workstream with engineering and compliance; cut checkout failure rate from 4.1% to 2.3% across card and COD flows in the UAE",
      "Partnered with data science on search-ranking relevance; defined evaluation metrics (NDCG, zero-result rate) and cut zero-result searches by 28%",
      "Run weekly experiment review (A/B, price-display, shipping thresholds); authored PRDs, success metrics, and rollout plans"]},
    {"head": "Associate Product Manager, FinSample (consumer fintech)", "when": "Jun 2021 - Feb 2024 | Pune, India", "bullets": [
      "Built a UPI autopay adoption funnel from 0->1: discovery, regulatory mapping with compliance, MVP scope, and launch; reached 60k activated mandates in two quarters",
      "Designed a collections-priority dashboard in SQL + Metabase; surfaced delinquency cohorts that guided a 15% reduction in manual follow-ups",
      "Coordinated 6 squads' dependencies for a KYC re-flow; delivered 3 weeks early with zero Sev-1 incidents",
      "Presented monthly product reviews to leadership; owned the activation and retention metric tree for the lending app"]},
    {"head": "Product Intern, PayBridge (payments startup)", "when": "Jun 2020 - Dec 2020 | Pune, India", "bullets": [
      "Ran competitor benchmarking across 8 Indian payment gateways; findings shaped the pricing-page revamp",
      "Wrote user stories and acceptance criteria for the merchant-onboarding flow adopted at launch"]}],
  "projects": [
    {"name": "SouqPulse", "desc": "price-tracking alerts for GCC marketplaces", "bullets": [
      "Scoped and launched a watchlist-and-alert feature; 40k alerts created in the first month, 22% weekly re-engagement lift",
      "Defined alert-pricing rules and notification throttling with engineering to keep push opt-outs under 2%"]},
    {"name": "ChainPort", "desc": "crypto on-ramp UX study", "bullets": [
      "Ran 24 user interviews on first-time crypto purchases; distilled onboarding friction report adopted by two product teams",
      "Prototyped a simplified KYC-first flow in Figma; task-completion in usability tests rose from 58% to 81%"]}],
  "skills": [
    "Product Management: Roadmapping | PRDs | Experimentation (A/B) | Backlog | Stakeholder Management | Marketplace Ops",
    "Data: SQL | Metabase | Amplitude | Excel | Funnel & Cohort Analysis",
    "Domain: E-commerce | Payments / UPI | KYC & Compliance | GCC Markets | Crypto Onboarding (working knowledge)",
    "Tools: Jira | Figma | Postman | Notion"],
  "certs": ["Certified Scrum Product Owner (CSPO, sample), 2023", "SampleCorp 'Customer First' award, Q2 2025"],
  "languages": ["English (fluent)", "Hindi (native)", "Arabic (basic, learning)"],
  "education": "MBA, Symbiosis Pune | 2019 - 2021  |  B.E. (ECE), Pune University | 2015 - 2019"},
"c3": {
  "sample": True,
  "name": "Sneha Reddy",
  "title": "Software Tester",
  "contact": "sneha.sample@example.com | +91 90000 10002 | linkedin.com/in/sneha-sample | Hyderabad, India",
  "profile": "Software Tester with 3 years of experience in manual and automation testing for B2B SaaS web applications. Owns test planning, regression suites, and release sign-off for product modules; works closely with product managers on acceptance criteria and edge-case coverage. Open to relocating to Bengaluru. Aspiring to move into product management; completed a PM fundamentals certification.",
  "jobs": [
    {"head": "Software Tester, SampleTech (B2B SaaS)", "when": "Jul 2023 - Present | Hyderabad, India", "bullets": [
      "Own end-to-end testing for two product modules (billing and notifications): test plans, regression suites, UAT coordination, and release sign-off across 30+ releases",
      "Built Selenium + Python smoke suite covering 70% of critical paths; cut regression cycle time from 3 days to 1",
      "Introduced API-level contract tests in Postman/Newman wired into CI; caught breaking changes pre-release on 6 occasions",
      "Partner with PMs on acceptance criteria during grooming; caught 40+ requirement gaps pre-development in the last year",
      "Track and triage production defects with support; reduced repeat incidents on billing flows by 35% through root-cause analysis"]},
    {"head": "QA Intern, SampleTech", "when": "Jan 2023 - Jun 2023 | Hyderabad, India", "bullets": [
      "Executed manual test cycles for a customer-portal revamp; logged and verified 120+ defects in Jira",
      "Documented test cases from PRDs and user stories; maintained the regression checklist used by the team",
      "Shadowed sprint ceremonies and UAT handoffs; drafted the team's release-readiness checklist"]}],
  "projects": [
    {"name": "BugBase", "desc": "defect triage dashboard for QA and support teams", "bullets": [
      "Proposed and prototyped a severity-based triage view adopted by the support team; reduced average triage time by 25%",
      "Defined the severity rubric and SLA targets with support leads; reviewed weekly in ops standup"]},
    {"name": "PM Capstone", "desc": "product teardown and roadmap proposal for a hiring platform", "bullets": [
      "Authored a 20-page teardown with funnel analysis, competitor benchmarking, and a two-quarter roadmap proposal",
      "Scored top of cohort (sample program) for the roadmap's phased rollout and metric design"]}],
  "skills": [
    "Testing: Test Planning | Regression | UAT | Selenium | Python (scripting) | API Testing (Postman) | Jira",
    "Product (working knowledge): User Stories | Acceptance Criteria | PRD Reading | Funnel Analysis | SQL (basics)",
    "Collaboration: Cross-functional Triage | Release Coordination | Stakeholder Communication"],
  "certs": ["ISTQB Foundation Level (sample), 2023", "Product Management Fundamentals (sample), 2024"],
  "languages": ["English (fluent)", "Telugu (native)", "Hindi (conversational)"],
  "education": "B.Tech, JNTU Hyderabad | 2019 - 2023"},
}
