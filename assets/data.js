/* Y-Axis Client Status · sample data only. No real clients. Fixed "today" so numbers stay stable. */
window.JSS = window.JSS || {};

JSS.TODAY = new Date("2026-11-24T09:00:00+05:30"); // sample data as of 24 Nov 2026

JSS.STAGES = ["Applied", "Viewed", "Reply", "Interview", "Offer"];

JSS.clients = [
  {
    id: "c1",
    name: "Arjun (sample)",
    role: "Mechanical Engineer",
    target: "Germany",
    package: "Job Search, 6 months",
    counsellor: "Counsellor 1",
    leadDate: "2026-09-28", firstCallDate: "2026-09-29", paidDate: "2026-10-02",
    refundRequest: false
  },
  {
    id: "c2",
    name: "Meera (sample)",
    role: "Business Analyst",
    target: "Canada",
    package: "Job Search, 6 months",
    counsellor: "Counsellor 2",
    leadDate: "2026-10-05", firstCallDate: "2026-10-08", paidDate: "2026-10-14",
    refundRequest: false
  },
  {
    id: "c3",
    name: "Rohit (sample)",
    role: "Civil Engineer",
    target: "Australia",
    package: "Job Search, 3 months",
    counsellor: "Counsellor 1",
    leadDate: "2026-10-19", firstCallDate: "2026-10-19", paidDate: "2026-10-26",
    refundRequest: true
  }
];

JSS.applications = [
  { id: "a1",  clientId: "c1", company: "Sample GmbH A",      role: "Mechanical Engineer",      country: "Germany",  stage: "Interview", appliedOn: "2026-10-06", lastUpdate: "2026-11-21", relevance: 86, note: "Second round scheduled." },
  { id: "a2",  clientId: "c1", company: "Sample GmbH B",      role: "Design Engineer",          country: "Germany",  stage: "Reply",     appliedOn: "2026-10-14", lastUpdate: "2026-11-18", relevance: 78, note: "Recruiter asked for documents." },
  { id: "a3",  clientId: "c1", company: "Sample GmbH C",      role: "Production Engineer",      country: "Germany",  stage: "Viewed",    appliedOn: "2026-10-21", lastUpdate: "2026-11-10", relevance: 71, note: "Profile viewed by employer." },
  { id: "a4",  clientId: "c1", company: "Sample GmbH D",      role: "Mechanical Engineer",      country: "Germany",  stage: "Applied",   appliedOn: "2026-11-20", lastUpdate: "2026-11-20", relevance: 82, note: "Waiting for first view." },
  { id: "a5",  clientId: "c2", company: "Sample Corp E",      role: "Business Analyst",         country: "Canada",   stage: "Offer",     appliedOn: "2026-10-12", lastUpdate: "2026-11-22", relevance: 91, note: "Offer received, reviewing terms." },
  { id: "a6",  clientId: "c2", company: "Sample Corp F",      role: "Senior Business Analyst",  country: "Canada",   stage: "Interview", appliedOn: "2026-10-18", lastUpdate: "2026-11-19", relevance: 84, note: "First round done." },
  { id: "a7",  clientId: "c2", company: "Sample Corp G",      role: "Business Analyst",         country: "Canada",   stage: "Reply",     appliedOn: "2026-10-26", lastUpdate: "2026-11-16", relevance: 74, note: "Shortlisting in progress." },
  { id: "a8",  clientId: "c2", company: "Sample Corp H",      role: "Data Analyst",             country: "Canada",   stage: "Applied",   appliedOn: "2026-11-12", lastUpdate: "2026-11-12", relevance: 66, note: "Adjacent role, flagged low relevance." },
  { id: "a9",  clientId: "c3", company: "Sample Pty I",       role: "Civil Engineer",           country: "Australia",stage: "Applied",   appliedOn: "2026-10-28", lastUpdate: "2026-10-28", relevance: 79, note: "No update yet." },
  { id: "a10", clientId: "c3", company: "Sample Pty J",       role: "Site Engineer",            country: "Australia",stage: "Applied",   appliedOn: "2026-11-02", lastUpdate: "2026-11-02", relevance: 72, note: "No update yet." },
  { id: "a11", clientId: "c3", company: "Sample Pty K",       role: "Civil Engineer",           country: "Australia",stage: "Viewed",    appliedOn: "2026-11-06", lastUpdate: "2026-11-09", relevance: 80, note: "Viewed, no reply." },
  { id: "a12", clientId: "c3", company: "Sample Pty L",       role: "Project Engineer",         country: "Australia",stage: "Applied",   appliedOn: "2026-11-15", lastUpdate: "2026-11-15", relevance: 69, note: "Waiting for first view." },
];

JSS.sampleProfile = {
  role: "Mechanical Engineer",
  years: "4 to 6 years",
  country: "Germany",
  english: "IELTS 7.0",
  salary: "Rs 12 to 18 lakh",
  timeline: "Within 3 months",
  phone: ""
};

JSS.daysBetween = function (a, b) {
  return Math.round((new Date(b) - new Date(a)) / 86400000);
};
