/* Sample client chat. Seeded messages are written by hand for the demo; queued ones come from approvals elsewhere. */
(function () {
  var params = new URLSearchParams(location.search);
  var cur = params.get("client") || "c1";
  var pick = document.getElementById("pick");
  JSS.clients.forEach(function (c) { pick.innerHTML += '<option value="' + c.id + '">' + c.name + "</option>"; });
  pick.value = cur;
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
  var SEED = JSS.chatSeed;
  function render() {
    var c = JSS.clientById(cur);
    document.getElementById("who").textContent = "Consultant for " + c.name.replace(" (sample)", "");
    var box = JSON.parse(localStorage.getItem("jss_outbox") || "[]").filter(function (m) { return m.clientId === cur; });
    var labels = { digest: "Daily proof digest", rejection: "Update on a reply", interview: "Interview next steps", positive: "Good news on a reply" };
    var msgs = (SEED[cur] || []).concat(box.map(function (m) { return { from: "agent", when: m.when, label: labels[m.kind] || "Update", text: m.text, queued: true }; }));
    var h = '<div class="day mono small">Sample conversation</div>';
    if (!msgs.length) h += '<p class="muted small" style="text-align:center;">No messages yet for this client.</p>';
    msgs.forEach(function (m) {
      h += '<div class="bubble ' + m.from + '">' + (m.label ? '<div class="blabel mono">' + esc(m.label) + (m.queued ? " · approved by consultant" : "") + "</div>" : "")
        + '<div class="btext">' + esc(m.text) + '</div><div class="bwhen mono">' + esc(m.when) + "</div></div>";
    });
    document.getElementById("msgs").innerHTML = h;
    var b = document.getElementById("msgs"); b.scrollTop = b.scrollHeight;
  }
  pick.addEventListener("change", function () { cur = pick.value; render(); });
  document.getElementById("clear").addEventListener("click", function (e) { e.preventDefault(); localStorage.removeItem("jss_outbox"); render(); });
  render();
})();
