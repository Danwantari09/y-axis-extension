/* Saved proof library: live captures from the Chrome extension on this computer,
   each filed with a designed receipt card, a PDF and the confirmation screenshot.
   REAL = captured from a live site. SAMPLE = captured from the local demo page. */
(function () {
  var el = document.getElementById("live");
  if (!el) return;
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  var state = { client: "" };
  var sig = "";

  function isReal(c) {
    var host = (String(c.url || "").match(/^https?:\/\/([^\/:]+)/) || [])[1] || "";
    return host !== "" && !/^(localhost|127\.0\.0\.1)$/.test(host);
  }
  function rcpFor(rcps, id) { var r = null; rcps.forEach(function (x) { if (x.captureId === id) r = x; }); return r; }

  function render(caps, rcps, profs) {
    var counts = {};
    caps.forEach(function (c) { counts[c.clientId] = (counts[c.clientId] || 0) + 1; });
    var ids = Object.keys(counts);
    var h = '<div class="libhead"><p class="kicker" style="margin:0;">Saved proof library</p>'
      + '<p class="small muted" style="margin:4px 0 0;">Every live capture filed on this computer, each with a designed receipt card, a PDF and the saved confirmation screenshot. Captures from the local demo page are labelled SAMPLE.</p></div>';
    h += '<div class="cltabs"><button class="cltab' + (state.client === "" ? " active" : "") + '" data-c="">All clients &middot; ' + caps.length + "</button>"
      + ids.map(function (id) {
          var n = id === "unassigned" ? "Unassigned (client not detected)" : ((profs[id] && profs[id].name) || id);
          return '<button class="cltab' + (state.client === id ? " active" : "") + '" data-c="' + esc(id) + '">' + esc(n) + " &middot; " + counts[id] + "</button>";
        }).join("") + "</div>";
    var nrev = caps.filter(function (c) { return c.status && c.status !== "confirmed"; }).length;
    h = h.replace(/<\/div>$/, '<button class="cltab' + (state.client === "__review" ? " active" : "") + '" data-c="__review">Needs review &middot; ' + nrev + "</button></div>");
    var show = caps.filter(function (c) { return state.client === "__review" ? (c.status && c.status !== "confirmed") : (!state.client || c.clientId === state.client); }).slice().reverse();
    if (!show.length) {
      h += '<p class="small muted">No captures yet. Load the extension (extension folder, Load unpacked), open a job page, then the confirmation page after submitting: it captures automatically and the receipt is filed here.</p>';
    }
    h += '<div class="proofgrid">';
    show.forEach(function (c) {
      var rc = rcpFor(rcps, c.id);
      var real = isReal(c);
      var un = c.clientId === "unassigned";
      var det = c.detected || {};
      var name = un ? "Unassigned" : ((profs[c.clientId] && profs[c.clientId].name) || c.clientId || "(no client)");
      var dt = new Date(c.time).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
      var openHref = rc && rc.proof && rc.proof.html ? rc.proof.html : (c.screenshot || "#");
      h += '<div class="proofcard">'
        + '<a class="proofthumb" href="' + esc(openHref) + '" target="_blank">'
        + (c.screenshot ? '<img src="' + esc(c.screenshot) + '" alt="saved confirmation screenshot">' : '<div class="noshot mono">no screenshot saved</div>')
        + '<span class="scope ' + (real ? "real" : "sample") + '">' + (real ? "REAL" : "SAMPLE") + "</span></a>"
        + '<div class="proofbody">'
        + '<div class="proofno mono">' + esc(rc && rc.receiptNo ? rc.receiptNo : "receipt pending") + "</div>"
        + '<div class="prooftitle">' + esc(((c.meta||{}).jobTitle ? (c.meta.jobTitle + ((c.meta||{}).company ? " \u00b7 " + c.meta.company : "")) : (c.title || c.url))) + "</div>"
        + '<div class="proofmeta mono">' + esc(name) + " &middot; " + esc(dt) + "</div>"
        + '<div class="prooftags">'
        + '<span class="tag ' + (c.kind === "job" ? "" : "ok") + '">' + (c.kind === "job" ? "Job page" : "Confirmation") + "</span>"
        + '<span class="tag ' + (c.trigger === "auto" ? "ok" : "warn") + '">' + (c.trigger === "auto" ? "Auto-captured" : "By hand") + "</span>"
        + '<span class="tag">' + c.fields.length + " answers</span>"
        + (c.status ? '<span class="tag ' + (c.status === "confirmed" ? "ok" : "warn") + '" title="' + esc((c.statusWhy || []).join("; ")) + '">' + (c.status === "confirmed" ? "Confirmed" : c.status === "unconfirmed" ? "Unconfirmed" : "Needs review") + "</span>" : "")
        + (rc ? (rc.mode === "live" ? '<span class="tag ok">Live LLM</span>' : '<span class="tag warn">Template receipt</span>') : "")
        + "</div>"
        + (c.resume ? '<div class="proofmeta mono">resume: ' + esc(c.resume.name) + (c.resume.version ? " v" + c.resume.version : "") + (c.resume.sha256 ? " · sha " + esc(c.resume.sha256.slice(0, 10)) : "") + (c.resume.stored ? " · copy stored" : " · fingerprint only") + "</div>" : "")
        + (c.tailoring && !c.tailoring.unavailable
            ? '<div class="proofmeta mono">tailored: +' + (c.tailoring.added || []).length + " -" + (c.tailoring.removed || []).length + " lines"
              + ((c.tailoring.skillsEmphasised || []).length ? " · emphasises " + esc(c.tailoring.skillsEmphasised.join(", ")) : "")
              + (c.tailoring.jdCoveragePct != null ? " · covers " + c.tailoring.jdCoveragePct + "% of JD skills" : "") + "</div>"
            : (c.tailoring && c.tailoring.unavailable ? '<div class="proofmeta mono">tailoring: ' + esc(c.tailoring.unavailable) + "</div>" : ""))
        + (c.status && c.status !== "confirmed" ? '<div class="proofmeta" style="color:#7a4d00;">Why: ' + esc((c.statusWhy || []).join("; ")) + "</div>" : "")
        + (un ? '<div class="proofmeta" style="color:#7a4d00;">Client not detected. Form was filled for: <b>' + esc(det.name || "name not in form") + "</b>"
              + (det.email ? " &middot; " + esc(det.email) : "") + (det.phone ? " &middot; " + esc(det.phone) : "") + "</div>"
              + '<div class="prooflinks"><select class="assignsel" data-for="' + esc(c.id) + '" style="font:inherit;font-size:12px;padding:4px 8px;border:1px solid #d8e2d5;border-radius:8px;">'
              + '<option value="">Assign to client...</option>'
              + Object.keys(profs).map(function (pid) { return '<option value="' + esc(pid) + '">' + esc(profs[pid].name || pid) + "</option>"; }).join("")
              + '</select><button class="linkbtn assignbtn" data-id="' + esc(c.id) + '">Assign</button>'
              + '<a href="/dashboard.html" target="_blank">Open the dashboard</a></div>'
            : "")
        + (c.notes || []).map(function (n) { return '<div class="proofmeta">note: ' + esc(n.text) + "</div>"; }).join("")
        + '<div class="prooflinks"><input class="notein" data-for="' + esc(c.id) + '" placeholder="tailoring note for this application" style="font:inherit;font-size:12px;padding:4px 8px;border:1px solid #d8e2d5;border-radius:8px;min-width:220px;"><button class="linkbtn noteadd" data-id="' + esc(c.id) + '">Add note</button></div>'
        + '<div class="prooflinks">'
        + (rc && rc.proof && rc.proof.html ? '<a href="' + esc(rc.proof.html) + '" target="_blank">Receipt card</a>' : "")
        + (rc && rc.proof && rc.proof.card ? '<a href="' + esc(rc.proof.card) + '" target="_blank">Applied card</a>' : "")
        + (rc && rc.proof && rc.proof.pdf ? '<a href="' + esc(rc.proof.pdf) + '" target="_blank">PDF</a>' : "")
        + (rc && rc.proof && rc.proof.share ? '<a href="' + esc(rc.proof.share) + '" target="_blank">Share file</a>' : "")
        + (c.screenshot ? '<a href="' + esc(c.screenshot) + '" target="_blank">Screenshot</a>' : "")
        + (c.kind === "confirmation" ? '<button class="linkbtn gen" data-id="' + esc(c.id) + '">' + (rc ? "Regenerate" : "Generate receipt") + "</button>" : "")
        + "</div></div></div>";
    });
    h += "</div>";
    el.innerHTML = h;
    el.querySelectorAll(".cltab").forEach(function (b) {
      b.addEventListener("click", function () { state.client = b.getAttribute("data-c"); sig = ""; load(); });
    });
    el.querySelectorAll(".noteadd").forEach(function (b) {
      b.addEventListener("click", function () {
        var inp = el.querySelector('.notein[data-for="' + b.getAttribute("data-id") + '"]');
        var text = inp && inp.value.trim();
        if (!text) return;
        b.textContent = "Saving...";
        fetch("/api/note", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ captureId: b.getAttribute("data-id"), text: text }) })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error); return j; }); })
          .then(function () { sig = ""; load(); })
          .catch(function (e) { b.textContent = "Failed: " + e.message; });
      });
    });
    el.querySelectorAll(".assignbtn").forEach(function (b) {
      b.addEventListener("click", function () {
        var sel = el.querySelector('.assignsel[data-for="' + b.getAttribute("data-id") + '"]');
        if (!sel || !sel.value) { b.textContent = "Pick a client first"; return; }
        b.textContent = "Filing...";
        fetch("/api/assign", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ captureId: b.getAttribute("data-id"), clientId: sel.value }) })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error); return j; }); })
          .then(function () { sig = ""; load(); })
          .catch(function (e) { b.textContent = "Failed: " + e.message; });
      });
    });
    el.querySelectorAll(".gen").forEach(function (b) {
      b.addEventListener("click", function () {
        b.textContent = "Filing...";
        fetch("/api/receipt", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ captureId: b.getAttribute("data-id") }) })
          .then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error); return j; }); })
          .then(function () { sig = ""; load(); })
          .catch(function (e) { b.textContent = "Failed: " + e.message; });
      });
    });
  }

  function load() {
    Promise.all([
      fetch("/api/captures").then(function (r) { return r.json(); }),
      fetch("/api/receipts").then(function (r) { return r.json(); }),
      fetch("/api/profiles").then(function (r) { return r.json(); })
    ]).then(function (a) {
      var s2 = a[0].length + ":" + a[1].length;
      if (s2 === sig) return;
      sig = s2;
      render(a[0], a[1], a[2]);
    }).catch(function () { el.innerHTML = ""; });
  }
  load();
  setInterval(load, 2500);
})();
