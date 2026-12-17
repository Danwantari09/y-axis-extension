/* Shared layout: renders nav (public top bar or app sidebar) + footer. */
(function () {
  var page = document.body.getAttribute("data-page") || "";
  var shell = document.body.getAttribute("data-shell") || "public";

  /* Only pages the server actually serves. A menu of 404s on a page a client can open is worse than a
     short menu: the dashboard, the catalogue, the CV page and a capture are the four that exist. */
  var links = [
    ["dashboard.html", "Dashboard (sign in)", "dash", "Client"],
    ["jobs.html", "Jobs", "jobs", "Client"],
    ["receipts.html", "Proof Library", "receipts", "Client"],
    ["cv.html", "CV", "cv", "Client"]
  ];

  var nav = document.getElementById("nav");
  if (nav && shell === "public") {
    var html = '<a class="brand" href="/dashboard.html"><img src="assets/yaxis-logo.png" alt="Y-Axis"></a><div class="top-links">';
    links.forEach(function (l) {
      html += '<a href="' + l[0] + '"' + (page === l[2] ? ' class="active"' : "") + ">" + l[1] + "</a>";
    });
    nav.innerHTML = html + "</div>";
  }

  if (nav && shell === "app") {
    var shtml = '<a class="brand" href="/dashboard.html"><img src="assets/yaxis-logo.png" alt="Y-Axis"></a>';
    var groups = [];
    links.forEach(function (l) { if (groups.indexOf(l[3]) === -1) groups.push(l[3]); });
    groups.forEach(function (g) {
      shtml += '<div class="side-group">' + g + "</div>";
      links.forEach(function (l) {
        if (l[3] === g) shtml += '<a href="' + l[0] + '"' + (page === l[2] ? ' class="active"' : "") + ">" + l[1] + "</a>";
      });
    });
    shtml += '<div class="side-foot">Demo build<br>Sample + real, labelled</div>';
    nav.innerHTML = shtml;
  }

  var footer = document.getElementById("footer");
  if (footer) {
    footer.innerHTML =
      '<div class="footer">' +
      "<p>Y-Axis Client Status. Demo build.</p>" +
      "<p>All people, companies and numbers are sample data. AI only drafts; a consultant reviews.</p>" +
      "</div>";
  }

  JSS.clientById = function (id) { return JSS.clients.find(function (c) { return c.id === id; }); };
  JSS.appsFor = function (id) { return JSS.applications.filter(function (a) { return a.clientId === id; }); };
  JSS.daysSince = function (d) { return JSS.daysBetween(d, JSS.TODAY); };
  JSS.fmtDate = function (d) { return new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "short" }); };
  JSS.tagFor = function (stage) {
    var cls = "tag";
    if (stage === "Interview" || stage === "Offer") cls += " ok";
    else if (stage === "Reply") cls += " acc";
    return '<span class="' + cls + '">' + stage + "</span>";
  };
  JSS.replyRate = function (apps) {
    if (!apps.length) return 0;
    var r = apps.filter(function (a) { return ["Reply", "Interview", "Offer"].indexOf(a.stage) !== -1; }).length;
    return Math.round((r / apps.length) * 100);
  };
})();
