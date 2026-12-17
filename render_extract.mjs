// Render one page in a real Chromium and print the settled DOM, for the catalogue's enrichment.
// Used because company ATS pages (Keka, Teamtailor, Trakstar, Workday) draw the job in JavaScript: a plain
// fetch sees the shell and nothing else. Called by jobs_enrich.fetch_page, never by a crawler, never for a
// job board (the caller refuses those before it gets here).
import fs from 'fs';
import dns from 'dns/promises';

// Never let the page (or a redirect, or anything it loads) reach this machine or the private network.
function privateIp(ip) {
  ip = String(ip || '').toLowerCase();
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  const m = ip.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  return ip === '::' || ip === '::1' || /^f[cd]/.test(ip) || /^fe[89ab]/.test(ip);
}
async function publicUrl(u) {
  let url;
  try { url = new URL(u); } catch (e) { return false; }
  if (url.protocol === 'data:' || url.protocol === 'blob:' || url.protocol === 'about:') return true;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) return false;
  try {
    const addrs = await dns.lookup(host, { all: true });
    return addrs.length > 0 && !addrs.some(a => privateIp(a.address));
  } catch (e) { return false; }
}
let chromium;
try { ({ chromium } = await import('playwright')); } catch (e) { ({ chromium } = await import('playwright-core')); }
process.on('uncaughtException', () => {});   // a shutdown error after the DOM is in hand is not a failure

const url = process.argv[2];
if (!url) { console.error('usage: node render_extract.mjs <url>'); process.exit(2); }
if (!(await publicUrl(url))) { console.error('refused: not a public address'); process.exit(3); }

let browser;
try {
  // the container has a system Chromium and no downloaded browser: use it when it is there
  const exe = process.env.YAX_CHROME || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : (fs.existsSync('/usr/bin/chromium-browser') ? '/usr/bin/chromium-browser' : ''));
  browser = await chromium.launch(Object.assign({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] }, exe ? { executablePath: exe } : {}));
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route('**/*', async route => (await publicUrl(route.request().url())) ? route.continue() : route.abort());
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 25000 });
  // let the page settle: the same rule the capture uses, a quiet network and a stable body
  await page.waitForLoadState('networkidle', { timeout: 12000 }).catch(() => {});
  await page.waitForTimeout(1200);
  const html = await page.content();
  process.stdout.write(html);
} catch (e) {
  console.error(String((e && e.message) || e).slice(0, 200));
  process.exit(1);
} finally {
  if (browser) await browser.close().catch(() => {});
}
