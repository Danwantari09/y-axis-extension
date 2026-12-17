/* Work receipts: per-application proof, daily proof digest, capture mock-up, confirmation-email paste.
   Everything is sample data. Receipts, matches and digests are computed by visible rules, not by AI. */
(function () {
  var params = new URLSearchParams(location.search);
  var state = {
    client: params.get("client") || "c1",
    app: params.get("app") || null,
    days: parseInt(params.get("days") || "7", 10),
    captures: [],
    parsed: null
  };
  var root = document.getElementById("root");

  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function fmt(d) { return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" }); }
  function tags(list, cls) { return list.length ? list.map(function (k) { return '<span class="tag ' + cls + '">' + esc(k) + "</span>"; }).join(" ") : '<span class="muted small">none</span>'; }
  function outboxPush(m) {
    var box = JSON.parse(localStorage.getItem("jss_outbox") || "[]");
    box.push(m);
    localStorage.setItem("jss_outbox", JSON.stringify(box));
  }

  function appsOf(cid) { return JSS.appsFor(cid).sort(function (a, b) { return a.appliedOn < b.appliedOn ? 1 : -1; }); }

  function render() {
    var c = JSS.clientById(state.client);
    var apps = appsOf(c.id);
    if (!state.app || !apps.some(function (a) { return a.id === state.app; })) state.app = apps[0].id;
    var html = '<div class="picker"><label style="margin:0 10px 0 0;">Client</label><select id="pick-client">'
      + JSS.clients.map(function (x) { return '<option value="' + x.id + '"' + (x.id === c.id ? " selected" : "") + ">" + esc(x.name) + "</option>"; }).join("")
      + "</select></div>";

    html += '<div class="agent-grid rc-grid"><div>' + listHtml(apps) + "</div><div>" + receiptHtml(state.app) + "</div><div>" + digestHtml(c) + "</div></div>";
    root.innerHTML = html;
    wire(c);
  }

  function listHtml(apps) {
    var h = '<p class="kicker">Applications</p>';
    apps.forEach(function (a) {
      var m = JSS.match(a.id);
      h += '<button class="caserow' + (a.id === state.app ? " active" : "") + '" data-app="' + a.id + '"><div class="caserow-top"><b>' + esc(a.company) + "</b>"
        + '<span class="tag' + (m.pct < 70 ? " warn" : " ok") + '">' + m.pct + "%</span></div>"
        + '<div class="sub mono">' + esc(a.role) + " · " + fmt(a.appliedOn) + "</div></button>";
    });
    return h + '<p class="small muted" style="margin-top:8px;">Percent = job description keywords found in the resume sent.</p>';
  }

  function receiptHtml(appId) {
    var a = JSS.applications.filter(function (x) { return x.id === appId; })[0];
    var c = JSS.clientById(a.clientId);
    var r = JSS.receipts[appId];
    var m = JSS.match(appId);
    var h = '<div class="casehead"><div><h2 style="margin-bottom:4px;">' + esc(a.role) + " · " + esc(a.company) + "</h2>"
      + '<p class="sub" style="margin:0;">' + esc(c.name) + " · submitted " + fmt(a.appliedOn) + " on " + esc(r.portal) + "</p></div>"
      + '<span class="tag ok">Receipt on file</span></div>';

    h += '<p class="kicker">1 · Confirmation (mocked screenshot)</p>'
      + '<div class="shot"><div class="shot-bar"><i></i><i></i><i></i><span class="mono">' + esc(r.portal.toLowerCase().replace(/ /g, "-")) + '.example/confirmation</span></div>'
      + '<div class="shot-body"><b>Application received</b><p>Thank you for applying for <b>' + esc(a.role) + "</b> at " + esc(a.company) + '.</p>'
      + '<p class="mono small">Reference: ' + esc(r.ref) + " · " + fmt(a.appliedOn) + '</p></div></div>'
      + '<p class="small muted">MOCK-UP. A real receipt is a screenshot captured by the marketer or the one-click capture at the moment of submitting, stored with the reference number. Nothing here was captured from a real portal.</p>';

    h += '<p class="kicker" style="margin-top:16px;">2 · Fields filled on the form</p><div class="evlist" style="max-height:none;">'
      + fieldRow("Name", c.name.replace(" (sample)", ""), true)
      + fieldRow("Role applied for", a.role, true)
      + fieldRow("Target country", c.target, true)
      + fieldRow("Resume file", "tailored version (see section 3)", true)
      + r.blank.map(function (b) { return fieldRow(b, "Left blank: no value in the record", false); }).join("")
      + "</div>";

    h += '<p class="kicker" style="margin-top:16px;">3 · Resume changes versus the job description</p>'
      + '<p class="small" style="margin:0 0 8px;"><b>Change made:</b> ' + esc(r.headline) + "</p>"
      + '<p class="small" style="margin:0 0 4px;">Keywords added for this job: ' + tags(r.added, "acc") + "</p>"
      + '<p class="small muted" style="margin:6px 0 0;">Additions are only recorded when the consultant confirms the client has that experience.</p>';

    h += '<p class="kicker" style="margin-top:16px;">4 · Keyword match and fit gap</p>'
      + '<p class="small" style="margin:0 0 6px;">Job description asked for ' + r.jd.length + " items. Resume sent covers <b>" + m.hit.length + "</b> (" + m.pct + "%).</p>"
      + '<p class="small" style="margin:0 0 4px;">Matched: ' + tags(m.hit, "ok") + "</p>"
      + '<p class="small" style="margin:0 0 4px;">Fit gap (asked for, not in the resume): ' + tags(m.miss, "warn") + "</p>"
      + '<p class="small muted" style="margin:6px 0 0;">Plain keyword rule on the list above. It does not judge the person. A missing keyword may mean missing experience or missing wording; only the client can say.</p>';
    return h;
  }

  function fieldRow(k, v, ok) {
    return '<div class="evrow" style="grid-template-columns:150px 1fr 70px;"><span class="mono evdate">' + esc(k) + "</span><span>" + esc(v) + '</span><span class="tag ' + (ok ? "ok" : "warn") + '">' + (ok ? "filled" : "blank") + "</span></div>";
  }

  function digestHtml(c) {
    var t = JSS.TODAY.getTime();
    var from = t - state.days * 86400000;
    var inWin = JSS.appsFor(c.id).filter(function (a) { return new Date(a.appliedOn).getTime() >= from; });
    var n = inWin.length;
    var h = '<p class="kicker">Client proof digest</p>'
      + '<label style="margin-top:0;">Period</label><select id="digest-days"><option value="1"' + (state.days === 1 ? " selected" : "") + '>Last day</option><option value="7"' + (state.days === 7 ? " selected" : "") + '>Last 7 days</option><option value="14"' + (state.days === 14 ? " selected" : "") + ">Last 14 days</option></select>";
    var lines = [];
    var text = "Hi " + c.name.split(" ")[0] + ", here is your proof of work for the last " + (state.days === 1 ? "day" : state.days + " days") + ". ";
    if (!n && !state.captures.length) {
      text += "No applications were submitted in this period. Nothing is being hidden: the record shows none.";
    } else {
      text += n + " application" + (n === 1 ? "" : "s") + " submitted, each with a confirmation on file:";
      inWin.forEach(function (a) {
        var m = JSS.match(a.id);
        lines.push("- " + a.role + ", " + a.company + " (" + fmt(a.appliedOn) + ", ref " + JSS.receipts[a.id].ref + "), resume covers " + m.pct + "% of the job description");
      });
    }
    state.captures.forEach(function (cp) { lines.push("- " + cp.text); });
    if (lines.length) text += "\n" + lines.join("\n");
    h += '<label>Digest text (built from the receipts above)</label><div class="draftbox" id="digest-text" contenteditable="true">' + esc(text) + "</div>"
      + '<div class="btnrow"><button class="btn accent" id="digest-send">Approve and queue to client chat</button></div>'
      + '<p class="small muted">Demo: queues into the sample client chat (chat.html). Nothing is sent anywhere.</p>';

    h += '<p class="kicker" style="margin-top:16px;">One-click capture (mock-up)</p>'
      + '<p class="small muted">In production a browser extension or button the marketer clicks on the confirmation page saves the screenshot, URL, time and reference together. Here it adds a mocked item.</p>'
      + '<button class="btn ghost" id="capture">Capture confirmation (mock)</button>';

    h += '<p class="kicker" style="margin-top:16px;">Paste a confirmation email</p>'
      + '<textarea id="paste" rows="5" class="pastebox">Thank you for applying for Production Engineer at Sample GmbH C. Your reference is SJP-DE-40500. We received your application on 23 Nov 2026.</textarea>'
      + '<div class="btnrow"><button class="btn ghost" id="parse">Read pasted email</button></div><div id="parsed"></div>';
    return h;
  }

  function parsePaste(text) {
    var apps = JSS.applications;
    var ref = (text.match(/\b([A-Z]{2,5}-[A-Z0-9-]{4,})\b/) || [])[1] || null;
    var date = (text.match(/\b(\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4})\b/) || [])[1] || null;
    var hit = apps.filter(function (a) { return text.toLowerCase().indexOf(a.company.toLowerCase()) !== -1; })[0] || null;
    var roleHit = hit && text.toLowerCase().indexOf(hit.role.toLowerCase()) !== -1;
    return { ref: ref, date: date, app: hit, roleHit: roleHit };
  }

  function wire(c) {
    document.getElementById("pick-client").addEventListener("change", function (e) { state.client = e.target.value; state.app = null; state.captures = []; render(); });
    document.querySelectorAll("[data-app]").forEach(function (b) { b.addEventListener("click", function () { state.app = b.getAttribute("data-app"); render(); }); });
    document.getElementById("digest-days").addEventListener("change", function (e) { state.days = parseInt(e.target.value, 10); render(); });
    document.getElementById("capture").addEventListener("click", function () {
      var a = JSS.appsFor(c.id)[0];
      state.captures.push({ text: "Captured confirmation (mock) for " + a.role + ", " + a.company + ", saved with page address, time and reference" });
      render();
    });
    document.getElementById("digest-send").addEventListener("click", function () {
      outboxPush({ clientId: c.id, kind: "digest", text: document.getElementById("digest-text").innerText.trim(), when: "Sun 6 Dec" });
      this.textContent = "Queued to client chat";
    });
    document.getElementById("parse").addEventListener("click", function () {
      var p = parsePaste(document.getElementById("paste").value);
      var h = '<div class="outrow" style="border-left-color:var(--accent);">';
      h += '<div class="small"><b>Read from the pasted text:</b></div><div class="small mono">Reference: ' + esc(p.ref || "not found") + " · Date: " + esc(p.date || "not found") + "</div>";
      if (p.app && p.roleHit) {
        var r = JSS.receipts[p.app.id];
        h += '<div class="small" style="margin-top:6px;">Company and role match a logged application: <b>' + esc(p.app.role) + ", " + esc(p.app.company) + "</b>. "
          + (p.ref && p.ref !== r.ref ? '<span class="tag warn">Reference differs from the one on file (' + esc(r.ref) + ")</span>" : '<span class="tag ok">Reference matches or none to compare</span>') + "</div>";
      } else if (p.app) {
        h += '<div class="small" style="margin-top:6px;">Company matches a logged application but the role text does not. Consultant to check.</div>';
      } else {
        h += '<div class="small" style="margin-top:6px;">No logged application matches this text. Not filed as proof.</div>';
      }
      h += '<div class="small muted" style="margin-top:6px;">Extracted by simple pattern matching and unverified until a consultant opens the original email.</div></div>';
      document.getElementById("parsed").innerHTML = h;
    });
  }

  fetch("/api/health").then(function (r) { return r.json(); }).then(function (h) {
    document.getElementById("mode-badge").innerHTML = h.keyConfigured ? 'Live LLM ready<br><span class="muted">' + esc(h.model) + "</span>" : 'Template mode<br><span class="muted">receipts and digests use plain rules</span>';
  }).catch(function () { document.getElementById("mode-badge").textContent = "server not reachable"; });

  render();
})();
