// A stand-in career site: one form apply, and one one-click apply with no form at all.
import http from 'http';

const successPage = (name, ref) => `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Application submitted - Northwind Machines</title></head>
<body><h1>Application submitted</h1><p>Thank you for applying, ${name || 'applicant'}. Your reference is ${ref}.</p></body></html>`;

const jobPage = `<html><head><meta charset="utf-8"><title>Mechanical Design Engineer | Northwind Machines</title>
<meta property="og:site_name" content="Northwind Machines"></head><body>
<h1>Mechanical Design Engineer</h1><p>Northwind Machines - Pune - Job ID NW-2041</p>
<p><a class="btn" href="/apply.html" id="apply">Apply for this job</a></p></body></html>`;

const applyPage = `<html><head><meta charset="utf-8"><title>Apply: Mechanical Design Engineer - Northwind Machines</title>
<meta property="og:site_name" content="Northwind Machines"></head><body>
<h1>Your application</h1>
<form method="post" action="/api/apply" enctype="multipart/form-data" id="appform">
<label for="full_name">Full name</label><input type="text" id="full_name" name="full_name">
<label for="email">Email</label><input type="email" id="email" name="email">
<label for="phone">Phone</label><input type="tel" id="phone" name="phone">
<label for="loc">Current location</label><input type="text" id="loc" name="location">
<label for="resume">Resume (PDF)</label><input type="file" id="resume" name="resume" accept=".pdf">
<label for="note">Why this role?</label><textarea id="note" name="note"></textarea>
<button class="btn" type="submit" id="submitbtn">Submit application</button>
</form></body></html>`;

const oneClickPage = `<html><head><meta charset="utf-8"><title>Product Manager | Acme Corp | LinkedIn</title>
<meta property="og:site_name" content="Acme Corp"></head><body>
<h1>Product Manager</h1><p>Acme Corp - Bengaluru</p>
<button id="easyapply">Easy Apply</button>
<div id="banner" style="display:none" role="alert">Application submitted. We will be in touch.</div>
<script>
document.getElementById('easyapply').onclick = async function () {
  const r = await fetch('/api/apply', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jobId: '4497436348', company: 'Acme Corp', role: 'Product Manager' }) });
  if (r.ok) document.getElementById('banner').style.display = 'block';
};
</script></body></html>`;

export function startStandin(port) {
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://localhost');
    if (req.method === 'POST' && u.pathname === '/api/apply') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const m = body.match(/name="full_name"\r\n\r\n(.*?)\r\n--/s);
        const name = m ? m[1].trim() : 'applicant';
        const ref = 'NW-' + (Math.floor(Date.now() / 1000) % 100000);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(successPage(name, ref));
      });
      return;
    }
    const pages = { '/job.html': jobPage, '/apply.html': applyPage, '/oneclick.html': oneClickPage };
    const html = pages[u.pathname];
    if (html) { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end(html); return; }
    res.writeHead(404, { 'Content-Type': 'text/plain' }); res.end('not found');
  });
  return new Promise((r) => srv.listen(port, 'localhost', () => r(srv)));
}
