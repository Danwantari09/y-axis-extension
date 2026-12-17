const DEFAULT_API = "http://localhost:8000";   // the downloaded zip from a hosted server has its own address here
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
async function identities() {
  if (Date.now() - identCache.t < 60000 && identCache.data) return identCache.data;
  /* two attempts: the first request after the server has been asleep is the slow one */
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const r = await api("/api/ext/clients");
      if (!r.ok) throw new Error("server " + r.status);
      identCache = { t: Date.now(), data: await r.json() };
      return identCache.data;
    } catch (e) {
      lastErr = e;
      if (attempt === 0) await new Promise((res) => setTimeout(res, 2500));
    }
  }
  await elog("warn", "client identities not loaded", String((lastErr && lastErr.message) || lastErr));
  if (!identCache.data) identCache = { t: Date.now(), data: {} };
  return identCache.data;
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
async function attribution(tabId, signals) {
  if (signals) await setSig(tabId, signals);
  const sig = signals || (await sget("sig:" + tabId, null));
  const profs = await identities();
  const m = sig ? matchClient(sig, profs) : { status: "none", candidates: [] };
  return { match: m, manual: await lget("clientId", "") };
}
async function effectiveClient(tabId) {
  const ac = await acct();
  if (ac && !ac.consultant) return { id: ac.id, source: "signed-in", name: ac.name, candidates: [] };
  const a = await attribution(tabId, null);
  const profs = await identities();
  /* consultant: the client picked in the popup ("Working on client") wins, no matching. Matching is the fallback. */
  if (ac && ac.consultant && a.manual && (!Object.keys(profs).length || profs[a.manual])) {
    const pickName = (profs[a.manual] || {}).name || "the selected client";
    /* Consultants apply from the client's own job-site account, so the email/phone on the form are that
       client's. When the form names a different client by contact details and says nothing for the picked
       one, the form wins: the capture is filed under the client on the form, with a note that the pick
       was overridden, instead of landing on the wrong client's dashboard. */
    const pickScore = ((a.match.all || []).find((s) => s.id === a.manual) || {}).score || 0;
    const topScore = ((a.match.all || [])[0] || {}).score || 0;
    /* only a contact-detail match counts as evidence against the pick (email or phone = 5, a name or a
       resume file name alone = 1-4): a stray "referred by" name field must not interrupt every capture */
    if (a.match.status === "auto" && a.match.clientId !== a.manual && pickScore === 0 && topScore >= 5) {
      await elog("warn", "form details overrode the picked client", (a.match.name || a.match.clientId) + " on the form, " + pickName + " picked");
      return { id: a.match.clientId, source: "auto", name: a.match.name, consultant: true,
               why: "the form's email/phone belong to " + (a.match.name || a.match.clientId) + " (" + pickName + " was picked)",
               overrodePick: a.manual, candidates: a.match.candidates };
    }
    return { id: a.manual, source: "picked", name: pickName, consultant: true, candidates: a.match.candidates };
  }
  if (a.match.status === "auto") {
    if (a.manual && a.manual !== a.match.clientId) await elog("warn", "auto-detect overrode the picked client", (profs[a.match.clientId] || {}).name + " won over the manual pick");
    return { id: a.match.clientId, source: "auto", name: a.match.name, why: a.match.why, candidates: a.match.candidates };
  }
  if (a.manual) return { id: a.manual, source: "picked", name: (profs[a.manual] || {}).name || a.manual, candidates: a.match.candidates };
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

async function capture(tab, trigger, page, opts) {
  opts = opts || {};
  const tid = tab.id;
  /* One row per application. A confirmation fires in every frame of the page and again on the site's
     own re-render, so the same application was posted up to five times and the server could only mark
     the extras as duplicates. The second one for the same tab and page inside 30 s is the same
     application: drop it here, before it is written. */
  if (trigger === "auto" && !opts.unconfirmed) {
    const prev = await sget("lastCap:" + tid, null);
    const here = String((page && page.url) || tab.url || "").split("?")[0];
    const role = String((page && page.meta && page.meta.jobTitle) || "").trim();
    /* the same page and the same role is the same application. Two different roles applied to from one
       listing page in quick succession are two applications and must both be kept. */
    if (prev && prev.url === here && (prev.role || "") === role && Date.now() - prev.at < 30000) {
      rtrace(tid, "capture skipped", "same application already saved");
      return;
    }
  }
  /* any real capture settles a pending submit: the "unconfirmed" fallback must not fire after it */
  if (!opts.unconfirmed) { const ps = await sget("snap:" + tid, null); if (ps && ps.intentAt) await S.set({ ["snap:" + tid]: Object.assign({}, ps, { intentAt: 0 }) }); }
  /* a hand capture (Alt+Shift+C, popup, blocked-site button) reads the form now: identify the client from it */
  if (page && page.signals) await setSig(tid, page.signals);
  const eff = await effectiveClient(tid);
  const ci = { id: eff.id || "unassigned", name: eff.name, initials: initialsOf(eff.name, eff.id) };
  const cid = ci.id;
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
  const snaps = await allSnaps(tid);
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
    const siteOf = (u) => { try { return new URL(u).hostname.split(".").slice(-2).join("."); } catch (e) { return ""; } };
    if (lj && siteOf(lj.url) === siteOf(page.url || tab.url) && lj.at && Date.now() - lj.at < 2 * 3600 * 1000) job = lj;
  }
  const jm = (job && job.meta) || {}, pm = page.meta || {};
  const meta = {
    jobTitle: jm.jobTitle || pm.jobTitle || "", company: jm.company || pm.company || "",
    location: jm.location || pm.location || "", jobId: pm.jobId || jm.jobId || "",
    reference: pm.reference || jm.reference || "", confirmationText: pm.confirmationText || ""
  };
  /* the job page's own reading of the ad wins over the confirmation page's */
  const sf = (jm.sf && Object.keys(jm.sf).length) ? jm.sf : (pm.sf && Object.keys(pm.sf).length ? pm.sf : null);
  if (sf) meta.sf = sf;
  let shot = "", shotNote = "";
  /* captureVisibleTab shoots whatever is on screen. If the person switched tabs (or, for the
     unconfirmed fallback, the tab moved to another site), a screenshot would be proof of the
     wrong page: file without one instead, and say why. */
  let fresh = tab;
  try { fresh = await chrome.tabs.get(tid); } catch (e) {}
  const freshHost = (() => { try { return new URL(fresh.url).hostname; } catch (e) { return ""; } })();
  const pageHost = (() => { try { return new URL(page.url || tab.url).hostname; } catch (e) { return ""; } })();
  if (!fresh.active) {
    /* the person moved to another tab: give it a few seconds; after that the capture is saved without
       the picture right away and the screenshot is attached when the tab is shown again */
    for (let i = 0; i < 6 && !fresh.active; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try { fresh = await chrome.tabs.get(tid); } catch (e) { break; }   // tab closed
    }
  }
  if (opts.unconfirmed && !fresh.active) {
    /* nothing else proves this one: bring the tab forward so the screenshot can be taken */
    try { await chrome.tabs.update(tid, { active: true }); await new Promise((r) => setTimeout(r, 800)); fresh = await chrome.tabs.get(tid); } catch (e) {}
  }
  const freshHost2 = (() => { try { return new URL(fresh.url).hostname; } catch (e) { return ""; } })();
  let shotLater = false;
  let fullShot = "";
  if (!fresh.active) { shotNote = "screenshot pending: the tab was not on screen; it is added when the tab is shown again"; shotLater = true; }
  else if (pageHost && freshHost2 !== pageHost) shotNote = "no screenshot: the tab had moved to another site";
  if (!shotNote) try {
    await new Promise((r) => setTimeout(r, 500));
    shot = await ownUIShot(fresh);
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
    shotNote = "screenshot refused by Chrome (" + String(e.message || e).slice(0, 80) + "); it is added when the tab is shown again";
    shotLater = true;
  }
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
  }
  /* the evidence of the attempt, captured here because it cannot be reconstructed later: what the page asked
     for, what was filled, when the first field was touched and when submit happened. */
  let snapE = {};
  try { snapE = await sget(snapKey(tid, 0), {}) || {}; } catch (e) {}
  const evFields = (Array.isArray(fields) && fields.length ? fields : (snapE.intentFields || snapE.fields || [])) || [];
  const evFilled = evFields.filter((f) => String((f && f.value) || "").trim());
  const evMissing = evFields.filter((f) => !String((f && f.value) || "").trim())
    .map((f) => ({ label: String((f && f.label) || "").slice(0, 80), reason: "the page showed it and it was left empty" }));
  const metaEv = Object.assign({}, meta, {
    fieldsAsked: evFields.length,
    fieldsFilled: evFilled.length,
    fieldsMissing: evMissing,
    formStartedAt: page.firstFieldAt || snapE.firstFieldAt || "",
    pageSeenAt: page.pageSeenAt || snapE.pageSeenAt || "",
    submittedAt: page.time || new Date().toISOString(),
    fillStatus: opts.unconfirmed ? "partial" : "allowed",
    fillReason: opts.unconfirmed ? "no confirmation page appeared after the submit" : String(page.how || "the page confirmed the application"),
    site: page.siteName || (snapE && snapE.siteName) || "",
  });
  const body = {
    clientId: cid, kind: "confirmation", trigger, url: page.url, title: page.title || tab.title, time: page.time || new Date().toISOString(),
    attribution: (eff && eff.overrodePick) ? { by: "form details", overrodePick: eff.overrodePick, why: eff.why || "" } : undefined,
    fields, resumeFile, resume, resumeBuiltOnSite: !!(page.resumeBuiltOnSite || snapE.builtOnSite), pageText: String(page.pageText || "").slice(0, 6000), job: job ? { url: job.url, title: job.title, pageText: job.pageText } : null, screenshot: shot,
    fullScreenshot: fullShot && fullShot !== shot ? fullShot : "", meta: metaEv,
    shotStrategy,
    evidence: opts.unconfirmed
      ? "submit clicked (" + (snap.intent || "submit") + "), no confirmation page seen within " + (UNCONFIRMED_AFTER_MS / 1000) + " s - unconfirmed"
      : (snap.intent ? "submit seen (" + snap.intent + ") then " : "") + "confirmed by " + (page.how || "confirmation page"),
    unconfirmed: !!opts.unconfirmed
  };
  if (shotNote) body.evidence += "; " + shotNote;
  /* the identity of THIS capture attempt: a retry carries the same key, so a server that stored the capture and then
     answered with an error page (a 502 during a restart does exactly that) cannot be given the same application twice */
  body.captureKey = (opts && opts.captureKey) || ("ck-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10));
  /* no dedupe here: nothing is ever dropped in the extension. The server keeps every capture and marks
     a real repeat (same client, page and job within 10 minutes) as a duplicate. */
  try {
    if (await tokenRefused()) {
      /* one local step is allowed before giving up: a signed-in dashboard tab can hand over a fresh sign-in. If it
         cannot, this fails here with the ask, and nothing is posted with a token the server already refused. */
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
    await S.set({ ["capAt:" + tid]: Date.now(), ["lastCap:" + tid]: { url: String(body.url || "").split("?")[0], role: String((body.meta || {}).jobTitle || "").trim(), at: Date.now() } });
    if (((await lget("authProblem", {})) || {}).on) await setAuthProblem(false);
    await clearSnaps(tid);
    /* a clean save is not news: the popup list is only for what needs a person */
    await elog("info", "capture saved", j.id + " · " + body.title);
    rtrace(tid, "capture saved", j.id + (j.duplicateOf ? " (duplicate of " + j.duplicateOf + ")" : "") + (shot ? " with screenshot" : " - " + shotNote));
    if (shotLater) await S.set({ ["shotFor:" + tid]: { id: j.id, host: pageHost, url: String(body.url || ""), at: Date.now() } });
    await flushQueue();
    if (opts.unconfirmed && !shot) {
      chrome.action.setBadgeText({ text: "!", tabId: tid }); chrome.action.setBadgeBackgroundColor({ color: "#e44126" });
      await elog("error", "unconfirmed capture saved with no screenshot", shotNote || "no picture was taken");
      ui(tid, "error", "Submit clicked, but no confirmation page appeared and no screenshot could be taken (" + (shotNote || "the tab was not on screen") + "). The capture is saved and marked unconfirmed - open the extension to see it.");
      return;
    }
    if (j.duplicateOf) {
      /* folded into the application already on the board: say so, in words. Silence here is how an application
         looked lost. */
      await elog("info", "capture folded into the earlier application", j.id + " -> " + j.duplicateOf);
      ui(tid, "info", "Filed as a step of the application already on the board for this job (" + j.duplicateOf + "). Nothing was lost and no second application was created.");
      return;
    }
    /* an unconfirmed submit is the one case the person has to act on; a clean capture says nothing */
    if (opts.unconfirmed) ui(tid, "warn", "No confirmation page appeared after the submit. Saved as unconfirmed (" + j.fields + " answers) - check the site or your email.");
    /* a held capture has to say what it is short of, on the page, with the boxes to fill: a record that just sits in
       a list is a record nobody finishes */
    const miss = missingIdentity(body);
    const unassigned = String(body.clientId || "unassigned") === "unassigned";
    if (miss.length || unassigned) {
      const eff = await effectiveClient(tid);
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
      if (await askSiteForToken()) {
        try { return await capture(tab, trigger, page, Object.assign({}, opts || {}, { reauthed: true })); }
        catch (e2) { err = e2; }
      }
    }
    const st = err && err.status;
    const auth = st === 401 || st === 403;
    if (auth) await setAuthProblem(true, "The extension is signed out or its sign-in expired, so this application is held, not saved. It sends itself when you sign in on the dashboard.");
    const kept = await queueCapture(body);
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
    const minW = Math.round(0.6 * vwPx), minH = Math.round(0.45 * vhPx);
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
    return await chrome.tabs.captureVisibleTab(tab.windowId, { format: "png" });
  } finally {
    try { await chrome.tabs.sendMessage(tab.id, { type: "hideOwnUI", on: false }); } catch (e) {}
  }
}

/* a capture saved without its screenshot gets it when its tab is shown again (same site, within 30 min) */
async function attachPendingShot(tid) {
  const p = await sget("shotFor:" + tid, null);
  if (!p) return;
  /* minutes, not a day: the picture has to be the page this application was filed on. A consultant who has since
     opened another job would otherwise hand the earlier application a picture of a different one, with nothing
     marking it. The job has to match too - the same posting id, or the same address. */
  if (Date.now() - p.at > 10 * 60 * 1000) { await S.remove("shotFor:" + tid); return; }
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
  if (!sameJob) { await S.remove("shotFor:" + tid); return; }
  await new Promise((r) => setTimeout(r, 400));
  try {
    const shot = await ownUIShot(t);
    const r = await api("/api/attach-shot", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ captureId: p.id, screenshot: shot }) });
    if (r.ok) { await S.remove("shotFor:" + tid); rtrace(tid, "screenshot added later", p.id); }   // silent: nothing to do about it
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
async function queueCapture(body) {
  const q = await lget("queue", []);
  if (q.length >= QUEUE_MAX) {
    await elog("error", "capture NOT held: the queue is full", String((body && body.url) || ""));
    return false;
  }
  q.push(body);
  try { await L.set({ queue: q }); return true; }
  catch (e) { await elog("error", "capture could not be queued", String(e.message || e)); return false; }
}

async function flushQueue() {
  const q = await lget("queue", []);
  const c0 = await cfg();
  if (!c0.token) return;            // never send held captures under an identity that is no longer signed in
  if (!q.length) return;
  const left = [];
  if (await tokenRefused()) {
    /* nothing in the queue can go while the saved sign-in is refused: they wait for the sign-in, not for a retry */
    await L.set({ queue: q });
    return;
  }
  for (const body of q) {
    try {
      const r = await api("/api/capture", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      if (!r.ok) { const err = new Error("server said " + r.status); err.status = r.status; throw err; }
      await elog("info", "queued capture sent", body.title);
      if (((await lget("authProblem", {})) || {}).on) await setAuthProblem(false);
    } catch (e) {
      left.push(body);
      /* signed out: stop here, the rest cannot go either, and retry once the person signs in again */
      if (e && (e.status === 401 || e.status === 403)) { await setAuthProblem(true, "The extension is signed out or its sign-in expired. The held applications send themselves once you sign in on the dashboard."); break; }
    }
  }
  await L.set({ queue: left });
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
async function pendingDrop(tid, stamp) { const l = await pendingList(); await pendingSet(l.filter((x) => !(x.tid === tid && x.stamp === stamp))); }

function scheduleUnconfirmed(tid, stamp) {
  pendingAdd({ tid: tid, stamp: stamp, dueAt: Date.now() + UNCONFIRMED_AFTER_MS }).catch(() => {});
  setTimeout(async () => {
    const owner = await intentSnap(tid);
    if (!owner || owner.s.intentAt !== stamp) { await pendingDrop(tid, stamp); return; }
    const sn = owner.s;
    await S.set({ [owner.key]: Object.assign({}, sn, { intentAt: 0 }) });
    await pendingDrop(tid, stamp);
    if (!(await lget("watch", true))) return;
    let t; try { t = await chrome.tabs.get(tid); } catch (e) { return; }   // tab closed
    const page = { fields: [], files: [], url: sn.intentUrl || t.url, title: sn.intentTitle || t.title, time: new Date().toISOString(), meta: sn.intentMeta || {} };
    /* the fallback used to file whatever page the click happened on: a search box with an email in it and a
       submit-shaped button became an "application" on a client's record. The page decides whether it can carry a
       confirmation, and a capture with no role is not an application either. */
    let gate = null;
    try { gate = await chrome.tabs.sendMessage(tid, { type: "mayConfirm" }, { frameId: 0 }); } catch (e) { gate = null; }   // the top frame decides: an empty iframe answers "" and would refuse every real page
    const role = String(((page.meta || {}).jobTitle) || page.title || "").trim();
    if (!gate || !gate.ok) { await elog("info", "unconfirmed capture refused: the page is not a job page", page.url + " (" + ((gate && gate.host) || "") + ")"); return; }
    if (!role) { await elog("info", "unconfirmed capture refused: no role on the page", page.url); return; }
    await elog("info", "submit without confirmation", page.url);
    await capture(t, "auto", page, { unconfirmed: true });
  }, UNCONFIRMED_AFTER_MS);
}

chrome.runtime.onMessage.addListener((m, sender, reply) => {
  (async () => {
    const tab = sender.tab;
    if (m.type === "applyClicked") {
      const tid0 = tab ? tab.id : 0;
      if (tid0 && m.job) await S.set({ ["pjob:" + tid0]: { job: m.job, at: Date.now() } });
      reply({ ok: true });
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
        await L.remove("resumeChoice:" + (m.host || ""));
        await elog("info", "resume answer undone", (m.host || "") + " for " + cid);
        reply({ ok: true, reopened: d.reopened || 0 });
      } catch (e) { reply({ ok: false, error: String((e && e.message) || e) }); }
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
      const nm = String(m.name || "staff");
      await L.set({ backendUrl: c1.url, token: m.token, acct: { token: m.token, clientId: "unassigned", name: nm, consultant: true },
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
        reply({ ok: true, resumeSource: d.resumeSource });
      } catch (e) { reply({ ok: false, error: String((e && e.message) || e) }); }
      return;
    }
    if (m.type === "jobSeen") {
      const key = jobKeyOf({ url: m.url, meta: m.meta || {} });
      const prevKey = jobKeyOf(await sget("job:" + tab.id, null));
      /* a different job in this tab: the previous application's answers and identity must not follow it */
      if (prevKey && key && prevKey !== key) {
        await clearSnaps(tab.id);
        await S.remove("sig:" + tab.id);
        await elog("info", "new job in this tab", prevKey + " -> " + key);
      }
      await S.set({ ["job:" + tab.id]: { url: m.url, title: m.title, pageText: m.pageText, meta: m.meta || {} } });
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
          api("/api/ext/jobs-seen", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: url, title: m.title || "", pageText: String(m.pageText || "").slice(0, 6000), meta: m.meta || {}, time: new Date().toISOString() }) })
            .then(async (r) => {
              const d = await r.json().catch(() => ({}));
              /* the answer goes back down the same channel the page used to report itself: the page that asked is
                 the page that answers. A second message hop to the tab was the one that went missing. */
              if (d && d.ok === false && reply) { try { reply({ ok: false, why: d.why || "" }); } catch (e) {} }
            })
            .catch((e) => { elog("warn", "the catalogue did not answer for this page", String((e && e.message) || e)); });
        }
      } catch (e) { /* quiet: the catalogue is a convenience, never a reason to disturb the page */ }
      await L.set({ lastJob: { url: m.url, title: m.title, pageText: m.pageText, meta: m.meta || {}, at: Date.now() } });
    } else if (m.type === "resumeSeen" || m.type === "resumeData") {
      const fkey = snapKey(tab.id, sender.frameId || 0);
      const prevr = await sget(fkey, { fields: [], files: [] });
      const res = { name: String(m.name || "").slice(0, 120), sha256: String(m.sha256 || "").slice(0, 64), size: m.size || 0 };
      if (m.type === "resumeData" && m.dataB64) res.dataB64 = String(m.dataB64);
      await S.set({ [fkey]: Object.assign({}, prevr, { resume: res }) });
    } else if (m.type === "formSnap" || m.type === "submitIntent") {
      await setSig(tab.id, m.signals);
      const fkey = snapKey(tab.id, sender.frameId || 0);
      const prev = await sget(fkey, { fields: [], files: [] });
      /* submitIntent fires before the site can reset or re-render the form, so its field set is the
         one that was actually sent. Freeze it; later snaps of a reset form must not overwrite it. */
      const isIntent = m.type === "submitIntent";
      const intentFields = isIntent ? m.fields : prev.intentFields;
      const armed = isIntent && m.appLike;   // only an application-like submit arms the unconfirmed fallback
      const stamp = armed ? Date.now() : (prev.intentAt || 0);
      await S.set({ [fkey]: { fields: merge(prev.fields, m.fields), files: (m.files && m.files.length) ? m.files : prev.files, intent: isIntent ? m.why : prev.intent, intentFields, resume: prev.resume,
        builtOnSite: (m.resumeBuiltOnSite === true) || prev.builtOnSite === true,
        firstFieldAt: m.firstFieldAt || prev.firstFieldAt || "", siteName: m.siteName || prev.siteName || "",
        intentAt: stamp, intentTime: isIntent ? Date.now() : prev.intentTime, intentUrl: armed ? m.url : prev.intentUrl, intentTitle: armed ? m.title : prev.intentTitle, intentMeta: armed ? (m.meta || {}) : prev.intentMeta } });
      if (armed) scheduleUnconfirmed(tab.id, stamp);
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

