const $ = (i) => document.getElementById(i);
const msg = $("msg");
const DEFAULT_BLOCKED = ["127.0.0.1"];
const DEFAULT_URL = "https://yaxis-status-4c7y.onrender.com";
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
  await chrome.storage.local.set({ backendUrl: url, token: j.token,
    acct: { id: j.clientId, name: j.name, token: j.token, resumeConsent: !!j.resumeConsent, consultant: !!j.consultant,
            refresh: String(j.refresh || "") } });
  /* a fresh sign-in settles any earlier "signed out" state ... */
  await chrome.storage.local.set({ authProblem: { on: false } });
  /* #17: the extension no longer pushes its token into the site's tabs. Writing jssTok/jssRole="staff" into every
     tab on the server origin replaced a CLIENT's own session in their dashboard tab and bounced them out. A page's
     session belongs to the page: each tab signs in for itself. */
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
/* The self-test has to be sent from an extension page: a service worker cannot message itself, which is why the
   line documented for the worker console answered "Could not establish connection". This page is an extension
   page, so the message reaches the worker, and the worker prompts the active tab. */
$("prooftest").addEventListener("click", async () => {
  say("Asking the worker to prompt the active tab...");
  try {
    const r = await chrome.runtime.sendMessage({ type: "proofPromptSelfTest" });
    if (r && r.ok) say("Prompt sent to tab " + r.tabId + ". Switch to that tab and press \"Take the screenshot now\" - it will report the server's refusal for the test id, which proves the round trip.");
    else say((r && r.error) || "The worker did not answer.", true);
  } catch (e) { say("Could not reach the extension worker: " + String(e.message || e), true); }
});
$("logout").addEventListener("click", async () => { await chrome.storage.local.remove("acct"); say("Signed out."); paint(); });
$("save").addEventListener("click", async () => {
  const hosts = $("blocked").value.split(/[\s,]+/).map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/[\/:].*$/, "")).filter(Boolean);
  await chrome.storage.local.set({ token: $("tok").value.trim(), blockedHosts: [...new Set(hosts)] });
  $("blocked").value = [...new Set(hosts)].join("\n");
  say("Saved.");
});
paint();
