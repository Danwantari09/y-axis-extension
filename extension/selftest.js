const rows = document.getElementById("rows");
function row(name, ok, detail) {
  const d = document.createElement("div");
  d.className = "row";
  d.innerHTML = '<span class="b ' + (ok ? "ok" : "bad") + '">' + (ok ? "OK" : "FAIL") + "</span><span>" + name + '</span><span class="d"></span>';
  d.querySelector(".d").textContent = detail || "";
  rows.appendChild(d);
}
async function cfg() {
  const o = await chrome.storage.local.get(["backendUrl", "token", "acct"]);
  return { url: (o.backendUrl || "http://localhost:8000").replace(/\/+$/, ""), token: (o.acct && o.acct.token) || o.token || "" };
}
async function run() {
  rows.innerHTML = "";
  const c = await cfg();
  let healthy = false, profs = null;
  try { const r = await fetch(c.url + "/api/health"); healthy = r.ok; } catch (e) {}
  row("Backend reachable at " + c.url, healthy, healthy ? "" : "start it with: python3 server.py");
  row("Consultant token set", !!c.token, c.token ? "saved on the options page" : "open the options page and save one");
  if (healthy) {
    try {
      const r = await fetch(c.url + "/api/profiles", { headers: c.token ? { Authorization: "Bearer " + c.token } : {} });
      const j = await r.json().catch(() => null);
      profs = (r.ok && j && !j.error && !Array.isArray(j)) ? j : null;
      if (!profs) profs = { __unreadable: "the server answered " + r.status + " for the profile list" };
    } catch (e) { profs = { __unreadable: "the request failed" }; }
  }
  row("Client list loads", !!profs && !profs.__unreadable, profs && !profs.__unreadable ? Object.keys(profs).length + " clients on file" : "backend not answering");
  /* Read the clients the way the extension itself does: /api/ext/clients with the saved consultant token.
     /api/client-identities is a local-only path and answers 404 on the hosted server, which used to make this
     page blame the client records for a request that never returned a client list at all. */
  let idents = null, identsErr = "";
  if (healthy && !c.token) identsErr = "no consultant token saved, so the client list cannot be read";
  else if (healthy) {
    try {
      const r = await fetch(c.url + "/api/ext/clients", { headers: { Authorization: "Bearer " + c.token } });
      const j = await r.json().catch(() => null);
      if (!r.ok || !j || typeof j !== "object" || Array.isArray(j) || j.error) {
        identsErr = "the server answered " + r.status + (j && j.error ? ": " + j.error : "") + " - the client list could not be read";
      } else idents = j;
    } catch (e) { identsErr = "the request failed: " + String((e && e.message) || e); }
  }
  if (identsErr) row("Could not read the clients", false, identsErr);
  else if (!idents || !Object.keys(idents).length) row("Could not read the clients", false, "the server returned no clients");
  else {
    const bad = Object.values(idents).filter((p) => !(p.name && p.email && p.phone));
    const allIdent = bad.length === 0;
    row("Client identifiers on file (name, email, phone)", allIdent, allIdent
      ? Object.keys(idents).length + " clients, each with a name, an email and a phone: auto-attribution can match forms to clients"
      : bad.length + " of " + Object.keys(idents).length + " clients are missing an identifier: " + bad.map((p) => (p.name || p.id || "unnamed") + " (" + ["name", "email", "phone"].filter((k) => !p[k]).join(", ") + ")").join("; "));
  }
  if (allIdent) {
    const first = Object.values(idents)[0];
    let m1 = null, m0 = null;
    try {
      m1 = await chrome.runtime.sendMessage({ type: "testMatch", signals: { emails: [first.email], phones: [], names: [], files: [] } });
      m0 = await chrome.runtime.sendMessage({ type: "testMatch", signals: { emails: ["nobody@nowhere.invalid"], phones: [], names: [], files: [] } });
    } catch (e) {}
    row("Auto-attribution matches a known email", !!(m1 && m1.status === "auto" && m1.clientId === first.id), m1 ? (m1.status + " -> " + (m1.name || "") + " (test: " + first.email + ")") : "no answer from the extension");
    row("Unknown person is NOT filed to a client", !!(m0 && m0.status === "none"), m0 && m0.status !== "none" ? "would have filed under " + (m0.name || m0.clientId) : "low confidence asks instead of guessing");
    const withConsent = Object.values(idents).filter((p) => p.resumeConsent).length;
    const total = Object.keys(idents).length;
    row("Resume-storage consent recorded per client", true, withConsent + " of " + total + " clients consent to storing the resume copy; the rest get fingerprint only (name + SHA-256, no file)");
  }
  const st = await chrome.storage.local.get(["clientId", "recent", "queue", "watch"]);
  const nm = profs && !profs.__unreadable && profs[st.clientId] ? profs[st.clientId].name : "";
  row("Fallback client (optional)", true, st.clientId ? (nm || st.clientId) + " - used only when a form identifies no one" : "none set - auto-attribution decides every filing");
  const rec = st.recent || [];
  row("A capture exists", rec.length > 0, rec.length ? "latest: " + (rec[0].title || "").slice(0, 50) + " (" + rec[0].status + ")"
    : "red is expected until the first capture: apply somewhere, or press Alt+Shift+C on a confirmation page");
  row("Retry queue empty", (st.queue || []).length === 0, (st.queue || []).length ? (st.queue || []).length + " captures waiting for the server" : "");
  const el = (await chrome.storage.local.get("elog")).elog || [];
  document.getElementById("log").textContent = el.length
    ? el.map((x) => x.time.slice(0, 19).replace("T", " ") + "  " + x.level.toUpperCase() + "  " + x.event + (x.detail ? " - " + x.detail : "")).join("\n")
    : "No log entries yet.";
}
document.getElementById("run").addEventListener("click", run);
run();
