/* Client Status Agent page.
   Rules (here, visible) compute the status. The server-side agent (LLM, or
   template mode without a key) reads the case and writes the words.
   Demo controls change the case; every change re-runs the agent read. */
(function () {
  var params = new URLSearchParams(location.search);
  var state = {
    selected: params.get("case") || "c3",
    offset: parseInt(params.get("advance") || "0", 10) || 0,
    extra: {},      // clientId -> [{type, text}]
    approved: [],   // demo outbox rows
    pendingType: "application"
  };

  var STAGE_VERB = { Viewed: "Profile viewed", Reply: "Reply received", Interview: "Interview update", Offer: "Offer received" };
  var STATUS_META = {
    on_track: { label: "On track", cls: "ok" },
    watch: { label: "Watch", cls: "warn" },
    stalling: { label: "Stalling", cls: "acc" },
    critical: { label: "Critical", cls: "bad" },
    onboarding: { label: "Onboarding", cls: "" }
  };
  var EVENT_TYPES = [
    ["application", "Application logged"],
    ["reply", "Reply received"],
    ["call", "Call held"],
    ["document", "Document received"],
    ["note", "Consultant note"]
  ];

  // demo/recording helper: ?log=reply|Interview invite from Sample GmbH A (selected case)
  if (params.get("log")) {
    var lp = params.get("log").split("|");
    state.extra[state.selected] = [{ type: lp[0], text: lp.slice(1).join("|") }];
  }

  function today() { return new Date(JSS.TODAY.getTime() + state.offset * 86400000); }
  function daysBetween(a, b) { return Math.round((new Date(b) - new Date(a)) / 86400000); }
  function iso(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  }
  function fmt(d) { return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" }); }
  function chip(status) {
    var m = STATUS_META[status] || STATUS_META.on_track;
    return '<span class="tag ' + m.cls + '">' + m.label + "</span>";
  }

  function eventsFor(c) {
    var ev = [];
    if (c.leadDate) ev.push({ date: c.leadDate, type: "lead", text: "Lead received" });
    if (c.firstCallDate) ev.push({ date: c.firstCallDate, type: "call", text: "First call held" });
    if (c.paidDate) ev.push({ date: c.paidDate, type: "payment", text: "Payment received, service started" });
    JSS.appsFor(c.id).forEach(function (a) {
      ev.push({ date: a.appliedOn, type: "application", text: "Applied: " + a.role + ", " + a.company });
      if (a.stage !== "Applied") {
        ev.push({ date: a.lastUpdate, type: a.stage.toLowerCase(), text: (STAGE_VERB[a.stage] || a.stage) + ": " + a.company + (a.note ? " - " + a.note : "") });
      }
    });
    (state.extra[c.id] || []).forEach(function (e) {
      ev.push({ date: iso(today()), type: e.type, text: e.text });
    });
    ev.sort(function (x, y) { return x.date < y.date ? -1 : x.date > y.date ? 1 : 0; });
    return ev;
  }

  function analyse(c) {
    var ev = eventsFor(c);
    var apps = JSS.appsFor(c.id);
    var t = today();
    var last = ev.length ? ev[ev.length - 1] : null;
    var week = c.paidDate ? Math.floor(daysBetween(c.paidDate, t) / 7) + 1 : null;
    var replies = apps.filter(function (a) { return ["Reply", "Interview", "Offer"].indexOf(a.stage) !== -1; }).length;
    var interviews = apps.filter(function (a) { return ["Interview", "Offer"].indexOf(a.stage) !== -1; }).length;
    var offers = apps.filter(function (a) { return a.stage === "Offer"; }).length;
    var stuck = apps.filter(function (a) { return a.stage !== "Offer" && daysBetween(a.lastUpdate, t) >= 7; }).length;
    var facts = {
      week: week,
      daysSinceActivity: last ? daysBetween(last.date, t) : null,
      applications: apps.length,
      replies: replies,
      interviews: interviews,
      offers: offers,
      stuckApplications: stuck,
      refundRequest: !!c.refundRequest,
      lastEvent: last ? last.text : null,
      lastEventDate: last ? last.date : null,
      demoToday: iso(t)
    };
    var flags = [];
    var status = "on_track";
    if (!c.paidDate) {
      status = "onboarding";
    } else {
      var quiet = facts.daysSinceActivity >= 7;
      var zeroReply = week >= 4 && replies === 0;
      var stale = apps.length > 0 && stuck / apps.length >= 0.5;
      if (quiet) flags.push("No case activity for 7+ days (now " + facts.daysSinceActivity + " days)");
      if (zeroReply) flags.push("Zero employer replies at week " + week);
      if (stale) flags.push(stuck + " of " + apps.length + " applications idle 7+ days");
      if (c.refundRequest) flags.push("Refund request open on the case");
      if (c.refundRequest || zeroReply) status = "critical";
      else if (quiet && stale) status = "stalling";
      else if (flags.length) status = "watch";
    }
    return { facts: facts, flags: flags, status: status, events: ev };
  }

  /* ---------- rendering ---------- */

  function renderList() {
    var el = document.getElementById("case-list");
    var html = "";
    JSS.clients.forEach(function (c) {
      var a = analyse(c);
      html += '<button class="caserow' + (c.id === state.selected ? " active" : "") + '" data-id="' + c.id + '">'
        + '<div class="caserow-top"><b>' + esc(c.name) + "</b>" + chip(a.status) + "</div>"
        + '<div class="sub mono">' + esc(c.role) + " &rarr; " + esc(c.target) + (a.facts.week ? " · wk " + a.facts.week : " · pre-sales") + "</div>"
        + "</button>";
    });
    el.innerHTML = html;
    el.querySelectorAll(".caserow").forEach(function (b) {
      b.addEventListener("click", function () {
        state.selected = b.getAttribute("data-id");
        renderAll();
        runAgent();
      });
    });
  }

  function renderCase(c, a) {
    var el = document.getElementById("case-detail");
    var f = a.facts;
    var html = '<div class="casehead"><div><h2 style="margin-bottom:4px;">' + esc(c.name) + "</h2>"
      + '<p class="sub" style="margin:0;">' + esc(c.role) + " &rarr; " + esc(c.target) + " · " + esc(c.package) + " · counsellor: " + esc(c.counsellor) + "</p></div>"
      + '<div class="casestatus">' + chip(a.status) + "</div></div>";

    html += '<div class="factstrip">'
      + fact("Week", f.week ? f.week + " since payment" : "not started")
      + fact("Applications", f.applications)
      + fact("Replies", f.replies)
      + fact("Idle 7d+", f.stuckApplications + " of " + f.applications)
      + fact("Last activity", f.daysSinceActivity == null ? "no events" : f.daysSinceActivity + "d ago")
      + (f.refundRequest ? fact("Refund", "request open") : "")
      + "</div>";

    if (a.flags.length) {
      html += '<div class="flagbox"><span class="kicker" style="margin:0 10px 0 0;">Rule flags</span>';
      a.flags.forEach(function (fl) { html += '<span class="tag warn">' + esc(fl) + "</span>"; });
      html += "</div>";
    }

    html += '<div class="ctlbox"><p class="kicker" style="margin-bottom:8px;">Demo controls - change the case, the agent re-reads it</p><div class="ctlrow">'
      + '<select id="ev-type">' + EVENT_TYPES.map(function (t) {
        return '<option value="' + t[0] + '"' + (state.pendingType === t[0] ? " selected" : "") + ">" + t[1] + "</option>";
      }).join("") + "</select>"
      + '<input id="ev-text" type="text" placeholder="e.g. Applied: Mechanical Engineer, Sample GmbH E" />'
      + '<button class="btn accent" id="ev-add">Log event</button>'
      + '<button class="btn ghost" id="time-add">Advance time +7 days</button>'
      + '<button class="btn ghost" id="demo-reset">Reset demo</button>'
      + "</div>"
      + '<p class="small muted mono" style="margin:8px 0 0;">Demo clock: ' + fmt(today()) + (state.offset ? " (+" + state.offset + " days)" : "") + " · base data fixed at 24 Nov 2026</p></div>";

    html += '<p class="kicker" style="margin-top:18px;">Case events (what the agent reads)</p><div class="evlist">';
    a.events.slice().reverse().forEach(function (e) {
      html += '<div class="evrow"><span class="mono evdate">' + fmt(e.date) + '</span><span class="evtype mono">' + esc(e.type) + "</span><span>" + esc(e.text) + "</span></div>";
    });
    html += '</div><p class="small muted" style="margin-top:6px;">Events are derived from the sample application records and the demo controls above. Nothing here is a real client.</p>';

    el.innerHTML = html;

    document.getElementById("ev-add").addEventListener("click", function () {
      var type = document.getElementById("ev-type").value;
      var text = document.getElementById("ev-text").value.trim();
      var label = EVENT_TYPES.filter(function (t) { return t[0] === type; })[0][1];
      if (!text) text = label;
      state.extra[c.id] = state.extra[c.id] || [];
      state.extra[c.id].push({ type: type, text: label + ": " + text });
      document.getElementById("ev-text").value = "";
      renderAll();
      runAgent();
    });
    document.getElementById("time-add").addEventListener("click", function () {
      state.offset += 7;
      renderAll();
      runAgent();
    });
    document.getElementById("demo-reset").addEventListener("click", function () {
      state.offset = 0;
      state.extra = {};
      renderAll();
      runAgent();
    });
  }

  function fact(k, v) {
    return '<span class="factchip"><span class="muted">' + k + "</span> <b class=\"mono\">" + esc(v) + "</b></span>";
  }

  function renderAgentReading() {
    document.getElementById("agent-panel").innerHTML =
      '<p class="kicker">Agent read</p><p class="muted">Reading the case events...</p>';
  }

  function renderAgent(c, a, out, warning) {
    var el = document.getElementById("agent-panel");
    var when = new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" });
    var modeTag = out.mode === "live"
      ? '<span class="tag ok">Live LLM · ' + esc(out.model || "") + "</span>"
      : '<span class="tag warn">Template mode · no API key</span>';
    var html = '<div class="agenthead"><p class="kicker" style="margin:0;">Agent read · ' + when + "</p>" + modeTag + "</div>";

    if (warning) html += '<p class="small" style="color:var(--warn);">' + esc(warning) + "</p>";

    html += '<div class="agentstatus">' + chip(a.status);
    a.flags.forEach(function (fl) { html += '<span class="tag warn">' + esc(fl) + "</span>"; });
    html += "</div>";

    html += "<h3>" + esc(out.headline || "") + "</h3>";
    if (out.why && out.why.length) {
      html += '<ul class="whylist">';
      out.why.forEach(function (w) { html += "<li>" + esc(w) + "</li>"; });
      html += "</ul>";
    }

    html += '<label for="draft">Draft client update - edit if needed, then approve</label>'
      + '<div class="draftbox" id="draft" contenteditable="true">' + esc(out.client_update || "") + "</div>"
      + '<div class="btnrow"><button class="btn accent" id="approve">Approve (consultant)</button>'
      + '<span class="small muted">Demo: approving only logs it below. Nothing is sent.</span></div>';

    if (out.consultant_note) {
      html += '<label>Consultant note</label><p class="notebox">' + esc(out.consultant_note) + "</p>";
    }
    if (out.data_gaps && out.data_gaps.length) {
      html += "<label>Not in the record (agent does not guess)</label><ul class=\"gaplist\">";
      out.data_gaps.forEach(function (g) { html += "<li>" + esc(g) + "</li>"; });
      html += "</ul>";
    }

    html += '<div id="outbox">' + outboxHtml() + "</div>";
    el.innerHTML = html;

    document.getElementById("approve").addEventListener("click", function () {
      var text = document.getElementById("draft").innerText.trim();
      if (!text) return;
      state.approved.unshift({
        client: c.name,
        status: a.status,
        text: text,
        when: new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })
      });
      document.getElementById("outbox").innerHTML = outboxHtml();
    });
  }

  function outboxHtml() {
    if (!state.approved.length) {
      return '<p class="kicker" style="margin-top:16px;">Approved updates (demo outbox)</p><p class="small muted">Nothing approved yet.</p>';
    }
    var html = '<p class="kicker" style="margin-top:16px;">Approved updates (demo outbox - nothing is sent)</p>';
    state.approved.forEach(function (r) {
      html += '<div class="outrow"><div class="mono small muted">' + r.when + " · " + esc(r.client) + " · " + (STATUS_META[r.status] || {}).label + "</div>"
        + "<div class=\"small\">" + esc(r.text) + "</div></div>";
    });
    return html;
  }

  function renderAll() {
    renderList();
    renderCase(JSS.clientById(state.selected), analyse(JSS.clientById(state.selected)));
  }

  /* ---------- agent call ---------- */

  var runSeq = 0;
  function runAgent() {
    var c = JSS.clientById(state.selected);
    var a = analyse(c);
    renderAgentReading();
    var seq = ++runSeq;
    var payload = {
      case: {
        id: c.id, name: c.name, role: c.role, target: c.target,
        package: c.package, counsellor: c.counsellor,
        firstCallDate: c.firstCallDate, paidDate: c.paidDate,
        events: a.events
      },
      facts: a.facts,
      flags: a.flags,
      status: a.status
    };
    function post(url) {
      return fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      }).then(function (r) {
        return r.json().then(function (j) {
          if (!r.ok) throw new Error(j.error || "agent error " + r.status);
          return j;
        });
      });
    }
    post("/api/agent-status").then(function (out) {
      if (seq !== runSeq) return;
      renderAgent(c, a, out, null);
      maybeAutoApprove();
    }).catch(function (err) {
      post("/api/agent-template").then(function (out) {
        if (seq !== runSeq) return;
        renderAgent(c, a, out, "Live agent call failed (" + err.message + "). Showing the template draft instead.");
      }).catch(function (e2) {
        if (seq !== runSeq) return;
        document.getElementById("agent-panel").innerHTML =
          '<p class="kicker">Agent read</p><p style="color:#b3261e;">Agent unavailable: ' + esc(e2.message) + "</p>";
      });
    });
  }

  function maybeAutoApprove() {
    if (params.get("autoapprove") === "1") {
      var b = document.getElementById("approve");
      if (b) b.click();
    }
  }

  /* ---------- boot ---------- */

  fetch("/api/health").then(function (r) { return r.json(); }).then(function (h) {
    document.getElementById("mode-badge").innerHTML = h.keyConfigured
      ? 'Live LLM ready<br><span class="muted">' + esc(h.model) + "</span>"
      : 'Template mode<br><span class="muted">add GEMINI_API_KEY to .env for the live agent</span>';
  }).catch(function () {
    document.getElementById("mode-badge").textContent = "server not reachable";
  });

  renderAll();
  runAgent();
})();
