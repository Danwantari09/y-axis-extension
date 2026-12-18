/* Runs in the page's own world (manifest "world": "MAIN"), before the page's scripts, so it can see the
   request a site makes when Apply is pressed. It reads nothing but the shape of that request: method, host,
   path, the HTTP status, and ids that the site itself put in the address or named in the request body.

   Never the body. A body can carry a full form, a covering note, or a token. Only values whose own key says
   they are an id are kept (jobId, postingId, requisitionId, resumeId, documentId ...), and only short ones.

   Why: on a one-click apply there is often no form to read and no confirmation page. The site's own 2xx to
   its apply endpoint is the strongest evidence the application reached it. The content script turns that
   into the capture; this file only reports what the page's own code did. */
(function () {
  if (window.__yaxNetHook) return;
  window.__yaxNetHook = 1;
  /* (d) a random per-page nonce, put on <html data-ys-net> now - before any page script runs - for the content script
     to read once and take off. Every report carries it; a message without it is not ours and is ignored. */
  var NONCE = "";
  try {
    var rb = new Uint8Array(12); (window.crypto || crypto).getRandomValues(rb);
    for (var ri = 0; ri < rb.length; ri++) NONCE += ("0" + rb[ri].toString(16)).slice(-2);
  } catch (e) { NONCE = String(Math.random()).slice(2) + String(Date.now()); }
  try { if (typeof document !== "undefined" && document.documentElement) document.documentElement.setAttribute("data-ys-net", NONCE); } catch (e) {}

  var APPLY = /(apply|applied|application|appsubmission|submission|easy-?apply|jobapply|saveapply|postul|bewerben|candidat)/i;
  var ID_KEY = /(job|posting|position|requisition|vacancy|opening|resume|document|file|attachment|application|apply|candidate|profile)[-_]?id$/i;
  var MAX_IDS = 8;
  /* (b) the steps of an application are not the application: a resume upload, a draft save, a validation or a
     tracking call can hit an "apply" address on every Next. Those are never reported as an apply. */
  var NOT_APPLY = /(upload|attachment|draft|validat|track|analytic|beacon|impression|telemetry|metric|logging|prefill|autofill|\/events?\b|\/log\b)/i;

  function host(u) { try { return new URL(u, location.href).hostname.slice(0, 80); } catch (e) { return ""; } }
  function path(u) {
    try {
      var x = new URL(u, location.href);
      /* the path alone, so a query string full of personal data is never carried off the page */
      return (x.pathname || "/").slice(0, 160);
    } catch (e) { return String(u || "").slice(0, 160); }
  }
  function pushIds(out, s) {
    if (out.length >= MAX_IDS || typeof s !== "string" || !s) return;
    /* "key": 12345  /  key=12345  /  key: "abc-123" */
    var re = /["']?([A-Za-z][A-Za-z0-9_-]{1,40})["']?\s*[:=]\s*["']?([A-Za-z0-9_-]{1,40})/g, m;
    while ((m = re.exec(s)) && out.length < MAX_IDS) {
      if (!ID_KEY.test(m[1])) continue;
      out.push(m[1] + "=" + m[2]);
    }
  }
  function idsOf(u, body) {
    var out = [];
    pushIds(out, String(u || "").slice(0, 300));
    if (typeof body === "string") pushIds(out, body.slice(0, 4000));
    else if (body && typeof body.append === "function") {           /* FormData / URLSearchParams */
      try { pushIds(out, String(body).slice(0, 4000)); } catch (e) {}
    }
    if (!out.length) {                                             /* last resort: a numeric segment in the path */
      var m = String(u || "").match(/\/(\d{4,})[\/?]?/);
      if (m) out.push("pathId=" + m[1]);
    }
    return out;
  }
  function report(o) { try { window.postMessage({ __yaxNet: 1, n: NONCE, ev: o }, location.origin); } catch (e) { try { window.postMessage({ __yaxNet: 1, n: NONCE, ev: o }, "*"); } catch (e2) {} } }
  function isApply(url, method, body) {
    if (!/^(POST|PUT|PATCH)$/i.test(String(method || ""))) return false;
    if (NOT_APPLY.test(path(url))) return false;
    if (APPLY.test(String(url || "").slice(0, 300))) return true;
    /* some sites post every action to one graphql endpoint, so the address says nothing: the body is
       tested for an apply-shaped key and then dropped. Nothing from it is kept beyond the ids below. */
    try {
      var s = typeof body === "string" ? body.slice(0, 4000) : (body && typeof body.append === "function" ? String(body).slice(0, 4000) : "");
      return /easyapply|applyurl|jobapplication|application[_-]?submit|submitapplication/i.test(s);
    } catch (e) { return false; }
  }

  var of = window.fetch;
  if (of) {
    window.fetch = function (input, init) {
      var url = (typeof input === "string") ? input : (input && input.url) || "";
      var method = (init && init.method) || (input && input.method) || "GET";
      var p = of.apply(this, arguments);
      if (isApply(url, method, init && init.body)) {
        var ev = { kind: "apply", host: host(url), path: path(url), method: String(method).toUpperCase(), ids: idsOf(url, init && init.body), at: Date.now() };
        p.then(function (res) { ev.status = res.status; ev.ok = res.status >= 200 && res.status < 300; report(ev); },
               function () { ev.status = 0; ev.ok = false; report(ev); });
      }
      return p;
    };
  }

  var XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { try { this.__yax = { m: m, u: u }; } catch (e) {} return XO.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function (body) {
    var x = this, meta = x.__yax || {};
    if (isApply(meta.u, meta.m, body)) {
      x.addEventListener("loadend", function () {
        report({ kind: "apply", host: host(meta.u), path: path(meta.u), method: String(meta.m || "POST").toUpperCase(),
                 ids: idsOf(meta.u, body), status: x.status, ok: x.status >= 200 && x.status < 300, at: Date.now() });
      });
    }
    return XS.apply(this, arguments);
  };
})();
