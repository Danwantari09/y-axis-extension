(function () {
  var cid = new URLSearchParams(location.search).get("client") || "c1";
  var c = JSS.clientById(cid) || JSS.clients[0];
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  function fmt(d) { return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" }); }
  var META = { on_track: ["On track", "ok"], watch: ["Watch", "warn"], stalling: ["Stalling", "acc"], critical: ["Critical", "bad"], onboarding: ["Onboarding", ""] };
  document.getElementById("ph").textContent = c.name;
  document.getElementById("ph-sub").textContent = c.role + " to " + c.target + " · " + c.package + " · " + c.counsellor;
  var a = JSS.analyse(c), m = META[a.status], tl = JSS.timeline(c);

  /* 1. timeline */
  var t = '<p class="kicker">1 · Timeline</p><div class="evlist" style="max-height:640px;">';
  tl.slice().reverse().forEach(function (e) {
    t += '<div class="evrow' + (e.pending ? " pend" : "") + '"><span class="mono evdate">' + fmt(e.date) + '</span><span class="evtype mono">' + esc(e.type) + "</span><span>" + esc(e.text)
      + (e.pending ? ' <a href="replies.html?reply=' + e.replyId + '">Open in Replies Inbox</a>' : "") + (e.appId ? ' <a href="receipts.html?client=' + c.id + "&app=" + e.appId + '">receipt</a>' : "") + "</span></div>";
  });
  t += "</div>";

  /* 2. daily summary */
  var from = JSS.TODAY.getTime() - 7 * 86400000;
  var recent = JSS.appsFor(c.id).filter(function (x) { return new Date(x.appliedOn).getTime() >= from; });
  var pend = tl.filter(function (e) { return e.pending; });
  var s = '<p class="kicker">2 · Summary, demo day ' + fmt(JSS.TODAY) + "</p>"
    + '<div class="agentstatus"><span class="tag ' + m[1] + '">' + m[0] + "</span>" + a.flags.map(function (f) { return '<span class="tag warn">' + esc(f) + "</span>"; }).join("") + "</div>"
    + '<div class="factstrip"><span class="factchip"><span class="muted">Week</span> <b class="mono">' + (a.week || "-") + '</b></span><span class="factchip"><span class="muted">Applications</span> <b class="mono">' + a.apps + '</b></span><span class="factchip"><span class="muted">Replies</span> <b class="mono">' + a.replies + '</b></span><span class="factchip"><span class="muted">Idle 7d+</span> <b class="mono">' + a.stuck + " of " + a.apps + "</b></span></div>"
    + '<p class="small" style="margin:10px 0 4px;"><b>Submitted in the last 7 days:</b></p>';
  if (recent.length) s += '<ul class="whylist">' + recent.map(function (x) { var mm = JSS.match(x.id); return "<li>" + esc(x.role) + ", " + esc(x.company) + " (" + fmt(x.appliedOn) + ", ref " + JSS.receipts[x.id].ref + "), resume covers " + mm.pct + "%</li>"; }).join("") + "</ul>";
  else s += '<p class="small muted">None. The record shows no submissions in this period.</p>';
  s += '<p class="small" style="margin:10px 0 4px;"><b>Waiting on the consultant:</b></p>';
  s += pend.length ? '<ul class="whylist">' + pend.map(function (e) { return "<li>" + esc(e.text) + ' <a href="replies.html?reply=' + e.replyId + '">Open</a></li>'; }).join("") + "</ul>" : '<p class="small muted">Nothing.</p>';
  s += '<p class="small muted">Status comes from the plain stall rules. Counts come from the case record. No AI is involved on this panel.</p>';

  /* 3. chat thread */
  var msgs = JSS.chatFor(c.id);
  var ch = '<p class="kicker">3 · Chat thread (what the client received)</p><div class="phone" style="max-width:none;"><div class="phone-bar"><b>Consultant for ' + esc(c.name.replace(" (sample)", "")) + '</b><span class="mono small">SAMPLE CHAT</span></div><div class="phone-body" style="height:460px;">';
  if (!msgs.length) ch += '<p class="muted small" style="text-align:center;">Nothing sent yet.</p>';
  msgs.forEach(function (x) {
    ch += '<div class="bubble ' + x.from + '">' + (x.label ? '<div class="blabel mono">' + esc(x.label) + (x.queued ? " · approved by consultant" : "") + "</div>" : "") + '<div class="btext">' + esc(x.text) + '</div><div class="bwhen mono">' + esc(x.when) + "</div></div>";
  });
  ch += "</div></div>";

  document.getElementById("root").innerHTML = '<p class="small" style="margin:0 0 12px;"><a href="ops.html">&larr; All clients</a></p><div class="agent-grid cl-grid"><div>' + t + "</div><div>" + s + "</div><div>" + ch + "</div></div>";
  var pb = document.querySelector(".phone-body"); if (pb) pb.scrollTop = pb.scrollHeight;
})();
