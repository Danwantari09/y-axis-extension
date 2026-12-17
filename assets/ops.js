(function () {
  function esc(s) { return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  var META = { on_track: ["On track", "ok"], watch: ["Watch", "warn"], stalling: ["Stalling", "acc"], critical: ["Critical", "bad"], onboarding: ["Onboarding", ""] };
  var h = '<div class="tscroll"><table><thead><tr><th>Client</th><th>Target</th><th>Week</th><th>Applications</th><th>Replies</th><th>Last activity</th><th>Status</th><th>Waiting on you</th><th></th></tr></thead><tbody>';
  JSS.clients.forEach(function (c) {
    var a = JSS.analyse(c), m = META[a.status];
    var pending = JSS.timeline(c).filter(function (e) { return e.pending; }).length;
    h += "<tr><td><b>" + esc(c.name) + '</b><div class="sub">' + esc(c.role) + "</div></td><td>" + esc(c.target) + '</td><td class="mono">' + (a.week || "-") + '</td><td class="mono">' + a.apps + '</td><td class="mono">' + a.replies + '</td><td class="mono">' + (a.quietDays == null ? "-" : a.quietDays + "d ago") + '</td>'
      + '<td><span class="tag ' + m[1] + '">' + m[0] + "</span></td><td>" + (pending ? '<span class="tag acc">' + pending + " update" + (pending > 1 ? "s" : "") + " to approve</span>" : '<span class="muted small">nothing</span>') + '</td><td><a class="btn ghost" style="padding:6px 10px;font-size:12px;" href="client.html?client=' + c.id + '">Open case</a></td></tr>';
  });
  h += "</tbody></table></div>";
  h += '<div class="flagrules"><p class="kicker" style="margin-top:20px;">Stall rules (plain rules, not AI)</p><ul class="whylist"><li>No case activity for 7 days or more</li><li>Zero employer replies from week 4 on</li><li>Half or more of the applications idle for 7 days</li><li>A refund request is open</li></ul></div>';
  document.getElementById("root").innerHTML = h;
})();
