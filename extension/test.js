const fs = require('fs'), vm = require('vm');
// run from the patch root or from inside the unzipped bundle
const DIR = fs.existsSync('background.js') ? '' : 'extension/';
let pass = 0, fail = 0;
function ok(name, cond, extra) { if (cond) { pass++; console.log('PASS  ' + name); } else { fail++; console.log('FAIL  ' + name + (extra ? '  -> ' + extra : '')); } }

function mkStore() {
  const d = {};
  return {
    _d: d,
    async get(k) { if (typeof k === 'string') return k in d ? { [k]: d[k] } : {}; const keys = k ? (Array.isArray(k) ? k : Object.keys(k)) : Object.keys(d); const o = {}; keys.forEach(x => { if (x in d) o[x] = d[x]; }); return o; },
    async set(o) { Object.assign(d, o); },
    async remove(k) { delete d[k]; }
  };
}
const PROFILES = {
  c1: { id: 'c1', name: 'Asha Rao', email: 'asha@example.com', phone: '9876543210' },
  c2: { id: 'c2', name: 'Vikram Menon', email: 'vikram@example.com', phone: '9812345678' }
};
const sent = [], BODIES = [], MSG = [], CLOSED = [];
let badgeText = [], authReply = null;
let BG_CHROME = null;
let fetchMode = 'ok';
let clientsMode = 'ok', captureDelay = 0;   // 0.24.45: client list outage / missing pick, slow capture POST
function makeChrome() {
  return {
    storage: { session: mkStore(), local: mkStore(), onChanged: { addListener() {} } },
    runtime: { onStartup: { addListener() {} }, onInstalled: { addListener() {} }, onMessage: { addListener(fn) { MSG.push(fn); } }, lastError: null },
    action: { setBadgeText(o) { badgeText.push((o && o.text) || ''); return Promise.resolve(); }, setBadgeBackgroundColor() {} },
    tabs: {
      onActivated: { addListener() {} },
      onRemoved: { addListener(fn) { CLOSED.push(fn); } },
      onUpdated: { addListener() {} },
      sendMessage(tid, m) { sent.push(m); return Promise.resolve(); },
      get() { return Promise.resolve({ id: 7, active: true, url: 'https://jobs.example.com/apply/1', windowId: 1 }); },
      query() { return Promise.resolve([]); },
      captureVisibleTab() { return Promise.resolve('data:image/png;base64,AAA'); }
    },
    windows: { onFocusChanged: { addListener() {} } },
    commands: { onCommand: { addListener() {} } },
    alarms: { create() {}, clear() { return Promise.resolve(true); }, onAlarm: { addListener() {} } }
  };
}
function load(file) {
  const chrome = makeChrome();
  const fetch = async (url, opts) => {
    if (String(url).indexOf('/api/ext/clients') !== -1) {
      if (clientsMode === 'down') return { ok: false, status: 502, async json() { return {}; } };
      if (clientsMode === 'hang') return new Promise(function () {});
      if (clientsMode === 'missing') return { ok: true, status: 200, async json() { return { c2: PROFILES.c2 }; } };
      return { ok: true, status: 200, async json() { return PROFILES; } };
    }
    if (String(url).indexOf('/api/ext/me') !== -1) {
      const tok = String(((opts && opts.headers) || {}).Authorization || '');
      if (/client-tok/.test(tok)) return { ok: true, status: 200, async json() { return { clientId: 'c2', name: 'Vikram Menon', resumeConsent: false }; } };
      if (/cons-tok/.test(tok)) return { ok: true, status: 200, async json() { return { clientId: 'unassigned', name: 'Consultant (ravi)', consultant: true }; } };
      return { ok: false, status: 401, async json() { return { error: 'sign in required' }; } };
    }
    if (String(url).indexOf('/api/p/whoami') !== -1) {
      const tok = String(((opts && opts.headers) || {}).Authorization || '');
      if (/staff-tok/.test(tok)) return { ok: true, status: 200, async json() { return { ok: true, username: 'ravi', role: 'staff' }; } };
      return { ok: false, status: 401, async json() { return { error: 'sign in required' }; } };
    }
    if (String(url).indexOf('/api/p/resume-memory/forget') !== -1) return { ok: true, status: 200, async json() { return { ok: true, reopened: 0 }; } };
    if (String(url).indexOf('/api/capture') !== -1) {
      try { BODIES.push(JSON.parse((opts && opts.body) || '{}')); } catch (e) {}
      if (captureDelay) await new Promise(function (r) { setTimeout(r, captureDelay); });
      if (fetchMode === '401') return { ok: false, status: 401, async json() { return { error: 'sign in required' }; } };
      if (fetchMode === 'down') throw new Error('Failed to fetch');
      return { ok: true, status: 200, async json() { return { id: 'cap-1', fields: 3 }; } };
    }
    return { ok: true, status: 200, async json() { return {}; } };
  };
  const ctx = { chrome, fetch, console, setTimeout, clearTimeout, setInterval, clearInterval, URL, URLSearchParams, Date, JSON, Map, Promise, Math, Error, String, Number, Array, Object, RegExp, TextEncoder };
  vm.createContext(ctx);
  ctx.self = ctx;
  vm.runInContext(fs.readFileSync(DIR + file, 'utf8'), ctx, { filename: file });
  return { ctx, chrome };
}

(async () => {
  // ---------- background.js ----------
  const { ctx, chrome } = load('background.js');

  const m1 = ctx.matchClient({ emails: ['asha@example.com'], phones: [], names: [], files: [] }, PROFILES);
  ok('matchClient: known email -> auto, right client', m1.status === 'auto' && m1.clientId === 'c1', JSON.stringify(m1));
  ok('matchClient: returns every score (needed for the pick check)', Array.isArray(m1.all) && m1.all[0].id === 'c1' && m1.all[0].score === 5, JSON.stringify(m1.all));

  // consultant signed in, client c1 picked in the popup
  await chrome.storage.local.set({ acct: { id: "consultant", name: "Consultant (ravi)", consultant: true, token: "t" }, clientId: "c1" });

  // the form is clearly for c2
  await chrome.storage.session.set({ 'sig:7': { emails: ['vikram@example.com'], phones: [], names: [], files: [] } });
  const e1 = await ctx.effectiveClient(7);
  ok('pick c1 + form names c2 -> files under c2, the client on the form', e1.source === 'auto' && e1.id === 'c2', JSON.stringify(e1));
  ok('the override is recorded', e1.overrodePick === 'c1' && /c1|picked/.test(e1.why || ''), JSON.stringify(e1));

  // the form matches the pick
  await chrome.storage.session.set({ 'sig:7': { emails: ['asha@example.com'], phones: [], names: [], files: [] } });
  const e2 = await ctx.effectiveClient(7);
  ok('pick c1 + form matches c1 -> files under c1, no question', e2.source === 'picked' && e2.id === 'c1', JSON.stringify(e2));

  // no identity on the form at all (the LinkedIn case): the pick stands
  await chrome.storage.session.set({ 'sig:7': { emails: [], phones: [], names: [], files: [] } });
  const e3 = await ctx.effectiveClient(7);
  ok('pick c1 + no identity on the form -> pick stands', e3.source === 'picked' && e3.id === 'c1', JSON.stringify(e3));

  // a weak hint for another client must not nag
  await chrome.storage.session.set({ 'sig:7': { emails: [], phones: [], names: ['Vikram Menon'], files: [] } });
  const e4 = await ctx.effectiveClient(7);
  ok("pick c1 + name-only hint for c2 (score 4) -> pick stands (no nag)", e4.source === "picked" && e4.id === "c1", JSON.stringify(e4));

  // ---------- failure handling: 401 is not "server down" ----------
  fetchMode = '401';
  sent.length = 0;
  const tab = { id: 7, url: 'https://jobs.example.com/apply/1', title: 'Apply - Acme', active: true, windowId: 1 };
  const page = { fields: [{ label: 'Email', name: 'email', type: 'email', value: 'asha@example.com' }], files: [], url: 'https://jobs.example.com/apply/1', title: 'Apply - Acme', time: new Date().toISOString(), meta: {}, how: 'confirmation page' };
  await ctx.capture(tab, 'auto', page);
  const q = (await chrome.storage.local.get('queue')).queue || [];
  ok('401: the capture is kept in the retry queue', q.length === 1, 'queue=' + q.length);
  const msgs = sent.filter(m => m.type === 'ui' && m.kind === 'error').map(m => m.text);
  ok('401: the message says the sign-in expired, not "start the server"', msgs.some(t => /signed out or its sign-in expired/i.test(t)), JSON.stringify(msgs));
  ok('401: it does not tell staff to run python3 server.py', !msgs.some(t => /python3/.test(t)), JSON.stringify(msgs));
  const notes = (await chrome.storage.local.get('recent')).recent || [];
  ok('401: recent list marks it "sign-in expired"', notes.some(n => /sign-in expired/.test(n.status)), JSON.stringify(notes.map(n => n.status)));
  const logs = (await chrome.storage.local.get('elog')).elog || [];
  ok('401: error log records "not signed in"', logs.some(l => /not signed in/.test(l.event)), JSON.stringify(logs.map(l => l.event)));
  const ap = (await chrome.storage.local.get('authProblem')).authProblem || {};
  ok('401: the extension records that it is signed out, so the icon can stay red', ap.on === true, JSON.stringify(ap));
  ok('401: the toolbar badge shows ! and not the client initials', badgeText.slice().pop() === '!', JSON.stringify(badgeText.slice(-3)));
  const onAuth = MSG[MSG.length - 1];
  await new Promise(function (res) { onAuth({ type: 'authState' }, { tab: tab }, function (r) { authReply = r; res(); }); });
  ok('401: a job page asking about the sign-in is told there is a problem', !!(authReply && authReply.problem), JSON.stringify(authReply));
  ok('401: it is told how many applications are held', !!(authReply && authReply.queued >= 1), JSON.stringify(authReply));

  // ---------- failure handling: server down keeps the old, accurate message ----------
  /* the server-down case is a signed-in extension whose network dropped: the sign-in itself is not in question, so the
     refusal state left by the 401 block above is cleared first. This block is about the network message. */
  await chrome.storage.local.set({ authProblem: { on: false } });
  fetchMode = 'down';
  sent.length = 0;
  await ctx.capture(tab, 'auto', page);
  const msgs2 = sent.filter(m => m.type === 'ui' && m.kind === 'error').map(m => m.text);
  ok('network failure: queued and told it will resend', msgs2.some(t => /queued and (will )?send(s)? itself/.test(t)) && !msgs2.some(t => /python3/.test(t)), JSON.stringify(msgs2));
  const q2 = (await chrome.storage.local.get('queue')).queue || [];
  ok('network failure: both captures are held', q2.length === 2, 'queue=' + q2.length);

  // ---------- content.js: sensitive-field filter and job context ----------
  const cs = fs.readFileSync(DIR + 'content.js', 'utf8');
  const mre = cs.match(/var SENSITIVE = (\/.*?\/i);/);
  ok('content.js: SENSITIVE pattern found', !!mre);
  const SENS = eval(mre[1]);
  const keep = ['Year of passing', 'Authorized to work in India', 'Total experience', 'First name', 'Current company', 'Pincode', 'Notice period'];
  const drop = ['Password', 'Passcode', 'Passport number', 'Card number', 'CVV', 'OTP', 'SSN', 'PIN', 'Aadhaar number', 'PAN number', 'Account number', 'CSRF token'];
  keep.forEach(l => ok('SENSITIVE keeps "' + l + '"', !SENS.test(l)));
  drop.forEach(l => ok('SENSITIVE drops "' + l + '"', SENS.test(l)));

  // jobContext: lift the function plus its memo vars out of the file and run it against fake pages
  const start = cs.indexOf('  var ctxUrl');
  const fnStart = cs.indexOf('function jobContext()', start);
  let i = cs.indexOf('{', fnStart), depth = 0, end = -1;
  for (; i < cs.length; i++) { if (cs[i] === '{') depth++; else if (cs[i] === '}') { depth--; if (depth === 0) { end = i + 1; break; } } }
  const snippet = cs.slice(start, end);
  function makeCtx(loc, title, files, text) {
    const document = { title, querySelectorAll(sel) { return sel === 'input[type=file]' ? files : []; } };
    const factory = new Function('location', 'document', 'knownJobHost', 'labelFor', 'pageText', snippet + '; return jobContext;');
    return factory(loc, document, () => /greenhouse\.io|lever\.co|naukri\.com|linkedin\.com/.test(loc.hostname), (f) => f.name || '', () => text);
  }
  ok('jobContext: bank transfer page is NOT a job application', makeCtx({ href: 'https://www.hdfcbank.com/transfer', pathname: '/transfer', hostname: 'www.hdfcbank.com' }, 'Transfer money', [], 'Amount Payee Account Submit')() === false);
  ok('jobContext: Greenhouse job page IS', makeCtx({ href: 'https://boards.greenhouse.io/acme/jobs/123', pathname: '/acme/jobs/123', hostname: 'boards.greenhouse.io' }, 'Acme', [], '')() === true);
  ok('jobContext: company careers path IS', makeCtx({ href: 'https://careers.acme.com/apply/456', pathname: '/apply/456', hostname: 'careers.acme.com' }, 'Apply', [], '')() === true);
  ok('jobContext: unknown ATS with a resume upload IS', makeCtx({ href: 'https://jobs.someco.com/f/abc', pathname: '/f/abc', hostname: 'jobs.someco.com' }, 'Form', [{ name: 'resume', id: '', getAttribute() { return '.pdf'; } }], '')() === true);
  ok('jobContext: unknown form whose text is a job ad IS', makeCtx({ href: 'https://apply.someco.com/f/abc', pathname: '/f/abc', hostname: 'apply.someco.com' }, 'Form', [], 'Responsibilities: build things. Apply below.')() === true);
  ok('jobContext: plain newsletter form is NOT', makeCtx({ href: 'https://www.someco.com/newsletter', pathname: '/newsletter', hostname: 'www.someco.com' }, 'Newsletter', [], 'Email address Submit')() === false);

  {
    const { ctx: cx, chrome: ch } = load('background.js');
    const old = 'https://yaxis-status' + '.onrender.com';
    await ch.storage.local.set({ backendUrl: old });
    await cx.dropOldAddress();
    ok('old site: a signed-out extension forgets the old address', !(await ch.storage.local.get('backendUrl')).backendUrl);
    await ch.storage.local.set({ backendUrl: old, acct: { token: 'x' } });
    await cx.dropOldAddress();
    ok('old site: a signed-in extension is left alone', (await ch.storage.local.get('backendUrl')).backendUrl === old);
    ok('the alarm can file a submit the timer missed', typeof cx.fileUnconfirmed === 'function');
  }
  // ---------- a form in steps, and the next job started while the last one is still being saved ----------
  {
    const { ctx: cx, chrome: ch } = load('background.js');
    const say = MSG[MSG.length - 1], W = (ms) => new Promise((r) => setTimeout(r, ms));
    fetchMode = 'ok';
    await ch.storage.local.set({ acct: { id: 'consultant', name: 'Consultant (ravi)', consultant: true, token: 't' }, clientId: 'c1' });
    const T = { id: 21, url: 'https://www.linkedin.com/jobs/search-results/', title: 'PM | One | LinkedIn', active: true, windowId: 1 };
    const F = (l, v) => ({ label: l, name: '', type: 'textarea', value: v });
    const tell = async (m) => { say(m, { tab: T, frameId: 0 }, () => {}); await W(40); };
    const meta = (id, co) => ({ jobId: id, company: co, jobTitle: 'PM' });
    const conf = (id, co) => ({ fields: [], files: [], url: T.url, title: 'PM | ' + co + ' | LinkedIn', time: new Date().toISOString(), meta: meta(id, co) });
    const labels = (b) => ((b || {}).fields || []).map((f) => f.label).join(',');
    const of = (co) => BODIES.filter((b) => (b.meta || {}).company === co);
    await tell({ type: 'newApplication' });
    await tell({ type: 'formSnap', fields: [F('Cover letter', 'Dear')], files: [] });
    await tell({ type: 'submitIntent', why: 'button click', appLike: true, fields: [F('Notice period', '30')], files: [], url: T.url, title: 'PM | One | LinkedIn', meta: meta('1', 'One') });
    captureDelay = 700;
    const saving = cx.capture(T, 'auto', conf('1', 'One'));
    await W(200);
    await tell({ type: 'newApplication' });
    await tell({ type: 'formSnap', fields: [F('Why us', 'Because')], files: [] });
    await saving; captureDelay = 0;
    ok('steps: the answers of every step are filed, not only the last', /Cover letter/.test(labels(of('One')[0])) && /Notice period/.test(labels(of('One')[0])), labels(of('One')[0]));
    const kept = (await ch.storage.session.get('snap:21'))['snap:21'];
    ok('steps: a slow save does not wipe the answers of the next job', !!kept && kept.fields.some((f) => f.label === 'Why us'), JSON.stringify(kept));
    await tell({ type: 'submitIntent', why: 'button click', appLike: true, fields: [], files: [], url: T.url, title: 'PM | Two | LinkedIn', meta: meta('2', 'Two') });
    await tell({ type: 'newApplication' });
    await W(1500);
    const two = of('Two')[0];
    ok('a submit still waiting when the next Easy Apply starts is filed with its own answers', labels(two) === 'Why us', labels(two));
    ok('and it is filed as unconfirmed, never as applied', !!two && (two.unconfirmed === true || /unconfirmed/.test(two.evidence || '')), JSON.stringify(two && [two.unconfirmed, two.evidence]));
  }

  console.log('0.13.0 block done: ' + pass + ' passed so far');
  await more();
})();

async function more() {
  const { ctx, chrome } = load('background.js');
  BG_CHROME = chrome;
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const tab = { id: 7, url: 'https://jobs.example.com/view/2', title: 'Apply', active: true, windowId: 1 };

  // ---- signals merge instead of replace ----
  await chrome.storage.session.set({ 'sig:7': { emails: ['asha@example.com'], phones: [], names: [], files: [] } });
  const onMsg = MSG[MSG.length - 1];   // the handler from the background.js loaded above
  const fire = (m, frameId) => onMsg(m, { tab: { id: 7 }, frameId: frameId || 0 }, () => {});
  fire({ type: 'formSnap', fields: [{ label: 'First name', name: 'first', type: 'text', value: 'Asha' }], files: [], signals: { emails: [], phones: [], names: ['Asha Rao'], files: [] } });
  await sleep(80);
  const sig = (await chrome.storage.session.get('sig:7'))['sig:7'];
  ok('setSig merges: the email survives a later name-only step', (sig.emails || []).includes('asha@example.com'), JSON.stringify(sig));
  ok('setSig merges: the later name is kept too', (sig.names || []).includes('Asha Rao'), JSON.stringify(sig));

  // ---- frame-aware snapshots compose into one capture ----
  BODIES.length = 0; fetchMode = 'ok';
  await chrome.storage.session.set({
    'snap:7': { fields: [{ label: 'Email', name: 'email', type: 'email', value: 'asha@example.com' }], files: [] },
    'snap:7:3': { fields: [{ label: 'Phone', name: 'phone', type: 'tel', value: '9876543210' }], files: ['Asha_Rao_CV.pdf'] }
  });
  const page = { fields: [], files: [], url: 'https://jobs.example.com/view/2', title: 'Apply', time: new Date().toISOString(), meta: {}, how: 'confirmation page' };
  await ctx.capture(tab, 'manual', page);
  const body = BODIES[BODIES.length - 1] || {};
  const labels = (body.fields || []).map(f => f.label).sort();
  ok('frame snapshot: the top frame answer is filed', labels.indexOf('Email') !== -1, JSON.stringify(labels));
  ok('frame snapshot: the iframe answer is filed too', labels.indexOf('Phone') !== -1, JSON.stringify(labels));
  ok('frame snapshot: the resume uploaded inside the iframe is filed', body.resumeFile === 'Asha_Rao_CV.pdf', JSON.stringify(body.resumeFile));
  ok('frame snapshot: the save clears every frame key', Object.keys((await chrome.storage.session.get(null))).filter(k => k.indexOf('snap:7') === 0).length === 0);

  // ---- snapshot-by-job: a new job in the tab clears answers and identity ----
  await chrome.storage.session.set({
    'job:7': { url: 'https://jobs.example.com/view/1', meta: { jobId: '1' } },
    'snap:7': { fields: [{ label: 'Email', name: 'email', type: 'email', value: 'old@example.com' }], files: [] },
    'sig:7': { emails: ['old@example.com'], phones: [], names: [], files: [] }
  });
  fire({ type: 'jobSeen', url: 'https://jobs.example.com/view/2', title: 'Second job', pageText: 'responsibilities apply', meta: { jobId: '2' } });
  await sleep(150);
  const after = await chrome.storage.session.get(null);
  ok('new job: the previous application answers are dropped', !Object.keys(after).some(k => k.indexOf('snap:7') === 0), JSON.stringify(Object.keys(after)));
  ok('new job: the previous identity signals are dropped', !after['sig:7'], JSON.stringify(after['sig:7'] || null));
  ok('new job: the tab now tracks the new job', (after['job:7'] || {}).meta && after['job:7'].meta.jobId === '2');

  await chrome.storage.session.set({ 'snap:7': { fields: [{ label: 'Email', name: 'email', type: 'email', value: 'keep@example.com' }], files: [] } });
  fire({ type: 'jobSeen', url: 'https://jobs.example.com/view/2', title: 'Second job', pageText: 'responsibilities apply', meta: { jobId: '2' } });
  await sleep(150);
  ok('same job: the answers are kept', Object.keys((await chrome.storage.session.get(null))).some(k => k === 'snap:7'));

  // ---- one confirmation per tab: the echo from another frame is ignored ----
  BODIES.length = 0;
  await chrome.storage.session.remove('capAt:7');   // the manual capture above filed this tab a moment ago
  await chrome.storage.session.set({ 'snap:7': { fields: [{ label: 'Email', name: 'email', type: 'email', value: 'asha@example.com' }], files: [] } });
  await ctx.capture(tab, 'auto', page);
  await chrome.storage.session.set({ 'snap:7': { fields: [{ label: 'Email', name: 'email', type: 'email', value: 'asha@example.com' }], files: [] } });
  await ctx.capture(tab, 'auto', { ...page, url: 'https://boards.greenhouse.io/embed/job_app' });
  ok('echo guard: two frames confirming the same tab file one capture', BODIES.length === 1, 'posted=' + BODIES.length);

  // ---- LinkedIn identity read from the page ----
  const cs = fs.readFileSync(DIR + 'content.js', 'utf8');
  function extract(name) {
    const at = cs.indexOf('function ' + name + '(');
    let i = cs.indexOf('{', at), depth = 0;
    for (; i < cs.length; i++) { if (cs[i] === '{') depth++; else if (cs[i] === '}') { depth--; if (!depth) return cs.slice(at, i + 1); } }
  }
  const liSrc = cs.slice(cs.indexOf('  var liCache'), cs.indexOf('  function signals(c)')) + extract('signals');
  const fakeImg = { getAttribute: () => 'Asha Rao' };
  const fakeA = { getAttribute: () => '/in/asha-rao-1a2b/' };
  const fakeDlg = { innerText: 'Contact info\nEmail address\nasha@example.com\nPhone country code\n+91 98765 43210\nUpload resume' };
  function linkedin(IS_LI, dlgText) {
    const location = { pathname: '/jobs/view/4123456789/', origin: 'https://www.linkedin.com', href: 'https://www.linkedin.com/jobs/view/4123456789/' };
    const document = { body: { innerText: '' } };
    const deepOne = (sel) => {
      if (sel.indexOf('img.global-nav') !== -1) return fakeImg;
      if (sel.indexOf('a.global-nav') === 0) return fakeA;
      if (sel.indexOf('.jobs-easy-apply-modal') === 0) return dlgText === null ? null : { innerText: dlgText };
      return null;
    };
    const deepAll = (sel) => (sel.indexOf('a[href*="/in/"]') === 0 ? [fakeA] : []);
    const f = new Function('IS_LI', 'location', 'document', 'deepOne', 'deepAll', 'txt1', 'Date', 'applyBoxes', liSrc + '; return signals;');
    return f(IS_LI, location, document, deepOne, deepAll, (el) => (el.innerText || ''), Date, () => []);
  }
  const sigLI = linkedin(true, fakeDlg.innerText)({ fields: [{ label: 'First name', name: 'first', type: 'text', value: 'Asha' }, { label: 'Last name', name: 'last', type: 'text', value: 'Rao' }], files: ['Asha_Rao_CV.pdf'] });
  ok('LinkedIn: the profile name is a signal', (sigLI.names || []).includes('Asha Rao'), JSON.stringify(sigLI.names));
  ok('LinkedIn: the email shown in the apply window is a signal', (sigLI.emails || []).includes('asha@example.com'), JSON.stringify(sigLI.emails));
  ok('LinkedIn: the phone shown in the apply window is a signal', (sigLI.phones || []).length === 1, JSON.stringify(sigLI.phones));
  ok('LinkedIn: the public profile URL is recorded', (sigLI.profileUrl || [])[0] === 'https://www.linkedin.com/in/asha-rao-1a2b/', JSON.stringify(sigLI.profileUrl));
  const sigNoLI = linkedin(false, fakeDlg.innerText)({ fields: [{ label: 'Email', name: 'email', type: 'email', value: 'x@y.com' }], files: [] });
  ok('non-LinkedIn sites: no profile read, no URL', (sigNoLI.profileUrl || []).length === 0 && (sigNoLI.emails || []).length === 1, JSON.stringify(sigNoLI));

  await more3();
}

async function more3() {
  // ---- 0.15.0: the apply window is a native <dialog>; the messaging overlay must never win ----
  const cs3 = fs.readFileSync(DIR + 'content.js', 'utf8');
  ok('no stray backspace bytes left in content.js (they broke two regexes)', cs3.indexOf('\x08') === -1, 'found ' + (cs3.match(/\x08/g) || []).length);
  const boxSrc = cs3.slice(cs3.indexOf('  var APPLY_BOX'), cs3.indexOf('  function collect()'));
  ok('the apply-window block was extracted', boxSrc.indexOf('function controls()') !== -1 && boxSrc.indexOf('function applyBoxes()') !== -1);
  function mkEl(tag, classes, parent) {
    const e = { tagName: tag, nodeType: 1, classList: classes || [], className: (classes || []).join(' '), parentNode: parent || null, _kids: [],
      closest(sel) { const want = sel.split(',').map(s => s.trim()).filter(s => s.charAt(0) === '.').map(s => s.slice(1)); let n = e; while (n) { if (n.classList && n.classList.some(c => want.indexOf(c) !== -1)) return n; n = n.parentNode; } return null; },
      querySelector() { return e._kids.length ? e._kids[0] : null; } };
    return e;
  }
  function mkInput(parent) { const i = mkEl('INPUT', [], parent); parent._kids.push(i); return i; }
  function build(boxes, all, isLI, pathname, search) {
    const location = { href: 'https://www.linkedin.com' + (pathname || '/jobs/view/1/') + (search || ''), pathname: pathname || '/jobs/view/1/', search: search || '' };
    const deepAll = (sel) => (String(sel).indexOf('input, select, textarea') === 0 ? all : boxes);
    const f = new Function('deepAll', 'IS_LI', 'location', 'Date', boxSrc + '; return { controls: controls, applyContext: applyContext, applyBoxes: applyBoxes };');
    return f(deepAll, isLI, location, Date);
  }
  const body = mkEl('BODY', []);
  const chat = mkEl('DIV', ['msg-overlay', 'msg-convo-wrapper'], body);
  const chatInputs = []; for (let i = 0; i < 6; i++) chatInputs.push(mkInput(chat));
  const dlg = mkEl('DIALOG', [], body);
  dlg.open = true;   // an open <dialog>: a closed one is ignored (0.24.27.2)
  const applyInputs = []; for (let i = 0; i < 3; i++) applyInputs.push(mkInput(dlg));
  const env = build([chat, dlg], chatInputs.concat(applyInputs), true, '/jobs/view/4501471037/', '?applicantTrackingSystemName=LinkedIn');
  const got = env.controls();
  ok('LinkedIn: the apply dialog wins over the messaging overlay', got.length === 3, 'got ' + got.length);
  ok('LinkedIn: not one field comes from the chat widget', got.every(e => !e.closest('.msg-overlay')), JSON.stringify(got.map(e => !!e.closest('.msg-overlay'))));
  ok('LinkedIn: the apply window counts as an apply context', env.applyContext() === true);
  const shut = mkEl('DIALOG', [], body); mkInput(shut); shut.open = false;
  const envShut = build([shut], [], true, '/jobs/view/4501471037/', '');
  ok('LinkedIn: a closed <dialog> with fields is not an apply window (0.24.27.2)', envShut.applyBoxes().length === 0, 'got ' + envShut.applyBoxes().length);
  const envNone = build([], chatInputs, true, '/jobs/view/4501471037/', '');
  ok('LinkedIn with no apply window: no controls at all', envNone.controls().length === 0);
  const envPlain = build([], chatInputs.concat(applyInputs), false, '/careers/apply/9/', '');
  ok('a normal career site: chat fields are excluded, the rest are read', envPlain.controls().length === 3, 'got ' + envPlain.controls().length);

  const pageBody = mkEl('BODY', []);
  const searchF = mkEl('FORM', ['search'], pageBody); mkInput(searchF);
  const news = mkEl('FORM', ['newsletter'], pageBody); mkInput(news); mkInput(news);
  const applyForm = mkEl('FORM', ['application'], pageBody);
  const applyFields = []; for (let i = 0; i < 5; i++) applyFields.push(mkInput(applyForm));
  const envForms = build([searchF, news, applyForm], [].concat(searchF._kids, news._kids, applyFields), false, '/careers/apply/9/', '');
  const gotForms = envForms.controls();
  ok('a career site: the application form wins over the search and newsletter boxes', gotForms.length === 5, 'got ' + gotForms.length);
  ok('a career site: no search or newsletter field in the proof', gotForms.every(e => e.parentNode === applyForm), JSON.stringify(gotForms.map(e => e.parentNode && e.parentNode.className)));
  const envRoute = build([], [], true, '/jobs/view/4501471037/', '?applicantTrackingSystemName=LinkedIn');
  ok('the apply route alone is an apply context', envRoute.applyContext() === true);
  ok('a plain job page is not an apply context', build([], [], true, '/jobs/view/4501471037/', '').applyContext() === false);

  // our own questions must never read as the site's confirmation
  const cfSrc = cs3.match(/var CONFIRM = (\/.*\/i);/), CF = cfSrc && eval(cfSrc[1]);
  const askSrc = cs3.slice(cs3.indexOf('function missAsk(m)'), cs3.indexOf('function appliedButtons()')), said = [];
  const asks = new Function('missPaint', 'captureNow', 'ask1', askSrc.slice(0, askSrc.indexOf('/* An apply form that closes')) + '; return missAsk;')((k, t, x, b) => said.push([t, x].concat(b.map(q => q[0])).join(' ')), () => {}, () => {});
  ['off', 'submit', 'unsure', 'pic', 'closed-nopic', 'closed-unsure', 'closed-form', 'reopened-nopic', 'reopened'].forEach(kind => { asks({ kind, role: 'Waiter', company: 'Sample Bistro' }); asks({ kind, away: true, key: 'k', tid: 1 }); });
  ok('every kind of miss has a message', said.length === 18, String(said.length));
  ok('none of our own messages reads as a confirmation', !!CF && !said.some(x => CF.test(x)), CF ? said.filter(x => CF.test(x)).join(' | ') : 'CONFIRM not found');
  ok('the page reader skips our own boxes', /hasAttribute\("data-ys-ui"\) \? null/.test(cs3));
  // LinkedIn's Review step has nothing left to fill in: its Submit click must still count, and only there
  const lsSrc = cs3.slice(cs3.indexOf('function liSubmit('), cs3.indexOf('function intent(why, btnText)'));
  const liSub = (li, ctx) => new Function('IS_LI', 'isFinalSubmit', 'applyContext', 'applyFlowUrl', lsSrc + '; return liSubmit;')(li, t => /submit/i.test(t), () => ctx, () => flow);
  let flow = false;
  ok('LinkedIn: "Submit application" counts with no form boxes in view', liSub(true, false)('Submit application') === true);
  ok('LinkedIn: another "Submit" outside an application does not count', liSub(true, false)('Submit feedback') === false);
  ok('other sites keep their own rule', !liSub(false, true)('Submit application'));
  flow = true;
  ok('a form on its own address (Indeed review step): Submit counts with no boxes in view', liSub(false, false)('Submit your application') === true);
  flow = false;
  const flowAt = (h, p) => new Function('IS_LI', 'location', cs3.slice(cs3.indexOf('function applyFlowUrl('), cs3.indexOf('/* the address of this page without its query')) + '; return applyFlowUrl();')(false, { hostname: h, pathname: p });
  ok('form addresses are known: Indeed, Lever, Workday, SmartRecruiters, Ashby', flowAt('smartapply.indeed.com', '/beta/indeedapply/form/x') && flowAt('jobs.lever.co', '/a/b/apply') && flowAt('a.wd3.myworkdayjobs.com', '/C/job/B/apply/applyManually') && flowAt('jobs.smartrecruiters.com', '/oneclick-ui/company/A') && flowAt('jobs.ashbyhq.com', '/a/b/application'));
  ok('job pages are not form addresses', !flowAt('in.indeed.com', '/viewjob') && !flowAt('www.naukri.com', '/job-listings-apply-manager-1') && !flowAt('jobs.lever.co', '/a/b'));
  // step buttons must not arm the unconfirmed fallback; submit must
  const stepSrc = cs3.match(/var STEP_BTN = (\/.*?\/i);/)[1];
  const STEP = eval(stepSrc);
  ok('STEP_BTN matches Next/Save/Review/Discard', ['Next', 'Save', 'Review', 'Discard', 'Cancel'].every(t => STEP.test(t)), 'Next=' + STEP.test('Next'));
  ok('STEP_BTN does not match Submit application or Easy Apply', !STEP.test('Submit application') && !STEP.test('Easy Apply'));
  const refSrc = cs3.slice(cs3.indexOf('var ref = t.match('), cs3.indexOf('var ref = t.match(') + 120);
  ok('the reference regex uses a real word boundary now', refSrc.indexOf('\\b') !== -1 && refSrc.indexOf('\x08') === -1, refSrc.slice(0, 60));

  // ---------- content.js: the Salesforce fields read off the job page ----------
  const csSf = fs.readFileSync(DIR + 'content.js', 'utf8');
  const sfStart = csSf.indexOf('  var SKILL_WORDS');
  const sfFn = csSf.indexOf('function sfFromPage(', sfStart);
  ok('content.js: the Salesforce extractor is in the file', sfStart !== -1 && sfFn !== -1);
  let si = csSf.indexOf('{', sfFn), sd = 0, sfEnd = -1;
  for (; si < csSf.length; si++) { if (csSf[si] === '{') sd++; else if (csSf[si] === '}') { sd--; if (sd === 0) { sfEnd = si + 1; break; } } }
  const sfSnippet = csSf.slice(sfStart, sfEnd);
  function makeSf(loc) {
    const stubs = 'var IS_LI = false; var deepOne = function () { return null; };' +
      ' var document = { title: "", body: { innerText: "" }, querySelector: function () { return null; }, querySelectorAll: function () { return []; } };' +
      (sfSnippet.indexOf('function employerFromAddressBlock') === -1 ? ' var employerFromAddressBlock = function () { return ""; };' : '') +
      (sfSnippet.indexOf('function placeParts') === -1 ? (function () { const i = csSf.indexOf('  function placeParts('); return csSf.slice(i).match(/^[\s\S]*?\n  \}\r?\n/)[0]; })() : '');
    const factory = new Function('location', stubs + sfSnippet + '; return {sfFromPage:sfFromPage, sfLocation:sfLocation, sfSalary:sfSalary, sfSalaryType:sfSalaryType, sfExperience:sfExperience, sfSkills:sfSkills, sfVisa:sfVisa};');
    return factory(loc);
  }
  const S = makeSf({ origin: 'https://www.linkedin.com', pathname: '/jobs/view/4501471037/' });
  const l1 = S.sfLocation('Bengaluru, Karnataka, India');
  ok('sf location: city / state / country split', l1.city === 'Bengaluru' && l1.state === 'Karnataka' && l1.country === 'India' && l1.province === 'Karnataka', JSON.stringify(l1));
  const l2 = S.sfLocation('Mumbai, Maharashtra');
  ok('sf location: a state is not mistaken for the country', l2.city === 'Mumbai' && l2.state === 'Maharashtra' && l2.country === 'India', JSON.stringify(l2));
  const l3 = S.sfLocation('Hyderabad, Telangana, India (Hybrid)');
  ok('sf location: the work-type note is stripped', l3.city === 'Hyderabad' && l3.state === 'Telangana' && l3.country === 'India', JSON.stringify(l3));
  const l4 = S.sfLocation('London, United Kingdom');
  ok('sf location: a country stays the country', l4.city === 'London' && l4.state === '' && l4.country === 'United Kingdom', JSON.stringify(l4));
  const l5 = S.sfLocation('Remote - India');
  ok('sf location: "Remote - India" gives India', l5.country === 'India', JSON.stringify(l5));
  const l6 = S.sfLocation('');
  ok('sf location: nothing stated stays empty', !l6.city && !l6.state && !l6.country && !l6.province, JSON.stringify(l6));
  const l7 = S.sfLocation('Bengaluru, Bengaluru, -');
  ok('sf location: one place named twice is a city, not a city and a state', l7.city === 'Bengaluru' && l7.state === '' && l7.country === '', JSON.stringify(l7));
  const l8 = S.sfLocation('Pune, Maharashtra, -');
  ok('sf location: a placeholder dash is not a country', l8.city === 'Pune' && l8.state === 'Maharashtra' && l8.country === 'India', JSON.stringify(l8));
  const l9 = S.sfLocation('Ras Al Khaimah, United Arab Emirates (UAE), United Arab Emirates (UAE)');
  ok('sf location: a state that repeats the country is dropped', l9.city === 'Ras Al Khaimah' && l9.country === 'United Arab Emirates' && l9.state === '', JSON.stringify(l9));
  const nb = S.sfFromPage({ jobTitle: 'Product Manager', company: 'Redbus', location: 'Bengaluru' }, 'Product Manager\n\nAbout the job\n\nBengaluru\n\n2-5 years.');
  ok('city only: the state and country are derived, and flagged as assumed', nb.city === 'Bengaluru' && nb.state === 'Karnataka' && nb.country === 'India' && (nb.review || []).indexOf('state') !== -1 && (nb.review || []).indexOf('country') !== -1, JSON.stringify({ c: nb.city, s: nb.state, co: nb.country, r: nb.review }));
  const mh = S.sfFromPage({ jobTitle: 'PM', company: 'Acme', location: 'Mumbai, Maharashtra' }, 'PM\n\nAbout the job\n\nWork.');
  ok('city and state stated: only the country is derived', mh.city === 'Mumbai' && mh.state === 'Maharashtra' && mh.country === 'India' && (mh.review || []).indexOf('country') !== -1 && (mh.review || []).indexOf('state') === -1, JSON.stringify({ s: mh.state, co: mh.country, r: mh.review }));
  const ld = S.sfFromPage({ jobTitle: 'PM', company: 'Acme', location: 'London' }, 'PM\n\nAbout the job\n\nWork.');
  ok('a city the map does not know is left alone', ld.city === 'London' && ld.state === '' && ld.country === '', JSON.stringify(ld));
  const heads = S.sfSkills('Skills: Location, Work Experience, Job description, Company');
  ok('sf skills: the ad\'s own section headings are not skills', heads.length === 0 || heads.every(function (x) { return !/^(location|work experience|job description|company)$/i.test(x); }), JSON.stringify(heads));
  const x1 = S.sfExperience('Requirements: 3-5 years of product management experience');
  ok('sf experience: a range fills min and max', x1.min === '3' && x1.max === '5', JSON.stringify(x1));
  const x2 = S.sfExperience('Minimum of 6 years in analytics');
  ok('sf experience: a minimum fills only min', x2.min === '6' && !x2.max, JSON.stringify(x2));
  const x3 = S.sfExperience('5+ years building products');
  ok('sf experience: "5+" fills min', x3.min === '5' && !x3.max, JSON.stringify(x3));
  const sal = S.sfSalary('Salary: \u20b912,00,000 - \u20b918,00,000 per year');
  ok('sf salary: a rupee range is read', /12,00,000/.test(sal) && /18,00,000/.test(sal), sal);
  ok('sf salary type: per year is Annual', S.sfSalaryType(sal) === 'Annual', sal);
  const sal2 = S.sfSalary('CTC: 8-12 LPA');
  ok('sf salary: LPA is read and typed Annual', /8/.test(sal2) && S.sfSalaryType(sal2) === 'Annual', sal2);
  ok('sf salary: no pay stated stays empty', S.sfSalary('Great team, great coffee') === '');
  const sk = S.sfSkills('We are a digital marketing team. Skills required: SQL, Python, Tableau\n\nResponsibilities\nBuild the roadmap.');
  const skl = sk.map(function (x) { return x.toLowerCase(); });
  ok('sf skills: read from the skills line', skl.indexOf('sql') !== -1 && skl.indexOf('python') !== -1 && skl.indexOf('tableau') !== -1, JSON.stringify(sk));
  ok('sf skills: the next heading is not a skill', skl.indexOf('responsibilities') === -1 && skl.indexOf('build the roadmap.') === -1, JSON.stringify(sk));
  const sk3 = S.sfSkills('We are a digital-first company with global reach');
  ok('sf skills: "digital" does not produce "git"', sk3.map(function (x) { return x.toLowerCase(); }).indexOf('git') === -1, JSON.stringify(sk3));
  const PAGE = 'Product Manager\n\nWe are hiring a Product Manager for our fintech team.\n\nEmployment type: Full-time\nWork type: Hybrid\nLocation: Bengaluru, Karnataka, India\nSalary: \u20b930,00,000 - \u20b940,00,000 per year\nExperience: 4-7 years\nSkills required: SQL, Python, Tableau\n\nResponsibilities\nBuild the roadmap.';
  const out = S.sfFromPage({ jobTitle: 'Product Manager', company: 'Acme Fintech', location: 'Bengaluru, Karnataka, India' }, PAGE);
  ok('sf from page: job link, name and company', out.jobLink === 'https://www.linkedin.com/jobs/view/4501471037/' && out.jobName === 'Product Manager' && out.company === 'Acme Fintech', JSON.stringify({ l: out.jobLink, n: out.jobName, c: out.company }));
  ok('sf from page: employment type and work type', /full/i.test(out.employmentType) && /hybrid/i.test(out.workType), out.employmentType + ' / ' + out.workType);
  ok('sf from page: salary and its type', /30,00,000/.test(out.salary) && out.salaryType === 'Annual', out.salary);
  ok('sf from page: experience min and max', out.expMin === '4' && out.expMax === '7', out.expMin + '-' + out.expMax);
  ok('sf from page: skills', out.skills.length === 3 && out.skills.indexOf('Tableau') !== -1, JSON.stringify(out.skills));
  ok('sf from page: the description keeps its paragraph breaks', out.jobDescription.indexOf('\n') !== -1 && /Product Manager/.test(out.jobDescription), JSON.stringify(out.jobDescription.slice(0, 50)));
  ok('sf from page: the consultant fields stay empty, not guessed', !out.visaSponsorship && !out.expiryDate && !out.occupationCode && !out.htaCta && !out.companyEmail && !out.domain && !out.industry && !out.jssIndustry, JSON.stringify(out));
  ok('sf from page: province mirrors the state', out.province === 'Karnataka', out.province);
  ok('sf from page: the capture time is recorded', /^\d{4}-\d{2}-\d{2}T/.test(out.capturedAt), out.capturedAt);
  const card = S.sfFromPage({ jobTitle: 'Product Manager', company: 'Livspace' }, 'Livspace\n\nProduct Manager\n\nBengaluru, Karnataka, India · 1 hour ago · Over 100 applicants\n\nOn-site\nFull-time\n\nAbout the job\n\nThe role\n\nOwn the growth surfaces.');
  ok('sf from page: the place comes off the job card line when meta has none', card.city === 'Bengaluru' && card.state === 'Karnataka' && card.country === 'India', JSON.stringify([card.city, card.state, card.country]));
  ok('sf from page: the description starts at the ad heading, not the site menu', /^About the job/.test(card.jobDescription), JSON.stringify(card.jobDescription.slice(0, 40)));
  ok('sf from page: work type and employment type still read from that page', /on-?site/i.test(card.workType) && /full/i.test(card.employmentType), card.workType + ' / ' + card.employmentType);
  const junk = S.sfSkills('Requirements: Experience with referral or loyalty programmes, pricing and discounting, WhatsApp or CRM-driven journeys, … more');
  ok('sf skills: a cut-off sentence is not a skill', junk.every(function (x) { return x.length <= 30 && !/…|\.\.\./.test(x) && !/^experience with/i.test(x); }), JSON.stringify(junk));
  const prose = S.sfSkills('Requirements: You will have five years of experience building products and working with stakeholders across teams.');
  ok('sf skills: a prose requirements block never becomes a skill', prose.every(function (x) { return x.length <= 30 && !/\./.test(x); }), JSON.stringify(prose));
  const jptAt = csSf.indexOf('function jobPageText()');
  let ji = csSf.indexOf('{', jptAt), jd2 = 0, jptEnd = -1;
  for (; ji < csSf.length; ji++) { if (csSf[ji] === '{') jd2++; else if (csSf[ji] === '}') { jd2--; if (jd2 === 0) { jptEnd = ji + 1; break; } } }
  const jptSrc = csSf.slice(jptAt, jptEnd);
  const AD = 'Livspace\n\nProduct Manager\n\nBengaluru, Karnataka, India · 1 hour ago\n\nOn-site\nFull-time\n\nAbout the job\n\nThe role\n\nOwn the growth surfaces. 6-9 years of experience.';
  const MODAL = 'Apply to Livspace\n\nContact info\nEmail address\nPhone country code\n\nResume\n\nHow many years of experience do you have?\n\nSubmit application';
  function mkJpt(pageT, boxes, dlg) { return new Function('pageText', 'applyBoxes', 'deepAll', jptSrc + '; return jobPageText;')(pageT, function () { return boxes; }, function () { return dlg || []; }); }
  const cleanTxt = mkJpt(function () { return AD + '\n' + MODAL; }, [{ innerText: MODAL }])();
  ok('easy apply: the apply window is cut out of the page text', cleanTxt.indexOf('Submit application') === -1 && cleanTxt.indexOf('Own the growth surfaces') !== -1, JSON.stringify(cleanTxt.slice(0, 60)));
  const sfEasy = S.sfFromPage({ jobTitle: 'Product Manager', company: 'Livspace' }, cleanTxt);
  ok('easy apply: place, experience, types and the ad still come out', sfEasy.city === 'Bengaluru' && sfEasy.state === 'Karnataka' && sfEasy.country === 'India' && sfEasy.expMin === '6' && sfEasy.expMax === '9' && /full/i.test(sfEasy.employmentType) && /own the growth/i.test(sfEasy.jobDescription), JSON.stringify({ c: sfEasy.city, e: [sfEasy.expMin, sfEasy.expMax], t: sfEasy.employmentType }));
  const sfDirty = S.sfFromPage({ jobTitle: 'Product Manager', company: 'Livspace' }, AD + '\n' + MODAL);
  ok('easy apply: without the cut, the modal pollutes the reading (the bug this fixes)', sfDirty.jobDescription.indexOf('Submit application') !== -1, JSON.stringify(sfDirty.jobDescription.slice(-40)));
  const lineCut = mkJpt(function () { return AD + '\n' + MODAL.replace(/\n+/g, ' '); }, [{ innerText: MODAL }])();
  ok('easy apply: line-by-line removal when the modal words are laid out differently', lineCut.indexOf('Submit application') === -1, JSON.stringify(lineCut.slice(-60)));
  const MODAL2 = 'Apply to Livspace\n\nContact info\n\nRiya Sample\n\nProduct @ SampleSoft | Focused on User-Centric\n\nBengaluru, Karnataka, India\n\nSubmit application';
  const cut2 = mkJpt(function () { return AD + '\n' + MODAL2; }, [{ innerText: MODAL2 }])();
  ok('easy apply: a line the form repeats (his own profile city) is not cut from the ad', cut2.indexOf('Bengaluru, Karnataka, India · 1 hour ago') !== -1 && cut2.indexOf('Submit application') === -1, JSON.stringify(cut2.slice(0, 90)));
  const noPlace = S.sfFromPage({ jobTitle: 'PM', company: 'Livspace' }, 'About the job\n\nOwn growth.', AD + '\n' + MODAL2);
  ok('easy apply: the place still comes out of the raw page text when the cut removed it', noPlace.city === 'Bengaluru' && noPlace.state === 'Karnataka' && noPlace.country === 'India', JSON.stringify([noPlace.city, noPlace.state, noPlace.country]));
  ok('visa: an ad that offers sponsorship says Yes', S.sfVisa('Visa sponsorship is available for this role') === 'Yes' && S.sfVisa('We will sponsor the right candidate') === 'Yes', S.sfVisa('Visa sponsorship is available for this role'));
  ok('visa: an ad that refuses sponsorship says No', S.sfVisa('We do not offer visa sponsorship') === 'No' && S.sfVisa('No visa sponsorship for this role') === 'No' && S.sfVisa('This role is not eligible for sponsorship') === 'No', S.sfVisa('No visa sponsorship for this role'));
  ok('visa: an ad that says nothing stays empty for the server default', S.sfVisa('Great team, hybrid working') === '', S.sfVisa('Great team, hybrid working'));
  ok('visa: sfFromPage carries what the ad said', S.sfFromPage({ jobTitle: 'PM', company: 'Acme' }, 'Product Manager\n\nAbout the job\n\nNo visa sponsorship is offered.').visaSponsorship === 'No', 'no');
  // ---------- the deliberate job record ----------
  const jfAt = csSf.indexOf('  var JOB_FIELDS');
  const jfEnd = csSf.indexOf('function openJobPanel(');
  const jfSrc = csSf.slice(jfAt, jfEnd).replace(/function esc1[\s\S]*?\n  }\n/, '');
  const jfFn = csSf.slice(csSf.indexOf('function jobFieldsFor('), csSf.indexOf('function openJobPanel('));
  const jobFieldsFor = new Function(jfSrc + '\n' + jfFn + '; return jobFieldsFor;')();
  const rows = jobFieldsFor({ jobName: 'PM', company: 'Acme', skills: ['SQL', 'Python'], jobDescription: 'x'.repeat(400), capturedAt: '2026-12-15T10:00:00Z', city: 'Pune' });
  ok('job panel: the 8 core fields and 4 optional ones (item 7: was 21)', rows.length === 12, 'rows=' + rows.length);
  ok('job panel: the values the page gave are shown', rows.filter(function (r) { return r[0] === 'City' })[0][1] === 'Pune' && rows.filter(function (r) { return r[0] === 'Skills Required' })[0][1] === 'SQL, Python', JSON.stringify(rows.slice(0, 4)));
  ok('job panel: the description is on the record', rows.some(function (r) { return r[0] === 'Job Description' && String(r[1]).length > 0 }), JSON.stringify(rows.map(function (r) { return r[0] })));
  ok('job panel: visa says where its value comes from', (rows.filter(function (r) { return r[0] === 'Visa sponsorship' })[0] || [])[2] === 'what the ad says, else No', JSON.stringify(rows.filter(function (r) { return r[0] === 'Visa sponsorship' })[0]));

  const onMsg = MSG[MSG.length - 1];
  await BG_CHROME.storage.local.set({ acct: { id: "consultant", name: "Consultant (ravi)", consultant: true, token: "t" }, clientId: "c1" });
  BODIES.length = 0;
  const jobReply = await new Promise(function (res) {
    onMsg({ type: 'captureJob', payload: { url: 'https://www.naukri.com/job-listings-pm-1', title: 'PM', time: '2026-12-15T10:00:00Z', meta: { jobTitle: 'PM', company: 'Acme', sf: { jobName: 'PM' } }, pageText: 'ad text' } },
      { tab: { id: 7, url: 'https://www.naukri.com/job-listings-pm-1', title: 'PM' } }, res);
  });
  const jb = BODIES.filter(function (x) { return x.kind === 'job'; })[0];
  ok('job record: pressing Capture this job posts one job record', !!jb && BODIES.length === 1, JSON.stringify(BODIES.map(function (x) { return x.kind; })));
  ok('job record: it carries the scraped fields', !!jb && jb.meta && jb.meta.sf && jb.meta.sf.jobName === 'PM', JSON.stringify(jb && jb.meta));
  ok('job record: it says it is not an application', !!jb && /no application/i.test(jb.evidence || ''), jb && jb.evidence);
  ok('job record: the reply reports success', !!jobReply && jobReply.ok === true, JSON.stringify(jobReply));
  BODIES.length = 0;
  await new Promise(function (res) {
    onMsg({ type: 'jobSeen', url: 'https://www.naukri.com/job-listings-pm-2', title: 'PM2', pageText: 'x', meta: { sf: { jobName: 'PM2' } } },
      { tab: { id: 7, url: 'https://www.naukri.com/job-listings-pm-2', title: 'PM2' } }, function () {});
    setTimeout(res, 80);
  });
  ok('job page: opening one saves nothing by itself', BODIES.length === 0, JSON.stringify(BODIES.map(function (x) { return x.kind; })));
  BODIES.length = 0;
  const manReply = await new Promise(function (res) {
    onMsg({ type: 'captureManual', payload: { url: 'https://www.naukri.com/job-listings-pm-3', title: 'PM3', time: '2026-12-15T10:00:00Z',
      meta: { jobTitle: 'PM', company: 'Acme', sf: { jobName: 'PM', jobDescription: 'SQL and Tableau' } }, pageText: 'ad',
      manualHow: 'Naukri Easy Apply', resume: { name: 'cv.pdf', size: 1234, sha256: 'a'.repeat(64), dataB64: 'QUJD' } } },
      { tab: { id: 7, url: 'https://www.naukri.com/job-listings-pm-3', title: 'PM3' } }, res);
  });
  const mb = BODIES.filter(function (x) { return x.kind === 'manual'; })[0];
  ok('by hand: it posts a manual record, not a captured application', !!mb && BODIES.length === 1, JSON.stringify(BODIES.map(function (x) { return x.kind; })));
  ok('by hand: it carries the resume and how it was applied', !!mb && mb.manualHow === 'Naukri Easy Apply' && mb.resume && mb.resume.dataB64 === 'QUJD', JSON.stringify({ how: mb && mb.manualHow, res: mb && mb.resume && mb.resume.name }));
  ok('by hand: the record says it was entered by hand', !!mb && /entered by hand/i.test(mb.evidence || ''), mb && mb.evidence);
  ok('by hand: the reply reports success', !!manReply && manReply.ok === true, JSON.stringify(manReply));
  // ---------- whose account is it ----------
  const nkAt = csSf.indexOf('  var NK =');
  const nkEnd = csSf.indexOf('/* the email and phone the Easy Apply window is showing');
  const nkSrc = csSf.slice(nkAt, nkEnd);
  function mkNk(host, path, elText, drawerText, bodyText) {
    const location = { hostname: host, pathname: path };
    const document = { querySelector() { return null; } };
    const deepOne = (sel) => {
      if (sel.indexOf('fullname') !== -1) return elText ? { innerText: elText } : null;
      if (sel.indexOf('drawer') !== -1) return drawerText ? { innerText: drawerText } : null;
      return null;
    };
    const txt1 = (e) => String(e.innerText || '').replace(/\s+/g, ' ').trim();
    const pageText = () => bodyText || '';
    const factory = new Function('location', 'document', 'deepOne', 'txt1', 'pageText', nkSrc + '; return nkIdentity;');
    return factory(location, document, deepOne, txt1, pageText);
  }
  const nkHome = mkNk('www.naukri.com', '/mnjuser/homepage', '', '2\n100%\nRiya Sample\nAssociate Product Manager at SampleSoft\nView & Update Profile\nSettings\nFAQs\nLogout', '');
  ok('naukri: the account name comes out of the header drawer', nkHome().name === 'Riya Sample', JSON.stringify(nkHome()));
  const nkProf = mkNk('www.naukri.com', '/mnjuser/profile', 'Riya Sample', '', 'Riya Sample riya.sample@example.com 9000000001 Hyderabad');
  const np = nkProf();
  ok('naukri: the profile page also gives the email and phone', np.name === 'Riya Sample' && np.email === 'riya.sample@example.com' && np.phone === '9000000001', JSON.stringify(np));
  const nkOther = mkNk('www.naukri.com', '/job-listings-x', '', '', 'Product Manager Apply');
  ok('naukri: no account shown means no identity, not a guess', nkOther().name === '', JSON.stringify(nkOther()));

  // ---------- net.js: the apply request, ids only, never a body ----------
  const netSrc = fs.readFileSync(DIR + 'net.js', 'utf8');
  ok('net.js: hooks fetch', /window\.fetch\s*=/.test(netSrc));
  ok('net.js: hooks XMLHttpRequest', /XMLHttpRequest\.prototype\.send\s*=/.test(netSrc));
  ok('net.js: only ids are taken out of a body', /ID_KEY/.test(netSrc) && !/dataB64|body\s*:\s*body/.test(netSrc));
  const man = JSON.parse(fs.readFileSync(DIR + 'manifest.json', 'utf8'));
  const mainCs = (man.content_scripts || []).find((c) => c.world === 'MAIN');
  ok('manifest: net.js runs in the page world before the page scripts', !!mainCs && (mainCs.js || []).indexOf('net.js') !== -1 && mainCs.run_at === 'document_start');
  ok('manifest: version is 0.24.62', man.version === '0.24.62', man.version);
  ok('content.js: listens for the network report', /__yaxNet/.test(cs3));
  ok('content.js: records which signal confirmed the application', /confirmedBy\s*=/.test(cs3));

  // popup-tab apply: the parent job has to travel with the click
  const bgSrc = fs.readFileSync(DIR + 'background.js', 'utf8');
  {
    const cut = (src, from, to) => src.slice(src.indexOf(from), src.indexOf(to, src.indexOf(from)));
    const fileNameIn = new Function(cut(cs3, '  function fileNameIn(', '  function siteResumeName(') + '; return fileNameIn;')();
    ok('resume name: the hint and the badge stay out of it', fileNameIn('Select a resume in DOC, DOCX, or PDF format that is less than 2MB\nPDF\n1-Sample_Resume.pdf\n12/14/2026') === '1-Sample_Resume.pdf');
    ok('resume name: a badge on the same line is dropped', fileNameIn('PDF 1-Sample_Resume.pdf') === '1-Sample_Resume.pdf');
    ok('resume name: spaces inside a name are kept', fileNameIn('My Sample CV.docx') === 'My Sample CV.docx');
    ok('a new Easy Apply ends the last Submit and its replies', /easy apply\$\/i\.test\(t\)\) \{\s*lastFinalSubmit = 0; recentIntent = false; netSignal = null/.test(cs3));
    ok('LinkedIn resume card: works in a native dialog and offers the base resume', /deepAll\("dialog, \.jobs-easy-apply-modal, \[role=dialog\]"\)/.test(cs3) && /It's the base resume/.test(cs3));
    const sameResume = new Function(cut(cs3, '  function sameResume(', '  function liKey(') + '; return sameResume;')();
    ok('the cut name in the list and the full name on review are one resume', sameResume('1-...', '1-Sample.pdf') && !sameResume('1-...', '2-Sample.pdf') && !sameResume('', '1-Sample.pdf'));
    const otherJob = new Function(cut(bgSrc, 'function otherJob(', 'async function capture(') + '; return otherJob;')();
    ok('earlier job in the tab: another job id is not this application', otherJob({ meta: { jobId: '1' } }, { jobId: '2' }) === true);
    ok('earlier job in the tab: the same id, or none, is kept', !otherJob({ meta: { jobId: '1' } }, { jobId: '1' }) && !otherJob({ meta: {} }, { jobId: '1' }) && !otherJob(null, { jobId: '1' }));
  }
  ok('background.js: remembers which job an apply click belongs to', /m\.type === "applyClicked"/.test(bgSrc) && /pjob:/.test(bgSrc));
  ok('background.js: hands the parent job to the tab the click opened', /m\.type === "parentJob"/.test(bgSrc) && /openerTabId/.test(bgSrc));
  ok('content.js: sends the job with the apply click', /type: "applyClicked"/.test(cs3));
  ok('content.js: adopts the parent job in the tab it opened', /inheritedJob/.test(cs3) && /type: "parentJob"/.test(cs3));

  ok('content.js: the signed-out notice can be dismissed and never outlives a sign-in', /authNoticeDismiss/.test(cs3) && /if \(!r\.problem\) \{ if \(el\) el\.remove\(\); return; \}/.test(cs3));
  ok('background.js: auth state is re-checked live, not read from a stale flag', /if \(!bad && ap\.on\) await setAuthProblem\(false\)/.test(bgSrc));

  const popupSrc = fs.readFileSync(DIR + 'popup.js', 'utf8');
  const popupHtml = fs.readFileSync(DIR + 'popup.html', 'utf8');
  ok('popup: a Sign out control is always in the page', /id="signout"/.test(popupHtml) && /doSignOut/.test(popupSrc));
  ok('popup: sign in as a different person', /id="switchuser"/.test(popupHtml) && /doSignOut\(true\)/.test(popupSrc));
  ok('popup: the signed-out state carries a sign-in form', /id="so-un"/.test(popupHtml) && /id="so-pw"/.test(popupHtml) && /doSignIn/.test(popupSrc));
  ok('background.js: sign-out clears token, account, client picker, client cache and notice flags', /m\.type === "signOut"/.test(bgSrc) && /authNoticeOff/.test(bgSrc) && /identCache = \{ t: 0, data: null \}/.test(bgSrc));
  ok('background.js: a queue is never sent without a sign-in', /never send held captures under an identity/.test(bgSrc));

  ok('content.js: takes a sign-in handed over by the site, same origin only', /__yaxSignIn/.test(cs3) && /e\.origin !== location\.origin/.test(cs3));
  ok('background.js: accepts a site sign-in only from the configured server', /m\.type === "siteSignIn"/.test(bgSrc) && /m\.origin !== want/.test(bgSrc));
  ok('popup: the server address is prefilled when signed out', /u\.value = b\.backendUrl/.test(popupSrc));

  ok('content.js: a per-site rule for where the confirmation appears', /SHOT_RULES/.test(cs3) && /linkedin/.test(cs3) && /workday/.test(cs3) && /greenhouse/.test(cs3) && /lever/.test(cs3) && /salesforce/.test(cs3) && /naukri/.test(cs3) && /generic/.test(cs3));
  ok('content.js: the confirmation element is scrolled into view before the shot', /scrollIntoView/.test(cs3) && /shotRegion/.test(cs3));
  ok('background.js: crops the shot to the confirmation element, keeps the viewport if it cannot', /cropToRegion/.test(bgSrc) && /OffscreenCanvas/.test(bgSrc) && /could not be framed/.test(bgSrc));
  ok('background.js: records which strategy produced the proof', /shotStrategy/.test(bgSrc));
  ok('background.js: the base resume is asked for by client id, so a consultant can fetch the client\'s', /\/api\/ext\/base-resume\/file" \+ qs/.test(bgSrc) && /\?client=/.test(bgSrc));
  ok('content.js: a question the page asked and we left empty is kept, so the receipt can say so', /blank \? "" : String\(value\)/.test(cs3));
  ok('content.js: a page re-render cannot take the capture panel away mid-save', /keepPanel/.test(cs3));
  ok('content.js: the job card header gives the company and the city, and a work mode is never a place', /hdrLines/.test(cs3) && /WORKMODE/.test(cs3));
  ok('content.js: the site search bar is not recorded as an application answer', /\[role=search\]/.test(cs3) && /nI-gNb/.test(cs3));
  ok('content.js: a place is read once per part (no "Bengaluru, Bengaluru, -", no [object Object])', (function () {
    const i = cs3.indexOf('  function placeParts('); const f = new Function(cs3.slice(i).match(/^[\s\S]*?\n  \}\r?\n/)[0] + '; return placeParts;')();
    return f(['Bengaluru', 'Bengaluru', '-']) === 'Bengaluru' && f(['Pune', 'MH', { '@type': 'Country', name: 'IN' }]) === 'Pune, MH, IN';
  })());
  ok('background.js: a capture filed under a picked client is never shown as held', /if \(unassigned\) \{\s*ui\(tid, "held"/.test(require("fs").readFileSync(__dirname + "/background.js", "utf8")));
  ok('content.js: the invisible reCAPTCHA badge is not a captcha to solve', /function quietCaptcha/.test(cs3) && /grecaptcha-badge/.test(cs3) && /size=invisible/.test(cs3) && /!quietCaptcha\(els\[i\]\)/.test(cs3));
  ok('content.js: one resume prompt per site, with the three choices, remembered for the site', /paintResumePrompt/.test(cs3) && /resumeChoice:/.test(cs3) && /id="rbase"/.test(cs3) && /id="rupl"/.test(cs3) && /id="rskip"/.test(cs3) && /getElementById\("rskip"\)\.onclick/.test(cs3));
  ok('background.js: the shot is taken with our own pills, notices and buttons hidden', /ownUIShot/.test(bgSrc) && !/captureVisibleTab\(fresh\.windowId/.test(bgSrc));
  ok('content.js: every overlay we inject can be hidden for the shot', /hideOwnUI/.test(cs3) && /#jss-pill,#jss-auth,#jss-cap-panel,#jss-cap,(#jss-[a-z-]+,)*\[data-ys-ui\]/.test(cs3));
  ok('content.js: the shadow-root notice host is marked as ours', /setAttribute\("data-ys-ui"/.test(cs3));

  ok('content.js: waits out a loading overlay before the shot', /blockingOverlay/.test(cs3) && /aria-busy/.test(cs3));
  ok('content.js: dismisses or waits out a promo modal, never shoots through it', /promoState/.test(cs3) && /dismissed a promo/.test(cs3));
  ok('content.js: a doubtful frame is marked, not called proof', /proofBlocked/.test(cs3));

  await closedTab();
  await more4();
  // run net.js against a fake page and check exactly what it would report
  {
    const posted = [];
    const win = {
      location: { href: 'https://jobs.example.com/job/12345', origin: 'https://jobs.example.com' },
      postMessage(m) { posted.push(m); },
      fetch(u, init) { return Promise.resolve({ status: 201 }); },
      addEventListener() {}
    };
    const xhrProto = { open() {}, send() {} };
    const sandbox = {
      window: win, location: win.location, URL, Promise, Date, String, JSON, RegExp, console,
      XMLHttpRequest: function () {}, setTimeout, Error
    };
    sandbox.XMLHttpRequest.prototype = xhrProto;
    vm.createContext(sandbox);
    vm.runInContext(netSrc, sandbox);
    win.fetch('https://jobs.example.com/api/apply/resume-upload', { method: 'POST', body: 'x' });
    win.fetch('https://jobs.example.com/api/apply', { method: 'POST', body: JSON.stringify({ jobId: 98765, resumeId: 'doc-77', coverNote: 'Asha Rao, 9876543210, secret note' }) });
    setTimeout(() => {
      const ev = (posted[0] || {}).ev || {};
      const ids = (ev.ids || []).join(',');
      ok('net.js: reports the apply request with its status', ev.kind === 'apply' && ev.status === 201 && ev.ok === true && ev.method === 'POST', JSON.stringify(ev));
      ok('net.js: keeps the job and resume ids', /jobId=98765/.test(ids) && /resumeId=doc-77/.test(ids), ids);
      ok('net.js: the covering note and the phone number never leave the page', !/secret note/.test(ids) && !/9876543210/.test(ids), ids);
      ok('net.js: the query string is dropped from the path', ev.path === '/api/apply', ev.path);
      ok('net.js: every report carries the per-page nonce (0.24.45)', typeof posted[0].n === 'string' && posted[0].n.length >= 8, JSON.stringify(posted[0] && posted[0].n));
      ok('net.js: a resume upload on an apply address is not reported as an apply (0.24.45)', !posted.some(function (m) { return /upload/.test((m.ev || {}).path || ''); }), JSON.stringify(posted.map(function (m) { return (m.ev || {}).path; })));
      console.log('\n' + pass + ' passed, ' + fail + ' failed');
      process.exit(fail ? 1 : 0);
    }, 30);
    return;
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);

}

/* ---------- 0.24.61: a tab closed right after Submit ---------- */
async function closedTab() {
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const url = 'https://www.linkedin.com/jobs/view/4501132993/apply/';
  const meta = { jobTitle: 'Head Waiter', company: 'Sample Bistro', jobId: '4501132993', accountName: 'Asha Rao', account: 'LinkedIn account: Asha Rao' };
  const submit = { type: 'submitIntent', appLike: true, canConfirm: true, why: 'button click', url: url, title: 'Head Waiter | LinkedIn', meta: meta, files: [],
    fields: [{ label: 'Notice', name: 'n', type: 'text', value: '30' }], signals: { emails: [], phones: [], names: [] } };
  const seenMsg = { type: 'confirmSeen', how: 'LinkedIn application status', url: url, title: 'Head Waiter | LinkedIn', meta: meta, shotRegion: null };
  async function run(id, msgs, close, prep) {
    const { ctx, chrome } = load('background.js');
    await chrome.storage.local.set({ acct: { id: 'consultant', name: 'Consultant (ravi)', consultant: true, token: 't' }, clientId: 'c1', authProblem: { on: false } });
    const onMsg = MSG[MSG.length - 1], onClose = CLOSED[CLOSED.length - 1], from = BODIES.length;
    const tab = { id: id, url: url, title: 'Head Waiter | LinkedIn', active: true, windowId: 1 };
    let open = true;
    chrome.tabs.get = () => open ? Promise.resolve(Object.assign({}, tab)) : Promise.reject(new Error('No tab with id'));
    if (prep) prep(ctx, chrome);
    for (const m of msgs) { onMsg(m, { tab: tab, frameId: 0 }, () => {}); await wait(400); }
    if (close) { open = false; onClose(id, {}); }
    await wait(1800);
    return { ctx, chrome, got: BODIES.slice(from), tab, onMsg };
  }
  {
    const r = await run(301, [submit], true), b = r.got[0] || {};
    ok('tab closed before any confirmation: still filed, once, as unconfirmed', r.got.length === 1 && b.unconfirmed === true && /tab was closed before a confirmation/.test(b.evidence), JSON.stringify([r.got.length, b.evidence]));
    ok('tab closed: with its client, job and answers', b.clientId === 'c1' && (b.meta || {}).company === 'Sample Bistro' && (b.fields || []).length === 1, JSON.stringify(b.meta));
    await r.ctx.fileUnconfirmed(301, 1); await wait(200);
    ok('tab closed: nothing is left waiting to be filed twice', !((await r.chrome.storage.local.get('pendingUnconfirmed')).pendingUnconfirmed || []).length);
  }
  {
    const r = await run(302, [submit, seenMsg], true), b = r.got[0] || {};
    ok('tab closed after LinkedIn said submitted: filed as confirmed', r.got.length === 1 && b.unconfirmed === false && /confirmed by LinkedIn application status/.test(b.evidence), JSON.stringify([r.got.length, b.evidence]));
    ok('tab closed after LinkedIn said submitted: the picture of that moment goes with it', !!b.screenshot, String(b.screenshot).slice(0, 40));
  }
  {
    const r = await run(303, [submit, seenMsg, Object.assign({ how: 'LinkedIn application status', confirmedBy: 'state', time: new Date().toISOString() }, seenMsg, { type: 'confirmation' })], true);
    ok('the normal way: one record, the close adds nothing', r.got.length === 1 && r.got[0].unconfirmed === false, String(r.got.length));
  }
  {
    const r = await run(304, [Object.assign({}, submit, { canConfirm: false })], true);
    ok('a submit on a page that is not a job page is still refused when its tab closes', r.got.length === 0, String(r.got.length));
  }
  {
    /* the whole browser closed: session storage is empty on the next start, the kept copy is not */
    const { ctx, chrome } = load('background.js'), from = BODIES.length;
    await chrome.storage.local.set({ acct: { id: 'consultant', name: 'Consultant (ravi)', consultant: true, token: 't' }, clientId: 'c1', authProblem: { on: false },
      pendingUnconfirmed: [{ tid: 9, stamp: 55, dueAt: 1, keep: { fields: submit.fields, intentFields: submit.fields, files: [], intent: 'button click', intentAt: 55, intentTime: 55, intentUrl: url, intentTitle: 'Head Waiter | LinkedIn', intentMeta: meta, canConfirm: true } }] });
    await ctx.fileUnconfirmed(9, 55); await wait(300);
    ok('browser closed after Submit: filed on the next start', BODIES.length - from === 1 && BODIES[from].unconfirmed === true && (BODIES[from].fields || []).length === 1, String(BODIES.length - from));
  }
}

/* ---------- 0.24.45 ---------- */
async function more4() {
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  const liTab = (id) => ({ id: id, url: 'https://www.linkedin.com/jobs/view/4100000001/', title: 'Product Managemnt | LinkedIn', active: true, windowId: 1 });
  const liPage = (extra) => Object.assign({ fields: [], files: [], url: 'https://www.linkedin.com/jobs/view/4100000001/', title: 'Product Managemnt | LinkedIn', time: new Date().toISOString(), meta: { company: 'Acme', jobId: '4100000001', accountName: 'Asha Rao', account: 'LinkedIn account: Asha Rao' }, how: 'LinkedIn apply window', confirmedBy: 'state' }, extra || {});
  const consultant = { acct: { id: 'consultant', name: 'Consultant (ravi)', consultant: true, token: 't' }, clientId: 'c1', authProblem: { on: false } };

  // ---- item 1: an outage never wipes the pick; a real, loaded list without it does ----
  {
    const { ctx, chrome } = load('background.js');
    await chrome.storage.local.set(consultant);
    clientsMode = 'down';
    const e = await ctx.effectiveClient(7);
    ok('outage: a 502 on the client list keeps the pick (item 1)', e.id === 'c1' && e.source === 'picked', JSON.stringify(e));
    ok('outage: the pick is still stored', (await chrome.storage.local.get('clientId')).clientId === 'c1');
    clientsMode = 'missing';
    const e2 = await ctx.effectiveClient(7);
    ok('a loaded, non-empty list without the pick: stale, cleared (item 1)', e2.source === 'stale-pick' && (await chrome.storage.local.get('clientId')).clientId === '', JSON.stringify(e2));
    clientsMode = 'ok';
  }
  {
    const { ctx, chrome } = load('background.js');
    await chrome.storage.local.set(consultant);
    clientsMode = 'hang';
    const t0 = Date.now();
    const e = await ctx.effectiveClient(7, { fast: true });
    const took = Date.now() - t0;
    ok('capture path: a server that never answers delays the client lookup at most ~3 s (item 2)', took < 4000 && e.id === 'c1', took + 'ms ' + JSON.stringify(e));
    clientsMode = 'ok';
  }
  {
    const { ctx, chrome } = load('background.js');
    await chrome.storage.local.set(consultant);
    await ctx.identities();                       // a list that loaded once
    clientsMode = 'hang';
    const t0 = Date.now();
    const e = await ctx.effectiveClient(7, { fast: true });
    ok('capture path: the last list that loaded is used at once, with the name (item 2)', Date.now() - t0 < 500 && e.name === 'Asha Rao', JSON.stringify(e));
    clientsMode = 'ok';
  }

  // ---- item 7: the name matcher ----
  {
    const { ctx } = load('background.js');
    const M = ctx.namesPlausiblyMatch;
    ok('names: same name matches', M('Asha Rao', 'Asha Rao') === true);
    ok('names: initial for the first name matches ("D Sample" = "Danwantari Sample")', M('D Sample', 'Danwantari Sample') === true);
    ok('names: initial for the last name matches', M('Asha R.', 'Asha Rao') === true);
    ok('names: titles, credentials and case are ignored', M('Dr. ASHA RAO, MBA', 'Asha Rao') === true);
    ok('names: a middle name does not matter', M('Asha K Rao', 'Asha Rao') === true);
    ok('names: first and last swapped still match', M('Rao Asha', 'Asha Rao') === true);
    ok('names: accents are folded', M('José Pérez', 'Jose Perez') === true);
    ok('names: a first name alone matches when the other gives no surname', M('Asha', 'Asha Rao') === true);
    ok('names: a different person is a mismatch ("D Sample" vs "Riya Sample")', M('D Sample', 'Riya Sample') === false);
    ok('names: same first name, other surname is a mismatch', M('Asha Menon', 'Asha Rao') === false);
    ok('names: another client is a mismatch', M('Vikram Menon', 'Asha Rao') === false);
    ok('names: nothing comparable is "unknown", not a mismatch', M('', 'Asha Rao') === null && M('\u0906\u0936\u093e', 'Asha Rao') === null);
  }

  // ---- item 7: wrong LinkedIn account files nothing, takes no picture ----
  {
    const { ctx, chrome } = load('background.js');
    await chrome.storage.local.set(consultant);
    let shots = 0;
    const cvt = chrome.tabs.captureVisibleTab;
    chrome.tabs.captureVisibleTab = function () { shots++; return cvt.apply(this, arguments); };
    chrome.tabs.get = function (id) { return Promise.resolve(liTab(id)); };
    BODIES.length = 0; sent.length = 0;
    await ctx.capture(liTab(21), 'auto', liPage({ meta: { company: 'Acme', jobId: '41', jobTitle: 'PM', accountName: 'D Sample', account: 'LinkedIn account: D Sample' } }));
    ok('wrong LinkedIn account: nothing is filed (#21)', BODIES.length === 0, 'posted=' + BODIES.length);
    ok('wrong LinkedIn account: no screenshot is taken (#22)', shots === 0, 'shots=' + shots);
    const acc = sent.filter(m => m.type === 'ui' && m.kind === 'account').map(m => m.text);
    ok('wrong LinkedIn account: the page says who is signed in and who was picked', acc.length === 1 && /Signed in to LinkedIn as D Sample/.test(acc[0]) && /Asha Rao/.test(acc[0]) && /nothing was filed/.test(acc[0]), JSON.stringify(acc));
    ok('wrong LinkedIn account: the names are escaped in the notice', !/<b>/.test(ctx.linkedinAccountCheck('https://www.linkedin.com/x', { accountName: '<b>X</b> Y' }, 'Asha Rao').text || ''));
    BODIES.length = 0;
    await ctx.capture(liTab(22), 'auto', liPage({ meta: { company: 'Acme', jobId: '42', jobTitle: 'PM', accountName: 'Asha Rao', account: 'LinkedIn account: Asha Rao' } }));
    const b1 = BODIES[0] || {};
    ok('right LinkedIn account: filed, and the account travels on the record (#21)', BODIES.length === 1 && b1.meta && b1.meta.accountName === 'Asha Rao' && b1.meta.account === 'LinkedIn account: Asha Rao', JSON.stringify(b1.meta && { a: b1.meta.account, n: b1.meta.accountName }));
    BODIES.length = 0;
    await ctx.capture(liTab(23), 'auto', liPage({ meta: { company: 'Acme', jobId: '43', jobTitle: 'PM' } }));
    ok('LinkedIn account not read: filed, marked accountNotRead', BODIES.length === 1 && BODIES[0].meta.accountNotRead === true, JSON.stringify(BODIES[0] && BODIES[0].meta && BODIES[0].meta.accountNotRead));
    const onMsg = MSG[MSG.length - 1];
    const r = await new Promise(res => onMsg({ type: 'accountCheck', url: 'https://www.linkedin.com/jobs/view/1/', meta: { accountName: 'D Sample' } }, { tab: liTab(24) }, res));
    ok('the page\'s own pre-check is told about a mismatch before it frames the shot (#22)', r && r.mismatch === true && /nothing was filed/.test(r.text), JSON.stringify(r));

    // ---- item 6: the tab title is not a role ----
    BODIES.length = 0;
    await ctx.capture(liTab(25), 'auto', liPage({ meta: { company: 'Acme', jobId: '45', accountName: 'Asha Rao' } }));
    const b6 = (BODIES[0] || {}).meta || {};
    ok('no role read: jobTitle stays empty, not the tab title (item 6 / #10)', b6.jobTitle === '' && b6.jobTitleNotRead === true && !/Managemnt/.test(JSON.stringify(b6)), JSON.stringify({ t: b6.jobTitle, nr: b6.jobTitleNotRead, s: b6.jobTitleSource }));

    // ---- item 5: confirmedBy and the network-only flag reach the server ----
    BODIES.length = 0;
    await ctx.capture(liTab(26), 'auto', liPage({ confirmedBy: 'network-only', how: "the site's own success response", net: { host: 'www.linkedin.com', path: '/apply', method: 'POST', status: 200 }, proofBlocked: 'no element on this page carried the confirmation wording', meta: { company: 'Acme', jobId: '46', jobTitle: 'PM', accountName: 'Asha Rao' } }));
    const b5 = BODIES[0] || {};
    ok('network-only: confirmedBy, netOnly, net and proofBlocked are forwarded (#19)', b5.confirmedBy === 'network-only' && b5.netOnly === true && b5.net && b5.net.status === 200 && /confirmation wording/.test(b5.proofBlocked), JSON.stringify({ c: b5.confirmedBy, n: b5.netOnly, net: b5.net, p: b5.proofBlocked }));
    ok('network-only: filed as unconfirmed, needs review, and the evidence says so', b5.unconfirmed === true && b5.needsReview === true && /the site answered, nothing on the page confirmed/.test(b5.evidence) && b5.kind === 'confirmation', b5.evidence);
    BODIES.length = 0;
    await ctx.capture(liTab(27), 'auto', liPage({ confirmedBy: 'both', meta: { company: 'Acme', jobId: '47', jobTitle: 'PM', accountName: 'Asha Rao' } }));
    ok('page + network: confirmedBy "both", not unconfirmed', BODIES[0] && BODIES[0].confirmedBy === 'both' && BODIES[0].netOnly === false && BODIES[0].unconfirmed === false, JSON.stringify(BODIES[0] && [BODIES[0].confirmedBy, BODIES[0].unconfirmed]));

    // ---- item 3: one application per browser, claimed before the POST ----
    BODIES.length = 0;
    const pg = liPage({ meta: { company: 'Acme', jobId: '4100000009', accountName: 'Asha Rao' } });
    await Promise.all([ctx.capture(liTab(31), 'auto', pg), ctx.capture(liTab(31), 'auto', Object.assign({}, pg, { meta: Object.assign({}, pg.meta) })), ctx.capture(liTab(32), 'auto', pg)]);
    ok('duplicate guard: two frames and a second tab at once file ONE capture (item 3)', BODIES.length === 1, 'posted=' + BODIES.length);
    BODIES.length = 0;
    await ctx.capture(liTab(33), 'auto', liPage({ meta: { company: 'Acme', jobId: '4100000010', accountName: 'Asha Rao' } }));
    ok('duplicate guard: another posting is filed', BODIES.length === 1, 'posted=' + BODIES.length);
    const g = (await chrome.storage.session.get('dupGuard')).dupGuard || {};
    ok('duplicate guard: kept in session storage for a restarted worker', Object.keys(g).some(k => /^cap:c1\|job:linkedin\.com:4100000009$/.test(k)), JSON.stringify(Object.keys(g)));
    ok('duplicate guard: the key is client + posting, the same on both sides', ctx.dupKeyOf('c1', 'https://www.linkedin.com/jobs/view/1/?x=1', { jobTitle: 'PM' }) === ctx.dupKeyOf('c1', 'https://linkedin.com/jobs/view/1', { jobTitle: ' pm ' }));
    fetchMode = 'down'; BODIES.length = 0;
    await ctx.capture(liTab(34), 'auto', liPage({ meta: { company: 'Acme', jobId: '4100000011', accountName: 'Asha Rao' } }));
    fetchMode = 'ok';
    await ctx.capture(liTab(35), 'auto', liPage({ meta: { company: 'Acme', jobId: '4100000011', accountName: 'Asha Rao' } }));
    ok('duplicate guard: a capture that could only be queued lets its claim go', BODIES.length >= 2, 'posted=' + BODIES.length);
  }

  // ---- item 8: the queue lock ----
  {
    const { ctx, chrome } = load('background.js');
    await chrome.storage.local.set(Object.assign({}, consultant, { queue: [{ captureKey: 'ck-a', title: 'A', url: 'u1' }, { captureKey: 'ck-b', title: 'B', url: 'u2' }] }));
    BODIES.length = 0; captureDelay = 40;
    const f1 = ctx.flushQueue(), f2 = ctx.flushQueue();
    await sleep(10);
    const queued = ctx.queueCapture({ captureKey: 'ck-new', title: 'New', url: 'u3' });
    await Promise.all([f1, f2, queued]);
    captureDelay = 0;
    const q = (await chrome.storage.local.get('queue')).queue || [];
    ok('queue: a capture queued during a flush survives it (item 8)', q.length === 1 && q[0].captureKey === 'ck-new', JSON.stringify(q.map(x => x.captureKey)));
    ok('queue: two flushes at once send each item once', BODIES.filter(b => b.captureKey === 'ck-a').length === 1 && BODIES.filter(b => b.captureKey === 'ck-b').length === 1, JSON.stringify(BODIES.map(b => b.captureKey)));
  }

  // ---- item 9: the resume answer is per client and site ----
  {
    const { chrome } = load('background.js');
    await chrome.storage.local.set(Object.assign({}, consultant, { 'resumeChoice:c1|www.naukri.com': { choice: 'skip' }, 'resumeChoice:c2|www.naukri.com': { choice: 'base' } }));
    const onMsg = MSG[MSG.length - 1];
    const rk = await new Promise(res => onMsg({ type: 'resumeKey', host: 'www.naukri.com' }, { tab: { id: 41 } }, res));
    ok('resume: the key names the client and the site (item 9)', rk && rk.key === 'resumeChoice:c1|www.naukri.com', JSON.stringify(rk));
    const fr = await new Promise(res => onMsg({ type: 'forgetResume', host: 'www.naukri.com' }, { tab: { id: 41 } }, res));
    const st = await chrome.storage.local.get(null);
    ok('resume: "Ask again" removes only this client\'s answer', fr && fr.ok && !st['resumeChoice:c1|www.naukri.com'] && !!st['resumeChoice:c2|www.naukri.com'], JSON.stringify(fr));
  }

  // ---- item 10: a site sign-in is stored as the role the token has ----
  {
    const { chrome } = load('background.js');
    const onMsg = MSG[MSG.length - 1];
    const origin = 'https://yaxis-status-4c7y.onrender.com';
    const r1 = await new Promise(res => onMsg({ type: 'siteSignIn', token: 'client-tok', origin: origin, name: 'whatever' }, { tab: { id: 51 } }, res));
    const a1 = (await chrome.storage.local.get('acct')).acct || {};
    ok('site sign-in: a client token is a client session, never a consultant (item 10)', r1 && r1.ok && a1.consultant === false && a1.id === 'c2' && a1.clientId === 'c2', JSON.stringify(a1));
    const r2 = await new Promise(res => onMsg({ type: 'siteSignIn', token: 'staff-tok', origin: origin }, { tab: { id: 51 } }, res));
    ok('site sign-in: a different account cannot replace the signed-in one silently', r2 && r2.ok === false && ((await chrome.storage.local.get('acct')).acct || {}).id === 'c2', JSON.stringify(r2));
    await chrome.storage.local.remove('acct');
    const r3 = await new Promise(res => onMsg({ type: 'siteSignIn', token: 'staff-tok', origin: origin }, { tab: { id: 51 } }, res));
    ok('site sign-in: a staff token (401 on /api/ext/me) is a consultant via whoami', r3 && r3.ok && ((await chrome.storage.local.get('acct')).acct || {}).consultant === true, JSON.stringify(r3));
    await chrome.storage.local.remove('acct');
    const r4 = await new Promise(res => onMsg({ type: 'siteSignIn', token: 'junk-tok', origin: origin }, { tab: { id: 51 } }, res));
    ok('site sign-in: a token the server does not accept is refused, not stored', r4 && r4.ok === false && !(await chrome.storage.local.get('acct')).acct, JSON.stringify(r4));
  }

  // ---- content.js / options.js: proof rules and page sessions ----
  {
    const cs = fs.readFileSync(DIR + 'content.js', 'utf8');
    const op = fs.readFileSync(DIR + 'options.js', 'utf8');
    const a = cs.indexOf('  var STEP_BTN'), b = cs.indexOf('  var lastFinalSubmit');
    const isFinal = new Function(cs.slice(a, b) + '; return isFinalSubmit;')();
    ok('submit: "Submit application" is a final submit', isFinal('Submit application') && isFinal('Submit') && isFinal('Send application') && isFinal('Finish'));
    ok('submit: Easy Apply steps are not (Next, Review, Upload resume, Continue to next step)', !isFinal('Next') && !isFinal('Review') && !isFinal('Upload resume') && !isFinal('Continue to next step') && !isFinal('Review your application'));
    const AB = new Function(cs.slice(a, b) + '; return APPLY_BTN;')();
    const applies = ['Jetzt bewerben', 'Bewerben', 'Solliciteer nu', 'Solliciteren', 'Ans\u00f6k nu', 'Ans\u00f6k h\u00e4r', 'Hae paikkaa', 'Postuler', 'Je postule', 'Candidati ora', '\u5fdc\u52df\u3059\u308b', '\u4eca\u3059\u3050\u5fdc\u52df', 'Apply for this vacancy', 'Apply Here'];
    ok('apply buttons are known in every portal language', applies.every(x => AB.test(x)), applies.filter(x => !AB.test(x)).join(' | '));
    const sends = ['Bewerbung absenden', 'Sollicitatie versturen', 'Skicka ans\u00f6kan', 'L\u00e4het\u00e4 hakemus', 'Envoyer ma candidature', 'Invia candidatura', '\u5fdc\u52df\u3092\u78ba\u5b9a\u3059\u308b'];
    ok('submit buttons are known in every portal language', sends.every(isFinal), sends.filter(x => !isFinal(x)).join(' | '));
    ok('their step buttons are not a submit', !['Weiter', 'Volgende', 'N\u00e4sta', 'Seuraava', 'Suivant', 'Bewerben', 'Postuler', 'Speichern'].some(isFinal));
    ok('submit: "Apply", "Apply now", "Easy Apply" are never a submit (#20)', !isFinal('Apply') && !isFinal('Apply now') && !isFinal('Easy Apply') && !isFinal('Quick apply'));
    ok('content.js: an Apply-type button cannot arm the unconfirmed fallback (#20)', /!APPLY_BTN\.test\(String\(btnText/.test(cs));
    ok('content.js: a network report must carry our nonce (d)', /e\.data\.n !== NET_NONCE/.test(cs) && /data-ys-net/.test(cs));
    ok('content.js: a 2xx alone does not confirm; it waits, then files as network-only (#19)', /"network-only"/.test(cs) && /NET_WAIT_MS/.test(cs) && !/confirmVia\("the site's own success response"/.test(cs));
    ok('content.js: new confirmation text must be visible, not ours, not inside a form being filled (e)', /function confirmNodeHit/.test(cs) && /inLiveForm\(el\)/.test(cs) && /ownUi\(el\)/.test(cs));
    ok('content.js: the page never gets the extension token written into it (#17)', !/localStorage\.setItem\("jssTok"/.test(cs) && !/type: "siteToken"/.test(op));
    ok('content.js: the LinkedIn account is checked before the shot is framed (#22)', /type: "accountCheck"/.test(cs) && /function sendConfirmNow/.test(cs));
    ok('content.js: the resume memory key is per client', /type: "resumeKey"/.test(cs) && !/"resumeChoice:" \+ location\.hostname/.test(cs));
  }
}
