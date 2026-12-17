/* Y-Axis Client Status v2 · proof layer. SAMPLE data only.
   Per application: portal, reference, what the JD asked for, what the consultant added to the resume.
   Keyword match = JD keywords found in (client base resume + additions). Visible rule, not AI. */
window.JSS = window.JSS || {};

JSS.baseResume = {
  c1: ["CAD", "SolidWorks", "GD&T", "Lean", "Six Sigma", "FEA", "Manufacturing", "Project management"],
  c2: ["SQL", "Excel", "Requirements", "Stakeholder management", "Agile", "Process mapping", "Jira"],
  c3: ["AutoCAD", "Site supervision", "Quantity surveying", "Safety compliance", "Primavera", "Estimating"]
};

/* a: application id; portal; jd keywords; added = keywords the consultant wrote into the tailored resume;
   blank = form fields left empty because the record had no value. */
JSS.receipts = {
  a1:  { portal: "Sample Jobs Portal DE",  ref: "SJP-DE-40211", jd: ["SolidWorks", "GD&T", "FEA", "Lean", "German B1", "Thermodynamics", "Reporting"], added: ["Thermodynamics"], blank: ["Work authorisation"], headline: "Headline line rewritten for Germany: 'Mechanical Engineer, 5 yrs, FEA and GD&T'" },
  a2:  { portal: "Sample Jobs Portal DE",  ref: "SJP-DE-40388", jd: ["CAD", "SolidWorks", "GD&T", "DFM", "Prototyping"], added: ["DFM"], blank: [], headline: "Design projects moved above manufacturing projects" },
  a3:  { portal: "Sample Careers Site",    ref: "SCS-77120",    jd: ["Lean", "Six Sigma", "Manufacturing", "SAP", "Kaizen"], added: ["Kaizen"], blank: ["Work authorisation"], headline: "Lean and Six Sigma bullets moved to the top" },
  a4:  { portal: "Sample Jobs Portal DE",  ref: "SJP-DE-41090", jd: ["SolidWorks", "FEA", "GD&T", "Pneumatics"], added: [], blank: ["Work authorisation"], headline: "No resume changes made for this application" },
  a5:  { portal: "Sample Jobs Portal CA",  ref: "SJP-CA-18802", jd: ["Requirements", "Stakeholder management", "SQL", "Agile"], added: [], blank: [], headline: "Resume already matched; summary line shortened" },
  a6:  { portal: "Sample Careers Site",    ref: "SCS-55018",    jd: ["Requirements", "Stakeholder management", "Agile", "Roadmap", "Mentoring", "SQL"], added: ["Roadmap"], blank: [], headline: "Senior wording added to summary; Roadmap bullet added" },
  a7:  { portal: "Sample Jobs Portal CA",  ref: "SJP-CA-19311", jd: ["Requirements", "Jira", "Process mapping", "BPMN"], added: ["BPMN"], blank: [], headline: "BPMN mentioned under process mapping project" },
  a8:  { portal: "Sample Jobs Portal CA",  ref: "SJP-CA-20144", jd: ["SQL", "Python", "Tableau", "Statistics", "Excel"], added: [], blank: ["Expected salary"], headline: "Adjacent role. Resume sent unchanged" },
  a9:  { portal: "Sample AU Job Board",    ref: "SAU-30077",    jd: ["AutoCAD", "Safety compliance", "Estimating", "Australian Standards", "Primavera"], added: ["Australian Standards"], blank: ["Work authorisation"], headline: "Australian Standards mentioned in the summary" },
  a10: { portal: "Sample AU Job Board",    ref: "SAU-30912",    jd: ["Site supervision", "Safety compliance", "AutoCAD", "White Card"], added: [], blank: ["White Card number"], headline: "No resume changes made for this application" },
  a11: { portal: "Sample AU Job Board",    ref: "SAU-31455",    jd: ["AutoCAD", "Primavera", "Estimating", "Structural design"], added: [], blank: ["Work authorisation"], headline: "No resume changes made for this application" },
  a12: { portal: "Sample Careers Site",    ref: "SCS-61790",    jd: ["Primavera", "Project management", "Estimating", "Contracts", "AutoCAD"], added: [], blank: ["Work authorisation"], headline: "No resume changes made for this application" }
};

JSS.match = function (appId) {
  var app = JSS.applications.filter(function (a) { return a.id === appId; })[0];
  var r = JSS.receipts[appId];
  var base = (JSS.baseResume[app.clientId] || []).concat(r.added);
  var low = base.map(function (s) { return s.toLowerCase(); });
  var hit = [], miss = [];
  r.jd.forEach(function (k) { (low.indexOf(k.toLowerCase()) !== -1 ? hit : miss).push(k); });
  return { hit: hit, miss: miss, pct: Math.round(hit.length / r.jd.length * 100) };
};

/* Mocked inbox. Written for this demo, none of it is a real email.
   The rejection bodies carry no reason, as most real ones do not. */
JSS.replies = [
  { id: "r1", appId: "a8", kind: "rejection", date: "2026-11-23", from: "recruiting@sample-corp-h.example",
    subject: "Your application for Data Analyst",
    body: "Hi Meera,\n\nThank you for your interest in the Data Analyst role at Sample Corp H. After careful review we have decided not to move forward with your application. We wish you the best in your search.\n\nSample Corp H Talent Team" },
  { id: "r2", appId: "a11", kind: "rejection", date: "2026-11-22", from: "careers@sample-pty-k.example",
    subject: "Update on your Civil Engineer application",
    body: "Dear Rohit,\n\nWe appreciate you applying to Sample Pty K. We received a high volume of applications and will not be progressing yours at this time.\n\nSample Pty K Recruitment" },
  { id: "r3", appId: "a1", kind: "interview", date: "2026-11-21", from: "hr@sample-gmbh-a.example",
    subject: "Second interview: Mechanical Engineer",
    body: "Hello Arjun,\n\nThank you for the first conversation. We would like to invite you to a second round with our engineering lead on a date to be agreed. Please reply with two time slots next week.\n\nSample GmbH A HR",
    interviewer: { name: "Sample Engineering Lead", linkedin: "linkedin.com/in/sample-engineering-lead", note: "SAMPLE link. Not a real profile. In production this comes from the invite or a consultant lookup." },
    nextSteps: ["Reply with two time slots for next week (the email asks for this)", "Confirm interview format (video or on site): not stated in the email, ask", "Prepare for technical questions on the skills in the job description (see sources below)"],
    sources: "mech" }
];

/* Interview questions "reported by others": each has a public page where it appears.
   Pulled from public web pages on 6 Dec 2026. Not employer-specific. Not verified as asked at these employers. */
JSS.questionBank = {
  mech: [
    { q: "What are the three fundamental conservation laws in mechanics?", url: "https://featips.com/75-mechanical-engineering-interview-questions-with-answers/", site: "featips.com" },
    { q: "What is meant by 'factor of safety'?", url: "https://tier2tek.com/resources/interview-questions/mechanical-engineer-interview-questions-answers/", site: "tier2tek.com" },
    { q: "State the three laws of thermodynamics and give an engineering application.", url: "https://engineeringvault.org/interview-questions/mechanical", site: "engineeringvault.org" },
    { q: "Can you explain what an Otto cycle is?", url: "https://internshala.com/blog/mechanical-engineering-interview-questions-and-answers/", site: "internshala.com" }
  ]
};

/* Hand-written sample chat history per client (what was already sent). Queued approvals are added from localStorage. */
JSS.chatSeed = {
  c1: [
    { from: "agent", when: "Fri 20 Nov", label: "Daily proof digest", text: "Hi Arjun, here is your proof of work for the last day. 1 application submitted, with a confirmation on file:\n- Mechanical Engineer, Sample GmbH D (20 Nov, ref SJP-DE-41090), resume covers 75% of the job description" },
    { from: "client", when: "Fri 20 Nov", text: "Thanks, seen the confirmation. Good." }
  ],
  c2: [
    { from: "agent", when: "Mon 16 Nov", label: "Daily proof digest", text: "Hi Meera, no applications were submitted in this period. Nothing is being hidden: the record shows none." },
    { from: "agent", when: "Sun 22 Nov", label: "Good news on a reply", text: "Hi Meera, Sample Corp E replied about your Business Analyst application with an offer. Next step: review the terms with your consultant before replying. We do not promise outcomes on other applications." },
    { from: "client", when: "Sun 22 Nov", text: "Great, can we speak tomorrow?" }
  ],
  c3: [
    { from: "agent", when: "Mon 9 Nov", label: "Daily proof digest", text: "Hi Rohit, 1 application submitted this week, confirmation on file: Civil Engineer, Sample Pty K (6 Nov, ref SAU-31455)." },
    { from: "client", when: "Wed 18 Nov", text: "Two weeks and no reply from anyone. I want to talk about a refund." },
    { from: "agent", when: "Wed 18 Nov", label: "Consultant reply", text: "Hi Rohit, understood. Your refund request is logged and will be handled separately. Your file has 4 applications and no employer replies yet. Your consultant will call you with a changed plan." }
  ]
};
