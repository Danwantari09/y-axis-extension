const DEFAULT_API = "https://yaxis-status-4c7y.onrender.com";   // the downloaded zip from a hosted server has its own address here
/* Hosts where a company does not allow automatic capture. Auto capture is skipped there and the consultant is asked
   to capture the confirmation by hand. The list is EMPTY: no site is known to block capture, so that path does not
   fire anywhere today. Add a host here when one is found, rather than leaving a stand-in in a shipped build. */
const DEFAULT_BLOCKED = [];

const S = chrome.storage.session, L = chrome.storage.local;
async function sget(k, d) { const o = await S.get(k); return o[k] === undefined ? d : o[k]; }
async function lget(k, d) { const o = await L.get(k); return o[k] === undefined ? d : o[k]; }

/* backend address + consultant token, set once on the options page */
async function cfg() {
  const o = await L.get(["backendUrl", "token", "acct"]);
  /* signed in as a client: use that client's own token. Otherwise the older consultant token. */
  return { url: (o.backendUrl || DEFAULT_API).replace(/\/+$/, ""), token: (o.acct && o.acct.token) || o.token || "" };
}
async function acct() { return await lget("acct", null); }
/* The hosted server sleeps when idle: the first call after a quiet night can take 30-50 seconds.
   A request that never returns leaves the person staring at "Capturing...", so every call gets a
   deadline and a clear message when it expires. */
const API_TIMEOUT_MS = 60000;   // the hosted server sleeps when idle and a cold start takes 30-50 s; 25 s cut real answers off mid-flight
async function api(path, opts) {
  const c = await cfg();
  opts = opts || {};
  opts.headers = Object.assign({}, opts.headers, c.token ? { "Authorization": "Bearer " + c.token } : {});
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  if (ctl) {
    const ms = opts.timeoutMs || API_TIMEOUT_MS;
    opts.signal = ctl.signal;
    setTimeout(function () { try { ctl.abort(); } catch (e) {} }, ms);
  }
  try {
    return await fetch(c.url + path, opts);
  } catch (e) {
    const waking = e && e.name === "AbortError";
    const err = new Error(waking ? "no answer within " + Math.round(API_TIMEOUT_MS / 1000) + "s (the server may still be waking)" : String((e && e.message) || e));
    err.network = true;
    throw err;
  }
}

/* error log he can open and screenshot: options page -> Self-test & logs */
async function elog(level, event, detail) {
  const log = await lget("elog", []);
  log.unshift({ time: new Date().toISOString(), level, event, detail: String(detail || "").slice(0, 300) });
  await L.set({ elog: log.slice(0, 50) });
}

function merge(prev, add) {
  const m = new Map((prev || []).map((f) => [f.label + "|" + f.name, f]));
  (add || []).forEach((f) => m.set(f.label + "|" + f.name, f));
  return [...m.values()];
}
function ui(tabId, kind, text, candidates, more) { chrome.tabs.sendMessage(tabId, Object.assign({ type: "ui", kind, text, candidates: candidates || [] }, more || {})).catch(() => {}); }
async function note(entry) {
  const r = await lget("recent", []); r.unshift(entry); await L.set({ recent: r.slice(0, 12) });
}
/* What a held capture is short of, named the way a person would say it. The extension never guesses these: a wrong
   name on an application record is worse than a gap, and the person who applied knows the answer. */
const ID_FIELDS = [
  { key: "name", label: "Full name", re: /^(full )?name$|first name|last name/i },
  { key: "email", label: "Email", re: /e-?mail/i },
  { key: "phone", label: "Phone", re: /phone|mobile|contact number/i },
  { key: "role", label: "Role applied for", re: /^(job )?title$|^role$/i }
];
function missingIdentity(body) {
  const out = [];
  const fields = body.fields || [];
  const has = (re) => fields.some((f) => re.test(String((f && f.label) || "")) && String((f && f.value) || "").trim());
  for (const f of ID_FIELDS) {
    if (f.key === "role") {
      const role = String(((body.meta || {}).jobTitle) || "").trim();
      if (!role) out.push({ key: "role", label: f.label });
      continue;
    }
    if (!has(f.re)) out.push({ key: f.key, label: f.label });
  }
  return out;
}
async function clientId() {
  const a = await acct();
  if (a && !a.consultant) return a.id;      // a client login: captures always go to that client (older builds only)
  return (await lget("clientId", "")) || "unassigned";
}
async function clientInfo() {
  const a = await acct();
  if (a && !a.consultant) return { id: a.id, name: a.name, initials: initialsOf(a.name, a.id) };
  const id = await clientId();
  if (id === "unassigned") return { id, name: "", initials: "?" };
  try {
    const ps = await identities();
    const nm = (ps[id] && ps[id].name) || id;
    const parts = nm.trim().split(/\s+/);
    const ini = (parts[0][0] + (parts[1] ? parts[1][0] : "")).toUpperCase();
    return { id, name: nm, initials: ini };
  } catch (e) { return { id, name: id, initials: id.slice(0, 2).toUpperCase() }; }
}
/* ---- auto-attribution: the application itself says which client it is for.
   Signals (typed name/email/phone, resume file name) are scored against the saved
   client profiles. A confident match wins by itself; a weak or tied match is never
   filed silently - the pill and popup ask for a one-click confirm. ---- */
var identCache = { t: 0, data: null };
/* identLastOk: did the most recent load of the list succeed? An empty {} from a 401/502/outage is NOT a client list,
   and a pick must never be judged stale against it. identGood: the last list that did load, kept in session storage
   too so a restarted worker still has it. */
var identLastOk = false, identGood = null;
const IDENT_FAST_MS = 3000;
async function identities() {
  if (Date.now() - identCache.t < 60000 && identCache.data) return identCache.data;
  /* two attempts: the first request after the server has been asleep is the slow one */
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await api("/api/ext/clients");
      if (!r.ok) throw new Error("server " + r.status);
      const data = await r.json();
      if (!data || typeof data !== "object") throw new Error("the client list was not a list");
      identCache = { t: Date.now(), data: data };
      identLastOk = true;
      identGood = { t: identCache.t, data: data };
      try { await S.set({ identLast: identGood }); } catch (e) {}
      return identCache.data;
    } catch (e) {
      lastErr = e;
      if (attempt === 0) await new Promise((res) => setTimeout(res, 2500));
    }
  }
  identLastOk = false;
  await elog("warn", "client identities not loaded", String((lastErr && lastErr.message) || lastErr));
  if (!identCache.data) identCache = { t: Date.now(), data: {} };
  return identCache.data;
}
/* The capture path cannot wait on the client list: in an outage identities() retries with 60 s timeouts, and the
   screenshot taken after that shows a later page. Use the last list that loaded (memory, then session storage);
   with nothing known, wait at most IDENT_FAST_MS. A stale list here is never used to clear a pick. */
async function identitiesFast() {
  const kick = () => { if (Date.now() - identCache.t >= 60000) identities().catch(() => {}); };
  if (identGood && identGood.data) { kick(); return identGood.data; }
  try {
    const o = await S.get("identLast");
    if (o && o.identLast && o.identLast.data) { identGood = o.identLast; kick(); return identGood.data; }
  } catch (e) {}
  let timer = null;
  const got = await Promise.race([identities().catch(() => null),
    new Promise((res) => { timer = setTimeout(() => res(null), IDENT_FAST_MS); })]);
  clearTimeout(timer);
  return got || {};
}
/* identity signals per tab: a later snapshot with nothing in it (a closed modal, a search box) must not
   erase the name/email already read from the form */
function hasSig(sg) { return !!sg && ["emails", "phones", "names", "files", "profileUrl"].some((k) => (sg[k] || []).length); }
/* Signals accumulate for the tab instead of replacing each other. An application is filled in several steps,
   and a later step that carries only a name used to erase the email an earlier step had already given. */
async function setSig(tid, sg) {
  if (!hasSig(sg)) return;
  const prev = (await sget("sig:" + tid, null)) || {};
  const uniq = (a) => [...new Set((a || []).map((x) => String(x || "").trim()).filter(Boolean))];
  const out = {
    emails: uniq([...(prev.emails || []), ...(sg.emails || [])]).slice(-12),
    phones: [...new Set([...(prev.phones || []), ...(sg.phones || [])].map(digits).filter((d) => d.length >= 7))].slice(-12),
    names: uniq([...(prev.names || []), ...(sg.names || [])]).slice(-12),
    files: uniq([...(prev.files || []), ...(sg.files || [])]).slice(-12),
    profileUrl: uniq([...(prev.profileUrl || []), ...(sg.profileUrl || [])]).slice(-4)
  };
  await S.set({ ["sig:" + tid]: out });
}
function digits(s) { return String(s || "").replace(/\D/g, ""); }
function nameTokens(n) { return String(n || "").toLowerCase().replace(/\(sample\)/g, "").split(/[^a-z]+/).filter((w) => w.length >= 3); }
/* Does the signed-in job-site account plausibly belong to this client? Seven applications went out from the wrong
   LinkedIn account (#21). Lenient on purpose - a false "no" holds back a real application - so initials count
   ("D Sample" = "Danwantari Sample"), titles and credentials are ignored, and first/last may be swapped.
   true = plausible, false = clearly someone else, null = nothing to compare (non-Latin script, empty). */
const NAME_NOISE = /^(mr|mrs|ms|miss|dr|prof|er|ca|cs|mba|phd|pmp|cfa|jr|sr|ii|iii)$/;
function personTokens(n) {
  let s = String(n || "");
  try { s = s.normalize("NFD").replace(/[̀-ͯ]/g, ""); } catch (e) {}
  s = s.toLowerCase().replace(/\(sample\)/g, " ").replace(/\([^)]*\)/g, " ").split(/[,|]/)[0];
  return s.split(/[^a-z]+/).filter((w) => w && !NAME_NOISE.test(w));
}
function namesPlausiblyMatch(account, client) {
  const A = personTokens(account), C = personTokens(client);
  if (!A.length || !C.length) return null;
  const compat = (x, y) => x === y || (x.length === 1 && y[0] === x) || (y.length === 1 && x[0] === y);
  const lastOk = (A.length < 2 || C.length < 2) || compat(A[A.length - 1], C[C.length - 1]);
  if (compat(A[0], C[0]) && lastOk) return true;
  if (A.length >= 2 && C.length >= 2 && compat(A[0], C[C.length - 1]) && compat(A[A.length - 1], C[0])) return true;
  return false;
}
function accountNameOf(meta) {
  meta = meta || {};
  return String(meta.accountName || String(meta.account || "").replace(/^(linkedin|naukri) account:\s*/i, "") || "").trim();
}
function escHtml(s) { return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }
/* LinkedIn only: whose account is the application going out from, against the client it will be filed under */
function linkedinAccountCheck(url, meta, clientName) {
  let host = "";
  try { host = new URL(url).hostname; } catch (e) {}
  if (!/(^|\.)linkedin\.com$/i.test(host)) return { applies: false };
  const acc = accountNameOf(meta);
  if (!acc) return { applies: true, notRead: true };
  if (!clientName) return { applies: true, account: acc, clientUnknown: true };
  const m = namesPlausiblyMatch(acc, clientName);
  if (m === false) return { applies: true, account: acc, client: clientName, mismatch: true,
    text: "Signed in to LinkedIn as " + escHtml(acc) + ", but the client picked is " + escHtml(clientName) + " — nothing was filed. Switch to " + escHtml(clientName) + "'s LinkedIn account or pick the right client." };
  return { applies: true, account: acc, client: clientName, match: m === true };
}
function matchClient(signals, profs) {
  signals = signals || {};
  const emails = (signals.emails || []).map((e) => String(e).toLowerCase().trim());
  const phones = (signals.phones || []).map(digits).filter((d) => d.length >= 7);
  const names = (signals.names || []).map((n) => String(n).toLowerCase());
  const files = (signals.files || []).map((f) => String(f).toLowerCase());
  const scores = [];
  for (const cid of Object.keys(profs || {})) {
    const p = profs[cid]; let sc = 0; const why = [];
    const pe = String(p.email || "").toLowerCase().trim();
    if (pe && emails.indexOf(pe) !== -1) { sc += 5; why.push("email"); }
    const pp = digits(p.phone);
    if (pp.length >= 7 && phones.some((d) => d.slice(-10) === pp.slice(-10))) { sc += 5; why.push("phone"); }
    const toks = nameTokens(p.name);
    let nameDone = false;
    for (const n of names) {
      const hit = toks.filter((t) => n.indexOf(t) !== -1);
      if (toks.length >= 2 && hit.length === toks.length) { sc += 4; why.push("full name"); nameDone = true; break; }
      else if (hit.length >= 2) { sc += 3; why.push("name"); nameDone = true; break; }
      else if (hit.length === 1 && !nameDone) { sc += 1; }  // one first name is a hint, never proof
    }
    for (const f of files) {
      const hit = toks.filter((t) => f.indexOf(t) !== -1);
      if (hit.length >= 2) { sc += 3; why.push("resume file name"); break; }
      else if (hit.length === 1) { sc += 2; why.push("resume file name"); break; }
    }
    if (sc) scores.push({ id: cid, name: p.name, score: sc, why });
  }
  scores.sort((a, b) => b.score - a.score);
  const all = scores.map((s) => ({ id: s.id, name: s.name, score: s.score }));
  if (!scores.length) return { status: "none", candidates: [], all: [] };
  const top = scores[0], second = scores[1];
  const cands = scores.slice(0, 3).map((s) => ({ id: s.id, name: s.name, score: s.score }));
  if (top.score >= 4 && (!second || top.score - second.score >= 2)) return { status: "auto", clientId: top.id, name: top.name, why: top.why, candidates: cands, all };
  return { status: "unsure", candidates: cands, all };
}
async function attribution(tabId, signals, profsIn) {
  if (signals) await setSig(tabId, signals);
  const sig = signals || (await sget("sig:" + tabId, null));
  const profs = profsIn || await identities();
  const m = sig ? matchClient(sig, profs) : { status: "none", candidates: [] };
  return { match: m, manual: await lget("clientId", "") };
}
/* Is the pick really stale? Only when a fresh load of the client list SUCCEEDED, is non-empty, and lacks the id.
   A server that is down, a 401/502 or a restarted worker gives {} - that says nothing about the pick, and wiping it
   then filed the next application under nobody. In fast mode (the capture path) the list is never refetched, so
   nothing is concluded: the pick stands. */
async function pickNameOrStale(id, profs, fast) {
  let nm = (profs[id] || {}).name || "";
  if (nm || fast) return { name: nm, stale: false };
  let fresh = {};
  try { identCache = { t: 0, data: null }; fresh = (await identities()) || {}; } catch (e) { fresh = {}; }
  nm = (fresh[id] || {}).name || "";
  const stale = !nm && identLastOk && Object.keys(fresh).length > 0 && !fresh[id];
  return { name: nm, stale: stale };
}
async function effectiveClient(tabId, opts) {
  const fast = !!(opts && opts.fast);
  const ac = await acct();
  if (ac && !ac.consultant) return { id: ac.id, source: "signed-in", name: ac.name, candidates: [] };
  const profs = fast ? await identitiesFast() : await identities();
  const a = await attribution(tabId, null, profs);
  /* consultant: the client picked in the popup ("Working on client") wins, no matching. Matching is the fallback. */
  if (ac && ac.consultant && a.manual) {
    const pk = await pickNameOrStale(a.manual, profs, fast);
    const pickName = pk.name;
    if (pk.stale) {
      await L.set({ clientId: "" });
      await elog("warn", "the picked client is not on the client list", a.manual + " was cleared; pick the client again");
      return { id: "", source: "stale-pick", name: "", consultant: true, staleId: a.manual, candidates: a.match.candidates };
    }
    /* Consultants apply from the client's own job-site account, so the email/phone on the form are that
       client's. When the form names a different client by contact details and says nothing for the picked
       one, the form wins: the capture is filed under the client on the form, with a note that the pick
       was overridden, instead of landing on the wrong client's dashboard. */
    const pickScore = ((a.match.all || []).find((s) => s.id === a.manual) || {}).score || 0;
    const topScore = ((a.match.all || [])[0] || {}).score || 0;
    /* only a contact-detail match counts as evidence against the pick (email or phone = 5, a name or a
       resume file name alone = 1-4): a stray "referred by" name field must not interrupt every capture */
    if (a.match.status === "auto" && a.match.clientId !== a.manual && pickScore === 0 && topScore >= 5) {
      await elog("warn", "form details overrode the picked client", (a.match.name || a.match.clientId) + " on the form, " + (pickName || a.manual) + " picked");
      return { id: a.match.clientId, source: "auto", name: a.match.name, consultant: true,
               why: "the form's email/phone belong to " + (a.match.name || a.match.clientId) + " (" + (pickName || a.manual) + " was picked)",
               overrodePick: a.manual, candidates: a.match.candidates };
    }
    return { id: a.manual, source: "picked", name: pickName, consultant: true, candidates: a.match.candidates };
  }
  if (a.match.status === "auto") {
    if (a.manual && a.manual !== a.match.clientId) await elog("warn", "auto-detect overrode the picked client", (profs[a.match.clientId] || {}).name + " won over the manual pick");
    return { id: a.match.clientId, source: "auto", name: a.match.name, why: a.match.why, candidates: a.match.candidates };
  }
  if (a.manual) {
    /* The picked id has to become a person's name, and the name has to come from the server's own client list.
       The list is cached for a minute, so it is refetched once before anything is concluded. If the id is still
       not in it, the pick is stale - a client deleted since, or a pick made against another server - and filing
       against it would put an application on a record that does not exist. Clear it and ask, rather than showing
       the extension's own bookkeeping in the pill. Only a list that actually loaded can say "not on it". */
    const pk2 = await pickNameOrStale(a.manual, profs, fast);
    const nm = pk2.name;
    if (pk2.stale) {
      await L.set({ clientId: "" });
      await elog("warn", "the picked client is not on the client list", a.manual + " was cleared; pick the client again");
      return { id: "", source: "stale-pick", name: "", consultant: true, staleId: a.manual, candidates: a.match.candidates };
    }
    return { id: a.manual, source: "picked", name: nm, candidates: a.match.candidates };
  }
  return { id: "", source: a.match.status === "unsure" ? "unsure" : "none", name: "", candidates: a.match.candidates };
}
function initialsOf(name, id) {
  if (!name) return (id || "?").slice(0, 2).toUpperCase();
  const parts = name.trim().split(/\s+/);
  return (parts[0][0] + (parts[1] ? parts[1][0] : "")).toUpperCase();
}
/* A saved sign-in dies when it expires or when the staff password is changed: every capture then comes
   back 401. That has to be visible without opening anything, so the toolbar icon stays red until a save
   succeeds, and the page says so before the person applies rather than after. */
async function setAuthProblem(on, why) {
  const cur = await lget("authProblem", null);
  if (on) {
    if (!cur || !cur.on) {
      await elog("error", "extension signed out", String(why || "").slice(0, 200));
      await L.set({ authNoticeOff: false });   // a new problem may speak again after an earlier dismissal
    }
    /* the token tail is stored with the flag, so a 401 for an old token can be told apart from a 401 for
       the token the extension holds now: only the second one means "you are signed out" today */
    const tk = ((await cfg()).token || "").slice(-8);
    /* and the refused credential is dropped from storage, wherever it is kept: a token the server has already
       refused is not something to hold on to, and leaving it there is how the next capture retries a dead one.
       A fresh sign-in writes a new token; the identity (name, client) stays so the pill can still say who it was. */
    if (tk) {
      const acct0 = await lget("acct", null);
      if (acct0 && acct0.token && String(acct0.token).slice(-8) === tk) {
        const a = Object.assign({}, acct0); delete a.token; await L.set({ acct: a });
      }
      const plain = await lget("token", "");
      if (plain && String(plain).slice(-8) === tk) await L.set({ token: "" });
    }
    await L.set({ authProblem: { on: true, why: String(why || "Sign in again on the dashboard."), at: Date.now(), tok: tk } });
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#e44126" });
  } else {
    if (cur && cur.on) await elog("info", "extension signed in again", "the red badge is cleared");
    await L.set({ authProblem: { on: false } });
    await updateBadge();
  }
}
/* A token the server has refused stays refused. Sending it again is not a retry, it is a guaranteed 401 with the
   person's application sitting behind it, so the extension asks for a fresh sign-in first and otherwise fails
   cleanly with the ask instead of posting the dead token one more time. */
async function tokenRefused() {
  const ap = (await lget("authProblem", null)) || {};
  if (!ap.on) return false;
  const tail = String((await cfg()).token || "").slice(-8);
  return !tail || tail === String(ap.tok || "");
}
/* Renewing the extension's own sign-in, without a dashboard tab and without a password.
   The server minted a long-lived refresh credential when the extension signed in; this trades it for a fresh
   access token. It is not a session - it opens nothing by itself and the server stores only its hash - and it is
   scoped to the one account, revocable from the staff page without touching that person's web session.
   A refused refresh is refused once: the credential is dropped and the person is asked for a sign-in in words,
   because retrying a dead credential is what turns an expired session into a loop. */
async function refreshSignIn() {
  const acct = (await lget("acct", null)) || {};
  const ref = String(acct.refresh || "");
  if (!ref) return false;
  const c = await cfg();
  if (!c.url) return false;
  try {
    const r = await api("/api/ext/refresh", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh: ref }) });
    const j = await r.json().catch(() => null);
    if (!r.ok || !j || !j.token) {
      const why = String((j && j.error) || ("the server answered " + r.status));
      await elog("warn", "the extension's refresh credential was refused", why);
      const a2 = Object.assign({}, acct); delete a2.refresh;
      await L.set({ acct: a2 });
      return false;
    }
    await L.set({ token: j.token, authProblem: { on: false },
      acct: Object.assign({}, acct, { token: j.token, clientId: j.clientId || acct.clientId, name: j.name || acct.name }) });
    identCache = { t: 0, data: null };
    await elog("info", "extension renewed its own sign-in", "no dashboard tab was needed");
    await updateBadge();
    return true;
  } catch (e) {
    return false;
  }
}
async function checkAuth(force) {
  const c = await cfg();
  if (!c.token) {
    await setAuthProblem(true, "No sign-in is saved. Sign in on the dashboard and anything already applied for sends itself.");
    return true;
  }
  const last = await sget("authChecked", 0);
  if (!force && Date.now() - last < 300000) return !!((await lget("authProblem", {})) || {}).on;
  await S.set({ authChecked: Date.now() });
  try {
    /* Any signed-in role answers /api/p/whoami. The staff-only endpoint used before refused a consultant with a
       403, and 403 was read as "the sign-in is dead": every consultant was signed out by their own health check.
       Only a 401 means the token itself is no longer good. */
    const r = await api("/api/p/whoami", { method: "GET" });
    if (r.status === 401) {
      await setAuthProblem(true, "The saved sign-in is no longer valid (it expires, or the password changed). Sign in again in the extension; applications already applied for send themselves.");
      return true;
    }
    if (r.ok || r.status === 403) await setAuthProblem(false);
  } catch (e) { /* the server may be asleep: not a sign-in problem */ }
  return !!((await lget("authProblem", {})) || {}).on;
}
async function updateBadge() {
  const ap = await lget("authProblem", null);
  if (ap && ap.on) {
    chrome.action.setBadgeText({ text: "!" });
    chrome.action.setBadgeBackgroundColor({ color: "#e44126" });
    return;
  }
  const ci = await clientInfo();
  chrome.action.setBadgeText({ text: ci.initials });
  chrome.action.setBadgeBackgroundColor({ color: ci.id === "unassigned" ? "#b3261e" : "#1c7a4d" });
}
chrome.runtime.onStartup.addListener(function () { checkAuth(true).then(function () { flushQueue(); }); });
chrome.runtime.onInstalled.addListener(function () { checkAuth(true).then(function () { flushQueue(); }); });
/* An address kept from an install made for the old site sent the username and password there, and the answer was
   "Those credentials do not match an account". A signed-out extension forgets it and uses its own address. The old
   host is written in two parts so the download's address rewrite leaves it alone. */
const OLD_SITE = "https://yaxis-status" + ".onrender.com";
async function dropOldAddress() {
  const o = await L.get(["backendUrl", "acct"]);
  if (String(o.backendUrl || "").replace(/\/+$/, "") !== OLD_SITE || DEFAULT_API === OLD_SITE) return;
  if (o.acct && o.acct.token) return;
  await L.remove("backendUrl");
}
dropOldAddress().catch(() => {});
chrome.storage.onChanged.addListener(function (changes, area) {
  if (area !== "local") return;
  if (changes.clientId) updateBadge();
  if (changes.acct) {
    const a = changes.acct.newValue;
    if (a && a.token) setAuthProblem(false); else setAuthProblem(true, "Signed out on the extension. Sign in on the dashboard.");
    flushQueue();   // signed in again: send whatever was waiting
  }
});

/* Snapshots are kept per frame (a form inside an iframe has its own frame id) and cleared when the tab
   moves to another job, so one application can never inherit another one's answers. */
function snapKey(tid, frameId) { return "snap:" + tid + (frameId ? ":" + frameId : ""); }
async function allSnaps(tid) {
  let all = {};
  try { all = (await S.get(null)) || {}; } catch (e) { all = {}; }
  return Object.keys(all)
    .filter((k) => k === "snap:" + tid || k.indexOf("snap:" + tid + ":") === 0)
    .map((k) => ({ key: k, s: all[k] }))
    .filter((x) => x.s && typeof x.s === "object");
}
async function clearSnaps(tid) {
  const keys = (await allSnaps(tid)).map((x) => x.key);
  for (const k of keys) await S.remove(k);
}
function jobKeyOf(job) { return (job && ((job.meta || {}).jobId || job.url)) || ""; }
async function intentSnap(tid) {
  const list = (await allSnaps(tid)).filter((x) => x.s.intentAt);
  return list.sort((a, b) => (b.s.intentTime || 0) - (a.s.intentTime || 0))[0] || null;
}

/* Re-taking the extension's own sign-in.
   A person should not have to go to Setup because a session lapsed. Any open dashboard tab is already signed in,
   so it can hand the extension a fresh extension token for whoever is signed in there (client or staff). The
   page never holds the token: it goes page -> content script -> here -> the extension's own storage. */
async function askSiteForToken() {
  const c = await cfg();
  let origin = "";
  try { origin = new URL(c.url).origin; } catch (e) { return false; }
  let tabs = [];
  try { tabs = await chrome.tabs.query({ url: origin + "/*" }); } catch (e) { return false; }
  const before = (await cfg()).token;
  for (const t of tabs) {
    try {
      const r = await chrome.tabs.sendMessage(t.id, { type: "wantSiteToken" });
      if (r && r.ok) {
        /* the content script acknowledges at once and the page's answer lands a moment later, so success is not
           the acknowledgement: it is the stored token actually changing. Anything else and we would retry a save
           with the same refused token and call it a retry. */
        for (let i = 0; i < 16; i++) {
          await new Promise((res) => setTimeout(res, 250));
          const o = await L.get(["token", "acct"]);
          const top = o.token || "", acc = o.acct || {};
          if (top && acc.token !== top) await L.set({ acct: Object.assign({}, acc, { token: top }) });
          const now = (await cfg()).token;
          if (now && now !== before) {
            await elog("info", "extension took a fresh sign-in from an open dashboard tab");
            return true;
          }
        }
        return false;
      }
    } catch (e) {}
  }
  return false;
}

/* The client's base resume, as the profile holds it: one file, one source of truth. The extension never keeps a
   copy - it asks the server for the file the record calls the base resume, at the moment a form asks for one, and
   reports the name and hash it actually put in the form so the capture proves which file went to which employer. */
async function baseResumeFor() {
  const c = await cfg();
  if (!c.token) return { ok: false, error: "not signed in" };
  try {
    /* a consultant applies for a client: name the client so the server can hand over that client's base resume */
    const cid = await clientId();
    const qs = cid && cid !== "unassigned" ? "?client=" + encodeURIComponent(cid) : "";
    const r = await fetch(c.url + "/api/ext/base-resume/file" + qs, { headers: { Authorization: "Bearer " + c.token }, cache: "no-store" });
    if (r.status === 404) return { ok: false, error: "no base resume on file" };
    if (!r.ok) return { ok: false, error: "the server refused the base resume (" + r.status + ")" };
    const buf = await r.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let b64 = "";
    for (let i = 0; i < bytes.length; i += 0x8000) b64 += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    const dig = await crypto.subtle.digest("SHA-256", buf);
    const sha = Array.prototype.map.call(new Uint8Array(dig), (b) => ("0" + b.toString(16)).slice(-2)).join("");
    const cd = r.headers.get("Content-Disposition") || "";
    const m = /filename="([^"]+)"/i.exec(cd);
    return { ok: true, name: (m ? m[1] : "base-resume.pdf"), b64: btoa(b64), sha256: sha, size: bytes.length };
  } catch (e) {
    return { ok: false, error: "could not reach the server for the base resume" };
  }
}

/* The duplicate claim (item 3): an in-memory map in the worker, mirrored to session storage for a restarted worker.
   Check-and-set happens in one synchronous step, so two messages racing through the worker cannot both claim. */
const DUP_MS = 30000, DUP_TAB_MS = 15000;
var dupMem = {}, dupLoaded = null;
function dupLoad() {
  if (!dupLoaded) dupLoaded = S.get("dupGuard").then((o) => {
    const d = (o && o.dupGuard) || {};
    Object.keys(d).forEach((k) => { if (!(k in dupMem) || dupMem[k] < d[k]) dupMem[k] = d[k]; });
  }).catch(() => {});
  return dupLoaded;
}
/* the site an address belongs to. Endings with two parts count as one: with "co.uk" taken as the site, a job read on
   one British portal was handed to an application on another */
function siteOfHost(h) {
  const p = String(h || "").toLowerCase().split(".");
  return p.slice(/^(co|com|ac|gov|org|net|go|or|ne|edu)$/.test(p[p.length - 2] || "") && (p[p.length - 1] || "").length === 2 ? -3 : -2).join(".");
}
function postingKey(url, meta) {
  meta = meta || {};
  let host = "", path = "";
  try { const x = new URL(url); host = x.hostname.replace(/^www\./i, "").toLowerCase(); path = x.pathname.replace(/\/+$/, "").toLowerCase(); }
  catch (e) { path = String(url || "").split(/[?#]/)[0].toLowerCase(); }
  const site = siteOfHost(host);
  const jid = String(meta.jobId || "").trim().toLowerCase();
  if (jid) return "job:" + site + ":" + jid;
  return "url:" + host + path + "|role:" + String(meta.jobTitle || "").replace(/\s+/g, " ").trim().toLowerCase();
}
function dupKeyOf(cid, url, meta) { return "cap:" + String(cid || "unassigned") + "|" + postingKey(url, meta); }
function dupClaim(keys) {
  const now = Date.now();
  const win = (k) => (k.indexOf("tab:") === 0 ? DUP_TAB_MS : DUP_MS);
  Object.keys(dupMem).forEach((k) => { if (now - dupMem[k] >= win(k)) delete dupMem[k]; });
  if (keys.some((k) => dupMem[k] && now - dupMem[k] < win(k))) return null;
  keys.forEach((k) => { dupMem[k] = now; });
  S.set({ dupGuard: Object.assign({}, dupMem) }).catch(() => {});
  return keys;
}
/* a capture that could not be sent is queued, never lost; its claim is let go so a later confirmation is not dropped */
function dupRelease(keys) {
  (keys || []).forEach((k) => { delete dupMem[k]; });
  S.set({ dupGuard: Object.assign({}, dupMem) }).catch(() => {});
}
/* the browser's memory of a resume answer is per client and site (item 9). Old per-site keys are ignored: asking
   again is safer than applying one client's answer to another client. */
function resumeKeyFor(cid, host) { return "resumeChoice:" + String(cid || "") + "|" + String(host || ""); }
/* Who does this token belong to? /api/ext/me answers clients and consultants; a staff token gets 401 there, so
   /api/p/whoami (any role) is asked next. Anything unclear is refused rather than guessed. */
async function tokenRole(baseUrl, token) {
  const get = async (path) => {
    const ctl = typeof AbortController === "function" ? new AbortController() : null;
    const t = ctl ? setTimeout(() => { try { ctl.abort(); } catch (e) {} }, 20000) : null;
    try {
      const r = await fetch(baseUrl + path, { headers: { Authorization: "Bearer " + token }, cache: "no-store", signal: ctl ? ctl.signal : undefined });
      const j = await r.json().catch(() => ({}));
      return { status: r.status, ok: r.ok, j: j || {} };
    } finally { if (t) clearTimeout(t); }
  };
  try {
    const me = await get("/api/ext/me");
    if (me.ok && me.j.consultant) return { ok: true, consultant: true, name: me.j.name || "" };
    if (me.ok && me.j.clientId && me.j.clientId !== "unassigned") return { ok: true, consultant: false, clientId: String(me.j.clientId), name: me.j.name || "", resumeConsent: !!me.j.resumeConsent };
    const w = await get("/api/p/whoami");
    if (!w.ok) return { ok: false, error: "the server did not accept this sign-in (" + w.status + ")" };
    const role = String(w.j.role || "").toLowerCase();
    if (role === "staff" || role === "consultant" || role === "admin") return { ok: true, consultant: true, name: "" };
    if (role === "client" && w.j.username) return { ok: true, consultant: false, clientId: String(w.j.username), name: "" };
    return { ok: false, error: "the server did not say whose sign-in this is" };
  } catch (e) { return { ok: false, error: "could not reach the server to check this sign-in" }; }
}
function otherJob(job, pageMeta) {
  const a = String(((job && job.meta) || {}).jobId || ""), b = String((pageMeta || {}).jobId || "");
  return !!(a && b && a !== b);
}
/* The logo as one small PNG (128 x 128, the picture fitted inside), or "" when it cannot be read. Fetched here, in the
   person's own browser, without their cookies, from the address the job page gave. Never a reason to delay or lose an
   application: it gives up after four seconds. */
function logoFetchable(u) {
  try {
    const x = new URL(u), h = x.hostname;
    return x.protocol === "https:" && h.indexOf(".") > 0 && !/^[\d.]+$/.test(h) && h.indexOf(":") === -1 && !/\.(local|internal|localhost|lan)$/i.test(h);
  } catch (e) { return false; }
}
async function logoData(u) {
  if (!u || !logoFetchable(u)) return "";
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), 4000);
  try {
    const r = await fetch(u, { credentials: "omit", referrerPolicy: "no-referrer", signal: ctl.signal });
    if (!r.ok || !logoFetchable(r.url || u) || !/^image\//i.test(r.headers.get("content-type") || "")) return "";
    const bl = await r.blob();
    if (bl.size > 2 * 1024 * 1024) return "";
    const bm = await createImageBitmap(bl);
    if (bm.width < 24 || bm.height < 24) return "";
    const k = Math.min(128 / bm.width, 128 / bm.height), w = bm.width * k, h = bm.height * k;
    const cv = new OffscreenCanvas(128, 128);
    cv.getContext("2d").drawImage(bm, (128 - w) / 2, (128 - h) / 2, w, h);
    const a = new Uint8Array(await (await cv.convertToBlob({ type: "image/png" })).arrayBuffer());
    let s = "";
    for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode.apply(null, a.subarray(i, i + 8192));
    return "data:image/png;base64," + btoa(s);
  } catch (e) { return ""; } finally { clearTimeout(t); }
}

async function capture(tab, trigger, page, opts) {
  opts = opts || {};
  const tid = tab.id, startedAt = Date.now();
  page = page || {};
  /* (the old per-tab "lastCap" check compared page.meta.jobTitle with the filed body.meta.jobTitle, which never
     matched on Easy Apply, and was written only after the POST: replaced by the per-browser claim further down) */
  /* any real capture settles a pending submit: the "unconfirmed" fallback must not fire after it */
  if (!opts.unconfirmed) await pendingSettle(tid);
  await S.remove("applyOpen:" + tid);
  if (!opts.unconfirmed) clearMiss(tid);
  const early = earlyShots[tid] && Date.now() - earlyShots[tid].at < 120000 ? earlyShots[tid] : null;
  delete earlyShots[tid];
  if (!opts.unconfirmed) { const ps = await sget("snap:" + tid, null); if (ps && ps.intentAt) await S.set({ ["snap:" + tid]: Object.assign({}, ps, { intentAt: 0 }) }); }
  /* read now, before anything slow: the next application may start while this one is being filed */
  const snaps = opts.snaps || await allSnaps(tid);
  /* a hand capture (Alt+Shift+C, popup, blocked-site button) reads the form now: identify the client from it */
  if (page && page.signals) await setSig(tid, page.signals);
  /* fast: the screenshot must not wait minutes on a client list from a server that is down (item 2) */
  const eff = await effectiveClient(tid, { fast: true });
  const ci = { id: eff.id || "unassigned", name: eff.name, initials: initialsOf(eff.name, eff.id) };
  const cid = ci.id;
  /* #21/#22: on LinkedIn, the account the application went out from has to be the client's. Checked before the
     screenshot and before anything is filed; a clear mismatch files nothing and says so on the page. */
  const lic = linkedinAccountCheck(page.url || tab.url, page.meta, (cid !== "unassigned" && eff.name) ? eff.name : "");
  if (lic.mismatch) {
    ui(tid, "account", lic.text);
    await elog("error", "not filed: the LinkedIn account is not the client's", lic.account + " signed in, " + lic.client + " picked");
    rtrace(tid, "capture refused", "LinkedIn account " + lic.account + " is not " + lic.client);
    await note({ client: lic.client, time: new Date().toISOString(), title: page.title || tab.title, trigger: trigger, status: "not filed - LinkedIn account is " + lic.account });
    return;
  }
  const host = (() => { try { return new URL(tab.url).hostname; } catch (e) { return ""; } })();
  const blocked = (await lget("blockedHosts", DEFAULT_BLOCKED)).some((b) => host === b || host.endsWith("." + b));
  if (blocked && trigger === "auto") {
    ui(tid, "blocked", "This site does not allow automatic capture. Your application was submitted. Capture the confirmation yourself so your consultant has proof.");
    await note({ client: ci.name || ci.id, time: new Date().toISOString(), title: tab.title, trigger: "blocked", status: "waiting for manual capture" });
    chrome.action.setBadgeText({ text: "!", tabId: tid }); chrome.action.setBadgeBackgroundColor({ color: "#e44126" });
    return;
  }
  if (eff.source === "unsure") {
    ui(tid, "confirm", "I can't tell which client this application is for. Tap a name to file it right:", eff.candidates || []);
  } else if (eff.overrodePick) {
    await elog("info", "filed under the client on the form", eff.why || "");
  } else if (eff.source === "none") {
    ui(tid, "error", "Could not identify the client from the form. Filing under unassigned - pick the client in the extension to fix it.");
  }
  const intentOwner = snaps.filter((x) => x.s.intentAt).sort((a, b) => (b.s.intentTime || 0) - (a.s.intentTime || 0))[0] || null;
  const snap = (intentOwner && intentOwner.s) || (snaps[0] && snaps[0].s) || { fields: [], files: [] };
  /* the page and an iframe on it can both see the same thank-you: file the first, ignore the echo */
  if (trigger === "auto" && !opts.unconfirmed) {
    const lastAt = await sget("capAt:" + tid, 0);
    if (Date.now() - lastAt < 15000) { await elog("info", "confirmation echo ignored", "another frame of this tab filed this application a moment ago"); return; }
  }
  /* the answers from every frame of this application, not only the frame the click happened in */
  let fields = [];
  snaps.forEach((x) => { fields = merge(fields, x.s.fields); });
  fields = merge(fields, page.fields);
  if (snap.intentFields && snap.intentFields.length) {
    let submitted = snap.intentFields;                                  // the submitted answers win
    snaps.forEach((x) => { if (x.s !== snap) submitted = merge(x.s.fields, submitted); });
    fields = submitted;
  }
  const chat = (page.fields || []).filter((f) => f.type === "chat");           // chatbot answers live only in the page
  if (chat.length) fields = merge(fields, chat);
  const resumeFile = (page.files && page.files[0]) || ((snaps.find((x) => x.s.files && x.s.files.length) || { s: { files: [] } }).s.files[0] || "");
  const resume = (snaps.find((x) => x.s.resume) || { s: {} }).s.resume || null;   // {name, sha256, size, dataB64?} - copy only when the client's consent is on
  /* the job page seen in this tab; the last job seen anywhere only if it is on the same site and recent
     (never attach a LinkedIn job to a Naukri application) */
  let job = await sget("job:" + tid, null);
  if (!job) {
    const lj = await lget("lastJob", null);
    const siteOf = (u) => { try { return siteOfHost(new URL(u).hostname); } catch (e) { return ""; } };
    if (lj && siteOf(lj.url) === siteOf(page.url || tab.url) && lj.at && Date.now() - lj.at < 2 * 3600 * 1000) job = lj;
  }
  /* two job ids that differ are two jobs: the one seen earlier in this tab gives nothing to this application, not its
     role and not its ad */
  if (otherJob(job, page.meta)) job = null;
  const jm = (job && job.meta) || {}, pm = page.meta || {};
  const meta = {
    jobTitle: jm.jobTitle || pm.jobTitle || "", company: jm.company || pm.company || "",
    location: jm.location || pm.location || "", jobId: pm.jobId || jm.jobId || "",
    reference: pm.reference || jm.reference || "", confirmationText: pm.confirmationText || ""
  };
  /* the job page's own reading of the ad wins over the confirmation page's */
  const sf = (jm.sf && Object.keys(jm.sf).length) ? jm.sf : (pm.sf && Object.keys(pm.sf).length ? pm.sf : null);
  if (sf) meta.sf = sf;
  /* whose job-site account it went out from (#21): read on the page, checked above, kept on the record */
  if (pm.account) meta.account = String(pm.account).slice(0, 120);
  if (accountNameOf(pm)) meta.accountName = accountNameOf(pm).slice(0, 80);
  if (lic.applies && lic.notRead) meta.accountNotRead = true;
  if (lic.applies && lic.clientUnknown) meta.accountClientUnknown = true;
  /* One row per application, per BROWSER (not per tab): a confirmation fires in every frame and again on a
     re-render. Keyed on client + posting (job id, else the normalised address and role) - the same fields on both
     sides - and claimed synchronously before the screenshot and the POST, so two frames cannot both pass. */
  let claimed = null;
  if (trigger === "auto" && !opts.reauthed) {
    await dupLoad();
    const keys = [dupKeyOf(cid, page.url || tab.url, meta)];
    if (!opts.unconfirmed) keys.push("tab:" + tid);     /* the frame echo on this tab, 15 s */
    claimed = dupClaim(keys);
    if (!claimed) {
      rtrace(tid, "capture skipped", "same application already being filed");
      await elog("info", "confirmation echo ignored", "this application was filed a moment ago (another frame or a re-render)");
      return;
    }
  }
  let shot = "", shotNote = "";
  /* captureVisibleTab shoots whatever is on screen. If the person switched tabs (or, for the
     unconfirmed fallback, the tab moved to another site), a screenshot would be proof of the
     wrong page: file without one instead, and say why. */
  let fresh = tab;
  try { fresh = await chrome.tabs.get(tid); } catch (e) {}
  const freshHost = (() => { try { return new URL(fresh.url).hostname; } catch (e) { return ""; } })();
  const pageHost = (() => { try { return new URL(page.url || tab.url).hostname; } catch (e) { return ""; } })();
  if (!fresh.active && !early && !opts.closed) {
    /* the person moved to another tab: give it a few seconds; after that the capture is saved without
       the picture right away and the screenshot is attached when the tab is shown again */
    for (let i = 0; i < 6 && !fresh.active; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try { fresh = await chrome.tabs.get(tid); } catch (e) { break; }   // tab closed
    }
  }
  if (opts.unconfirmed && !fresh.active && !opts.closed) {
    /* nothing else proves this one: bring the tab forward so the screenshot can be taken */
    try { await chrome.tabs.update(tid, { active: true }); await new Promise((r) => setTimeout(r, 800)); fresh = await chrome.tabs.get(tid); } catch (e) {}
  }
  const freshHost2 = (() => { try { return new URL(fresh.url).hostname; } catch (e) { return ""; } })();
  let shotLater = false;
  let fullShot = "";
  const useEarly = () => { shot = early.shot; page.shotRegion = early.region; };
  if (opts.closed) { if (early) useEarly(); else shotNote = "no screenshot: the tab was closed right after the submit"; }
  else if (!fresh.active && early) useEarly();      /* the picture taken the moment the site confirmed */
  else if (!fresh.active) { shotNote = "screenshot pending: the tab was not on screen; it is added when the tab is shown again"; shotLater = true; }
  else if (pageHost && freshHost2 !== pageHost) shotNote = "no screenshot: the tab had moved to another site";
  if (!shotNote && !shot) try {
    await new Promise((r) => setTimeout(r, 500));
    /* frame the confirmation again now, in the page's top frame: the crop must match the picture, not the moment the
       confirmation first appeared */
    try {
      const fr = await chrome.tabs.sendMessage(fresh.id, { type: "reframe" }, { frameId: 0 });
      if (fr && fr.found) { page.shotRegion = fr; await new Promise((r) => setTimeout(r, 120)); }
      /* the message has gone from the page (a toast lasts a second or two): the picture taken while it showed is the
         proof, not a picture of the page after it */
      else if (early && early.region && early.region.found) useEarly();
    } catch (e) { /* no content script answered: keep the first framing */ }
    if (!shot) shot = await ownUIShot(fresh);
    /* a shot taken while the confirmation is still painting comes out nearly blank; one retry fixes it */
    if (!shot || shot.length < 20000) {
      await new Promise((r) => setTimeout(r, 800));
      try {
        const s2 = await ownUIShot(fresh);
        if (s2 && s2.length > (shot ? shot.length : 0)) shot = s2;
      } catch (e2) {}
    }
  } catch (e) {
    /* never lose the application because of the picture: save everything else, try the shot later */
    if (early) useEarly();
    else shotNote = "screenshot refused by Chrome (" + String(e.message || e).slice(0, 80) + "); it is added when the tab is shown again";
    shotLater = !shot;
  }
  /* framed after all: the note that nothing carried the wording is no longer true */
  if (shot && page.shotRegion && page.shotRegion.found) page.proofBlocked = String(page.proofBlocked || "").replace(/(; )?no element on this page carried the confirmation wording/, "");
  /* which strategy produced the stored proof: the confirmation element, or the viewport when the element
     could not be framed. Recorded on the capture so nobody has to guess what the picture is of. */
  let shotStrategy = "";
  if (shot) {
    const rg = page.shotRegion || null;
    if (rg && rg.found) {
      fullShot = shot;   /* the whole page stays as the second image behind the receipt */
      const cropped = await cropToRegion(shot, rg);
      if (cropped && cropped.url) { shot = cropped.url; shotStrategy = (rg.spansHeader ? "the job header down to the confirmation" : "the confirmation element") + ": " + rg.name + " (" + rg.rule + " rule)" + (cropped.widened ? ", with the page around it kept so the proof is readable" : ""); }
      else shotStrategy = "the viewport: the confirmation element could not be framed (" + rg.rule + " rule)";
    } else if (rg) shotStrategy = "the viewport: no element on this page carried the confirmation wording (" + rg.rule + " rule)";
    else shotStrategy = "the viewport: no per-site rule applied";
    /* an advert can still land after every wait: the picture is kept, and it says so, so nobody reads the ad as
       part of the application */
    try {
      const av = await chrome.tabs.sendMessage(tab.id, { type: "advertOverlay" });
      if (av && av.on) shotStrategy += " - an advert was on screen when this was taken";
    } catch (e) { /* no content script: nothing to ask */ }
  }
  /* read before the caption block, because the caption names the employer and role the record will carry: this
     block used to sit below it, so every capture that had a picture threw here and lost the picture it just took */
  /* the evidence of the attempt, captured here because it cannot be reconstructed later: what the page asked
     for, what was filled, when the first field was touched and when submit happened. */
  let snapE = {};
  try { snapE = await sget(snapKey(tid, 0), null) || (opts.closed && snap) || {}; } catch (e) {}
  const evFields = (Array.isArray(fields) && fields.length ? fields : (snapE.intentFields || snapE.fields || [])) || [];
  const evFilled = evFields.filter((f) => String((f && f.value) || "").trim());
  const evMissing = evFields.filter((f) => !String((f && f.value) || "").trim())
    .map((f) => ({ label: String((f && f.label) || "").slice(0, 80), reason: "the page showed it and it was left empty" }));
  /* #19: a 2xx from the site's apply endpoint with nothing on the page saying so is a hint, not proof. It is filed
     (losing it would be worse) but marked for review, and the picture and the evidence say exactly that. */
  const netOnly = page.confirmedBy === "network-only";
  const NET_ONLY_WORDS = "the site answered, nothing on the page confirmed";
  const metaEv = Object.assign({}, meta, {
    fieldsAsked: evFields.length,
    fieldsFilled: evFilled.length,
    fieldsMissing: evMissing,
    formStartedAt: page.firstFieldAt || snapE.firstFieldAt || "",
    pageSeenAt: page.pageSeenAt || snapE.pageSeenAt || "",
    submittedAt: page.time || new Date().toISOString(),
    fillStatus: (opts.unconfirmed || netOnly) ? "partial" : "allowed",
    fillReason: opts.unconfirmed ? "no confirmation page appeared after the submit"
      : (netOnly ? NET_ONLY_WORDS + " - needs review" : String(page.how || "the page confirmed the application")),
    site: page.siteName || (snapE && snapE.siteName) || "",
  });

  /* the picture that will be filed gets its caption here, after any crop, so the bar is not cropped off */
  if (shot) {
    const stampSite = (() => { try { return String(new URL(page.url || (tab && tab.url) || "").hostname || "").replace(/^www\./, ""); } catch (e) { return ""; } })();
    const stampWhen = (() => {
      const iso = String(page.time || new Date().toISOString());
      try { return new Date(iso).toLocaleString("en-IN", { day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Asia/Kolkata" }) + " IST"; } catch (e) { return iso.slice(0, 16).replace("T", " "); }
    })();
    shot = await captionShot(shot, {
      /* a site's own brand is not the employer: it is left out of the picture rather than printed where the
         employer belongs */
      company: metaEv.companyIsSiteBrand ? "" : String((metaEv.company || "")).trim(),
      role: String((metaEv.jobTitle || "")).trim(),
      site: stampSite,
      date: stampWhen,
      note: netOnly ? NET_ONLY_WORDS : "",
    });
  }
  /* What the record must carry from the moment of submit: the role, the employer, the site, the address and the
     time. The Easy Apply modal names only the company ("Your application was sent to Kuche7!"), so when the modal
     gave no role it is read from the page behind it - the job heading the content script already reads. The tab
     title is NOT a role: it produced "Product Managemnt" (#10). A role that could not be read stays empty and is
     marked as not read: a blank field that looks like a fact is worse than an honest gap. */
  const hostOf = (u) => { try { return String(new URL(u).hostname || "").replace(/^www\./, ""); } catch (e) { return ""; } };
  if (!String(metaEv.jobTitle || "").trim()) { metaEv.jobTitle = ""; metaEv.jobTitleNotRead = true; }
  if (!String(metaEv.company || "").trim()) metaEv.companyNotRead = true;
  metaEv.siteHost = hostOf(page.url || (tab && tab.url) || "");
  metaEv.readAtSubmit = new Date().toISOString();
  const body = {
    clientId: cid, kind: "confirmation", trigger, url: page.url, title: page.title || tab.title, time: page.time || new Date().toISOString(),
    attribution: (eff && eff.overrodePick) ? { by: "form details", overrodePick: eff.overrodePick, why: eff.why || "" } : undefined,
    fields, resumeFile, resume, resumeBuiltOnSite: !!(page.resumeBuiltOnSite || snapE.builtOnSite),
    resumeWanted: !!snapE.resumeWanted, siteResume: snapE.siteResume || null, resumeUploadMissed: (resume && resume.sha256) ? null : (snapE.uploadMissed || null), pageText: String(page.pageText || "").slice(0, 6000), job: job ? { url: job.url, title: job.title, pageText: job.pageText, jdText: job.jdText || "" } : null, screenshot: shot,
    fullScreenshot: fullShot && fullShot !== shot ? fullShot : "", meta: metaEv,
    shotStrategy,
    evidence: opts.unconfirmed
      ? "submit clicked (" + (snap.intent || "submit") + "), " + (opts.closed ? "the tab was closed before a confirmation showed - unconfirmed" : "no confirmation page seen within " + (UNCONFIRMED_AFTER_MS / 1000) + " s - unconfirmed")
      : (netOnly
        ? (snap.intent ? "submit seen (" + snap.intent + ") then " : "") + NET_ONLY_WORDS + " (" + String((page.meta || {}).confirmationText || page.how || "a success reply to the apply request").slice(0, 120) + ") - needs review"
        : (snap.intent ? "submit seen (" + snap.intent + ") then " : "") + "confirmed by " + (page.how || "confirmation page")),
    /* which signal confirmed it, as the page saw it: "state" (the page), "both" (page and the site's 2xx),
       "network-only" (the 2xx alone - unconfirmed, needs review), "none" (the 20 s fallback), "manual" */
    confirmedBy: opts.unconfirmed ? "none" : String(page.confirmedBy || (trigger === "auto" ? "state" : "manual")),
    netOnly: netOnly,
    net: page.net || null,
    proofBlocked: String(page.proofBlocked || ""),
    needsReview: netOnly || undefined,
    unconfirmed: !!opts.unconfirmed || netOnly
  };
  if (shotNote) body.evidence += "; " + shotNote;
  /* the logo that belongs to the company this record names, and to no other */
  const logoFrom = meta.company && meta.company === jm.company && job.logoUrl ? job.logoUrl : (meta.company && meta.company === pm.company ? page.logoUrl : "");
  body.companyLogo = await logoData(logoFrom);
  /* the identity of THIS capture attempt: a retry carries the same key, so a server that stored the capture and then
     answered with an error page (a 502 during a restart does exactly that) cannot be given the same application twice */
  body.captureKey = (opts && opts.captureKey) || ("ck-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10));
  /* no dedupe here: nothing is ever dropped in the extension. The server keeps every capture and marks
     a real repeat (same client, page and job within 10 minutes) as a duplicate. */
  try {
    if (await tokenRefused()) {
      /* one local step is allowed before giving up: the extension's own refresh credential first, then a signed-in
         dashboard tab. If neither can, this fails here with the ask, and nothing is posted with a token the server
         already refused. */
      if (!(opts && opts.reauthed) && await refreshSignIn()) {
        return await capture(tab, trigger, page, Object.assign({}, opts || {}, { reauthed: true }));
      }
      if (!(opts && opts.reauthed) && await askSiteForToken()) {
        return await capture(tab, trigger, page, Object.assign({}, opts || {}, { reauthed: true }));
      }
      const err = new Error("the saved sign-in was refused, so this was not sent again");
      err.status = 401;
      err.refused = true;
      throw err;
    }
    const r = await api("/api/capture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) {
      const err = new Error(r.status >= 500 ? "the server answered with an error (" + r.status + ")" : "server said " + r.status);
      err.status = r.status;
      err.serverAnswered = r.status >= 500;      /* it may have written the capture before it fell over */
      err.captureKey = body.captureKey;
      throw err;
    }
    const j = await r.json();
    await S.set({ ["capAt:" + tid]: Date.now() });
    if (((await lget("authProblem", {})) || {}).on) await setAuthProblem(false);
    /* a save can take most of a minute; by then the person may be filling in the next job, and those answers stay */
    if ((await sget("appAt:" + tid, 0)) < startedAt) await clearSnaps(tid);
    /* a clean save is not news: the popup list is only for what needs a person */
    await elog("info", "capture saved", j.id + " · " + body.title);
    rtrace(tid, "capture saved", j.id + (j.duplicateOf ? " (duplicate of " + j.duplicateOf + ")" : "") + (shot ? " with screenshot" : " - " + shotNote));
    const keepId = j.settled || j.id;       /* the record this capture confirmed, when there was one waiting */
    const who = { role: String(meta.jobTitle || ""), company: String(meta.company || "") };
    const link = (job && job.url) || body.url || "";
    if (shotLater) await S.set({ ["shotFor:" + tid]: { id: keepId, role: who.role, company: who.company, link: link, host: pageHost, url: String(body.url || ""), at: Date.now() } });
    /* the page did not show which resume went (LinkedIn's saved resume, a profile on the site): ask now, once for this
       client and site. The server prepared the question; it waits in the popup, and the badge says so. */
    if (j.resumeGap && !j.duplicateOf) {
      await note({ id: j.id, client: ci.name || ci.id, time: body.time, title: body.title, trigger: trigger,
                   status: "filed - which resume went?", resumeGap: j.resumeGap });
      try { chrome.action.setBadgeText({ text: "?", tabId: tid }); chrome.action.setBadgeBackgroundColor({ color: "#e0a21b", tabId: tid }); } catch (e) {}
      /* asked on the page itself; the popup keeps the question when no page can show it */
      if (opts.closed || opts.unconfirmed || !(await tell(tid, { type: "resumeGapAsk", captureId: keepId, gap: j.resumeGap })))
        ui(tid, "info", "Filed, but which resume went is not known: open the extension to add the same file, or say it was the base resume.");
    }
    if (j.reapplyOf) ui(tid, "info", "Filed as a re-apply: this client applied to this job before. Both applications are kept and linked to each other.");
    if (opts.closed) {
      /* there is no page left to say it on: the popup says it */
      await note({ id: j.id, client: ci.name || ci.id, time: body.time, title: body.title, trigger: trigger,
                   status: opts.unconfirmed ? "saved, not confirmed - the tab was closed right after Submit" : "saved" });
      if (!shot) await askMiss(Object.assign({ key: "c" + j.id, kind: opts.unconfirmed ? "closed-unsure" : "closed-nopic", captureId: keepId, url: link }, who));
      await flushQueue();
      return;
    }
    if (opts.unconfirmed) await askMiss(Object.assign({ kind: "unsure", tid: tid }, who));
    else if (!shot) {
      /* A capture saved without its picture is the one gap that turns into a "no proof" row weeks later, so it is
         asked for here, in the tab it happened in, while the page is still open. A background tab keeps the prompt
         on itself: it is there the moment that tab is brought to the front, so nothing is dropped. */
      await askForProof(tid, { id: keepId, meta: { jobTitle: who.role, company: who.company } }, shotNote || "no screenshot was taken with this application");
      if (shotLater) { let tn = null; try { tn = await chrome.tabs.get(tid); } catch (e) {} if (tn && !tn.active) await askMiss(Object.assign({ kind: "pic", tid: tid, frontOnly: true }, who)); }
    }
    await flushQueue();
    if (opts.unconfirmed && !shot) {
      chrome.action.setBadgeText({ text: "!", tabId: tid }); chrome.action.setBadgeBackgroundColor({ color: "#e44126" });
      await elog("error", "unconfirmed capture saved with no screenshot", shotNote || "no picture was taken");
      ui(tid, "error", "Submit clicked, but no confirmation page appeared and no screenshot could be taken (" + (shotNote || "the tab was not on screen") + "). The capture is saved and marked unconfirmed - open the extension to see it.");
      return;
    }
    if (j.settled) { ui(tid, "info", "Confirmed. This application was saved as unconfirmed; it now has your capture as its proof."); return; }
    if (j.duplicateOf) {
      /* folded into the application already on the board: say so, in words. Silence here is how an application
         looked lost. */
      await elog("info", "capture folded into the earlier application", j.id + " -> " + j.duplicateOf);
      ui(tid, "info", "Filed as a step of the application already on the board for this job (" + j.duplicateOf + "). Nothing was lost and no second application was created.");
      return;
    }
    /* What went with the application, said every time. The resume choice is remembered per site, which makes it
       invisible exactly when it matters - so the answer is stated here, and it is on the record too. */
    try {
      const rf = body.resumeFile || {};
      const wentWith = String(rf.name || rf.fileName || "").trim();
      const typed = !wentWith && String(body.resume || "").trim();
      /* the client worked out before the shot: asking again here could wait on a slow client list */
      const lead = (eff && eff.name) ? "Filed for " + eff.name + ". " : "";
      ui(tid, "info", lead + (wentWith ? "Applied with " + wentWith + "." : (typed ? "Applied with the resume typed on the site, no file." : "Applied with no file.")));
    } catch (e) {}
    /* an unconfirmed submit is the one case the person has to act on; a clean capture says nothing */
    if (opts.unconfirmed) ui(tid, "warn", "No confirmation page appeared after the submit. Saved as unconfirmed (" + j.fields + " answers) - check the site or your email.");
    else if (netOnly) ui(tid, "warn", "The site answered the application, but nothing on the page confirmed it. Saved as unconfirmed, for review - check the site or your email.");
    /* a held capture has to say what it is short of, on the page, with the boxes to fill: a record that just sits in
       a list is a record nobody finishes */
    /* held means not filed under a client. With a client picked it is filed, whatever the form asked: a Naukri
       one-click apply has no name, email or phone fields, and the box asked for them on every such application. */
    const miss = missingIdentity(body);
    const unassigned = String(body.clientId || "unassigned") === "unassigned";
    if (unassigned) {
      ui(tid, "held", "This application is held: it is not filed under a client yet.", eff.candidates || [],
         { captureId: j.id, missing: miss, clientId: body.clientId || "unassigned" });
    }
  } catch (e) {
    /* not lost: queue the payload and retry on startup, after the next successful save, and after signing in again.
       A refused sign-in is not a network problem, so it is reported as itself: otherwise staff wait for a server
       that is already running and never learn that the extension needs signing in again.
       Before it bothers the person, the extension takes a fresh sign-in from any open dashboard tab and sends the
       capture again, once. Only if there is no signed-in dashboard tab does it ask the person to act. */
    let err = e;
    if (((err && err.status) === 401 || (err && err.status) === 403) && !(opts && opts.reauthed) && !(err && err.refused)) {
      ui(tid, "ok", "Sending this application again...");
      if (await refreshSignIn()) {
        try { return await capture(tab, trigger, page, Object.assign({}, opts || {}, { reauthed: true })); }
        catch (e2) { err = e2; }
      }
      if (await askSiteForToken()) {
        try { return await capture(tab, trigger, page, Object.assign({}, opts || {}, { reauthed: true })); }
        catch (e2) { err = e2; }
      }
    }
    const st = err && err.status;
    const auth = st === 401 || st === 403;
    if (auth) await setAuthProblem(true, "The extension is signed out or its sign-in expired, so this application is held, not saved. It sends itself when you sign in on the dashboard.");
    const kept = await queueCapture(body);
    /* held, not lost: let the claim go so a later confirmation of this posting is not dropped as its echo */
    if (claimed) dupRelease(claimed);
    await elog("error", auth ? "capture queued (not signed in)" : "capture queued (server unreachable)", String(err.message || err) + " · " + body.title);
    rtrace(tid, "capture queued", String(err.message || err));
    await note({ client: ci.name || ci.id, time: body.time, title: body.title, trigger, status: auth ? "queued - sign-in expired" : "queued - server not reachable" });
    if (!kept) ui(tid, "error", "This application could not be saved: the extension has no room left to hold it. Free some space, sign in on the dashboard, then press Capture this page now on this tab.");
    else if (auth) ui(tid, "auth", "Not sent yet: the saved sign-in was refused. This application is held and will send itself when you sign in on the dashboard.");
    else if (err && err.serverAnswered) ui(tid, "error", "The server answered with an error (" + st + "). It may have saved this application before it fell over, so the same capture is sent again under the same key - it cannot be filed twice. It is held meanwhile.");
    else ui(tid, "error", "The server did not answer. It may be waking from sleep (about half a minute); your capture is held and sends itself.");
  }
}

/* recorder line from the background (capture outcomes), same local file as the page recorder */
function rtrace(tid, ev, d) {
  api("/api/trace", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ time: new Date().toISOString(), tab: tid, ev, d: String(d || "").slice(0, 240), url: "", title: "" }) }).catch(() => {});
}
/* Crop the viewport shot to the element that carries the confirmation, using the rect the content script
   measured. If anything about it is off, the viewport shot is kept: a picture of the whole screen is still
   proof, a broken crop is not. */
async function cropToRegion(dataUrl, r) {
  if (!dataUrl || !r || !r.found || !r.w || !r.h) return null;
  try {
    const blob = await (await fetch(dataUrl)).blob();
    const bmp = await createImageBitmap(blob);
    const scale = bmp.width / (r.vw || bmp.width);
    const pad = 20;
    /* a heading that says "Application submitted" is 78 px tall: cropping to it alone gives a strip that
       is not proof of anything (and the server's own check refuses it as too small). Keep at least a good
       part of the page around the element, centred on it, so the picture shows where the wording lives. */
    const vwPx = Math.round((r.vw || bmp.width) * scale), vhPx = Math.round((r.vh || bmp.height) * scale);
    /* The minimum used to be 60% x 45% of the viewport, so a modest confirmation block was widened until most of
       the screen came with it, adverts included. When the region itself already covers a fifth of the page it is
       framed as it is, with padding, and nothing else is pulled in. */
    const regionShare = (r.w * r.h) / Math.max(1, (r.vw || 1) * (r.vh || 1));
    const minW = regionShare >= 0.2 ? Math.ceil((r.w + pad * 2) * scale) : Math.round(0.6 * vwPx);
    const minH = regionShare >= 0.2 ? Math.ceil((r.h + pad * 2) * scale) : Math.round(0.45 * vhPx);
    let w = Math.max(Math.ceil((r.w + pad * 2) * scale), minW);
    let h = Math.max(Math.ceil((r.h + pad * 2) * scale), minH);
    w = Math.min(w, bmp.width); h = Math.min(h, bmp.height);
    const cx = (r.x + r.w / 2) * scale, cy = (r.y + r.h / 2) * scale;
    const x = Math.min(Math.max(0, Math.round(cx - w / 2)), Math.max(0, bmp.width - w));
    const y = Math.min(Math.max(0, Math.round(cy - h / 2)), Math.max(0, bmp.height - h));
    const widened = w > Math.ceil((r.w + pad * 2) * scale) + 2 || h > Math.ceil((r.h + pad * 2) * scale) + 2;
    if (w < 200 || h < 120) return null;   // still not a usable picture: keep the whole viewport instead
    const cv = new OffscreenCanvas(w, h);
    const ctx = cv.getContext("2d");
    ctx.drawImage(bmp, x, y, w, h, 0, 0, w, h);
    const out = await cv.convertToBlob({ type: "image/png" });
    const buf = await out.arrayBuffer();
    let bin = "";
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return { url: "data:image/png;base64," + btoa(bin), widened: widened };
  } catch (e) { return null; }
}

/* The page as the applicant sees it, without our own pills, notices and buttons: they are not part of the site, and
   a proof picture that carries our warnings reads to a client as a fault in the application. Hidden for the shot and
   put back at once, so the person never sees them flicker. */
async function ownUIShot(tab) {
  try { await chrome.tabs.sendMessage(tab.id, { type: "hideOwnUI", on: true }); } catch (e) { /* no content script: nothing to hide */ }
  try {
    await new Promise((r) => setTimeout(r, 250));
    /* Chrome refuses for a moment while a tab is being dragged or another picture was just taken: that passes */
    for (let i = 0; ; i++) {
      try { return await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" }); }
      catch (e) { if (i >= 3 || !/dragging|cannot be edited|MAX_CAPTURE|quota/i.test(String((e && e.message) || e))) throw e; }
      await new Promise((r) => setTimeout(r, 1000));
      const now = await chrome.tabs.get(tab.id);
      if (!now.active) throw new Error("the tab is no longer in front");
    }
  } finally {
    try { await chrome.tabs.sendMessage(tab.id, { type: "hideOwnUI", on: false }); } catch (e) {}
  }
}

/* ---- nothing is missed in silence ----
   Wherever a capture did not happen, or happened without its confirmation or picture, the person is asked at that
   moment: on the tab itself, and when that tab is closed or not in front, on the tab they are looking at. */
const MISS_AFTER_MS = 8000;
const missOn = {};      // key -> the front tab that shows it
async function tell(id, m) { try { const r = await chrome.tabs.sendMessage(id, m, { frameId: 0 }); return !!(r && r.ok); } catch (e) { return false; } }
async function frontTab() { try { return (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0] || null; } catch (e) { return null; } }
async function askMiss(o) {
  let t = null;
  if (o.tid) try { t = await chrome.tabs.get(o.tid); } catch (e) {}
  const m = Object.assign({ type: "missAsk", key: "t" + (o.tid || 0) }, o);
  let shown = false;
  if (t && !o.frontOnly) shown = await tell(t.id, m);
  if (!t || !t.active) {
    const f = await frontTab();
    if (f && f.id !== o.tid && await tell(f.id, Object.assign({}, m, { away: true }))) { missOn[m.key] = f.id; shown = true; }
  }
  try { chrome.action.setBadgeText({ text: "!" }); chrome.action.setBadgeBackgroundColor({ color: "#e44126" }); } catch (e) {}
  await elog("info", "asked the person: " + o.kind, [o.role, o.company].filter(Boolean).join(" at ") + (shown ? "" : " (no page could show it; it is in the popup)"));
  return shown;
}
async function clearMiss(tid) {
  const key = "t" + tid;
  await tell(tid, { type: "missClear", key: key });
  if (missOn[key]) { await tell(missOn[key], { type: "missClear", key: key, away: true }); delete missOn[key]; }
  try { updateBadge(); } catch (e) {}
}
/* the posting, never its apply form: opening the form again would start a second application */
function postingLink(u) { return String(u || "").replace(/(linkedin\.com\/jobs\/view\/\d+)\/.*$/i, "$1/"); }
async function askSubmitMiss(tid, stamp) {
  const p = (await pendingList()).find((x) => x.tid === tid && x.stamp === stamp);
  if (!p || !(await lget("watch", true))) return;
  const seen = await sget("seen:" + tid, null);
  if (seen && seen.at >= stamp) return;       // the site said yes: the normal capture is on its way
  const im = (p.keep || {}).intentMeta || {};
  await askMiss({ kind: "submit", tid: tid, role: im.jobTitle || "", company: im.company || "" });
}
async function missMessage(m, tab, reply) {
  const tid = m.tabId || (tab && tab.id) || 0;
  if (m.type === "missGo") {
    try { const t = await chrome.tabs.update(tid, { active: true }); await chrome.windows.update(t.windowId, { focused: true }); reply({ ok: true }); }
    catch (e) { reply({ ok: false, error: "that tab is closed" }); }
  } else if (m.type === "missOpen") {
    if (!/^https?:/i.test(String(m.url || ""))) { reply({ ok: false, error: "the job's address was not recorded" }); return; }
    const t = await chrome.tabs.create({ url: postingLink(m.url), active: true });
    await S.set({ ["reopen:" + t.id]: { kind: m.kind === "closed-nopic" ? "reopened-nopic" : "reopened", captureId: m.captureId || "", role: m.role || "", company: m.company || "" } });
    reply({ ok: true });
  } else if (m.type === "missNo") {
    /* the person says it was not sent: nothing is filed for it, and the log says who decided that */
    await pendingSettle(tid);
    for (const x of await allSnaps(tid)) if (x.s.intentAt) await S.set({ [x.key]: Object.assign({}, x.s, { intentAt: 0 }) });
    await S.remove("applyOpen:" + tid);
    await elog("info", "not filed: the person said it was not sent", (tab && tab.title) || "");
    await clearMiss(tid);
    reply({ ok: true });
  } else if (m.type === "missOver") { await S.remove("applyOpen:" + tid); reply({ ok: true });
  } else if (m.type === "missWatch") { await L.set({ watch: true }); reply({ ok: true }); }
}
/* a tab that was reopened for its proof: asked once its page has been read */
chrome.tabs.onUpdated.addListener((tid, info) => {
  if (info.status !== "complete") return;
  (async () => {
    const o = await sget("reopen:" + tid, null);
    if (!o) return;
    await S.remove("reopen:" + tid);
    for (let i = 0; i < 6; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      if (await tell(tid, Object.assign({ type: "missAsk", key: "t" + tid, tid: tid }, o))) return;
    }
  })();
});
/* Pages open while the extension is installed or updated keep the old, dead copy (or none): an application sent from
   one is seen by nobody. Each open job page is told to refresh. */
chrome.runtime.onInstalled.addListener(async () => {
  try {
    const tabs = await chrome.tabs.query({ url: ["https://*.linkedin.com/*", "https://*.naukri.com/*", "https://*.naukrigulf.com/*", "https://*.indeed.com/*"] });
    for (const t of tabs) chrome.scripting.executeScript({ target: { tabId: t.id }, func: () => {
      if (document.getElementById("jss-refresh")) return;
      const d = document.createElement("div"); d.id = "jss-refresh"; d.setAttribute("data-ys-ui", "1"); d.setAttribute("role", "alert");
      d.style.cssText = "all:initial;position:fixed;z-index:2147483647;top:0;left:0;right:0;background:#b3261e;color:#fff;font:600 14px/1.4 system-ui,sans-serif;padding:11px 16px;text-align:center";
      d.textContent = "Y-Axis capture was just installed or updated. Refresh this page before you apply, or the application will not be saved. ";
      const b = document.createElement("button"); b.textContent = "Refresh now";
      b.style.cssText = "all:initial;cursor:pointer;background:#fff;color:#b3261e;font:700 13px system-ui,sans-serif;padding:6px 14px;border-radius:999px;margin-left:8px";
      b.onclick = () => location.reload(); d.appendChild(b); document.documentElement.appendChild(d);
    } }).catch(() => {});
  } catch (e) {}
});

/* Ask for the missing picture at the moment it is missing. The prompt lives in the page, not in the worker, so a
   tab in the background carries it until the person looks at that tab. The button shoots the tab it is on and files
   the picture against the capture that has none. */
async function askForProof(tid, cap, why) {
  try {
    await chrome.tabs.sendMessage(tid, { type: "proofPrompt", captureId: (cap && cap.id) || "", role: String(((cap && cap.meta) || {}).jobTitle || (cap && cap.title) || ""), company: String(((cap && cap.meta) || {}).company || ""), why: String(why || "").slice(0, 200) });
  } catch (e) { /* no content script in that tab (a PDF, a chrome:// page): nothing to ask */ }
}

async function takeProofNow(tid, capId) {
  if (!tid || !capId) return { ok: false, error: "no tab or no capture" };
  let t; try { t = await chrome.tabs.get(tid); } catch (e) { return { ok: false, error: "that tab is closed" }; }
  let shot = "";
  try { shot = await ownUIShot(t); } catch (e) { return { ok: false, error: "Chrome refused the screenshot: " + String(e.message || e).slice(0, 120) }; }
  if (!shot) return { ok: false, error: "the screenshot came back empty" };
  try {
    const resp = await api("/api/attach-shot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ captureId: capId, screenshot: shot }) });
    /* the server's own words, not a fallback: a refusal has to read as the refusal it is ("capture not found"),
       and a picture that failed the check has to say why ("the picture is mostly blank") */
    let body = {};
    try { body = await resp.json(); } catch (e) { body = {}; }
    const ok = !!(resp.ok && body.ok);
    if (ok) { await S.remove("shotFor:" + tid); clearMiss(tid); rtrace(tid, "screenshot taken on request", capId); }
    return { ok: ok, status: resp.status,
             error: ok ? "" : String(body.error || body.detail || ("the server answered " + resp.status)),
             detail: String(body.detail || "") };
  } catch (e) { return { ok: false, error: String(e.message || e) }; }
}
/* A way to see the missing-proof prompt without filing an application. It runs the same code a capture with no
   picture runs (askForProof, the tab prompt, the take-the-shot button and the attach call), against a capture id
   that does not exist, so nothing is written: the prompt appears, and pressing its button proves the round trip by
   coming back with "no capture with that id". Run it from the extension's service-worker console on the tab you
   want to test:
     chrome.tabs.query({active:true,currentWindow:true}, ([t]) => chrome.tabs.sendMessage(t.id,
       {type:"proofPromptSelfTest"}))
*/
/* Chrome keeps the reply channel open only when the listener returns true SYNCHRONOUSLY. An async listener returns
   a Promise, the port closes, and the caller's callback never fires - which is exactly what made the options-page
   test button wait forever and the prompt's refusal arrive as an empty object. So every branch here is a plain
   function that starts its work and returns true, replying inside a .then or at the end of an async IIFE. */
chrome.runtime.onMessage.addListener((m, s, reply) => {
  if (m && m.type === "proofPromptSelfTest") {
    /* Run from the service-worker console the message has no sender tab, so the tab is named in the message or
       taken from the active one. The earlier documented line messaged the TAB, which never reaches this worker. */
    (async () => {
      /* The sender is the options page, which has no content script: prompting it shows the prompt to nobody. Pick a
         real page - the active http(s) tab, else the most recently used one. */
      let tid = (m && m.tabId) || 0;
      const isPage = (t) => t && t.id && /^https?:/i.test(String(t.url || ""));
      if (!tid || !isPage(await chrome.tabs.get(tid).catch(() => null))) {
        tid = 0;
        try {
          const inWin = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          if (inWin && inWin[0] && isPage(inWin[0])) tid = inWin[0].id;
        } catch (e) {}
        if (!tid) {
          try {
            const all = (await chrome.tabs.query({})).filter(isPage);
            all.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
            if (all[0]) tid = all[0].id;
          } catch (e) {}
        }
      }
      if (!tid) { try { reply({ ok: false, error: "open a normal web page (http or https) in a tab first - the prompt needs a page to appear on" }); } catch (e) {} return; }
      await askForProof(tid, { id: "TEST-NO-CAPTURE", meta: { jobTitle: "Test role", company: "Test employer" } },
        "this is a test of the prompt - nothing is filed, and the button will report that there is no capture with this id");
      try { reply({ ok: true, tabId: tid }); } catch (e) {}
    })();
    return true;
  }
  if (m && m.type === "proofTake" && m.captureId) {
    takeProofNow(s && s.tab && s.tab.id, m.captureId).then((r) => { try { reply(r); } catch (e) {} });
    return true;                       // the reply is sent when the shot is filed
  }
});

/* The picture has to prove itself after it has been downloaded and sent to someone else, so the employer, role,
   site and date are burned into the image. A bar is added above the picture and the picture is drawn at its own
   size underneath: nothing is scaled, cropped or shrunk. If anything here fails the original picture is kept - a
   caption is never worth losing the proof. */
const CAPTION_H = 46;
async function captionShot(dataUrl, info) {
  try {
    if (!dataUrl || !String(dataUrl).startsWith("data:image/")) return dataUrl;
    const blob = await (await fetch(dataUrl)).blob();
    const bmp = await createImageBitmap(blob);
    const w = bmp.width, h = bmp.height;
    const canvas = new OffscreenCanvas(w, h + CAPTION_H);
    const g = canvas.getContext("2d");
    g.fillStyle = "#0f1a14";
    g.fillRect(0, 0, w, h + CAPTION_H);
    g.drawImage(bmp, 0, CAPTION_H);
    const line1 = [String(info.company || "").trim(), String(info.role || "").trim()].filter(Boolean).join("  ·  ")
      || "employer and role not read";
    /* a note (e.g. "the site answered, nothing on the page confirmed") goes first, so it is never the part cut off */
    const line2 = [String(info.note || "").trim(), String(info.site || "").trim(), String(info.date || "").trim()].filter(Boolean).join("  ·  ");
    const fit = (text, font, maxW) => {
      g.font = font;
      if (g.measureText(text).width <= maxW) return text;
      let s = text;
      while (s.length > 4 && g.measureText(s + "…").width > maxW) s = s.slice(0, -1);
      return s + "…";
    };
    g.textBaseline = "middle";
    g.fillStyle = "#ffffff";
    g.fillText(fit(line1, "600 15px -apple-system, 'Segoe UI', Roboto, Arial, sans-serif", w - 24), 12, 15);
    g.fillStyle = "#c9d6cd";
    g.fillText(fit(line2, "500 12px -apple-system, 'Segoe UI', Roboto, Arial, sans-serif", w - 24), 12, 33);
    const out = await canvas.convertToBlob({ type: "image/png" });
    const dataUrl2 = await new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result || ""));
      fr.onerror = () => rej(fr.error || new Error("read failed"));
      fr.readAsDataURL(out);
    });
    return dataUrl2 || dataUrl;
  } catch (e) {
    try { rtrace(0, "caption not added", String(e.message || e).slice(0, 120)); } catch (e2) {}
    return dataUrl;
  }
}

/* a capture saved without its screenshot gets it when its tab is shown again (same site, within 30 min) */
async function attachPendingShot(tid) {
  const p = await sget("shotFor:" + tid, null);
  if (!p) return;
  /* minutes, not a day: the picture has to be the page this application was filed on. A consultant who has since
     opened another job would otherwise hand the earlier application a picture of a different one, with nothing
     marking it. The job has to match too - the same posting id, or the same address. */
  if (Date.now() - p.at > 10 * 60 * 1000) {
    /* too long ago to be the same page: ask while the person is looking, rather than dropping it in silence */
    await askForProof(tid, { id: p.id }, "this application was filed more than ten minutes ago, so the page may have moved on - take the shot only if this tab still shows that application");
    await S.remove("shotFor:" + tid);
    return;
  }
  let t; try { t = await chrome.tabs.get(tid); } catch (e) { await S.remove("shotFor:" + tid); return; }
  const h = (() => { try { return new URL(t.url).hostname; } catch (e) { return ""; } })();
  if (!t.active || h !== p.host) return;
  const sameJob = (() => {
    try {
      const a = new URL(p.url || ""), b = new URL(t.url);
      const idA = (String(a.pathname).match(/\d{4,}/) || [""])[0];
      const idB = (String(b.pathname).match(/\d{4,}/) || [""])[0];
      if (idA && idB) return idA === idB;
      return a.pathname.replace(/\/$/, "") === b.pathname.replace(/\/$/, "");
    } catch (e) { return false; }
  })();
  if (!sameJob) {
    await askForProof(tid, { id: p.id }, "this tab is no longer showing the posting this application was filed on, so the picture cannot be taken from here");
    await S.remove("shotFor:" + tid);
    return;
  }
  await new Promise((r) => setTimeout(r, 400));
  try {
    const shot = await ownUIShot(t);
    const r = await api("/api/attach-shot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ captureId: p.id, screenshot: shot }) });
    if (r.ok) { await S.remove("shotFor:" + tid); clearMiss(tid); rtrace(tid, "screenshot added later", p.id); }   // silent: nothing to do about it
  } catch (e) { rtrace(tid, "late screenshot failed", String(e.message || e)); }
}
chrome.tabs.onActivated.addListener((info) => { attachPendingShot(info.tabId); });
/* the page finishing loading is another moment the pending screenshot can be taken */
chrome.tabs.onUpdated.addListener((tid, info) => { if (info.status === "complete") attachPendingShot(tid); });
chrome.windows.onFocusChanged.addListener(async (wid) => {
  if (wid === chrome.windows.WINDOW_ID_NONE) return;
  try { const [t] = await chrome.tabs.query({ active: true, windowId: wid }); if (t) attachPendingShot(t.id); } catch (e) {}
});

/* the retry queue: kept, but never allowed to throw. A failed write must not swallow the capture's error message.
   At the cap it refuses the NEW one and says so: silently dropping the oldest application is the one outcome that
   cannot happen. */
const QUEUE_MAX = 50;
/* Item 8: every read-modify-write of the queue goes through one lock (a promise chain in the worker). A capture
   queued while a flush was sending used to be overwritten by the flush's final write, and two flushes at once could
   send the same item twice. Sends happen outside the lock; afterwards the queue is re-read and only the items
   actually sent are removed, by captureKey. */
var queueLock = Promise.resolve();
function withQueue(fn) {
  const p = queueLock.then(fn, fn);
  queueLock = p.catch(() => {});
  return p;
}
function queueKeyOf(b) { return String((b && b.captureKey) || ((b && b.time) || "") + "|" + ((b && b.url) || "")); }
async function queueCapture(body) {
  return withQueue(async () => {
    const q = ((await lget("queue", [])) || []).slice();
    if (q.length >= QUEUE_MAX) {
      await elog("error", "capture NOT held: the queue is full", String((body && body.url) || ""));
      return false;
    }
    if (body && !body.captureKey) body.captureKey = "ck-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
    /* the same attempt queued twice (a retry of a retry) is one item */
    if (q.some((b) => queueKeyOf(b) === queueKeyOf(body))) return true;
    q.push(body);
    try { await L.set({ queue: q }); return true; }
    catch (e) { await elog("error", "capture could not be queued", String(e.message || e)); return false; }
  });
}

var flushRunning = null;
function flushQueue() {
  /* one flush at a time: a second call while one runs waits for it instead of sending the same items again */
  if (flushRunning) return flushRunning;
  flushRunning = flushQueueOnce().finally(() => { flushRunning = null; });
  return flushRunning;
}
async function flushQueueOnce() {
  const c0 = await cfg();
  if (!c0.token) return;            // never send held captures under an identity that is no longer signed in
  const q = await withQueue(async () => ((await lget("queue", [])) || []).slice());   /* a copy: what this flush sends */
  if (!q.length) return;
  /* nothing in the queue can go while the saved sign-in is refused: they wait for the sign-in, not for a retry */
  if (await tokenRefused()) return;
  const sent = new Set();
  for (const body of q) {
    try {
      const r = await api("/api/capture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) { const err = new Error("server said " + r.status); err.status = r.status; throw err; }
      sent.add(queueKeyOf(body));
      await elog("info", "queued capture sent", body.title);
      if (((await lget("authProblem", {})) || {}).on) await setAuthProblem(false);
    } catch (e) {
      /* signed out: stop here, the rest cannot go either, and retry once the person signs in again */
      if (e && (e.status === 401 || e.status === 403)) { await setAuthProblem(true, "The extension is signed out or its sign-in expired. The held applications send themselves once you sign in on the dashboard."); break; }
    }
  }
  if (!sent.size) return;
  await withQueue(async () => {
    const now = (await lget("queue", [])) || [];
    await L.set({ queue: now.filter((b) => !sent.has(queueKeyOf(b))) });
  });
}
/* a dismissed notice stays dismissed, across reloads and on every site */
/* a dismissed notice stays dismissed on that site for two hours, and speaks again after that */
async function noticeDismissedFor(sender) {
  const host = (() => { try { return new URL((sender && sender.tab && sender.tab.url) || "").hostname; } catch (e) { return ""; } })();
  const off = (await lget("authNoticeOffBy", {})) || {};
  const at = off[host || "any"] || 0;
  return !!at && (Date.now() - at) < 2 * 60 * 60 * 1000;
}
async function noticeDismissed(key) { const l = await lget("dismissedNotices", []); return l.indexOf(key) > -1; }
async function dismissNotice(key) {
  const l = await lget("dismissedNotices", []);
  if (l.indexOf(key) === -1) { l.push(key); await L.set({ dismissedNotices: l.slice(-300) }); }
}
chrome.runtime.onStartup.addListener(flushQueue);
chrome.runtime.onInstalled.addListener(flushQueue);

/* Two alarms, both registered on startup and on install: one sends whatever is queued, one attaches a proof shot
   that could not be taken while the tab was in the background. Neither depends on the worker staying alive. */
function ensureAlarms() {
  try {
    chrome.alarms.create("ys-flush", { periodInMinutes: 1 });
    chrome.alarms.create("ys-shot", { periodInMinutes: 1 });
  } catch (e) {}
}
chrome.runtime.onStartup.addListener(ensureAlarms);
chrome.runtime.onInstalled.addListener(ensureAlarms);
try { ensureAlarms(); } catch (e) {}
chrome.alarms.onAlarm.addListener(function (a) {
  (async () => {
    if (a.name === "ys-flush") {
      try { await flushQueue(); } catch (e) {}
      /* a submit that came due while the worker was asleep */
      const due = (await pendingList()).filter((x) => x && x.dueAt && x.dueAt <= Date.now());
      for (const p of due) {
        try { await fileUnconfirmed(p.tid, p.stamp); } catch (e) { await pendingDrop(p.tid, p.stamp); }
      }
      return;
    }
    if (a.name === "ys-shot") {
      try {
        const tabs = await chrome.tabs.query({});
        for (const t of tabs) { try { await attachPendingShot(t.id); } catch (e) {} }
      } catch (e) {}
    }
  })();
});

/* A submit with no confirmation page afterwards (validation error, a site with no thank-you
   page, an SPA that just closes the dialog) is still filed, but labelled "Submit clicked,
   unconfirmed" - never "Submitted". Any real capture on the tab cancels it. */
const UNCONFIRMED_AFTER_MS = 20000;
/* Chrome stops an MV3 worker after about 30 seconds and a setTimeout dies with it: a submit whose confirmation never
   came could sit there forever with nothing filed. The deadline is also written to storage, and a one-minute alarm
   files anything that came due while the worker was asleep. */
const PENDING_UNCONFIRMED = "pendingUnconfirmed";
async function pendingList() { return (await lget(PENDING_UNCONFIRMED, [])) || []; }
async function pendingSet(list) { await L.set({ [PENDING_UNCONFIRMED]: (list || []).slice(-50) }); }
async function pendingAdd(rec) { const l = await pendingList(); l.push(rec); await pendingSet(l); }
/* a real capture has started for this tab: nothing is waiting any more */
async function pendingSettle(tid) { const l = await pendingList(); if (l.some((x) => x.tid === tid)) await pendingSet(l.filter((x) => x.tid !== tid)); }
/* the site's yes, told by the page the moment it showed, and the picture of that moment */
const earlyShots = {};
async function confirmSeen(tab, m) {
  await S.set({ ["seen:" + tab.id]: { at: Date.now(), how: m.how, url: m.url, title: m.title, meta: m.meta || {}, logoUrl: m.logoUrl || "" } });
  try {
    const t = await chrome.tabs.get(tab.id);
    if (!t.active || !(await lget("watch", true))) return;
    const shot = await ownUIShot(t), after = await chrome.tabs.get(tab.id);
    /* only a picture of this tab, still in front and still on this site, is a picture of this application */
    const site = (u) => { try { return new URL(u).hostname; } catch (e) { return ""; } };
    if (shot && after.active && site(after.url) === site(t.url) && site(t.url) === site(m.url)) earlyShots[tab.id] = { at: Date.now(), shot: shot, region: m.shotRegion || null };
  } catch (e) { /* closed, or Chrome refused: the normal picture still follows */ }
}
/* A submit whose confirmation never arrived here. When the page did say yes before it went away, it is filed as
   confirmed with what the page said; otherwise as unconfirmed, for a person to check. */
async function waitingCapture(tab, sn, snaps, closed) {
  const seen = await sget("seen:" + tab.id, null);
  await S.remove("seen:" + tab.id);
  const yes = seen && seen.at >= (sn.intentTime || 0) ? seen : null;
  const page = { fields: [], files: [], url: sn.intentUrl || tab.url, title: sn.intentTitle || tab.title, time: new Date(sn.intentTime || Date.now()).toISOString(), meta: Object.assign({}, sn.intentMeta || {}) };
  if (yes) {
    page.how = yes.how; page.confirmedBy = "state"; page.logoUrl = yes.logoUrl;
    Object.keys(yes.meta || {}).forEach((k) => { if (yes.meta[k] && !page.meta[k]) page.meta[k] = yes.meta[k]; });
  }
  await capture(tab, "auto", page, Object.assign({ snaps: snaps }, yes ? {} : { unconfirmed: true }, closed ? { closed: true } : {}));
}
async function pendingDrop(tid, stamp) { const l = await pendingList(); await pendingSet(l.filter((x) => !(x.tid === tid && x.stamp === stamp))); }

/* called by the timer, and by the one-minute alarm when the worker slept through it: the alarm called this by name
   while it lived only inside the timer, so those submits were dropped with nothing filed */
async function fileUnconfirmed(tid, stamp, closed) {
    const keep = ((await pendingList()).find((x) => x.tid === tid && x.stamp === stamp) || {}).keep || null;
    const owner = await intentSnap(tid);
    let snaps = await allSnaps(tid), sn = null, id = tid;
    if (owner && owner.s.intentAt === stamp) {
      sn = owner.s;
      await S.set({ [owner.key]: Object.assign({}, sn, { intentAt: 0 }) });
    } else if (keep && !owner && !snaps.some((x) => x.s.intentTime === stamp)) {
      /* the browser was closed, or the tab moved on to another job: the tab's own notes are gone, this copy is not.
         Tab numbers start again with the browser, so this one is never looked up. */
      sn = keep; snaps = [{ key: "", s: keep }]; closed = true; id = -1;
    }
    await pendingDrop(tid, stamp);
    if (!sn || !(await lget("watch", true))) return;
    let t = null;
    if (!closed) { try { t = await chrome.tabs.get(tid); } catch (e) { closed = true; } }
    if (closed) t = { id: id, url: sn.intentUrl || "", title: sn.intentTitle || "", active: false, windowId: -1 };
    const page = { url: sn.intentUrl || t.url, title: sn.intentTitle || t.title, meta: sn.intentMeta || {} };
    /* the fallback used to file whatever page the click happened on: a search box with an email in it and a
       submit-shaped button became an "application" on a client's record. The page decides whether it can carry a
       confirmation, and a capture with no role is not an application either. */
    let gate = null;
    if (!closed) try { gate = await chrome.tabs.sendMessage(tid, { type: "mayConfirm" }, { frameId: 0 }); } catch (e) { gate = null; }   // the top frame decides: an empty iframe answers "" and would refuse every real page
    /* the page the submit was clicked on already answered this; it may have been closed or left since */
    if ((!gate || !gate.ok) && sn.canConfirm) gate = { ok: true };
    const role = String(((page.meta || {}).jobTitle) || page.title || "").trim();
    if (!gate || !gate.ok) { await elog("info", "unconfirmed capture refused: the page is not a job page", page.url + " (" + ((gate && gate.host) || "") + ")"); return; }
    if (!role) { await elog("info", "unconfirmed capture refused: no role on the page", page.url); return; }
    await elog("info", closed ? "tab closed after a submit" : "submit without confirmation", page.url);
    await waitingCapture(t, sn, snaps, closed);
}
/* A tab closed after Submit used to lose the application: its page could no longer confirm, and the fallback gave up
   when it found no tab. Half a second lets a message the page sent on its way out arrive first. */
chrome.tabs.onRemoved.addListener((tid) => {
  setTimeout(async () => {
    const waiting = (await pendingList()).filter((x) => x.tid === tid);
    for (const p of waiting) { try { await fileUnconfirmed(tid, p.stamp, true); } catch (e) {} }
    /* saved, but its picture was still waiting for this tab */
    const pic = await sget("shotFor:" + tid, null), form = await sget("applyOpen:" + tid, null);
    await S.remove("shotFor:" + tid); await S.remove("applyOpen:" + tid);
    if (pic) await askMiss({ key: "c" + pic.id, kind: "closed-nopic", captureId: pic.id, url: pic.link || pic.url, role: pic.role, company: pic.company });
    /* an apply form was open and no submit was ever seen: only the person knows whether it was sent */
    else if (form && !waiting.length && Date.now() - form.at < 60 * 60000 && await lget("watch", true)) await askMiss({ key: "f" + tid, kind: "closed-form", url: form.url, role: form.role, company: form.company });
  }, 500);
});
function scheduleUnconfirmed(tid, stamp, keep) {
  pendingAdd({ tid: tid, stamp: stamp, dueAt: Date.now() + UNCONFIRMED_AFTER_MS, keep: keep || null }).catch(() => {});
  setTimeout(() => { askSubmitMiss(tid, stamp).catch(() => {}); }, MISS_AFTER_MS);
  setTimeout(() => { fileUnconfirmed(tid, stamp).catch(() => {}); }, UNCONFIRMED_AFTER_MS);
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    const tab = sender.tab;
    if (/^miss(Go|Open|No|Over|Watch)$/.test(String(m.type))) { await missMessage(m, tab, reply); return; }
    if (m.type === "newApplication") {
      /* a new Easy Apply in this tab. A submit still waiting for its confirmation is filed now as unconfirmed, with
         its own answers, instead of being lost or mixed into the next job */
      if (!tab) return;
      const old = await allSnaps(tab.id), waiting = old.filter((x) => x.s.intentAt)[0] || null;
      await S.set({ ["appAt:" + tab.id]: Date.now() });
      await clearSnaps(tab.id);
      if (waiting && await lget("watch", true)) {
        const w = waiting.s;
        await pendingDrop(tab.id, w.intentAt);
        await waitingCapture(tab, w, old, false);
      }
      return;
    }
    if (m.type === "applyClicked") {
      const tid0 = tab ? tab.id : 0;
      if (tid0 && m.job) await S.set({ ["pjob:" + tid0]: { job: m.job, at: Date.now(), watch: !!m.watchForm } });
      if (tid0 && m.job && m.watchForm) await S.set({ ["applyOpen:" + tid0]: { at: Date.now(), url: m.job.url, role: m.job.role, company: m.job.company } });
      if (tid0 && m.watchForm && !(await lget("watch", true))) await askMiss({ kind: "off", tid: tid0 });
      reply({ ok: true });
      return;
    }
    if (m.type === "applyStill") {
      /* is an application still open for this tab? Its form may be on another address of the site or in a new tab */
      const tid2 = tab ? tab.id : 0, opn = (tab && tab.openerTabId) || 0;
      const site = (u) => { try { return siteOfHost(new URL(u).hostname); } catch (e) { return ""; } };
      const here = site(tab && tab.url);
      let o = await sget("applyOpen:" + tid2, null);
      if (!o && opn && !(await sget("applyTook:" + tid2, 0))) {
        const up = await sget("pjob:" + opn, null);
        if (up && up.watch && Date.now() - up.at < 120000 && (site(up.job.url) === here || m.flow)) {
          o = { at: up.at, url: up.job.url, role: up.job.role, company: up.job.company };
          await S.set({ ["applyOpen:" + tid2]: o, ["applyTook:" + tid2]: 1, ["pjob:" + tid2]: up });
          await S.remove("applyOpen:" + opn);
        }
      }
      if (o && Date.now() - o.at < 1800000 && (site(o.url) === here || m.flow)) reply({ at: o.at, role: o.role, company: o.company });
      else reply({});
      return;
    }
    if (m.type === "resumePicked") {
      /* is the file just put in a form the client's base resume? */
      const b0 = await baseResumeFor();
      const base = b0.ok ? (b0.sha256 === m.sha256 ? "same" : "different") : "";
      if (m.frame && tab) await tell(tab.id, { type: "uploadAsk", name: String(m.name || "").slice(0, 120), base: base });
      reply({ base: base });
      return;
    }
    if (m.type === "siteFilePut") {
      /* one file, the last one chosen for a resume saved on a site, so the next application there is not asked again */
      try { await S.set({ siteFile: { key: String(m.key || ""), name: String(m.name || "").slice(0, 120), b64: String(m.b64 || "").slice(0, 1500000) } }); } catch (e) {}
      return;
    }
    if (m.type === "siteFileGet") {
      const sfl = await sget("siteFile", null);
      reply(sfl && sfl.key === m.key ? { name: sfl.name, b64: sfl.b64 } : {});
      return;
    }
    if (m.type === "forgetResume") {
      /* undo this client's resume answer for one site (popup "Ask again"): server first, then this browser */
      try {
        const cid = (await effectiveClient(tab ? tab.id : (m.tabId || 0))).id || "";
        if (!cid) { reply({ ok: false, error: "pick the client first" }); return; }
        const r = await api("/api/p/resume-memory/forget", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ clientId: cid, host: m.host || "" }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.ok) { reply({ ok: false, error: d.error || ("server said " + r.status) }); return; }
        /* per client and site (item 9): only this client's answer for this site is forgotten */
        await L.remove(resumeKeyFor(cid, m.host || ""));
        await elog("info", "resume answer undone", (m.host || "") + " for " + cid);
        reply({ ok: true, reopened: d.reopened || 0 });
      } catch (e) { reply({ ok: false, error: String((e && e.message) || e) }); }
      return;
    }
    if (m.type === "resumeKey") {
      /* which client the resume answer on this page belongs to: the browser's memory is per client and site */
      try {
        const eff = await effectiveClient(tab ? tab.id : (m.tabId || 0), { fast: true });
        const cid = eff.id && eff.id !== "unassigned" ? eff.id : "";
        reply({ clientId: cid, key: cid ? resumeKeyFor(cid, m.host || "") : "" });
      } catch (e) { reply({ clientId: "", key: "" }); }
      return;
    }
    if (m.type === "accountCheck") {
      /* the page's own check before it frames the shot (#22): same rule as capture() runs before captureVisibleTab */
      try {
        const eff = await effectiveClient(tab ? tab.id : 0, { fast: true });
        const nm = (eff.id && eff.id !== "unassigned") ? (eff.name || "") : "";
        const r = linkedinAccountCheck(m.url || (tab && tab.url) || "", m.meta || {}, nm);
        if (r.mismatch) {
          await elog("error", "not filed: the LinkedIn account is not the client's", r.account + " signed in, " + r.client + " picked");
          await note({ client: r.client, time: new Date().toISOString(), title: (tab && tab.title) || "", trigger: "auto", status: "not filed - LinkedIn account is " + r.account });
        }
        reply({ ok: !r.mismatch, mismatch: !!r.mismatch, text: r.text || "" });
      } catch (e) { reply({ ok: true }); }
      return;
    }
    if (m.type === "appliedBefore") {
      /* a job page opened: has this client applied to it already? Quiet when no client is picked. */
      try {
        const cid = (await effectiveClient(tab ? tab.id : 0, { fast: true })).id || "";
        if (!cid || cid === "unassigned") { reply({ ok: true, applied: [] }); return; }
        const r = await api("/api/p/applied-before?client=" + encodeURIComponent(cid) + "&url=" + encodeURIComponent(m.url || "") + "&jobId=" + encodeURIComponent(m.jobId || ""), { method: "GET" });
        const d = await r.json().catch(() => ({}));
        reply({ ok: r.ok, applied: (r.ok && d.applied) || [] });
      } catch (e) { reply({ ok: false, applied: [] }); }
      return;
    }
    if (m.type === "resumeMemory") {
      try {
        const cid = (await effectiveClient(tab ? tab.id : (m.tabId || 0))).id || "unassigned";
        const r = await api("/api/p/resume-memory?host=" + encodeURIComponent(m.host || "") + "&client=" + encodeURIComponent(cid), { method: "GET" });
        const d = await r.json().catch(() => ({}));
        reply({ ok: r.ok, remembered: (d && d.remembered) || null });
      } catch (e) { reply({ ok: false, error: String((e && e.message) || e) }); }
      return;
    }
    if (m.type === "fixCapture") {
      /* the person filled in what the page never showed. The capture is updated in place and re-receipted. */
      try {
        const r = await api("/api/p/capture-fix", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ captureId: m.captureId || "", clientId: m.clientId || "", fields: m.fields || [] }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok || !d.ok) { reply({ ok: false, error: d.error || ("server said " + r.status) }); return; }
        if (m.clientId) await L.set({ clientId: m.clientId });
        reply({ ok: true, clientId: d.clientId, receiptNo: d.receiptNo || "", fields: d.fields });
      } catch (e) { reply({ ok: false, error: String((e && e.message) || e) }); }
      return;
    }
    if (m.type === "jobBlocked") {
      /* the extension knows the page, not the row's id: the server finds the row by address. A block is a state
         with a reason and an ask, and clearing it (kind "") is how a finished step is recorded. */
      try {
        const r = await api("/api/p/job-blocked", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: m.url || "", kind: m.kind || "", ask: m.ask || "", title: m.title || "" }) });
        const d = await r.json().catch(() => ({}));
        reply({ ok: !!(d && d.ok), id: d && d.id, blocked: !!(d && d.blocked), error: d && d.error });
      } catch (e) { reply({ ok: false, error: String((e && e.message) || e) }); }
      return;
    }
    if (m.type === "parentJob") {
      const tid1 = tab ? tab.id : 0;
      const keys = ["pjob:" + tid1];
      if (tab && tab.openerTabId) keys.push("pjob:" + tab.openerTabId);
      const o = await S.get(keys);
      const own = o["pjob:" + tid1];
      const up = tab && tab.openerTabId ? o["pjob:" + tab.openerTabId] : null;
      if (own && own.job) { reply({ job: own.job }); return; }
      if (up && up.job && Date.now() - up.at < 300000) { reply({ job: up.job, inherited: true }); return; }
      reply({});
      return;
    }
    if (m.type === "traceState") {
      const tid = tab ? tab.id : 0;
      const is = await intentSnap(tid);
      const recentIntent = !!(is && is.s.intentTime && Date.now() - is.s.intentTime < 60000);
      reply({ until: await sget("trace:" + tid, 0), recentIntent });
      return;
    }
    if (m.type === "traceStart") { if (tab) await S.set({ ["trace:" + tab.id]: m.until }); return; }
    if (m.type === "trace") {
      api("/api/trace", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ time: new Date().toISOString(), tab: tab ? tab.id : 0, ev: m.ev, d: m.d, url: m.url, title: m.title }) }).catch(() => {});
      return;
    }
    if (m.type === "clientHint") { await L.set({ clientId: m.clientId }); return; }
    if (m.type === "queueInfo") { reply({ count: (await lget("queue", [])).length }); return; }
    if (m.type === "noticeSeen") { reply({ seen: await noticeDismissed(String(m.key || "")) }); return; }
    if (m.type === "noticeDismiss") { await dismissNotice(String(m.key || "")); reply({ ok: true }); return; }
    if (m.type === "flushQueueNow") {
      await flushQueue();
      const left = (await lget("queue", [])).length;
      reply({ count: left, sent: !left });
      return;
    }
    if (m.type === "whoAmI") {
      const tid = tab ? tab.id : 0;
      await setSig(tid, m.signals);
      const eff = await effectiveClient(tid);
      const ap = (await lget("authProblem", null)) || {};
      reply({ id: eff.id || "unassigned", name: eff.name, initials: initialsOf(eff.name, eff.id), source: eff.source, consultant: !!eff.consultant, candidates: eff.candidates, why: eff.why || [], authOk: !ap.on });
      return;
    }
    if (m.type === "pickClient") {
      await L.set({ clientId: m.clientId });
      await elog("info", "client confirmed by hand", m.clientId);
      reply({ ok: true });
      return;
    }
    if (m.type === "authState") {
      /* A stored flag can be out of date: a sign-in on the Setup page, a token saved by hand, or a 401 that
         has since been fixed all leave the old value behind. When a token exists, ask the server now, and
         force the check whenever the stored flag says there is a problem, so "not signed in" is only ever
         shown for a real refusal and never for a stale render. */
      const ap = (await lget("authProblem", null)) || {};
      const c0 = await cfg();
      const tail = (c0.token || "").slice(-8);
      let bad;
      if (!c0.token) bad = true;
      else if (ap.on && ap.tok && ap.tok === tail) bad = true;   // this exact token was refused: genuinely out
      else bad = await checkAuth(!!ap.on);                        // otherwise ask the server before saying it
      const now = (await lget("authProblem", {})) || {};
      if (!bad && ap.on) await setAuthProblem(false);
      reply({ problem: !!bad, why: bad ? (now.why || ap.why || "") : "", url: c0.url, queued: (await lget("queue", [])).length,
              dismissed: await noticeDismissedFor(sender) });
      return;
    }
    if (m.type === "wantBaseResume") {
      const br = await baseResumeFor();
      if (br.ok) {
        const fkey = snapKey(tab ? tab.id : 0, sender.frameId || 0);
        const prev = await sget(fkey, {});
        await S.set({ [fkey]: Object.assign({}, prev, { resume: { name: br.name, sha256: br.sha256, size: br.size, src: "the base resume on the client's record, uploaded by the extension", stored: false, path: "" } }) });
        await elog("info", "put the base resume in the form", br.name + " · " + br.sha256.slice(0, 12));
      }
      reply(br);
      return;
    }
    if (m.type === "siteSignIn") {
      /* a sign-in handed over by the site page: accepted only from the server the extension is pointed at */
      const c1 = await cfg();
      let want = "";
      try { want = new URL(c1.url).origin; } catch (e) {}
      if (!m.token || !want || m.origin !== want) { reply({ ok: false, error: "not this server" }); return; }
      /* Item 10: store the role the token actually has. A client's dashboard can hand over a CLIENT token, and storing
         it as consultant:true made every capture a consultant capture under "unassigned". Ask the server who it is. */
      const who = await tokenRole(c1.url, m.token);
      if (!who.ok) { await elog("warn", "site sign-in refused", who.error || ""); reply({ ok: false, error: who.error || "could not check this sign-in" }); return; }
      /* a renewal may not change WHO the extension is: a consultant's extension handed a client's token by an open
         client dashboard would silently file everything under that client. Changing identity is a sign-out first. */
      const prevAcct = await acct();
      if (prevAcct && (prevAcct.consultant ? !who.consultant : (who.consultant || String(prevAcct.id || prevAcct.clientId || "") !== String(who.clientId || "")))) {
        await elog("warn", "site sign-in refused: it is a different account", (prevAcct.consultant ? "consultant" : "client " + (prevAcct.id || "")) + " is signed in here; sign out first to switch");
        reply({ ok: false, error: "the extension is signed in as someone else - sign out of the extension first to switch" });
        return;
      }
      const nm = String(who.name || m.name || (who.consultant ? "staff" : "client"));
      const acctNew = who.consultant
        ? { token: m.token, clientId: "unassigned", name: nm, consultant: true, refresh: String(m.refresh || "") }
        : { token: m.token, id: who.clientId, clientId: who.clientId, name: nm, consultant: false, resumeConsent: !!who.resumeConsent, refresh: String(m.refresh || "") };
      await L.set({ backendUrl: c1.url, token: m.token, acct: acctNew,
                    authProblem: { on: false }, authNoticeOff: false });
      identCache = { t: 0, data: null };
      await elog("info", "extension signed in from the site", nm);
      await updateBadge();
      reply({ ok: true, name: nm });
      return;
    }
    if (m.type === "signOut") {
      /* One press, no confirm. Everything that could act under the old identity goes: the token, the
         account, the client picker, the cached client list, the sign-in flags and the notice dismissals.
         Anything already queued is counted and kept, never dropped, and it can only send after the next
         sign-in because flushQueue needs a token. */
      const q0 = (await lget("queue", [])) || [];
      identCache = { t: 0, data: null };
      await L.remove(["token", "acct", "clientId", "authProblem", "authNoticeOff"]);
      await S.set({ authChecked: 0 });
      await elog("info", "signed out on the extension", q0.length ? q0.length + " capture(s) held for the next sign-in" : "");
      await setAuthProblem(true, "Signed out on this extension. Sign in on the dashboard; anything already applied for sends itself then.");
      await updateBadge();
      reply({ ok: true, queued: q0.length });
      return;
    }
    if (m.type === "authNoticeDismiss") {
      /* per site, and it expires: a consultant who dismissed the notice at nine should not be silently unsigned-out
         at four. The record is the host and when it was dismissed. */
      const host = (() => { try { return new URL((sender && sender.tab && sender.tab.url) || "").hostname; } catch (e) { return ""; } })();
      const off = (await lget("authNoticeOffBy", {})) || {};
      off[host || "any"] = Date.now();
      await L.set({ authNoticeOffBy: off, authNoticeOff: true });
      reply({ ok: true, host: host });
      return;
    }
    if (m.type === "testMatch") {
      reply(matchClient(m.signals, await identities()));
      return;
    }
    if (m.type === "wantResumeCopy") {
      /* read-and-copy is allowed only for the resume upload, only when the identified client's
         profile has resumeConsent on. Unknown client = no copy. */
      const eff2 = await effectiveClient(tab ? tab.id : 0);
      if (!eff2.id) { reply({ want: false }); return; }
      if (eff2.source === "signed-in") {      // ask the server now: the client may have changed the setting on their dashboard
        try { const me = await (await api("/api/ext/me")).json(); reply({ want: !!me.resumeConsent }); } catch (e) { reply({ want: false }); }
        return;
      }
      const profs2 = await identities();
      reply({ want: !!(profs2[eff2.id] && profs2[eff2.id].resumeConsent) });
      return;
    }
    if (m.type === "tabAttribution") {
      const ac = await acct();
      if (ac && !ac.consultant) { reply({ source: "signed-in", id: ac.id, name: ac.name, candidates: [], manualName: "" }); return; }
      const a = await attribution(m.tabId, null);
      const profs = await identities();
      const eff = await effectiveClient(m.tabId);
      reply({ source: eff.source, id: eff.id, name: eff.name, candidates: a.match.candidates, manualName: a.manual ? ((profs[a.manual] || {}).name || a.manual) : "" });
      return;
    }
  if (m.type === "popupCapture") {                      // the person clicked Capture in the popup
      const t = await chrome.tabs.get(m.tabId);
      let page = { fields: [], files: [], url: t.url, title: t.title, time: new Date().toISOString() };
      try { page = await chrome.tabs.sendMessage(m.tabId, { type: "collectNow" }); } catch (e) {}
      /* the popup says Done only when this says saved: a refused page or a signed-out extension must not read "Done" */
      try { await capture(t, "manual", page); reply({ ok: true }); }
      catch (e) { reply({ ok: false, error: String((e && e.message) || e) }); }
      return;
    }
    if (!tab) return;
    if (m.type === "captureManual") {                    // a record the consultant typed in by hand
      const p = m.payload || {};
      const ac = await acct();
      if (!ac || !ac.token) { reply({ ok: false, error: "Sign in to the extension first." }); return; }
      const eff = await effectiveClient(tab.id);
      const body = { clientId: (eff && eff.id) || "unassigned", kind: "manual", trigger: "manual",
        url: p.url || tab.url, title: p.title || tab.title, time: p.time || new Date().toISOString(),
        fields: [], files: [], pageText: String(p.pageText || "").slice(0, 6000),
        meta: p.meta || {}, manualHow: String(p.manualHow || "").slice(0, 80), resume: p.resume || null,
        evidence: "entered by hand by the consultant (" + String(p.manualHow || "how it was applied not stated") + "); no capture behind it" };
      try {
        const r = await api("/api/capture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { reply({ ok: false, error: d.error || ("the server said " + r.status) }); return; }
        await elog("info", "application record entered by hand", String(p.url || "").slice(0, 120));
        reply({ ok: true, id: d.id, matchPct: (d.match || {}).pct });
      } catch (e) {
        reply({ ok: false, error: String((e && e.message) || e) });
      }
      return;
    }
    if (m.type === "captureJob") {                       // the consultant pressed "Capture this job"
      const p = m.payload || {};
      const ac = await acct();
      if (!ac || !ac.token) { reply({ ok: false, error: "Sign in to the extension first." }); return; }
      const eff = await effectiveClient(tab.id);
      const body = { clientId: (eff && eff.id) || "unassigned", kind: "job", trigger: "manual",
        url: p.url || tab.url, title: p.title || tab.title, time: p.time || new Date().toISOString(),
        fields: [], files: [], pageText: String(p.pageText || "").slice(0, 6000),
        meta: p.meta || {}, evidence: "logged by hand from the job page (no application)" };
      try {
        const r = await api("/api/capture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { reply({ ok: false, error: d.error || ("the server said " + r.status) }); return; }
        await elog("info", "job record saved by hand", String(p.url || "").slice(0, 120));
        reply({ ok: true, id: d.id });
      } catch (e) {
        reply({ ok: false, error: String((e && e.message) || e) });
      }
      return;
    }
    if (m.type === "captureResume") {          // the resume question answered from the popup
      try {
        const r = await api("/api/p/capture-resume", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ captureId: m.captureId, mode: m.mode, resume: m.resume || null }) });
        const d = await r.json().catch(() => ({}));
        if (!r.ok) { reply({ ok: false, error: d.error || ("the server said " + r.status) }); return; }
        const st = await L.get(["recent"]);
        const recent = (st.recent || []).map((x) => (x.id === m.captureId ? Object.assign({}, x, { resumeGap: null, resumeSource: d.resumeSource }) : x));
        await L.set({ recent: recent });
        if (tab) try { chrome.action.setBadgeText({ text: "", tabId: tab.id }); } catch (e) {}
        reply({ ok: true, resumeSource: d.resumeSource });
      } catch (e) { reply({ ok: false, error: String((e && e.message) || e) }); }
      return;
    }
    if (m.type === "jobSeen") {
      /* a form's own address, reached from an Apply click: the ad read on the job page stays. The form's text (its
         questions, its menus) used to replace it, and the new address wiped the answers typed so far */
      if (m.applyForm) {
        const siteN = (u) => { try { return siteOfHost(new URL(u).hostname); } catch (e) { return ""; } };
        const by = (await sget("pjob:" + tab.id, null)) || (tab.openerTabId ? await sget("pjob:" + tab.openerTabId, null) : null);
        const last = await lget("lastJob", null);
        const own = await sget("job:" + tab.id, null);
        const from = own || (tab.openerTabId ? await sget("job:" + tab.openerTabId, null) : null) || (last && siteN(last.url) === siteN(m.url) && Date.now() - last.at < 7200000 ? last : null);
        const formOnly = /(^|\/\/)smartapply\.indeed\.com\//i.test(m.url);
        if (from && ((by && Date.now() - by.at < 1800000) || (formOnly && siteN(from.url) === siteN(m.url)))) {
          if (!own) await S.set({ ["job:" + tab.id]: from });
          reply({ ok: true });
          return;
        }
      }
      const key = jobKeyOf({ url: m.url, meta: m.meta || {} });
      const prevKey = jobKeyOf(await sget("job:" + tab.id, null));
      /* a different job in this tab: the previous application's answers and identity must not follow it */
      if (prevKey && key && prevKey !== key) {
        await clearSnaps(tab.id);
        await S.remove("sig:" + tab.id);
        await elog("info", "new job in this tab", prevKey + " -> " + key);
      }
      await S.set({ ["job:" + tab.id]: { url: m.url, title: m.title, pageText: m.pageText, jdText: String(m.jdText || "").slice(0, 12000), meta: m.meta || {}, logoUrl: m.logoUrl || "" } });
      /* the catalogue hears about a job page the moment it is opened, application or not: once per
         canonical address per tab per half hour, and silently - a job page should look like a job page,
         not like a form submitting. The address is what dedupes it, so a re-render or a scroll costs
         nothing. This is also the only allowed route for a board role: the person's own browser, on a
         page they already have open; the server never fetches LinkedIn or Naukri. */
      try {
        const seen = await sget("jobSent:" + tab.id, null);
        const url = String(m.url || "").split("#")[0];
        if (url && !(seen && seen.url === url && Date.now() - seen.at < 30 * 60 * 1000)) {
          await S.set({ ["jobSent:" + tab.id]: { url: url, at: Date.now() } });
          logoData(m.logoUrl).then((companyLogo) => api("/api/ext/jobs-seen", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: url, title: m.title || "", pageText: String(m.pageText || "").slice(0, 6000), meta: m.meta || {}, companyLogo: companyLogo, time: new Date().toISOString() }) }))
            .then(async (r) => {
              const d = await r.json().catch(() => ({}));
              /* the answer goes back down the same channel the page used to report itself: the page that asked is
                 the page that answers. A second message hop to the tab was the one that went missing. */
              if (d && d.ok === false && reply) { try { reply({ ok: false, why: d.why || "" }); } catch (e) {} }
            })
            .catch((e) => { elog("warn", "the catalogue did not answer for this page", String((e && e.message) || e)); });
        }
      } catch (e) { /* quiet: the catalogue is a convenience, never a reason to disturb the page */ }
      await L.set({ lastJob: { url: m.url, title: m.title, pageText: m.pageText, jdText: String(m.jdText || "").slice(0, 12000), meta: m.meta || {}, logoUrl: m.logoUrl || "", at: Date.now() } });
    } else if (m.type === "resumeSeen" || m.type === "resumeData") {
      const fkey = snapKey(tab.id, sender.frameId || 0);
      const prevr = await sget(fkey, { fields: [], files: [] });
      const res = { name: String(m.name || "").slice(0, 120), sha256: String(m.sha256 || "").slice(0, 64), size: m.size || 0 };
      if (m.type === "resumeData" && m.dataB64) { res.dataB64 = String(m.dataB64); if (m.textOnly) res.textOnly = true; }
      /* no name and no fingerprint: the page took back the file it reported (another resume was picked) */
      await S.set({ [fkey]: Object.assign({}, prevr, { resume: (res.name || res.sha256) ? res : null }) });
    } else if (m.type === "formSnap" || m.type === "submitIntent") {
      await setSig(tab.id, m.signals);
      const fkey = snapKey(tab.id, sender.frameId || 0);
      const prev = await sget(fkey, { fields: [], files: [] });
      /* submitIntent fires before the site can reset or re-render the form, so its field set is the
         one that was actually sent. Freeze it; later snaps of a reset form must not overwrite it. */
      const isIntent = m.type === "submitIntent";
      /* a form in several steps shows only its last step at Submit: the answers of the earlier steps go with it */
      const intentFields = isIntent ? merge(prev.fields, m.fields) : prev.intentFields;
      const armed = isIntent && m.appLike;   // only an application-like submit arms the unconfirmed fallback
      const now = Date.now(), stamp = armed ? now : (prev.intentAt || 0);
      const snapNow = { fields: merge(prev.fields, m.fields), files: (m.files && m.files.length) ? m.files : prev.files, intent: isIntent ? m.why : prev.intent, intentFields, resume: prev.resume,
        builtOnSite: (m.resumeBuiltOnSite === true) || prev.builtOnSite === true,
        siteResume: (isIntent && m.siteResume) || prev.siteResume || null,
        uploadMissed: isIntent && m.appLike ? (m.resumeUploadMissed || null) : ((isIntent && m.resumeUploadMissed) || prev.uploadMissed || null),
        resumeWanted: (isIntent && m.resumeWanted === true) || prev.resumeWanted === true,
        firstFieldAt: m.firstFieldAt || prev.firstFieldAt || "", pageSeenAt: m.pageSeenAt || prev.pageSeenAt || "", siteName: m.siteName || prev.siteName || "",
        intentAt: stamp, intentTime: isIntent ? now : prev.intentTime, canConfirm: armed ? !!m.canConfirm : prev.canConfirm, intentUrl: armed ? m.url : prev.intentUrl, intentTitle: armed ? m.title : prev.intentTitle, intentMeta: armed ? (m.meta || {}) : prev.intentMeta };
      await S.set({ [fkey]: snapNow });
      /* a copy that outlives the tab and the browser, without the resume file itself */
      if (armed) scheduleUnconfirmed(tab.id, stamp, Object.assign({}, snapNow, { resume: prev.resume ? Object.assign({}, prev.resume, { dataB64: undefined }) : prev.resume }));
    } else if (m.type === "confirmSeen") {
      if (tab) await confirmSeen(tab, m);
    } else if (m.type === "confirmation") {
      await setSig(tab.id, m.signals);
      if (await lget("watch", true)) await capture(tab, "auto", m);
    } else if (m.type === "manual") {
      await capture(tab, "manual", m);
    }
  })();
  return true;
});

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "capture-confirmation" || !tab) return;
  let page = { fields: [], files: [], url: tab.url, title: tab.title, time: new Date().toISOString() };
  try { page = await chrome.tabs.sendMessage(tab.id, { type: "collectNow" }); } catch (e) {}
  await capture(tab, "manual", page);
});

self.capture = capture; // exposed so tests can drive it from DevTools

