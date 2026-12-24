let API = "https://yaxis-status-4c7y.onrender.com", TOKEN = "";
const sel = document.getElementById("client"), msg = document.getElementById("msg"), watch = document.getElementById("watch");
/* The hosted server sleeps when idle and takes up to ~50 s to wake. Wake it as soon as the popup
   opens and give the first call a second chance, instead of showing "cannot reach the server". */
async function fetchRetry(url, opts) {
  let last = null;
  for (let i = 0; i < 2; i++) {
    try {
      const r = await fetch(url, opts);
      if (r.ok || r.status === 401 || r.status === 403) return r;
      last = r;
    } catch (e) { last = e; }
    if (i === 0) { msg.textContent = "Waking the server…"; await new Promise((res) => setTimeout(res, 8000)); }
  }
  if (last && last.status) return last;
  throw last || new Error("no answer");
}
/* Nothing in this popup may ever render the words undefined, null or NaN. Every field that can be absent
   goes through here first, so an empty state reads as English rather than as a JavaScript value. */
function val(v, fallback) {
  if (v === undefined || v === null) return fallback;
  var t = String(v).trim();
  if (!t || t === "undefined" || t === "null" || t === "NaN") return fallback;
  return t;
}
/* the version of the extension actually installed in this browser: "is the fix in?" has to be answerable from here */
try {
  var _ver = document.getElementById("ver");
  if (_ver) _ver.textContent = "v" + chrome.runtime.getManifest().version;
} catch (e) {}
function esc(s) { return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])); }
function paint(on, server) {
  document.getElementById("dot").className = "dot " + (!server ? "bad" : on ? "on" : "off");
  document.getElementById("stext").textContent = !server ? "The server did not answer - it may be waking" : on ? "Watching" : "Paused";
}
async function authUi(st) {
  const signedIn = !!(st.acct && st.acct.token);
  document.getElementById("authrow").style.display = signedIn ? "flex" : "none";
  document.getElementById("authrow").style.gap = "8px";
  document.getElementById("signedout").style.display = signedIn ? "none" : "block";
  if (!signedIn) {
    const b = await chrome.storage.local.get(["backendUrl"]);
    const u = document.getElementById("so-url");
    /* the server is filled in already, so nobody has to type an address to sign back in */
    u.value = b.backendUrl || (API.indexOf("localhost") === -1 ? API : "https://yaxis-status-4c7y.onrender.com");
  }
}
async function doSignOut(focusForm) {
  const r = await chrome.runtime.sendMessage({ type: "signOut" }).catch(() => null);
  const n = (r && r.queued) || 0;
  await load();
  if (focusForm) document.getElementById("so-un").focus();
  document.getElementById("so-msg").textContent = n
    ? n + " capture" + (n === 1 ? "" : "s") + " waiting. " + (n === 1 ? "It" : "They") + " will send only after the next sign-in, so nothing goes out under the old identity."
    : "";
}
async function doSignIn() {
  const url = document.getElementById("so-url").value.trim().replace(/\/+$/, "");
  const un = document.getElementById("so-un").value.trim();
  const pw = document.getElementById("so-pw").value;
  const err = document.getElementById("so-err");
  err.textContent = "";
  if (!url || !un || !pw) { err.textContent = "Server, username and password are needed."; return; }
  document.getElementById("so-go").disabled = true;
  try {
    const r = await fetch(url + "/api/ext/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: un, password: pw, kind: "consultant" }) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.token) { err.textContent = (j && j.error) || ("Sign-in failed (" + r.status + ")."); return; }
    await chrome.storage.local.set({ backendUrl: url, token: j.token, acct: { token: j.token, clientId: j.clientId, name: j.name, consultant: true, refresh: String(j.refresh || "") }, authProblem: { on: false } });
    document.getElementById("so-pw").value = "";
    await load();
  } catch (e) { err.textContent = "Could not reach " + url + "."; }
  finally { document.getElementById("so-go").disabled = false; }
}
/* The resume question, asked once per client per site: only when the last capture came from a page that gave
   us no resume and nothing is remembered for that site. One press each, and it never blocks the capture. */
async function resumeAsk() {
  const box = document.getElementById("resumeask");
  const st = await chrome.storage.local.get(["recent"]);
  const last = (st.recent || [])[0] || null;
  const gap = last && last.resumeGap;
  const recEl = document.getElementById("recent");
  if (recEl) recEl.classList.remove("short");
  if (!gap || !last.id) {
    box.style.display = "none";
    ["auto", "diag", "onpage"].forEach(function (id) { var e = document.getElementById(id); if (e) e.style.display = ""; });
    return;
  }
  document.getElementById("ra-msg").textContent = val(gap.ask, "This page did not give us the resume for " + val(gap.site, "this site") + ".");
  box.style.display = "block";
  // the prompt is the one thing that asks for a decision, so it must not push Capture out of the popup:
  // with it showing, the page-status lines above it step aside (the state line still says what is happening)
  const rec = document.getElementById("recent");
  if (rec) rec.classList.add("short");
  ["auto", "diag", "onpage"].forEach(function (id) { var e = document.getElementById(id); if (e) e.style.display = "none"; });
  box.dataset.capture = last.id;
}
/* What this client answered for the open site's resume question (skip, base, a file), with a way to undo it:
   a Skip pressed by mistake must not stay for good. Undo clears it here and on the server, and the page asks again. */
async function resumeSite() {
  const box = document.getElementById("resumesite");
  box.style.display = "none";
  let tab = null, host = "";
  try { [tab] = await chrome.tabs.query({ active: true, currentWindow: true }); host = new URL(tab.url).hostname; } catch (e) { return; }
  if (!host || !/^https?:/.test(tab.url)) return;
  /* per client and site (item 9): one client's "skip" must not decide for another client on the same site */
  const rk = await chrome.runtime.sendMessage({ type: "resumeKey", host: host, tabId: tab.id }).catch(() => null);
  const key = (rk && rk.key) || "";
  const local = key ? (((await chrome.storage.local.get([key])) || {})[key] || null) : null;
  const srv = await chrome.runtime.sendMessage({ type: "resumeMemory", host: host, tabId: tab.id }).catch(() => null);
  const mem = srv && srv.remembered;
  let what = "";
  if ((mem && mem.skipped) || (local && local.choice === "skip")) what = "skipped (no resume is sent here)";
  else if (mem && (mem.name || mem.sha256)) what = "remembered: " + val(mem.name, "a resume on file");
  else if (local && local.choice === "base") what = "the base resume";
  if (!what) return;
  document.getElementById("rs-msg").textContent = "Resume on " + host + ": " + what + ".";
  box.style.display = "block";
  document.getElementById("rs-undo").onclick = async function (e) {
    e.preventDefault();
    const r = await chrome.runtime.sendMessage({ type: "forgetResume", host: host, tabId: tab.id }).catch(() => null);
    document.getElementById("rs-msg").textContent = (r && r.ok)
      ? "Undone. This site will ask about the resume again" + (r.reopened ? " (" + r.reopened + " earlier application" + (r.reopened === 1 ? "" : "s") + " reopened)." : ".")
      : "Could not undo: " + val(r && r.error, "the server did not answer");
    document.getElementById("rs-undo").style.display = (r && r.ok) ? "none" : "";
  };
}
resumeSite();
async function resumeChoice(mode, resume) {
  const box = document.getElementById("resumeask");
  const r = await chrome.runtime.sendMessage({ type: "captureResume", captureId: box.dataset.capture, mode: mode, resume: resume || null }).catch(() => null);
  if (r && r.ok) { box.style.display = "none"; return; }
  document.getElementById("ra-msg").textContent = (r && r.error) || "could not save that";
}
document.getElementById("ra-base").addEventListener("click", async function () {
  /* one tap: the choice is recorded on the capture, and the base resume is then put in the form's own field by
     the page script - the person does not have to pick the file by hand */
  await resumeChoice("base");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id) await chrome.tabs.sendMessage(tab.id, { type: "useBaseResume" }).catch(() => {});
  } catch (e) {}
});
/* "leave it unanswered": this one application keeps its open question on the record (staff can answer it there);
   nothing is remembered for the site, because a missed upload says nothing about the next application */
document.getElementById("ra-skip").addEventListener("click", async function (e) {
  e.preventDefault();
  const box = document.getElementById("resumeask");
  const id = box.dataset.capture;
  const st = await chrome.storage.local.get(["recent"]);
  await chrome.storage.local.set({ recent: (st.recent || []).map((x) => (x.id === id ? Object.assign({}, x, { resumeGap: null, status: "resume question left open" }) : x)) });
  resumeAsk();
});
document.getElementById("ra-up").addEventListener("click", function () { document.getElementById("ra-file").click(); });
document.getElementById("ra-file").addEventListener("change", function (ev) {
  const f = ev.target.files && ev.target.files[0];
  if (!f) return;
  const fr = new FileReader();
  fr.onload = function () {
    crypto.subtle.digest("SHA-256", new Uint8Array(fr.result)).then(function (d) {
      const hex = Array.prototype.map.call(new Uint8Array(d), function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
      const by = new Uint8Array(fr.result); let bin = "";
      for (let i = 0; i < by.length; i += 32768) bin += String.fromCharCode.apply(null, by.subarray(i, i + 32768));
      resumeChoice("upload", { name: f.name, sha256: hex, stored: false, dataB64: by.length <= 5 * 1024 * 1024 ? btoa(bin) : "" });
    });
  };
  fr.readAsArrayBuffer(f);
});
async function load() {
  resumeAsk();
  const st = await chrome.storage.local.get(["clientId", "watch", "recent", "acct"]);
  authUi(st);
  if (st.acct && st.acct.consultant) {
    watch.checked = st.watch !== false;
    document.getElementById("sub").textContent = "Signed in as " + val(st.acct.name, "your account") + ". Choose the client you are applying for below. Every capture files to that client.";
    let ok = true;
    sel.innerHTML = "";
    const none = document.createElement("option");
    none.value = ""; none.textContent = "None - match by email or phone on the form";
    sel.appendChild(none);
    try {
      const r = await fetchRetry(API + "/api/ext/clients", { headers: { Authorization: "Bearer " + st.acct.token } });
      if (r.status === 401) { await chrome.storage.local.remove("acct"); return load(); }
      ok = r.ok;
      const ps = await r.json();
      Object.values(ps).sort((a, b) => String(a.name).localeCompare(String(b.name))).forEach((p) => { const o = document.createElement("option"); o.value = p.id; o.textContent = p.name + (p.email ? " (" + p.email + ")" : ""); if (p.id === st.clientId) o.selected = true; sel.appendChild(o); });
    } catch (e) { ok = false; msg.textContent = "Cannot reach the server. If it was asleep it wakes in about half a minute."; }
    paint(watch.checked, ok);
    document.getElementById("recent").innerHTML = (st.recent || []).slice(0, 3).map((r) => '<div class="rc"><span class="t ' + esc(val(r.trigger, "capture")) + '">' + esc(val(r.trigger, "capture")) + "</span> " + esc(val(r.title, "Untitled page").slice(0, 40)) + '<br><span class="s">' + esc((r.client ? val(r.client, "") + " · " : "") + val(r.status, "filed")) + "</span></div>").join("") || '<div class="rc s">Nothing yet</div>';
    return;
  }
  if (st.acct) {
    watch.checked = st.watch !== false;
    document.querySelectorAll("label")[1].style.display = "none"; sel.style.display = "none";
    document.getElementById("sub").textContent = "Signed in as " + val(st.acct.name, "your account") + ". Your applications are saved to your own record.";
    paint(watch.checked, true);
    return;
  }
  if (!st.acct && API.indexOf("localhost") === -1 && API.indexOf("127.0.0.1") === -1) { document.getElementById("sub").innerHTML = 'Not signed in. <a href="#" id="si">Sign in</a> to start saving your applications.'; document.getElementById("si").onclick = () => chrome.runtime.openOptionsPage(); document.getElementById("stext").textContent = "Signed out"; sel.style.display = "none"; paint(false, true); document.getElementById("stext").textContent = "Signed out"; return; }
  watch.checked = st.watch !== false;
  let server = true;
  try {
    const ps = await (await fetchRetry(API + "/api/profiles", { headers: TOKEN ? { "Authorization": "Bearer " + TOKEN } : {} })).json();
    sel.innerHTML = "";
    const none = document.createElement("option");
    none.value = ""; none.textContent = "None - auto-detect only";
    sel.appendChild(none);
    Object.values(ps).forEach((p) => { const o = document.createElement("option"); o.value = p.id; o.textContent = val(p.name, "client " + val(p.id, "")); if (p.id === st.clientId) o.selected = true; sel.appendChild(o); });
  } catch (e) { server = false; msg.textContent = "Cannot reach the server. If it was asleep it wakes in about half a minute."; }
  paint(watch.checked, server);
  document.getElementById("recent").innerHTML = (st.recent || []).slice(0, 3).map((r) => '<div class="rc"><span class="t ' + esc(val(r.trigger, "capture")) + '">' + esc(val(r.trigger, "capture")) + "</span> " + esc(val(r.title, "Untitled page").slice(0, 40)) + '<br><span class="s">' + esc((r.client ? val(r.client, "") + " · " : "") + val(r.status, "filed")) + "</span></div>").join("") || '<div class="rc s">Nothing yet.</div>';
}
async function paintAuto() {
  const el = document.getElementById("auto");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || !/^https?:/.test(tab.url || "")) { el.textContent = "No web page open."; return; }
    chrome.runtime.sendMessage({ type: "tabAttribution", tabId: tab.id }, (a) => {
      if (chrome.runtime.lastError || !a) { el.textContent = "Nothing detected on this page yet."; return; }
      if (a.source === "signed-in") el.innerHTML = 'Saving to <b>' + esc(a.name) + "</b> (signed in)";
      else if (a.source === "auto") el.innerHTML = 'Filing for <b>' + esc(a.name) + "</b> · auto-detected from the form";
      else if (a.source === "picked") el.innerHTML = 'Filing for <b>' + esc(a.name) + "</b> · picked in this popup";
      else if (a.source === "unsure") {
        el.innerHTML = "Not sure which client. Confirm: " + a.candidates.map((cd) => '<button class="cf" data-cid="' + cd.id + '">' + esc(cd.name) + "</button>").join(" ");
        el.querySelectorAll(".cf").forEach((b) => { b.onclick = () => chrome.runtime.sendMessage({ type: "pickClient", clientId: b.getAttribute("data-cid") }, () => { paintAuto(); load(); }); });
      } else el.textContent = "No client picked yet. Choose one under Working on client.";
    });
  } catch (e) { el.textContent = "Nothing detected on this page yet."; }
}
/* Is the page script running on this tab, and is the extension signed in? Both decide whether an
   application can be saved, and both were invisible when a real application went missing. */
function paintDiag() {
  var el = document.getElementById("diag");
  if (!el) return;
  chrome.storage.local.get(["token", "acct", "authProblem"], function (o) {
    var tok = (o.acct && o.acct.token) || o.token || "";
    var bad = (o.authProblem && o.authProblem.on) || !tok;
    var signed = !tok ? "not signed in - sign in on the dashboard" : (bad ? "signed out - sign in on the dashboard" : "signed in");
    el.innerHTML = '<span style="color:' + (bad ? "#b3261e" : "#1c7a4d") + '">&#9679;</span> Extension ' + signed + ". ";
    chrome.tabs.query({ active: true, currentWindow: true }, function (ts) {
      var t = ts && ts[0];
      if (!t) return;
      chrome.tabs.sendMessage(t.id, { type: "ping" }, function (r) {
        var ok = !chrome.runtime.lastError && r && r.ok;
        el.innerHTML += ok ? '<span style="color:#1c7a4d">Page script running on this tab.</span>'
                           : '<span style="color:#b3261e">Page script NOT running on this tab: reload the page (and check the extension is enabled) before applying.</span>';
      });
    });
  });
}
/* Captures that could not be sent (signed out, server asleep) sit in a queue. Show how many and let
   the person send them without waiting for a restart. */
function paintHeld() {
  chrome.runtime.sendMessage({ type: "queueInfo" }, function (r) {
    var n = (r && r.count) || 0;
    var w = document.getElementById("held");
    if (!w) return;
    if (!n) { w.style.display = "none"; return; }
    w.style.display = "block";
    document.getElementById("heldn").textContent = n + " capture" + (n === 1 ? "" : "s") + " held: not sent to the server yet.";
    var b = document.getElementById("sendnow");
    b.disabled = false;
    b.textContent = "Send " + n + " held capture" + (n === 1 ? "" : "s") + " now";
    b.onclick = function () {
      b.disabled = true;
      b.textContent = "Sending...";
      chrome.runtime.sendMessage({ type: "flushQueueNow" }, function (x) {
        b.disabled = false;
        var left = (x && x.count) || 0;
        if (left) { b.textContent = "Still held: sign in on the dashboard, then try again"; msg.textContent = left + " still held."; }
        else { msg.textContent = "Held captures sent."; setTimeout(load, 600); }
        paintHeld();
      });
    };
  });
}
paintDiag();
paintAuto();
paintHeld();
sel.addEventListener("change", () => chrome.storage.local.set({ clientId: sel.value }).then(paintAuto));
watch.addEventListener("change", async () => { await chrome.storage.local.set({ watch: watch.checked }); load(); });
document.getElementById("go").addEventListener("click", async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^https?:/.test(tab.url || "")) { msg.textContent = "Open a web page first (chrome:// pages can't be captured)."; return; }
  msg.textContent = "Capturing...";
  chrome.runtime.sendMessage({ type: "popupCapture", tabId: tab.id }, (r) => {
    /* Done only when the background says it saved. A blocked site, a refused screenshot or a signed-out extension
       all used to read "Done" here, which is the worst thing a proof tool can say. */
    if (chrome.runtime.lastError || !r || !r.ok) {
      msg.textContent = (r && r.error) || (chrome.runtime.lastError && chrome.runtime.lastError.message) || "Not saved. Open the extension log to see why.";
      setTimeout(load, 1800);
      return;
    }
    msg.textContent = "Saved" + (r.id ? " - " + r.id : "") + ". See Last captures.";
    setTimeout(load, 1200);
  });
});
document.getElementById("st").addEventListener("click", () => chrome.tabs.create({ url: "selftest.html" }));
document.getElementById("opt").addEventListener("click", () => chrome.runtime.openOptionsPage());
chrome.storage.local.get(["backendUrl", "token"], (o) => {
  if (o.backendUrl) API = o.backendUrl.replace(/\/+$/, "");
  TOKEN = o.token || "";
  try { fetch(API + "/api/health", { cache: "no-store" }).catch(() => {}); } catch (e) {}   // start the wake now
  load();
});

document.getElementById("signout").onclick = () => doSignOut(false);
document.getElementById("switchuser").onclick = () => doSignOut(true);
document.getElementById("so-go").onclick = doSignIn;
document.getElementById("so-pw").addEventListener("keydown", (e) => { if (e.key === "Enter") doSignIn(); });
