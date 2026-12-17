/* Shared case logic: status rules (plain, visible) and one merged timeline per client. Sample data only. */
(function () {
  var STAGE_VERB = { Viewed: "Profile viewed", Reply: "Reply received", Interview: "Interview update", Offer: "Offer received" };
  var MONTHS = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };
  function d2(n) { return String(n).padStart(2, "0"); }
  JSS.parseWhen = function (w) {
    var m = /(\d{1,2}) ([A-Z][a-z]{2})/.exec(w || "");
    return m ? "2026-" + d2(MONTHS[m[2]] + 1) + "-" + d2(m[1]) : "2026-11-24";
  };
  JSS.outbox = function () { try { return JSON.parse(localStorage.getItem("jss_outbox") || "[]"); } catch (e) { return []; } };
  JSS.chatFor = function (cid) {
    var labels = { digest: "Daily proof digest", rejection: "Update on a reply", interview: "Interview next steps", positive: "Good news on a reply" };
    var seed = (JSS.chatSeed[cid] || []).map(function (m) { return Object.assign({ queued: false }, m); });
    var q = JSS.outbox().filter(function (m) { return m.clientId === cid; }).map(function (m) {
      return { from: "agent", when: m.when, label: labels[m.kind] || "Update", text: m.text, queued: true, kind: m.kind };
    });
    return seed.concat(q);
  };
  JSS.analyse = function (c) {
    var t = JSS.TODAY;
    var apps = JSS.appsFor(c.id);
    var last = JSS.timeline(c, true).filter(function (e) { return e.work; }).pop();
    var week = c.paidDate ? Math.floor(JSS.daysBetween(c.paidDate, t) / 7) + 1 : null;
    var inReply = ["Reply", "Interview", "Offer"];
    var replies = apps.filter(function (a) { return inReply.indexOf(a.stage) !== -1; }).length;
    var stuck = apps.filter(function (a) { return a.stage !== "Offer" && JSS.daysBetween(a.lastUpdate, t) >= 7; }).length;
    var quietDays = last ? JSS.daysBetween(last.date, t) : null;
    var flags = [], status = "on_track";
    if (!c.paidDate) status = "onboarding";
    else {
      var quiet = quietDays >= 7, zero = week >= 4 && replies === 0, stale = apps.length && stuck / apps.length >= 0.5;
      if (quiet) flags.push("No case activity for 7+ days (now " + quietDays + " days)");
      if (zero) flags.push("Zero employer replies at week " + week);
      if (stale) flags.push(stuck + " of " + apps.length + " applications idle 7+ days");
      if (c.refundRequest) flags.push("Refund request open on the case");
      if (c.refundRequest || zero) status = "critical"; else if (quiet && stale) status = "stalling"; else if (flags.length) status = "watch";
    }
    return { week: week, apps: apps.length, replies: replies, stuck: stuck, quietDays: quietDays, flags: flags, status: status };
  };
  /* Timeline. workOnly=true returns only events that count as case activity for the stall rule. */
  JSS.timeline = function (c, workOnly) {
    var ev = [];
    function add(date, type, text, work, extra) { ev.push(Object.assign({ date: date, type: type, text: text, work: !!work }, extra || {})); }
    if (c.leadDate) add(c.leadDate, "lead", "Lead received", true);
    if (c.firstCallDate) add(c.firstCallDate, "call", "First call held", true);
    if (c.paidDate) add(c.paidDate, "payment", "Payment received, service started", true);
    JSS.appsFor(c.id).forEach(function (a) {
      add(a.appliedOn, "application", "Applied: " + a.role + ", " + a.company, true);
      if (!workOnly && JSS.receipts[a.id]) { var m = JSS.match(a.id); add(a.appliedOn, "receipt", "Receipt on file (ref " + JSS.receipts[a.id].ref + "), resume covers " + m.pct + "% of the job description", false, { appId: a.id }); }
      if (a.stage !== "Applied") add(a.lastUpdate, a.stage.toLowerCase(), (STAGE_VERB[a.stage] || a.stage) + ": " + a.company + (a.note ? " - " + a.note : ""), true);
    });
    if (!workOnly) {
      var sent = JSS.chatFor(c.id).filter(function (m) { return m.from === "agent"; });
      JSS.replies.forEach(function (r) {
        var a = JSS.applications.filter(function (x) { return x.id === r.appId; })[0];
        if (a.clientId !== c.id) return;
        add(r.date, "email", "Email read from " + a.company + ": " + r.subject, false, { replyId: r.id });
        var done = sent.some(function (m) { return m.queued && ((r.kind === "rejection" && m.kind === "rejection") || (r.kind !== "rejection" && (m.kind === "interview" || m.kind === "positive"))) && m.text.indexOf(a.company) !== -1; });
        add(r.date, "approval", done ? "Consultant approved and sent the update about " + a.company : "Update about " + a.company + " drafted, waiting for consultant approval", false, { replyId: r.id, pending: !done });
      });
      JSS.chatFor(c.id).forEach(function (m) {
        add(JSS.parseWhen(m.when), "chat", (m.from === "client" ? "Client wrote: " : "Sent to client: ") + (m.label ? m.label : "message"), false);
      });
    }
    ev.sort(function (x, y) { return x.date < y.date ? -1 : x.date > y.date ? 1 : 0; });
    return ev;
  };
})();
