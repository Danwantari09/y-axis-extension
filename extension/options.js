const $ = (i) => document.getElementById(i);
const msg = $("msg");
const DEFAULT_BLOCKED = ["127.0.0.1"];
const DEFAULT_URL = "http://localhost:8000";
function say(t, bad) { msg.textContent = t; msg.style.color = bad ? "#b3362a" : "#5c7264"; }
function clean(u) { u = (u || "").trim().replace(/\/+$/, ""); if (u && !/^https?:\/\//.test(u)) u = "https://" + u; return u; }
async function paint() {
  const o = await chrome.storage.local.get(["backendUrl", "token", "blockedHosts", "acct"]);
  $("url").value = o.backendUrl || DEFAULT_URL;
  $("tok").value = o.token || "";
  $("blocked").value = (o.blockedHosts || DEFAULT_BLOCKED).join("\n");
  $("in").style.display = o.acct ? "none" : "block";
  $("out").style.display = o.acct ? "block" : "none";
  if (o.acct) {
    $("who").textContent = o.acct.name || o.acct.id;
    $("srv").textContent = o.backendUrl || DEFAULT_URL;
  }
}
async function finish(url, j) {
  await chrome.storage.local.set({ backendUrl: url, acct: { id: j.clientId, name: j.name, token: j.token, resumeConsent: !!j.resumeConsent, consultant: !!j.consultant } });
  /* a fresh sign-in settles any earlier "signed out" state ... */
  await chrome.storage.local.set({ authProblem: { on: false } });
  /* ... and the site gets the same token, so the dashboard and the extension stop disagreeing about
     whether he is signed in. The content script writes it into that origin's localStorage. */
  try {
    const origin = new URL(url).origin;
    const tabs = await chrome.tabs.query({});
    for (const t of tabs) {
      if (!t.id || !t.url || t.url.indexOf(origin) !== 0) continue;
      chrome.tabs.sendMessage(t.id, { type: "siteToken", origin: origin, token: j.token, role: "staff", name: j.name }).catch(() => {});
    }
  } catch (e) {}
  say("Signed in."); paint();
}
$("login").addEventListener("click", async () => {
  const url = clean($("url").value);
  if (!url) { say("Enter the server address.", true); return; }
  say("Signing in...");
  try {
    const r = await fetch(url + "/api/ext/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: $("un").value, password: $("pw").value, kind: "consultant" }) });
    const j = await r.json();
    if (!r.ok || !j.token) { say(j.error || "Sign-in failed.", true); return; }
    $("pw").value = "";
    await finish(url, j);
  } catch (e) { say("Could not reach " + url + ". Check the address and that the server is online.", true); }
});
$("logout").addEventListener("click", async () => { await chrome.storage.local.remove("acct"); say("Signed out."); paint(); });
$("save").addEventListener("click", async () => {
  const hosts = $("blocked").value.split(/[\s,]+/).map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[\/:].*$/, "")).filter(Boolean);
  await chrome.storage.local.set({ token: $("tok").value.trim(), blockedHosts: [...new Set(hosts)] });
  $("blocked").value = [...new Set(hosts)].join("\n");
  say("Saved.");
});
paint();
