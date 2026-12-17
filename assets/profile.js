/* Client profile: saved on the local server (data/profiles.json). The agent reads it as context. */
(function () {
  var root = document.getElementById("root");
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  var profiles = {}, cur = new URLSearchParams(location.search).get("client") || "c1";
  function form(p) {
    return '<div class="cols-2"><div>'
      + '<label style="margin-top:0;">Client</label><select id="p-pick">' + Object.values(profiles).map(function (x) { return '<option value="' + esc(x.id) + '"' + (x.id === p.id ? " selected" : "") + ">" + esc(x.name) + "</option>"; }).join("") + '<option value="__new">+ New profile</option></select>'
      + '<label>Profile id (short, no spaces)</label><input id="p-id" value="' + esc(p.id) + '" class="fin">'
      + '<label>Name</label><input id="p-name" value="' + esc(p.name) + '" class="fin">'
      + '<label>Email (used to auto-detect this client on application forms)</label><input id="p-email" value="' + esc(p.email || "") + '" class="fin" autocomplete="off">'
      + '<label>Phone (with country code)</label><input id="p-phone" value="' + esc(p.phone || "") + '" class="fin" autocomplete="off">'
      + '<label>Target role</label><input id="p-role" value="' + esc(p.targetRole) + '" class="fin">'
      + '<label>Target country</label><input id="p-country" value="' + esc(p.targetCountry) + '" class="fin">'
      + '<label>Visa status</label><input id="p-visa" value="' + esc(p.visa) + '" class="fin">'
      + '<label>Skills (comma separated)</label><input id="p-skills" value="' + esc((p.skills || []).join(", ")) + '" class="fin">'
      + '<label class="chk"><input type="checkbox" id="p-consent"' + (p.consent ? " checked" : "") + '> Client consented to the agent reading this profile and resume to write their updates</label>'
      + '<label class="chk"><input type="checkbox" id="p-rconsent"' + (p.resumeConsent ? " checked" : "") + '> Client consented to storing a copy of the resume file used in each application (otherwise only name + fingerprint are kept)</label>'
      + '<div class="subhead mono">PORTAL SIGN-IN (CONCEPT - PLAIN TEXT ON THIS COMPUTER)</div>'
      + '<label>Username</label><input id="p-user" value="' + esc(p.username || "") + '" class="fin" autocomplete="off">'
      + '<label>Password</label><input id="p-pass" value="' + esc(p.password || "") + '" class="fin" autocomplete="off">'
      + '<div class="subhead mono">PLAN (SHOWN TO THE CLIENT ON THEIR PORTAL)</div>'
      + '<label>Weekly target (applications)</label><input id="p-weekly" value="' + esc((p.plan && p.plan.weeklyTarget) || "") + '" class="fin">'
      + '<label>Consultant name</label><input id="p-consultant" value="' + esc((p.plan && p.plan.consultant) || "") + '" class="fin">'
      + '<label>Client since</label><input id="p-since" value="' + esc((p.plan && p.plan.startDate) || "") + '" class="fin" placeholder="e.g. 01 Dec 2026">'
      + '<div class="btnrow"><button class="btn accent" id="p-save">Save profile</button><span class="small muted" id="p-msg"></span></div>'
      + '</div><div><label style="margin-top:0;">Resume text (the agent reads this as context)</label><textarea id="p-resume" rows="16" class="pastebox">' + esc(p.resume) + '</textarea>'
      + '<p class="small muted">Stored in a file on this computer (data/profiles.json), git-ignored. The receipt agent may only claim a skill the resume or skills list states.</p></div></div>'
      + '<div class="subhead mono" style="margin-top:26px;">JOB EMAILS (CONCEPT - LOGGED BY THE CONSULTANT, SHOWN ON THE CLIENT PORTAL PER JOB)</div>'
      + '<p class="small muted" style="margin:0 0 12px;">When the consultant emails a company about a job, log it here. The client portal groups it with the career-site application for the same job - one entry with the application proof, the emails sent and the replies. Sample data, stored in data/emails.json. In production the agent reads the connected inbox with consent.</p>'
      + '<div class="cols-2"><div>'
      + '<label style="margin-top:0;">Job</label><select id="e-job"></select>'
      + '<div id="e-custom" style="display:none;"><label>Company</label><input id="e-company" class="fin"><label>Role</label><input id="e-role" class="fin"></div>'
      + '<label>Direction</label><select id="e-dir"><option value="sent">Sent by the consultant</option><option value="reply">Reply received from the company</option></select>'
      + '<label>From</label><input id="e-from" class="fin" placeholder="e.g. consultant@studio.example">'
      + '<label>To</label><input id="e-to" class="fin" placeholder="e.g. hiring@company.example">'
      + '</div><div>'
      + '<label style="margin-top:0;">Subject</label><input id="e-subject" class="fin">'
      + '<label>Body</label><textarea id="e-body" rows="5" class="pastebox"></textarea>'
      + '<div class="btnrow"><button class="btn accent" id="e-save">Log email</button><span class="small muted" id="e-msg"></span></div>'
      + '</div></div>'
      + '<div id="e-list" style="margin-top:14px;"></div>';
  }

  /* jobs this client already has on file: real captures first, then sample rows */
  function jobsFor(cid, cb) {
    fetch("/api/captures?client=" + encodeURIComponent(cid)).then(function (r) { return r.json(); }).then(function (caps) {
      var seen = {}, jobs = [];
      caps.forEach(function (c) {
        if (c.kind !== "confirmation" || c.duplicateOf) return;
        var m = c.meta || {};
        var company = (m.company || "").trim(), role = (m.jobTitle || "").trim();
        if (!company && !role) return;
        var k = company.toLowerCase();
        /* several captures can hit the same company; keep the one that names the role */
        if (seen[k] && (seen[k].role || !role)) return;
        seen[k] = { company: company, role: role, tag: "captured application" };
      });
      jobs = Object.keys(seen).map(function (k) { return seen[k]; });
      (JSS.applications || []).forEach(function (a) {
        if (a.clientId !== cid) return;
        var k = (a.company + "|" + a.role).toLowerCase();
        if (seen[k]) return; seen[k] = 1;
        jobs.push({ company: a.company, role: a.role, tag: "sample row" });
      });
      cb(jobs);
    }).catch(function () { cb([]); });
  }

  function loadEmails(cid) {
    fetch("/api/emails?client=" + encodeURIComponent(cid)).then(function (r) { return r.json(); }).then(function (es) {
      var el = document.getElementById("e-list");
      if (!el) return;
      if (!es.length) { el.innerHTML = '<p class="small muted">No emails logged for this client yet.</p>'; return; }
      el.innerHTML = es.slice().reverse().map(function (e) {
        return '<div class="outrow" style="border-left-color:' + (e.direction === "reply" ? "var(--ok)" : "var(--ink)") + ';"><div class="small"><b>'
          + (e.direction === "reply" ? "REPLY" : "SENT") + "</b> · " + esc(e.subject || "(no subject)") + '</div>'
          + '<div class="small muted mono">' + esc(e.company) + (e.role ? " - " + esc(e.role) : "") + " · " + esc(new Date(e.date).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })) + " · SAMPLE</div>"
          + (e.body ? '<div class="small muted">' + esc(e.body) + "</div>" : "") + "</div>";
      }).join("");
    }).catch(function () {});
  }

  function wireEmails(cid) {
    jobsFor(cid, function (jobs) {
      var sel = document.getElementById("e-job");
      if (!sel) return;
      sel.innerHTML = jobs.map(function (j) { return '<option value="' + esc(j.company + "|" + j.role) + '">' + esc(j.company + (j.role ? " - " + j.role : "")) + " (" + j.tag + ")</option>"; }).join("")
        + '<option value="__custom">A job not on file yet (type it)</option>';
      sel.addEventListener("change", function () { document.getElementById("e-custom").style.display = sel.value === "__custom" ? "block" : "none"; });
      document.getElementById("e-save").addEventListener("click", function () {
        var company = "", role = "";
        if (sel.value === "__custom") { company = document.getElementById("e-company").value; role = document.getElementById("e-role").value; }
        else { var parts = sel.value.split("|"); company = parts[0] || ""; role = parts[1] || ""; }
        var body = { clientId: cid, company: company, role: role, direction: document.getElementById("e-dir").value,
          from: document.getElementById("e-from").value, to: document.getElementById("e-to").value,
          subject: document.getElementById("e-subject").value, body: document.getElementById("e-body").value };
        fetch("/api/emails", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(function (r) { return r.json(); }).then(function (j) {
          document.getElementById("e-msg").textContent = j.ok ? "Logged. It now shows on the client portal under that job." : (j.error || "failed");
          if (j.ok) { document.getElementById("e-subject").value = ""; document.getElementById("e-body").value = ""; loadEmails(cid); }
        }).catch(function () { document.getElementById("e-msg").textContent = "local server not running"; });
      });
    });
    loadEmails(cid);
  }
  function load() {
    fetch("/api/profiles").then(function (r) { return r.json(); }).then(function (ps) {
      profiles = ps;
      var p = ps[cur] || Object.values(ps)[0] || { id: "", name: "", targetRole: "", targetCountry: "", visa: "", skills: [], resume: "", consent: false };
      root.innerHTML = form(p);
      document.getElementById("p-pick").addEventListener("change", function (e) { cur = e.target.value; if (cur === "__new") { profiles.__new = { id: "", name: "", targetRole: "", targetCountry: "", visa: "", skills: [], resume: "", consent: false }; root.innerHTML = form(profiles.__new); wire(); wireEmails(""); } else load(); });
      wire();
      wireEmails(p.id || cur);
    }).catch(function () { root.innerHTML = '<p class="muted">Local server not running. Start it with python3 server.py.</p>'; });
  }
  function wire() {
    document.getElementById("p-save").addEventListener("click", function () {
      var body = { id: document.getElementById("p-id").value, name: document.getElementById("p-name").value, targetRole: document.getElementById("p-role").value, targetCountry: document.getElementById("p-country").value, visa: document.getElementById("p-visa").value,
        skills: document.getElementById("p-skills").value.split(",").map(function (x) { return x.trim(); }).filter(Boolean), resume: document.getElementById("p-resume").value, consent: document.getElementById("p-consent").checked,
        email: document.getElementById("p-email").value.trim(), phone: document.getElementById("p-phone").value.trim(), resumeConsent: document.getElementById("p-rconsent").checked,
        username: document.getElementById("p-user").value, password: document.getElementById("p-pass").value,
        plan: { weeklyTarget: parseInt(document.getElementById("p-weekly").value, 10) || 0, consultant: document.getElementById("p-consultant").value, startDate: document.getElementById("p-since").value } };
      fetch("/api/profile", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(function (r) { return r.json(); }).then(function (j) { document.getElementById("p-msg").textContent = j.ok ? "Saved as " + j.id : (j.error || "failed"); if (j.ok) { cur = j.id; } });
    });
  }
  load();
})();
