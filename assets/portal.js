/* Client portal: the client signs in and sees everything applied for them,
   as cards they can group by status, company or date. Real captures from the
   extension are labelled REAL; the built-in demo rows are labelled SAMPLE. */
(function () {
  var root = document.getElementById("root");
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function fmtD(d) { return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" }); }
  function fmtM(d) { return new Date(d).toLocaleDateString("en-IN", { month: "long", year: "numeric" }); }
  var STAGE_CLS = { Applied: "", Viewed: "ok", Reply: "ok", Interview: "acc", Offer: "acc" };
  var state = { group: "status", apps: [], caps: [], rcps: [], profs: {}, emails: [] };
  /* same normalization the server uses, so a consultant-logged email lands on the same job entry as the application */
  function jobKey(company, role) { return (String(company || "") + " " + String(role || "")).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 120); }
  var appsFor = JSS.appsFor || function (id) { return (JSS.applications || []).filter(function (a) { return a.clientId === id; }); };

  function clients() {
    var list = JSS.clients.map(function (c) { return { id: c.id, name: c.name, role: c.role, target: c.target, sample: true }; });
    Object.keys(state.profs).forEach(function (id) {
      if (!list.some(function (c) { return c.id === id; })) {
        var p = state.profs[id];
        list.unshift({ id: id, name: p.name, role: p.targetRole || "", target: p.targetCountry || "", sample: false });
      }
    });
    return list;
  }

  /* ---------- sign-in ---------- */
  function login() {
    document.getElementById("who").textContent = "";
    var h = '<div class="p-login rise"><div class="p-login-card">'
      + '<p class="kicker" style="margin-bottom:10px;">Client sign-in</p>'
      + '<h1 class="p-h1">See every application <span>filed for you.</span></h1>'
      + '<p class="p-sub">Each one with proof: the screenshot saved at submit, a receipt you can open, and the answers that were sent.</p>'
      + '<form class="p-cred" id="cred">'
      + '<label class="p-lab mono" for="u">Username</label><input id="u" class="p-in" autocomplete="username">'
      + '<label class="p-lab mono" for="w">Password</label><input id="w" type="password" class="p-in" autocomplete="current-password">'
      + '<button class="p-signin" type="submit">Sign in</button>'
      + '<p class="p-err" id="err"></p>'
      + "</form>"
      + '<p class="p-fine">Your consultant sets these credentials on the Client Profile page; they are checked against a file on this computer. Concept sign-in, not real security. Sample accounts: arjun / pass-arjun-1, meera / pass-meera-1, rohit / pass-rohit-1.</p>'
      + "</div></div>";
    root.innerHTML = h;
    document.getElementById("cred").addEventListener("submit", function (e) {
      e.preventDefault();
      var u = document.getElementById("u").value, w = document.getElementById("w").value;
      fetch("/api/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: u, password: w }) })
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (x) {
          if (x.ok && x.j.ok) { localStorage.setItem("jssPortalClient", x.j.clientId); dash(); }
          else document.getElementById("err").textContent = (x.j && x.j.error) || "Sign-in failed.";
        })
        .catch(function () { document.getElementById("err").textContent = "Local server not running."; });
    });
  }

  /* ---------- unified application list ---------- */
  function unify(cid) {
    var apps = appsFor(cid).map(function (a) {
      var r = JSS.receipts[a.id] || {};
      return { sample: true, role: a.role, company: a.company, date: a.appliedOn, stage: a.stage,
               relevance: a.relevance, ref: r.ref || "", note: a.note || "", country: a.country };
    });
    state.caps.filter(function (c) { return c.clientId === cid && c.kind === "confirmation" && !c.duplicateOf; }).forEach(function (c) {
      var rc = null;
      state.rcps.forEach(function (x) { if (x.captureId === c.id) rc = x; });
      var meta = c.meta || {};
      var host = (String(c.url || "").match(/^https?:\/\/([^\/:]+)/) || [])[1] || "";
      if (/^(localhost|127\.0\.0\.1)$/.test(host)) host = "Northwind Machines (demo)";
      var demo = /^https?:\/\/(localhost|127\.0\.0\.1)/.test(String(c.url || ""));
      var shotBad = c.shotCheck && c.shotCheck.ok === false;
      apps.push({ sample: demo, role: (rc && rc.role) || meta.jobTitle || c.title || "Role not clear from the page",
                  company: meta.company || (rc && rc.company) || host, date: c.time, stage: c.unconfirmed ? "Submit clicked, unconfirmed" : "Applied",
                  relevance: rc ? rc.pct : null, receiptNo: rc ? rc.receiptNo : "", proof: rc ? rc.proof : null,
                  jobId: meta.jobId || "", location: meta.location || "",
                  shotBad: shotBad, proofLink: shotBad ? (c.proofLink || c.url) : "",
                  clientId: cid, capId: c.id, resume: c.resume || null, tailoring: c.tailoring || null, notes: c.notes || [] });
    });
    apps.forEach(function (a) { a.jobKey = jobKey(a.company, a.role); a.emails = []; });
    var mine = state.emails.filter(function (e) { return e.clientId === cid; });
    mine.forEach(function (e) {
      var a = apps.filter(function (x) { return x.jobKey === e.jobKey; })[0];
      if (a) { a.emails.push(e); if (e.direction === "reply") a.hasReply = true; }
      else {
        apps.push({ sample: true, role: e.role || "Role not named in the email", company: e.company || "Company not named", date: e.date,
                    stage: "Email only", emails: [e], hasReply: e.direction === "reply", emailOnly: true, jobKey: e.jobKey });
      }
    });
    apps.forEach(function (a) { a.emails.sort(function (x, y) { return x.date < y.date ? -1 : 1; }); });
    apps.sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    return apps;
  }

  function planCard(cid) {
    var prof = state.profs[cid] || {};
    var plan = prof.plan || {};
    function pv(v) { return v ? esc(String(v)) : '<span class="muted">not recorded</span>'; }
    var wt = plan.weeklyTarget ? plan.weeklyTarget + " applications / week" : "";
    return '<section class="p-plan rise rise-1"><p class="p-grouplabel mono" style="margin:0 0 10px;">YOUR PLAN</p><div class="p-planrow">'
      + '<div class="p-planitem"><span class="mono">TARGET ROLE</span><b>' + pv(prof.targetRole) + "</b></div>"
      + '<div class="p-planitem"><span class="mono">COUNTRY</span><b>' + pv(prof.targetCountry) + "</b></div>"
      + '<div class="p-planitem"><span class="mono">WEEKLY PACE</span><b>' + pv(wt) + "</b></div>"
      + '<div class="p-planitem"><span class="mono">CONSULTANT</span><b>' + pv(plan.consultant) + "</b></div>"
      + '<div class="p-planitem"><span class="mono">CLIENT SINCE</span><b>' + pv(plan.startDate) + "</b></div>"
      + '</div><p class="p-fine" style="margin:10px 0 0;">Entered by your consultant on the Client Profile page. Sample values in this concept.</p></section>';
  }

  /* ---------- dashboard ---------- */
  function dash() {
    var cid = localStorage.getItem("jssPortalClient");
    var cl = clients().filter(function (c) { return c.id === cid; })[0];
    if (!cl) { login(); return; }
    document.getElementById("who").innerHTML = esc(cl.name) + ' &nbsp;<a href="#" id="out">Sign out</a>';
    document.getElementById("out").addEventListener("click", function (e) { e.preventDefault(); localStorage.removeItem("jssPortalClient"); login(); });
    var apps = unify(cid);
    var real = apps.filter(function (a) { return !a.sample; });
    cl = { id: cl.id, name: cl.name, role: cl.role, target: cl.target, sample: !real.length };
    var withProof = apps.filter(function (a) { return a.receiptNo; });
    var interviews = apps.filter(function (a) { return a.stage === "Interview" || a.stage === "Offer"; });

    var h = '<section class="p-hero rise">'
      + '<p class="kicker" style="margin-bottom:8px;">' + esc(cl.name) + (cl.sample ? ' · <span class="tag warn">SAMPLE CLIENT</span>' : ' · <span class="tag ok">REAL CLIENT</span>') + "</p>"
      + '<h1 class="p-h1">Everything applied for you, <span>in one place.</span></h1>'
      + '<p class="p-sub">Updates arrive here, on this portal. Telegram can be added later as a second channel - your choice, nothing changes hands without it.</p>'
      + "</section>"
      + planCard(cid)
      + '<section class="stats rise rise-1" style="margin-bottom:18px;">'
      + '<div class="stat"><div class="n">' + apps.length + '</div><div class="l">Applications</div><div class="s">' + real.length + " real, " + (apps.length - real.length) + " sample</div></div>"
      + '<div class="stat"><div class="n">' + withProof.length + '</div><div class="l">Proof filed</div><div class="s">receipt + screenshot each</div></div>'
      + '<div class="stat"><div class="n">' + interviews.length + '</div><div class="l">Interviews &amp; offers</div><div class="s">from the case record</div></div>'
      + '<div class="stat"><div class="n"><em>' + (withProof.length ? withProof[0].receiptNo || "filed" : "-") + '</em></div><div class="l">Latest receipt</div><div class="s">numbered proof, verifiable page</div></div>'
      + "</section>"
      + '<section class="p-chat rise rise-2"><p class="p-grouplabel mono" style="margin:0 0 6px;">ASK ABOUT YOUR RECORD</p>'
      + '<p class="p-fine" style="margin-top:0;">Answers come only from your own applications, receipts, plan and profile on file - nothing else. What it cannot find there, it says it does not know. <span class="tag warn">CONCEPT</span> <span id="askmode" class="mono"></span></p>'
      + '<div class="p-askrow"><input id="ask" class="p-in" placeholder="e.g. Was I really applied to Northwind Machines?"><button id="askgo" class="p-signin p-askbtn">Ask</button></div>'
      + '<div class="p-chips">'
      + ["What was my latest application?", "What is my weekly pace?", "How many applications so far?", "Show me the proof for one"].map(function (s) { return '<button class="cltab p-chip">' + s + "</button>"; }).join("")
      + '</div><div class="p-askout" id="askout"></div></section>'
      + '<section class="rise rise-2"><div class="p-grouprow"><span class="p-grouplabel mono">GROUP BY</span>'
      + ["status", "company", "date"].map(function (g) {
          return '<button class="cltab' + (state.group === g ? " active" : "") + '" data-g="' + g + '">' + g + "</button>";
        }).join("") + "</div>"
      + groups(apps) + "</section>";
    root.innerHTML = h;
    root.querySelectorAll("[data-g]").forEach(function (b) {
      b.addEventListener("click", function () { state.group = b.getAttribute("data-g"); dash(); });
    });
    function ask(q) {
      var out = document.getElementById("askout");
      out.innerHTML = '<p class="p-askq">' + esc(q) + '</p><p class="small muted">Checking your record...</p>';
      fetch("/api/ask", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ clientId: cid, question: q }) })
        .then(function (r) { return r.json(); }).then(function (j) {
          document.getElementById("askmode").textContent = j.mode === "llm" ? "LLM, grounded in your record" : "template facts - the LLM words these once a key is set";
          out.innerHTML = '<p class="p-askq">' + esc(q) + '</p><p class="p-aska">' + esc(j.answer || j.error || "No answer came back.") + "</p>";
        }).catch(function () { out.innerHTML = '<p class="small muted">Local server not running.</p>'; });
    }
    document.getElementById("askgo").addEventListener("click", function () {
      var q = document.getElementById("ask").value.trim(); if (q) ask(q);
    });
    document.getElementById("ask").addEventListener("keydown", function (e) { if (e.key === "Enter") { var q = e.target.value.trim(); if (q) ask(q); } });
    root.querySelectorAll(".p-chip").forEach(function (b) {
      b.addEventListener("click", function () { document.getElementById("ask").value = b.textContent; ask(b.textContent); });
    });
  }

  function groups(apps) {
    if (!apps.length) return '<p class="p-sub" style="margin-top:20px;">No applications on file yet for this client.</p>';
    var by = {};
    apps.forEach(function (a) {
      var k = state.group === "company" ? a.company : state.group === "date" ? fmtM(a.date) : a.stage;
      (by[k] = by[k] || []).push(a);
    });
    var keys = Object.keys(by);
    if (state.group === "status") keys.sort(function (x, y) { return JSS.STAGES.indexOf(y) - JSS.STAGES.indexOf(x); });
    else keys.sort();
    if (state.group === "date") keys.sort(function (x, y) { return new Date(by[y][0].date) - new Date(by[x][0].date); });
    return keys.map(function (k, gi) {
      return '<div class="p-group rise" style="animation-delay:' + (0.05 * gi + 0.15) + 's;"><div class="p-grouphead"><h2>' + esc(k) + '</h2><span class="mono">' + by[k].length + (by[k].length === 1 ? " application" : " applications") + "</span></div>"
        + '<div class="proofgrid">' + by[k].map(card).join("") + "</div></div>";
    }).join("");
  }

  function emailBlock(a) {
    if (!a.emails || !a.emails.length) return "";
    var rows = a.emails.map(function (e) {
      var dir = e.direction === "reply" ? '<span class="p-emdir reply">REPLY</span>' : '<span class="p-emdir">SENT</span>';
      return '<div class="p-email">' + dir + '<div class="p-emmain"><b>' + esc(e.subject || "(no subject)") + '</b>'
        + '<span class="p-emmeta mono">' + esc(fmtD(e.date)) + (e.from ? " · from " + esc(e.from) : "") + (e.to ? " · to " + esc(e.to) : "") + "</span>"
        + (e.body ? '<p class="p-embody">' + esc(e.body) + "</p>" : "") + "</div></div>";
    }).join("");
    return '<div class="p-emails"><p class="p-emaillab mono">EMAILS ABOUT THIS JOB <span class="tag warn">SAMPLE</span></p>' + rows
      + '<p class="p-emfine">Logged by the consultant in this concept build. In production the agent reads the connected inbox with consent.</p></div>';
  }

  function resumeBlock(a) {
    if (!a.resume) return "";
    var r = a.resume;
    var h = '<div class="p-emails"><p class="p-emaillab mono">RESUME USED FOR THIS APPLICATION</p>';
    h += '<div class="p-email"><div class="p-emmain"><b>' + esc(r.name) + "</b>"
      + '<span class="p-emmeta mono">' + (r.version ? "version " + r.version + " · " : "") + (r.sha256 ? "sha " + esc(r.sha256.slice(0, 10)) + "... · " : "") + Math.round((r.size || 0) / 1024) + " KB</span>";
    if (r.stored && a.capId) h += '<p class="p-embody"><a href="/api/resume/' + esc(a.capId) + "?client=" + esc(a.clientId || "") + '">Download the exact file that was sent</a></p>';
    else h += '<p class="p-emfine">' + esc(r.note || "fingerprint only - resume-storage consent is off on your profile") + "</p>";
    h += "</div></div>";
    var t = a.tailoring;
    if (t && !t.unavailable) {
      h += '<div class="p-email"><div class="p-emmain"><b>What was tailored for this job</b>';
      if (t.added && t.added.length) h += '<p class="p-embody">Added: ' + esc(t.added.join("  |  ")) + "</p>";
      if (t.removed && t.removed.length) h += '<p class="p-embody">Removed: ' + esc(t.removed.join("  |  ")) + "</p>";
      if (t.skillsEmphasised && t.skillsEmphasised.length) h += '<p class="p-embody">Skills emphasised: ' + esc(t.skillsEmphasised.join(", ")) + "</p>";
      if (t.jdCoveragePct != null) h += '<p class="p-embody">Covers <b>' + t.jdCoveragePct + "%</b> of the skills this job description names" + (t.jdCovered && t.jdCovered.length ? " (" + esc(t.jdCovered.join(", ")) + ")" : "") + ".</p>";
      h += '<p class="p-emfine">' + esc(t.baseNote || "") + " · plain keyword rules, not AI</p></div></div>";
    } else if (t && t.unavailable) {
      h += '<div class="p-email"><div class="p-emmain"><b>Tailoring</b><p class="p-emfine">' + esc(t.unavailable) + "</p></div></div>";
    }
    (a.notes || []).forEach(function (n) {
      h += '<div class="p-email"><div class="p-emmain"><b>Consultant note</b><span class="p-emmeta mono">' + esc(fmtD(n.time)) + '</span><p class="p-embody">' + esc(n.text) + "</p></div></div>";
    });
    return h + "</div>";
  }

  function card(a) {
    var scope = a.sample ? '<span class="scope sample">SAMPLE</span>' : '<span class="scope real">REAL</span>';
    var bar = a.relevance != null
      ? '<div class="bar" style="margin-top:10px;"><i style="width:' + a.relevance + '%"></i></div><div class="proofmeta mono">resume covers ' + a.relevance + "% of the job description</div>"
      : "";
    var links = '<div class="prooflinks">'
      + (a.proof && a.proof.html ? '<a href="' + esc(a.proof.html) + '" target="_blank">Proof page</a>' : "")
      + (a.proof && a.proof.card ? '<a href="' + esc(a.proof.card) + '" target="_blank">Applied card</a>' : "")
      + (a.proof && a.proof.share ? '<a href="' + esc(a.proof.share) + '" target="_blank">Share file</a>' : "")
      + (a.sample && !(a.proof && a.proof.html) ? '<span class="muted small" style="font-weight:400;">sample row, no live proof</span>' : "")
      + "</div>";
    return '<div class="proofcard p-card">'
      + '<div class="proofbody">'
      + '<div class="p-cardtop">' + scope + '<span class="tag ' + (STAGE_CLS[a.stage] || "") + '">' + esc(a.stage) + "</span>" + (a.hasReply ? '<span class="tag ok">REPLY RECEIVED</span>' : "") + "</div>"
      + '<div class="prooftitle">' + esc(a.role) + "</div>"
      + '<div class="p-co">' + esc(a.company) + "</div>"
      + '<div class="proofmeta mono">applied ' + fmtD(a.date) + (a.location ? " · " + esc(a.location) : "") + (a.jobId ? " · job id " + esc(a.jobId) : "") + (a.ref ? " · ref " + esc(a.ref) : "") + (a.receiptNo ? " · " + esc(a.receiptNo) : "") + "</div>"
      + (a.note ? '<div class="small muted">' + esc(a.note) + "</div>" : "")
      + (a.shotBad ? '<div class="small" style="color:var(--warn);">The screenshot did not come out for this one, so the page link was stored instead: <a href="' + esc(a.proofLink) + '" target="_blank">' + esc(a.proofLink) + "</a></div>" : "")
      + (a.emailOnly ? '<div class="small muted">No career-site application on file for this job yet - email correspondence only.</div>' : "")
      + bar + links + resumeBlock(a) + emailBlock(a)
      + "</div></div>";
  }

  /* ---------- boot ---------- */
  var bootTries = 0;
  function boot() {
    fetch("/api/profiles").then(function (r) { return r.json(); }).then(function (p) {
      state.profs = p;
      return Promise.all([fetch("/api/captures").then(function (r) { return r.json(); }), fetch("/api/receipts").then(function (r) { return r.json(); }), fetch("/api/emails").then(function (r) { return r.json(); })]);
    }).then(function (a) {
      state.caps = a[0]; state.rcps = a[1]; state.emails = a[2];
      if (localStorage.getItem("jssPortalClient")) dash(); else login();
    }).catch(function (err) {
      if (bootTries < 5) { bootTries += 1; setTimeout(boot, 700); return; }
      console.error("portal boot failed:", err && (err.stack || err.message || err));
      state.profs = {};
      if (localStorage.getItem("jssPortalClient")) dash(); else login();
    });
  }
  boot();
})();
