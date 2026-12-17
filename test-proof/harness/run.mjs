// Walks the real journeys with the real extension in a real Chromium, against a scratch copy of the
// platform and a stand-in career site. Nothing here touches his live record.
import { chromium } from 'playwright';
import fs from 'fs';
import { spawn } from 'child_process';
import { startStandin } from './standin.mjs';

const REPO = process.env.YAX_REPO || '/home/sandbox/repo';
const APP = process.env.YAX_APP || '/tmp/yax-h/app';
const PORT = 8811;
const SPORT = 8899;
const EXT = REPO + '/extension';
const OUT = '/home/sandbox/harness/out';
const BASE = `http://localhost:${PORT}`;
const SITE = `http://localhost:${SPORT}`;
const STAFF = { u: 'staff', p: 'staff-demo-1' };
const CLIENT = 'c1';
const RESUME = REPO + '/workboard/resumes/c1.pdf';

fs.mkdirSync(OUT, { recursive: true });
const results = [];
function ok(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail: String(detail) });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' - ' + detail : ''));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  return r.json();
}
async function captures() {
  const c = await getJSON(BASE + '/api/captures');
  return Array.isArray(c) ? c : Object.values(c);
}
async function waitNew(nBefore, secs = 45) {
  const end = Date.now() + secs * 1000;
  while (Date.now() < end) {
    const c = await captures();
    if (c.length > nBefore) return c.slice(nBefore);
    await sleep(600);
  }
  return [];
}

// ---------- 1. scratch copy of the platform, own data dir ----------
fs.rmSync(APP, { recursive: true, force: true });
fs.cpSync(REPO, APP, {
  recursive: true,
  filter: (s) => !/\/(\.git|data|node_modules|deploy|__pycache__)(\/|$)/.test(s),
});
const log = fs.openSync(OUT + '/server.log', 'w');
const srv = spawn('python3', ['server.py'], {
  cwd: APP,
  env: { ...process.env, PORT: String(PORT), HOSTED: '0', PUBLIC_URL: BASE, STAFF_PASSWORD: '' },
  stdio: ['ignore', log, log],
});
let up = false;
for (let i = 0; i < 80; i++) {
  try { await getJSON(BASE + '/api/health'); up = true; break; } catch (e) { await sleep(300); }
}
ok('local platform starts on a scratch copy', up, BASE);

// the demo build seeds only "(sample)" clients, which the extension rightly hides; make a real one
const madeClient = await fetch(BASE + '/api/profile', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    id: CLIENT, name: 'Arjun Sample', email: 'arjun.sample@example.com', phone: '+919000010001',
    targetRole: 'Mechanical Engineer', targetCountry: 'Germany', consent: true, resumeConsent: true,
    skills: ['CAD', 'SolidWorks'], resume: 'Mechanical engineer, 5 years, SolidWorks.',
  }),
}).then((r) => r.json()).catch((e) => ({ error: e.message }));
ok('a real (non-sample) client exists for the extension to file to', madeClient && madeClient.ok !== false, JSON.stringify(madeClient).slice(0, 120));

const standin = await startStandin(SPORT);
ok('stand-in career site is up', true, SITE);

// ---------- 2. the browser, with the extension really loaded ----------
const profile = '/tmp/yax-h/profile';
fs.rmSync(profile, { recursive: true, force: true });
const ctx = await chromium.launchPersistentContext(profile, {
  headless: false,
  viewport: { width: 1280, height: 900 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
});
let [sw] = ctx.serviceWorkers();
if (!sw) { try { sw = await ctx.waitForEvent('serviceworker', { timeout: 15000 }); } catch (e) {} }
const extId = sw ? new URL(sw.url()).host : null;
ok('extension loads: service worker running', !!sw, sw ? sw.url() : 'no service worker');

const out = {};
try {
  // ---------- JOURNEY C: extension setup and sign-in ----------
  const opt = await ctx.newPage();
  await opt.goto(`chrome-extension://${extId}/options.html`);
  await opt.fill('#url', BASE);
  await opt.fill('#un', STAFF.u);
  await opt.fill('#pw', STAFF.p);
  await opt.click('#login');
  await opt.waitForFunction(() => /Signed in|do not match|could not reach/i.test(document.getElementById('msg').textContent), null, { timeout: 20000 });
  const optMsg = await opt.textContent('#msg');
  await opt.screenshot({ path: OUT + '/C1-setup-signed-in.png' });
  ok('C1 setup page signs the extension in', /Signed in/i.test(optMsg), optMsg.trim());
  const acct = await sw.evaluate(() => chrome.storage.local.get(['acct', 'backendUrl']));
  ok('C1 the extension stores a consultant account, not a client one', acct.acct && acct.acct.consultant === true, JSON.stringify(acct.acct && { name: acct.acct.name, consultant: acct.acct.consultant }));
  ok('C1 it stores the server it signed in to', acct.backendUrl === BASE, String(acct.backendUrl));

  // ---------- JOURNEY C: pick the client in the popup ----------
  const pop = await ctx.newPage();
  await pop.goto(`chrome-extension://${extId}/popup.html`);
  await pop.waitForFunction(() => document.querySelectorAll('#client option').length > 1, null, { timeout: 20000 }).catch(() => {});
  const opts = await pop.$$eval('#client option', (os) => os.map((o) => o.textContent));
  ok('C2 popup lists the clients from the server', opts.length > 1, opts.join(' | '));
  await pop.selectOption('#client', CLIENT);
  await sleep(800);
  const picked = await sw.evaluate(() => chrome.storage.local.get(['clientId']));
  ok('C2 choosing a client is remembered', picked.clientId === CLIENT, String(picked.clientId));
  const popText = (await pop.textContent('body')).replace(/\s+/g, ' ').slice(0, 160);
  await pop.screenshot({ path: OUT + '/C2-popup-client-picked.png' });
  ok('C2 popup shows who it is signed in as', /Signed in as/i.test(popText), popText.slice(0, 90));

  // ---------- JOURNEY A: a form apply, with a resume uploaded ----------
  const p1 = await ctx.newPage();
  const n1 = (await captures()).length;
  await p1.goto(SITE + '/job.html');
  await sleep(1200);
  await p1.click('#apply');
  await p1.waitForSelector('#appform', { timeout: 15000 });
  await p1.fill('#full_name', 'Arjun Sample');
  await p1.fill('#email', 'arjun.sample@example.com');
  await p1.fill('#phone', '+919000010001');
  await p1.fill('#loc', 'Pune');
  await p1.setInputFiles('#resume', RESUME);
  await p1.fill('#note', 'Machine design is what I do.');
  await p1.bringToFront();
  await sleep(2000); // let the debounced snapshot, the pill and the resume hashing settle
  await p1.screenshot({ path: OUT + '/A1-form-filled.png' });
  await p1.click('#submitbtn');
  await p1.waitForSelector('h1', { timeout: 20000 });
  const h1 = await p1.textContent('h1');
  await p1.screenshot({ path: OUT + '/A2-confirmation-page.png' });
  ok('A1 the stand-in site confirms the application on its own page', /submitted/i.test(h1), h1.trim());
  const newA = await waitNew(n1);
  const a = newA[0] || {};
  ok('A2 the extension files a capture with no click from the person', !!a.id, a.id || 'nothing captured');
  ok('A2 it files to the client picked in the popup', a.clientId === CLIENT, String(a.clientId));
  ok('A2 the evidence names the submit and then the confirmation', /then confirm/i.test(a.evidence || ''), String(a.evidence || '').slice(0, 120));
  ok('A2 a screenshot was taken and checked as usable proof', !!a.screenshot && fs.existsSync(APP + '/' + a.screenshot) && (a.shotCheck || {}).ok === true, String(a.screenshot) + ' ' + JSON.stringify(a.shotCheck || {}));
  const r = a.resume || {};
  ok('A3 the uploaded resume is fingerprinted and stored (consent on)', !!r.sha256 && r.stored === true, JSON.stringify({ name: r.name, stored: r.stored, sha256: (r.sha256 || '').slice(0, 12) }));
  const vals = JSON.stringify(a.fields || []);
  ok('A3 the answers are kept', /Pune/.test(vals) && /arjun\.sample@example\.com/.test(vals), (a.fields || []).length + ' fields');
  ok('A3 the company is named from the page', (a.meta || {}).company === 'Northwind Machines', JSON.stringify({ company: (a.meta || {}).company }));
  ok('A3 the role is the job on the page, not a sentence out of the form', /Mechanical Design Engineer/i.test((a.meta || {}).jobTitle || ''), JSON.stringify({ role: (a.meta || {}).jobTitle, src: (a.meta || {}).jobTitleSource }));
  const receipts = await getJSON(BASE + '/api/receipts');
  const rl = Array.isArray(receipts) ? receipts : Object.values(receipts);
  ok('A4 a receipt is written for the capture', rl.some((x) => x && x.captureId === a.id), (rl.find((x) => x && x.captureId === a.id) || {}).receiptNo || 'none');

  // the popup, on the confirmation page, showing the capture it just made
  await pop.reload();
  await pop.waitForTimeout(2500);
  const pop2 = (await pop.textContent('body')).replace(/\s+/g, ' ');
  await pop.screenshot({ path: OUT + '/A5-popup-after-capture.png' });
  ok('A5 the popup shows the capture it just filed', /Northwind|Arjun|saved|filed|Watching/i.test(pop2), pop2.slice(0, 120));

  // ---------- JOURNEY B: a one-click apply, no form at all ----------
  const p2 = await ctx.newPage();
  const n2 = (await captures()).length;
  await p2.goto(SITE + '/oneclick.html');
  await p2.bringToFront();
  await sleep(1500);
  await p2.click('#easyapply');
  await p2.waitForSelector('#banner', { state: 'visible', timeout: 20000 });
  await p2.screenshot({ path: OUT + '/B1-oneclick-confirmed.png' });
  const newB = await waitNew(n2);
  const b = newB[0] || {};
  ok('B1 a one-click apply with no form is still filed', !!b.id, b.id || 'nothing captured');
  ok('B1 it files to the client picked in the popup', b.clientId === CLIENT, String(b.clientId));
  ok('B2 the role is filled, not blank', !!((b.meta || {}).jobTitle || '').trim(), JSON.stringify({ role: (b.meta || {}).jobTitle, source: (b.meta || {}).jobTitleSource }));
  ok('B2 the evidence names what confirmed it', /then confirm/i.test(b.evidence || ''), String(b.evidence || '').slice(0, 140));
  ok('B2 a screenshot was taken and checked as usable proof', !!b.screenshot && fs.existsSync(APP + '/' + b.screenshot) && (b.shotCheck || {}).ok === true, String(b.screenshot) + ' ' + JSON.stringify(b.shotCheck || {}));

  // ---------- JOURNEY C: popup sign-out, then sign in again ----------
  await pop.reload();
  await pop.waitForTimeout(1500);
  const signedInRowVisible = await pop.isVisible('#authrow');
  ok('C3 the popup offers Sign out while signed in', signedInRowVisible, String(signedInRowVisible));
  await pop.click('#signout');
  await pop.waitForTimeout(1500);
  const after = await sw.evaluate(() => chrome.storage.local.get(['acct']));
  const soVisible = await pop.isVisible('#signedout');
  await pop.screenshot({ path: OUT + '/C3-popup-signed-out.png' });
  ok('C3 sign-out clears the account from the extension', !after.acct, JSON.stringify(after.acct || null));
  ok('C3 the popup then shows the sign-in form', soVisible, String(soVisible));
  await pop.fill('#so-url', BASE);
  await pop.fill('#so-un', STAFF.u);
  await pop.fill('#so-pw', STAFF.p);
  await pop.click('#so-go');
  await pop.waitForFunction(() => /Signed in as/.test(document.body.innerText), null, { timeout: 20000 }).catch(() => {});
  const back = await sw.evaluate(() => chrome.storage.local.get(['acct']));
  await pop.screenshot({ path: OUT + '/C4-popup-signed-in-again.png' });
  ok('C4 signing in again from the popup restores the account', !!(back.acct && back.acct.token), JSON.stringify(back.acct && back.acct.name));

  // ---------- JOURNEY C: the site signs the extension in ----------
  await pop.click('#signout');
  await pop.waitForTimeout(1200);
  const cleared = await sw.evaluate(() => chrome.storage.local.get(['acct']));
  const dash = await ctx.newPage();
  await dash.goto(BASE + '/dashboard.html');
  await dash.waitForTimeout(1500);
  // staff tab, then the form
  const staffBtn = await dash.$('#ss');
  if (staffBtn) await staffBtn.click();
  await dash.fill('#u', STAFF.u);
  await dash.fill('#p', STAFF.p);
  await dash.click('#go');
  await dash.waitForFunction(() => /Overview|Clients|Extension/i.test(document.body.innerText), null, { timeout: 20000 });
  await dash.screenshot({ path: OUT + '/C5-site-signed-in.png' });
  // open the Extension tab and press the button
  const extTab = await dash.$('text=Extension');
  if (extTab) { await extTab.click(); } else { await dash.evaluate(() => { const n = [...document.querySelectorAll('a,button')].find((x) => /extension/i.test(x.textContent)); if (n) n.click(); }); }
  await dash.waitForTimeout(1500);
  const btn = await dash.$('button:has-text("Sign the extension in")');
  ok('C5 the site offers the one-press extension sign-in', !!btn, btn ? 'button found' : 'no button on the Extension tab');
  if (btn) {
    await btn.click();
    await dash.waitForFunction(() => /extension is signed in|No answer from the extension/i.test(document.body.innerText), null, { timeout: 15000 }).catch(() => {});
    await dash.screenshot({ path: OUT + '/C6-site-signed-extension-in.png' });
    const viaSite = await sw.evaluate(() => chrome.storage.local.get(['acct']));
    const msg = await dash.textContent('#extmsg').catch(() => '');
    ok('C6 one press on the site signs the extension in', !!(viaSite.acct && viaSite.acct.token), JSON.stringify({ msg: (msg || '').trim().slice(0, 80), name: viaSite.acct && viaSite.acct.name }));
  }
  out.siteExtMsg = 'see screenshots';

  // ---------- what the client sees ----------
  const tok = await fetch(BASE + '/api/p/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind: 'staff', username: STAFF.u, password: STAFF.p }) }).then((r) => r.json()).catch(() => ({}));
  const clientRow = await fetch(BASE + '/api/p/staff/client?id=' + CLIENT, { headers: { Authorization: 'Bearer ' + (tok.token || '') } }).then((r) => r.json()).catch(() => null);
  ok('D the client record shows the applications just filed', !!(clientRow && (clientRow.jobs || []).length >= 2), clientRow ? (clientRow.jobs || []).length + ' applications' : 'no answer');
} catch (e) {
  ok('harness ran to the end without throwing', false, e.message);
  try { await (await ctx.newPage()).screenshot({ path: OUT + '/error.png' }); } catch (e2) {}
} finally {
  await ctx.close().catch(() => {});
  standin.close();
  srv.kill('SIGTERM');
}

const pass = results.filter((r) => r.pass).length;
fs.writeFileSync(OUT + '/results.json', JSON.stringify({ at: new Date().toISOString(), pass, total: results.length, results }, null, 1));
console.log(`\n${pass}/${results.length} checks passed`);
process.exit(pass === results.length ? 0 : 1);
