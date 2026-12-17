// Render one page in a real Chromium and print the settled DOM, for the catalogue's enrichment.
// Used because company ATS pages (Keka, Teamtailor, Trakstar, Workday) draw the job in JavaScript: a plain
// fetch sees the shell and nothing else. Called by jobs_enrich.fetch_page, never by a crawler, never for a
// job board (the caller refuses those before it gets here).
import fs from 'fs';
let chromium;
try { ({ chromium } = await import('playwright')); } catch (e) { ({ chromium } = await import('playwright-core')); }
process.on('uncaughtException', () => {});   // a shutdown error after the DOM is in hand is not a failure

const url = process.argv[2];
if (!url) { console.error('usage: node render_extract.mjs <url>'); process.exit(2); }

let browser;
try {
  // the container has a system Chromium and no downloaded browser: use it when it is there
  const exe = process.env.YAX_CHROME || (fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : (fs.existsSync('/usr/bin/chromium-browser') ? '/usr/bin/chromium-browser' : ''));
  browser = await chromium.launch(Object.assign({ args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'] }, exe ? { executablePath: exe } : {}));
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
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
