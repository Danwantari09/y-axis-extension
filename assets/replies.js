/* Replies inbox (mocked email read). Facts first. Reasons are labelled guesses, each tied to a visible fact.
   The guesses come from plain rules below, not from the LLM. The LLM (or template) only words the message. */
(function () {
  var params = new URLSearchParams(location.search);
  var state = { sel: params.get("reply") || "r1", out: null, loading: false };
  var root = document.getElementById("root");
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function fmt(d) { return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" }); }
  function reply(id) { return JSS.replies.filter(function (r) { return r.id === id; })[0]; }
  function appOf(r) { return JSS.applications.filter(function (a) { return a.id === r.appId; })[0]; }
  function outboxPush(m) {
    var box = JSON.parse(localStorage.getItem("jss_outbox") || "[]");
    box.push(m);
    localStorage.setItem("jss_outbox", JSON.stringify(box));
  }

  /* Facts: only what the record holds. */
  function factsFor(r) {
    var a = appOf(r), c = JSS.clientById(a.clientId), m = JSS.match(a.id), rc = JSS.receipts[a.id];
    var facts = [
      "Applied " + fmt(a.appliedOn) + " on " + rc.portal + " (ref " + rc.ref + ")",
      "Reply received " + fmt(r.date) + " (" + JSS.daysBetween(a.appliedOn, r.date) + " days after applying)",
      "Our relevance score for this role: " + a.relevance + (a.relevance < 70 ? " (below our 70 flag line)" : ""),
      "Resume covered " + m.hit.length + " of " + rc.jd.length + " job description keywords (" + m.pct + "%)",
      "Resume changes for this job: " + (rc.added.length ? rc.added.join(", ") : "none")
    ];
    return { app: a, client: c, m: m, rc: rc, facts: facts };
  }

  /* Possible reasons: each carries the visible fact it rests on. */
  function guessesFor(f) {
    var g = [];
    if (f.app.relevance < 70) g.push({ guess: "The role may have been too far from the client's profile", fact: "Our own relevance score was " + f.app.relevance + ", below the 70 flag line (" + f.app.note + ")", plan: "Apply only to roles scoring 70 or more for this client; review the target list with the client" });
    if (f.m.miss.length >= 2) g.push({ guess: "The resume may not have shown " + f.m.miss.join(", "), fact: "The job description listed " + f.m.miss.join(", ") + " and none appears in the resume that was sent", plan: "Ask the client whether they have real experience in " + f.m.miss.join(", ") + "; add it to the resume only if yes" });
    else if (f.m.miss.length === 1) g.push({ guess: "The resume may not have shown " + f.m.miss[0], fact: "The job description listed " + f.m.miss[0] + " and it is not in the resume that was sent", plan: "Ask the client whether they have real experience in " + f.m.miss[0] + "; add it only if yes" });
    if (!g.length) g.push({ guess: "No visible mismatch in our record", fact: "Relevance " + f.app.relevance + " and keyword match " + f.m.pct + " percent show no gap we can point to", plan: "Keep applying at the current pace; optionally ask the employer for feedback" });
    return g;
  }

  function render() {
    var r = reply(state.sel);
    var html = '<div class="agent-grid rp-grid"><div><p class="kicker">Inbox (mocked)</p>';
    JSS.replies.forEach(function (x) {
      var a = appOf(x), c = JSS.clientById(a.clientId);
      var cls = x.kind === "rejection" ? "bad" : "ok";
      html += '<button class="caserow' + (x.id === state.sel ? " active" : "") + '" data-id="' + x.id + '"><div class="caserow-top"><b>' + esc(c.name.replace(" (sample)", "")) + '</b><span class="tag ' + cls + '">' + (x.kind === "rejection" ? "Rejection" : x.kind === "interview" ? "Interview" : "Positive") + "</span></div>"
        + '<div class="sub mono">' + esc(a.company) + " · " + fmt(x.date) + "</div></button>";
    });
    html += '<p class="small muted" style="margin-top:8px;">SAMPLE emails written for this demo. In production the agent reads the connected inbox with the client\'s consent.</p></div>';

    html += "<div>" + emailHtml(r) + analysisHtml(r) + "</div><div id=\"rp-draft\">" + draftHtml(r) + "</div></div>";
    root.innerHTML = html;
    document.querySelectorAll("[data-id]").forEach(function (b) { b.addEventListener("click", function () { state.sel = b.getAttribute("data-id"); state.out = null; render(); loadDraft(); }); });
    wireDraft(r);
  }

  function emailHtml(r) {
    return '<p class="kicker">Email read <span class="tag">SAMPLE</span></p><div class="shot"><div class="shot-bar"><i></i><i></i><i></i><span class="mono">' + esc(r.from) + '</span></div><div class="shot-body"><b>' + esc(r.subject) + '</b><p class="small" style="white-space:pre-wrap;margin-top:8px;">' + esc(r.body) + "</p></div></div>";
  }

  function analysisHtml(r) {
    var f = factsFor(r);
    var h = '<p class="kicker" style="margin-top:16px;">Facts from the record</p><ul class="whylist">' + f.facts.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>";
    if (r.kind === "rejection") {
      var g = guessesFor(f);
      h += '<p class="kicker">Possible reasons <span class="tag warn">our guesses, not the employer\'s words</span></p>'
        + '<p class="small muted" style="margin:0 0 8px;">The employer gave no reason. Each guess below rests on a fact above. Anything not in the record is left out.</p>';
      g.forEach(function (x, i) {
        h += '<div class="outrow" style="border-left-color:var(--warn);"><div class="small"><b>Guess ' + (i + 1) + ":</b> " + esc(x.guess) + '</div><div class="small muted">Based on: ' + esc(x.fact) + "</div></div>";
      });
      h += '<p class="kicker" style="margin-top:12px;">Consultant plan</p><ul class="whylist">' + g.map(function (x) { return "<li>" + esc(x.plan) + "</li>"; }).join("") + "</ul>"
        + '<p class="small muted">Not in the record: why the employer decided, who else applied, whether the role was already filled.</p>';
    } else {
      h += '<p class="kicker">Next steps</p><ul class="whylist">' + r.nextSteps.map(function (x) { return "<li>" + esc(x) + "</li>"; }).join("") + "</ul>";
      h += '<p class="kicker">Interviewer <span class="tag warn">SAMPLE</span></p><div class="outrow"><div class="small"><b>' + esc(r.interviewer.name) + '</b> <span class="mono">' + esc(r.interviewer.linkedin) + '</span></div><div class="small muted">' + esc(r.interviewer.note) + "</div></div>";
      h += '<p class="kicker" style="margin-top:12px;">Questions for this role <span class="tag warn">reported by others</span></p>'
        + '<p class="small muted" style="margin:0 0 8px;">Taken from public web pages, not from this employer. Nobody has confirmed these were asked here. Each links to where it appears.</p>';
      JSS.questionBank[r.sources].forEach(function (q) {
        h += '<div class="outrow" style="border-left-color:var(--line);"><div class="small">' + esc(q.q) + '</div><div class="small"><a href="' + esc(q.url) + '" target="_blank" rel="noopener">' + esc(q.site) + "</a></div></div>";
      });
    }
    return h;
  }

  function draftHtml(r) {
    if (!state.out) return '<p class="kicker">Client message</p><p class="muted">' + (state.loading ? "Drafting from the facts above..." : "") + "</p>";
    var o = state.out;
    var modeTag = o.mode === "live" ? '<span class="tag ok">Live LLM · ' + esc(o.model || "") + "</span>" : '<span class="tag warn">Template mode · no API key</span>';
    return '<div class="agenthead"><p class="kicker" style="margin:0;">Client message draft</p>' + modeTag + "</div>"
      + (o.warning ? '<p class="small" style="color:var(--warn);">' + esc(o.warning) + "</p>" : "")
      + '<label for="rp-text" style="margin-top:0;">Edit if needed, then approve</label><div class="draftbox" id="rp-text" contenteditable="true">' + esc(o.client_message) + "</div>"
      + '<div class="btnrow"><button class="btn accent" id="rp-approve">Approve (consultant)</button></div>'
      + '<p class="small muted">Demo: approving queues the message into the sample client chat (chat.html). Nothing is sent.</p>';
  }

  function wireDraft(r) {
    var b = document.getElementById("rp-approve");
    if (!b) return;
    if (params.get("autoapprove") === "1") setTimeout(function () { b.click(); }, 50);
    b.addEventListener("click", function () {
      var a = appOf(r);
      outboxPush({ clientId: a.clientId, kind: r.kind, text: document.getElementById("rp-text").innerText.trim(), when: "Sun 6 Dec" });
      b.textContent = "Queued to client chat";
    });
  }

  function loadDraft() {
    var r = reply(state.sel);
    var f = factsFor(r);
    var payload = {
      kind: r.kind, client: f.client.name, role: f.app.role, company: f.app.company, facts: f.facts,
      guesses: r.kind === "rejection" ? guessesFor(f).map(function (g) { return { guess: g.guess, fact: g.fact, plan: g.plan }; }) : [],
      nextSteps: r.nextSteps || []
    };
    state.loading = true; state.out = null; document.getElementById("rp-draft").innerHTML = draftHtml(r);
    var sel = state.sel;
    function post(u) {
      return fetch(u, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) }).then(function (x) { return x.json().then(function (j) { if (!x.ok) throw new Error(j.error || "error " + x.status); return j; }); });
    }
    post("/api/reply-draft").catch(function (e) { return post("/api/reply-template").then(function (o) { o.warning = "Live agent call failed (" + e.message + "). Showing the template draft."; return o; }); })
      .then(function (o) { if (sel !== state.sel) return; state.loading = false; state.out = o; document.getElementById("rp-draft").innerHTML = draftHtml(r); wireDraft(r); })
      .catch(function (e) { document.getElementById("rp-draft").innerHTML = '<p style="color:#b3261e;">Agent unavailable: ' + esc(e.message) + "</p>"; });
  }

  fetch("/api/health").then(function (r) { return r.json(); }).then(function (h) {
    document.getElementById("mode-badge").innerHTML = h.keyConfigured ? 'Live LLM ready<br><span class="muted">' + esc(h.model) + "</span>" : 'Template mode<br><span class="muted">add GEMINI_API_KEY to .env for live wording</span>';
  }).catch(function () { document.getElementById("mode-badge").textContent = "server not reachable"; });

  render();
  loadDraft();
})();
