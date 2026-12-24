/* Runs on every page. Watches for a job page, form answers, a submit, and the confirmation that follows.
   It only ever sends visible, non-sensitive answers. Never passwords, hidden fields, file contents or cookies. */
(function () {
  if (window.__jssLoaded) return;
  window.__jssLoaded = true;
  /* The script now runs in every frame so an application form embedded in an iframe is still read.
     Only the top frame watches the page, confirms and paints the pill; a frame only reports its own form. */
  var IS_TOP = (function () { try { return window.top === window; } catch (e) { return false; } })();

  /* Whole words only. The old pattern matched "pass" inside "Year of passing" and "auth" inside
     "authorized to work", so two ordinary application answers were dropped from the proof without a word.
     The identifiers that must never be stored are now named one by one. */
  var SENSITIVE = /\bpassw(?:or)?d\b|\bpasscode\b|\bpassport\b|\bpwd\b|\btoken\b|\bsecret\b|\bcard\b|\bcvv\b|\bcvc\b|\botp\b|\bssn\b|\bpin\b|\bsession\b|\bcookie\b|\biban\b|account\s*(?:no|number)\b|\baadha?ar\b|\bpan\s*(?:no|number|card)\b|\bcsrf\b|\bcaptcha\b/i;
  try {
  if (/^https?:\/\/(localhost|127\.0\.0\.1):8000$/.test(location.origin)) {
    var lastHint = "";
    var sendHint = function () {
      var pc = localStorage.getItem("jssPortalClient");
      if (pc && pc !== lastHint) {
        lastHint = pc;
        chrome.runtime.sendMessage({ type: "clientHint", clientId: pc }, function () { void chrome.runtime.lastError; });
      }
    };
    sendHint();
    setInterval(sendHint, 2500);
  }
} catch (e) {}
var CONFIRM = /(application (has been |was )?(received|submitted|sent|complete)|thank you for (applying|your application|submitting)|successfully (submitted|applied)|we(?:'ve| have) received your application|already reviewing your|application has been submitted successfully|thanks for applying|your application was sent|(?:your |the )?submission (?:has been |was )?(?:received|sent|submitted)|thank you for your submission|thanks for (?:your submission|submitting)|we(?:'ve| have) received your (?:details|submission|resume|cv)|received your (?:application|submission)|you(?:'ve| have) (?:successfully )?applied|applied successfully|application sent|your application has been sent|application (?:was )?successful|appl(?:y|ication) confirmation|applied to \d+ jobs?|applied to ["“]|(?:ihre|deine) bewerbung (?:wurde|ist) (?:erfolgreich |bei uns )?(?:gesendet|versendet|versandt|\u00fcbermittelt|eingegangen|abgeschickt|verschickt)|bewerbung (?:erfolgreich )?(?:gesendet|versendet|abgeschickt|\u00fcbermittelt)|erfolgreich beworben|(?:vielen dank|danke) f\u00fcr (?:ihre|deine) bewerbung|(?:je|uw|jouw) sollicitatie is (?:succesvol )?(?:verzonden|verstuurd|ontvangen)|sollicitatie (?:succesvol )?(?:verzonden|verstuurd|ontvangen)|bedankt voor (?:je|uw|jouw) sollicitatie|ans\u00f6kan (?:\u00e4r |har )?(?:skickad|skickats|mottagen|mottagits|tagits emot)|tack f\u00f6r din ans\u00f6kan|hakemu(?:s|ksesi) on (?:l\u00e4hetetty|vastaanotettu)|hakemus (?:l\u00e4hetetty|vastaanotettu)|kiitos hakemuksesta|candidature (?:a (?:bien )?\u00e9t\u00e9 )?(?:envoy\u00e9e|transmise|re\u00e7ue|enregistr\u00e9e)|merci (?:pour|de) votre candidature|bien re\u00e7u votre candidature|candidatura (?:\u00e8 stata )?(?:inviata|ricevuta)|grazie per (?:la tua |la sua )?candidatura|\u5fdc\u52df(?:\u304c|\u3092)?\u5b8c\u4e86|\u5fdc\u52df\u3092\u53d7\u3051\u4ed8\u3051|\u5fdc\u52df(?:\u3044\u305f\u3060\u304d)?\u3042\u308a\u304c\u3068\u3046)/i;
  /* a resume, in the languages of the portals the clients use: English, German, French, Italian, Finnish, Swedish, Japanese */
  var RESUME_W = /\b(?:resume|résumé|cv|curriculum(?: vitae)?|lebenslauf)\b|ansioluettelo|meritförteckning|履歴書|職務経歴書|レジュメ/i;

  /* confirmation addresses: Naukri /myapply/saveApply, generic thank-you / apply-success pages */
  var CONFIRM_PATH = /(save_?apply|apply[-_]?(confirmation|success|complete|done|thank)|application[-_]?(confirmation|submitted|success|complete|received)|thank[-_]?you)/i;

  /* A confirmation is only proof of an application on the site the job was applied on. Generic
     thank-you wording appears all over the web (a mail thread, a search page, a browser-support
     notice), and the job title used to fall back to whatever heading the page had, so an inbox and
     an error page could file themselves as "Applied". Both are refused here and on the server. */
  var NOT_A_JOB_HOST = /(^|\.)(mail\.google\.com|inbox\.google\.com|gmail\.com|mail\.yahoo\.com|mail\.(qq|163|126)\.com|outlook\.(com|live\.com|office\.com)|hotmail\.com|mail\.ru|google\.[a-z.]{2,6}|bing\.com|duckduckgo\.com|search\.yahoo\.com|yandex\.[a-z.]+|baidu\.com|ecosia\.org|startpage\.com|accounts\.google\.com|login\.microsoftonline\.com|facebook\.com|instagram\.com|x\.com|twitter\.com|youtube\.com|wikipedia\.org)$/i;
  var NOT_A_JOB_TITLE = /(no longer supports?|not supported|unsupported browser|update your browser|internet explorer|page not found|not found|\b40[0-9]\b|\b50[0-9]\b|access denied|forbidden|internal server error|bad gateway|just a moment|checking your browser|attention required|are you a robot|captcha|verify you are human|unusual traffic|\bsign in\b|\blog ?in\b|\blogin\b|sign up|create (an )?account|reset (your )?password|\binbox\b|\bgmail\b|outlook|sent mail|drafts|mailbox|search results?|search try|premium features|your cart|shopping cart|payment)/i;
  /* the host of the last job page seen in THIS tab. sessionStorage survives the move from the job
     page to the site's thank-you page, which a page reload of this script would otherwise forget. */
  function jobHostHere() { try { return sessionStorage.getItem("jssJobHost") || ""; } catch (e) { return ""; } }
  function noteJobHost() {
    try { sessionStorage.setItem("jssJobHost", location.hostname); sessionStorage.setItem("jssJobUrl", location.origin + location.pathname); } catch (e) {}
  }
  /* may this page file an application? */
  /* the background's 20-second fallback asks this before it files anything: the rule that decides whether a page can
     carry a confirmation lives here, on the page, and the fallback used to run without it */
  function mayConfirmHere() {
    if (NOT_A_JOB_HOST.test(location.hostname)) return false;
    if (NOT_A_JOB_TITLE.test(document.title || "") && !knownJobHost()) return false;
    var jh = jobHostHere();
    /* only block a jump to a different site when this tab really did see the job somewhere else */
    return !jh || jh === location.hostname || knownJobHost();
  }

  /* Known job and ATS hosts. On these the extension treats a job-looking path as a job page even when
     the wording heuristic misses it (LinkedIn, Greenhouse, Lever, Workday, Ashby, and the rest). */
  var KNOWN_JOB_HOST = /(^|\.)(linkedin\.com|greenhouse\.io|lever\.co|myworkdayjobs\.com|ashbyhq\.com|smartrecruiters\.(com|de)|workable\.com|keka\.com|zohorecruit\.(com|in)|indeed\.com|naukri\.com|instahyre\.com|wellfound\.com|rippling\.com|successfactors\.(com|eu)|icims\.com|taleo\.net|naukrigulf\.com|(?:indeed|glassdoor|careerjet|adzuna|monster|simplyhired|seek|jobstreet|stepstone|jobleads|experteer)\.[a-z]{2,3}(?:\.[a-z]{2})?|jobrapido\.com|jooble\.org|talent\.com|jora\.com|jobsdb\.com|careercross\.com|daijob\.com|gaijinpot\.com|jobsinjapan\.com|jrecin\.jst\.go\.jp|arbeitsagentur\.de|jobs\.de|jobvector\.(?:com|de)|jobware\.de|kimeta\.de|xing\.com|jobs\.ac\.uk|findajob\.dwp\.gov\.uk|jobs\.theguardian\.com|reed\.co\.uk|workcircle\.co\.uk|jobagent\.ch|jobeo\.ch|jobs\.ch|jobup\.ch|iamexpat\.nl|jobbsquare\.nl|jobinamsterdam\.com|togetherabroad\.nl|angel\.co|dice\.com|jobing\.com|snagajob\.com|recruit\.net|hiredly\.com|moovijob\.com|jobfinder\.lu|jobsinluxembourg\.eu|akhtaboot\.com|gulftalent\.com|bayt\.com|revijobs\.ae|sercanto\.ae|careerbeacon\.com|workbc\.ca|ziprecruiter\.com|duunitori\.fi|eworkgroup\.com|jobsinhelsinki\.com|jobsinstockholm\.com|tyomarkkinatori\.fi|valtiolle\.fi|thehub\.io|jobscentral\.com\.sg|jobalert\.ie|jobsireland\.ie|snaphunt\.com|cpl\.com|apsjobs\.gov\.au|careerone\.com\.au|myjobspace\.co\.nz|jobbsafari\.se|foundit\.[a-z]{2}|shine\.com|timesjobs\.com|iimjobs\.com|hirist\.(?:com|tech)|teamtailor\.com|recruitee\.com|personio\.(?:de|com)|bamboohr\.com)$/i;
  function knownJobHost() { return KNOWN_JOB_HOST.test(location.hostname); }

  var IS_LI = /(^|\.)linkedin\.com$/.test(location.hostname);
  /* LinkedIn can draw the Easy Apply window inside an open shadow root, which a plain querySelectorAll never reaches.
     On job hosts, search the page and every open shadow root. (Our own box uses a closed root and is never read.) */
  function deepAll(sel, root) {
    root = root || document;
    var out = Array.prototype.slice.call(root.querySelectorAll(sel));
    if (!knownJobHost()) return out;
    var all = root.querySelectorAll("*");
    /* never into our own boxes: "was this sent?", asked by us, was read as the site saying it was */
    for (var i = 0; i < all.length; i++) { var sr = all[i].hasAttribute("data-ys-ui") ? null : all[i].shadowRoot; if (sr) out = out.concat(deepAll(sel, sr)); }
    return out;
  }
  function deepOne(sel) { var a = deepAll(sel); return a.length ? a[0] : null; }
  function txt1(el) { var t = (el && (el.innerText || el.textContent) || "").replace(/\s+/g, " ").trim(); var h = t.match(/^(.{3,}?)\s*\1$/); return (h ? h[1] : t).slice(0, 120); }
  /* LinkedIn: the form controls that count are the ones inside the Easy Apply window. Elsewhere on LinkedIn (search box, messages) none. */
  /* Where the apply form lives. LinkedIn draws Easy Apply in a native <dialog> now, and a role=dialog
     attribute selector never matches a <dialog> element; the only role=dialog with inputs on a job page
     is the messaging bubble, which came first in document order and swallowed every application field.
     Chat and overlay widgets are excluded by name, and containment is shadow-aware. */
  var APPLY_BOX = 'dialog, .jobs-easy-apply-modal, [data-test-modal-id="easy-apply-modal"], [class*="easy-apply"], [class*="apply-form"], form[id*="apply"], [data-testid*="apply"]';
  var CHAT_BOX = '.msg-overlay, .msg-convo-wrapper, [class*="msg-overlay"], [class*="conversation-bubble"], [class*="compose-form"], [class*="chat-"], [id*="chat"], [aria-label*="Messaging"]';
  function inChat(el) { try { return !!(el.closest && el.closest(CHAT_BOX)); } catch (e) { return false; } }
  /* contains() does not cross a shadow boundary; this walks parentNode and then the host */
  function containsDeep(root, el) {
    var n = el;
    for (var i = 0; n && i < 200; i++) { if (n === root) return true; n = n.parentNode || n.host || null; }
    return false;
  }
  var boxCache = { href: "", at: 0, boxes: null };
  function applyBoxes() {
    if (boxCache.boxes && boxCache.href === location.href && Date.now() - boxCache.at < 3000) return boxCache.boxes;
    var boxes = deepAll(APPLY_BOX).filter(function (d) {
      if (inChat(d)) return false;
      /* a closed <dialog> still holds its fields; only an open one is the window in front of the person */
      if (d.tagName === "DIALOG" && !d.open) return false;
      return !!d.querySelector("input,select,textarea");
    });
    boxCache = { href: location.href, at: Date.now(), boxes: boxes };
    return boxes;
  }
  /* an apply window, or the apply route, is in front of the person right now */
  /* addresses that are only ever an application form. Indeed's form lives on its own address
     (smartapply.indeed.com/beta/indeedapply/...), which none of the plain "/apply" rules matched, so the whole form
     was read as a job page: its questions replaced the ad and its Submit was not noticed */
  function applyFlowUrl() {
    return !IS_LI && (/^smartapply\.indeed\.com$/i.test(location.hostname) ||
      /(?:^|\/)(?:(?:easy-?|indeed)?apply|oneclick-ui|applymanually|autofillwithresume|usemylastapplication|application(?:-?form)?)(?:\/|$)/i.test(location.pathname));
  }
  /* the address of this page without its query, which can hold tokens; on Indeed the job's own number is kept,
     because without it every Indeed job has the same address */
  function pageUrl() {
    var u = location.origin + location.pathname;
    if (/(^|\.)indeed\.[a-z.]+$/i.test(location.hostname) && !applyFlowUrl()) {
      try { var q = new URLSearchParams(location.search), jk = q.get("vjk") || q.get("jk"); if (/^[a-f0-9]{8,20}$/i.test(jk || "")) return location.origin + "/viewjob?jk=" + jk; } catch (e) {}
    }
    return u;
  }
  function applyContext() {
    if (applyBoxes().length || applyFlowUrl()) return true;
    /* LinkedIn's apply route marks itself in the query (applicantTrackingSystemName=...), and some
       sites put it in the path (/apply, /easy-apply) */
    return /applicanttrackingsystem|(?:^|[\/?#&=])(?:easy-?)?apply(?:[\/?#&=]|$)/i.test(location.pathname + location.search);
  }
  /* a page that is the site's application form rather than the posting: /apply, /easy-apply, the ATS query
     LinkedIn adds, or a confirmation address. Its text is fields and buttons, so it is never a job snapshot. */
  function isApplyFlowPage() {
    try {
      var u = location.pathname + location.search;
      if (/applicanttrackingsystem|(?:^|[\/?#&=])(?:easy-?)?apply(?:[\/?#&=]|$)/i.test(u)) return true;
      if (CONFIRM_PATH.test(location.pathname)) return true;
      return applyContext();
    } catch (e) { return false; }
  }
  function controls() {
    var all = deepAll("input, select, textarea").filter(function (e) { return !inChat(e); });
    if (!IS_LI) {
      /* Prefer the form or dialog the fields belong to, so a page's search box, filters and newsletter
         box never end up on a client's proof. The first container with three or more fields wins; when
         nothing has that many, every non-chat field is read as before. */
      var boxes = deepAll("form, dialog, [role=dialog]").filter(function (d) {
        if (inChat(d)) return false;
        return !!d.querySelector("input:not([type=hidden]),select,textarea");
      });
      for (var bi2 = 0; bi2 < boxes.length; bi2++) {
        var inside2 = all.filter(function (e) { return containsDeep(boxes[bi2], e); });
        if (inside2.length >= 3) return inside2;
      }
      return all;
    }
    var boxes = applyBoxes();
    if (!boxes.length) return [];            // no apply window: the page's own controls are not an application
    var inside = all.filter(function (e) { return containsDeep(boxes[0], e); });
    if (inside.length) return inside;
    /* the window is open but its fields are drawn elsewhere: take every non-chat field on an apply page */
    return applyContext() ? all : [];
  }
  function evTarget(e) { var p = e.composedPath && e.composedPath(); var t = (p && p[0]) || e.target; return t && t.closest ? t : e.target; }
  /* after the extension is updated, a page that was already open keeps this old copy, and nothing it sends arrives */
  function alive() { try { return !!(chrome.runtime && chrome.runtime.id); } catch (e) { return false; } }
  function send(msg) { try { chrome.runtime.sendMessage(msg); } catch (e) { /* extension reloaded */ } }

  function labelFor(el) {
    var l = "";
    var rt = el.getRootNode ? el.getRootNode() : document;
    if (el.id) { var lab = rt.querySelector('label[for="' + CSS.escape(el.id) + '"]'); if (lab) l = lab.innerText; }
    if (!l && el.closest("label")) {
      var cl = el.closest("label").cloneNode(true);
      cl.querySelectorAll("input,select,textarea,option").forEach(function (x) { x.remove(); });
      l = cl.textContent;
    }
    if (!l && el.getAttribute("aria-labelledby")) {
      l = el.getAttribute("aria-labelledby").split(/\s+/).map(function (id) { var x = (rt.getElementById ? rt.getElementById(id) : null) || document.getElementById(id); return x ? x.innerText : ""; }).join(" ");
    }
    if (!l) l = el.getAttribute("aria-label") || "";
    /* sites like Keka put the question in a nearby element that is not linked to the box: use the
       closest label-like text before the field inside its own block. The placeholder ("IIT, Mumbai",
       "16 June 2014") is example text, so it is only the last resort. */
    if (!l) l = nearbyLabel(el);
    return (l || el.name || el.placeholder || "").replace(/\s+/g, " ").trim().slice(0, 80);
  }
  /* the question a radio/checkbox group answers: fieldset legend, radiogroup label, or the nearest
     text before the smallest block that holds all options of the group */
  function groupQuestion(el) {
    var fs = el.closest("fieldset"); if (fs) { var lg = fs.querySelector("legend"); if (lg && lg.innerText.trim()) return lg.innerText.trim().slice(0, 120); }
    var rg = el.closest("[role=radiogroup],[role=group]");
    if (rg) { var al = rg.getAttribute("aria-label") || (rg.getAttribute("aria-labelledby") && document.getElementById(rg.getAttribute("aria-labelledby")) ? document.getElementById(rg.getAttribute("aria-labelledby")).innerText : ""); if (al) return al.trim().slice(0, 120); }
    var sel = el.name ? 'input[name="' + CSS.escape(el.name) + '"]' : 'input[type="' + el.type + '"]';
    var all = document.querySelectorAll(sel).length, box = el;
    for (var i = 0; i < 6 && box.parentElement; i++) { box = box.parentElement; if (box.querySelectorAll(sel).length >= all || box.querySelectorAll(sel).length > 1) break; }
    return nearbyLabel(box);
  }
  function nearbyLabel(el) {
    var INP = "input:not([type=hidden]),select,textarea";
    /* the question is the text between the previous form control and this one (so another field's
       label can never be borrowed), searched outward up to 6 levels */
    var allInp = Array.prototype.slice.call((el.getRootNode ? el.getRootNode() : document).querySelectorAll(INP));
    var first = (el.matches && el.matches(INP)) ? el : (el.querySelector(INP) || el);
    var idx = allInp.indexOf(first), prev = idx > 0 ? allInp[idx - 1] : null;
    var node = el;
    for (var depth = 0; depth < 6 && node.parentElement; depth++) {
      node = node.parentElement;
      var cands = node.querySelectorAll("label,legend,span,p,div,li,h3,h4,h5,h6");
      var best = "";
      for (var i = 0; i < cands.length; i++) {
        var c = cands[i];
        if (c.contains(el) || c.querySelector("input,select,textarea")) continue;
        if (!(c.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;   // must come before the field
        if (prev && !(prev.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;   // and after the previous field
        var t = (c.innerText || "").replace(/\s+/g, " ").trim();
        if (t && t.length <= 120) best = t;
      }
      if (best) return best;
    }
    return "";
  }

  /* "Bengaluru, Bengaluru, -" and "Pune, MH, [object Object]": a schema.org address can repeat the city as the region,
     use "-" for an empty part, or give the country as an object. Each part is read as text once, in order. */
  function placeParts(parts) {
    var seen = {}, out = [];
    (parts || []).forEach(function (p) {
      if (p && typeof p === "object") p = p.name || p.addressCountry || "";
      String(p || "").split(",").forEach(function (q) {
        q = q.replace(/\s+/g, " ").trim();
        var k = q.toLowerCase();
        if (!q || /^[-–—.]+$/.test(q) || q === "[object Object]" || seen[k]) return;
        seen[k] = 1; out.push(q);
      });
    });
    return out.join(", ");
  }
  /* Recruiter questions asked in a chat window (Naukri's apply chatbot, some ATS bots). Most answers are a click on
     an option chip, not a typed line and Enter, so the keydown listener alone missed them: the record said "no
     questions" for an apply that answered five. The transcript itself is read instead - each answer bubble paired
     with the question bubble before it - and kept as it grows, because the window closes when the apply is sent. */
  var chatSnap = [];
  function chatTranscript() {
    var out = [];
    try {
      var boxes = document.querySelectorAll("[class*='chatbot'], [class*='chatBot'], [class*='ChatBot'], [id*='chatbot'], [class*='chat-container'], [class*='chatContainer']");
      for (var b = 0; b < boxes.length; b++) {
        var box = boxes[b];
        if (box.closest("[data-ys-ui]")) continue;
        var items = box.querySelectorAll("li, [class*='botItem'], [class*='userItem'], [class*='bot-msg'], [class*='user-msg'], [class*='botMsg'], [class*='userMsg']");
        var q = "";
        for (var i = 0; i < items.length; i++) {
          var it = items[i];
          if (it.querySelector("li")) continue;                    // a wrapper, not a bubble
          var cls = String(it.className || "") + " " + String((it.firstElementChild || {}).className || "");
          var t = String(it.innerText || "").replace(/\s+/g, " ").trim();
          if (!t || t.length > 600) continue;
          if (/user|self|sent|right|candidate|answer/i.test(cls)) {
            if (q && !SENSITIVE.test(q)) out.push({ label: q.slice(0, 160), name: "chat", type: "chat", value: t.slice(0, 2000) });
            q = "";
          } else if (/bot|question|recruiter|left|received/i.test(cls)) {
            q = t;                                               // the latest question asked before an answer
          }
        }
      }
    } catch (e) {}
    return out;
  }
  setInterval(function () {
    try {
      if (typeof IS_TOP !== "undefined" && !IS_TOP) return;
      var t = chatTranscript();
      if (t.length >= chatSnap.length) chatSnap = t;
    } catch (e) {}
  }, 1500);
  function withChat(fields) {
    var seen = {}, out = [];
    fields.concat(chatSnap).forEach(function (f) {
      var k = String(f.label || "").toLowerCase() + "|" + String(f.value || "").toLowerCase();
      if (seen[k]) return; seen[k] = 1; out.push(f);
    });
    return out;
  }
  function collect() {
    var fields = [], files = [];
    controls().forEach(function (el) {
      var type = (el.type || el.tagName).toLowerCase();
      var ac = (el.getAttribute("autocomplete") || "").toLowerCase();
      if (["password", "hidden", "submit", "button", "image", "reset"].indexOf(type) !== -1) return;
      if (/^cc-|one-time-code|current-password|new-password/.test(ac)) return;
      /* the site's own search bar (Naukri's "Enter keyword, designation, or companies / Select experience / Enter
         location" in the header) is not part of the application: recording it put three "left empty" questions on
         every Naukri receipt */
      try {
        if (type === "search" || (el.closest("header, nav, [role=search], [role=banner], [class*='search-bar'], [class*='searchBar'], [class*='nI-gNb']") && !el.closest("[role=dialog], [aria-modal=true]"))) return;
      } catch (e) {}
      var label = labelFor(el);
      /* LinkedIn's own job search box ("Describe the job you want") is not a question the employer asked */
      if (IS_LI && /^(describe the job you want|search\b.*|city, state, or zip code)$/i.test(String(label || el.getAttribute("placeholder") || "").trim())) return;
      if (SENSITIVE.test(label) || SENSITIVE.test(el.name || "") || SENSITIVE.test(el.id || "")) return;
      if (type === "file") { if (el.files && el.files[0]) files.push(el.files[0].name); return; }
      if ((type === "checkbox" || type === "radio") && !el.checked) return;
      var value = el.tagName === "SELECT" ? (el.selectedOptions[0] ? el.selectedOptions[0].text : "") : el.value;
      if (type === "checkbox" || type === "radio") {
        /* a picked option: the option's own text is the answer, the group's question is the label
           (Naukri questionnaires: "Total experience?" -> "<3 years", not "<3 years = yes") */
        var q = groupQuestion(el);
        value = label || "yes";
        if (q && q !== label) label = q;
      }
      var blank = !value || value === "Choose" || value === "Select an option";
      var r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      /* a question the page asked and we did not answer is part of the record: the receipt has to be able to say what
         it could not fill, so it is kept with an empty value rather than dropped. */
      fields.push({ label: label, name: el.name || "", type: type, /* a written answer (cover letter, "why us") is kept whole, up to 6000 characters; a short field keeps 300 */
      value: blank ? "" : String(value).slice(0, (type === "textarea" || el.isContentEditable) ? 6000 : 300) });
    });
    return { fields: withChat(fields).slice(0, 80), files: files };
  }

  /* The signed-in LinkedIn profile: the name from the global nav photo's alt text (or the profile heading),
     the public URL from the nav link. LinkedIn never puts the applicant's name in the application form, so
     without this a LinkedIn capture can only ever be filed as unassigned. Memoised: each deepOne is a full-page walk. */
  var liCache = { t: 0, v: null };
  function liIdentity() {
    if (liCache.v && Date.now() - liCache.t < 5000) return liCache.v;
    var out = { name: "", url: "" };
    try {
      var img = deepOne('img.global-nav__me-photo, button.global-nav__primary-link-me-menu-trigger img, .global-nav__me img, img[data-control-name="identity_profile_photo"], img[alt][src*="profile-displayphoto"]');
      if (img) out.name = String(img.getAttribute("alt") || "").trim();
      if (!out.name) {
        var me = deepOne('button.global-nav__primary-link-me-menu-trigger, .global-nav__me button, a.global-nav__primary-link[href*="/in/"]');
        if (me) out.name = String(me.getAttribute("aria-label") || me.innerText || "").replace(/^.*?(?:photo of|open)\s*/i, "").replace(/\s+/g, " ").trim();
      }
      /* the current nav (hashed class names) labels its "Me" control "<Name> Me" */
      if (!out.name) {
        var meL = deepAll('[componentkey^="meMenu"] [aria-label], [componentkey^="meMenu"][aria-label], header [aria-label$=" Me"], nav [aria-label$=" Me"]')
          .map(function (e) { return String(e.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim(); })
          .filter(function (s) { return /^\S.{1,58}\sMe$/.test(s); })[0];
        if (meL) out.name = meL.replace(/\s+Me$/, "").trim();
      }
      /* prefer a readable /in/<name>/ link over the opaque /in/<member-id>/ form the nav often carries */
      var links = deepAll('a[href*="/in/"]');
      for (var li2 = 0; li2 < links.length; li2++) {
        var h = links[li2].getAttribute("href") || "";
        var mm = h.match(/\/in\/([A-Za-z0-9\-_%.]+)\/?/);
        if (!mm) continue;
        var u = "https://www.linkedin.com/in/" + mm[1] + "/";
        if (!out.url || (out.url.indexOf("/in/ACo") !== -1 && u.indexOf("/in/ACo") === -1)) out.url = u;
        if (out.url.indexOf("/in/ACo") === -1) break;
      }
      if (/\/in\//.test(location.pathname)) {
        if (!out.url) out.url = location.origin + location.pathname;
        if (!out.name) { var h1 = deepOne("main h1, h1"); if (h1) out.name = txt1(h1); }
      }
      if (out.name.length > 60) out.name = "";
    } catch (e) {}
    liCache = { t: Date.now(), v: out };
    return out;
  }
  /* Whose account is this? LinkedIn names the person in its nav; Naukri names them in the header chip and
     on the profile page. The email is not in Naukri's account menu (checked: the drawer shows only the
     name and the headline), so a name is the common case there and an email comes from the apply form. */
  var NK = /(^|\.)naukri\.com$/i.test(location.hostname) || /(^|\.)naukrigulf\.com$/i.test(location.hostname);
  var nkCache = { t: 0, v: null };
  function nkIdentity() {
    if (nkCache.v && Date.now() - nkCache.t < 5000) return nkCache.v;
    var out = { name: "", email: "", phone: "" };
    try {
      var el = deepOne("span.fullname, .nI-gNb-drawer__navbar-user-name, [class*='drawer__user-name'], [class*='user-name']");
      if (el) out.name = txt1(el);
      if (!out.name) {
        /* the open drawer: "2 100% Name Headline at Company View & Update Profile ..." */
        var dr = deepOne(".nI-gNb-drawer, [class*='drawer']");
        var lines = dr ? String(dr.innerText || "").split("\n").map(function (x) { return x.replace(/\s+/g, " ").trim(); }).filter(Boolean) : [];
        for (var i2 = 0; i2 < lines.length; i2++) {
          if (/^view & update profile|^settings|^faqs|^logout|^\d+%?$/i.test(lines[i2])) continue;
          if (/^[A-Z][A-Za-z.'-]+(?: [A-Z][A-Za-z.'-]+){1,3}$/.test(lines[i2])) { out.name = lines[i2]; break; }
        }
      }
      if (out.name.length > 60) out.name = "";
      /* the profile page is the only place Naukri prints the account's email and phone */
      if (/\/mnjuser\/profile/i.test(location.pathname)) {
        var t2 = pageText();
        var em = t2.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
        var ph = t2.match(/(?:\+91[-\s]?)?[6-9]\d{9}\b/);
        if (em) out.email = em[0];
        if (ph) out.phone = ph[0];
      }
    } catch (e) {}
    nkCache = { t: Date.now(), v: out };
    return out;
  }
  /* the email and phone the Easy Apply window is showing, when it shows them as text rather than a field */
  var liCtCache = { t: 0, v: null, href: "" };
  function liContact() {
    if (liCtCache.v && liCtCache.href === location.href && Date.now() - liCtCache.t < 5000) return liCtCache.v;
    var out = { emails: [], phones: [] };
    try {
      /* LinkedIn's Easy Apply is now a native <dialog open> with no role attribute */
      var dlg = applyBoxes()[0] || deepOne('.jobs-easy-apply-modal, [data-test-modal-id="easy-apply-modal"], dialog[open], [role="dialog"]');
      /* only inside the apply window: the job description on the page behind it is full of numbers */
      var t = String((dlg || {}).innerText || "").slice(0, 20000);
      out.emails = (t.match(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g) || []).slice(0, 3);
      out.phones = (t.match(/\+?\d[\d\s\-()]{9,}\d/g) || []).map(function (x) { return x.trim(); })
        .filter(function (x) { return x.replace(/\D/g, "").length >= 10; }).slice(0, 3);
    } catch (e) {}
    liCtCache = { t: Date.now(), v: out, href: location.href };
    return out;
  }
  /* identity signals for auto-attribution: only what the applicant visibly typed -
     name, email, phone - plus the resume file name. Never file contents. */
  function signals(c) {
    var emails = [], phones = [], names = [], fn = "", ln = "";
    (c.fields || []).forEach(function (f) {
      var v = (f.value || "").trim(); if (!v) return;
      var l = ((f.label || "") + " " + (f.name || "")).toLowerCase();
      if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v)) { emails.push(v); return; }
      if (/phone|mobile|\btel\b|contact/.test(l) && v.replace(/\D/g, "").length >= 7) { phones.push(v); return; }
      if (/first.?name|given/.test(l) && /^[a-zA-Z][a-zA-Z .'\-]{1,40}$/.test(v)) { fn = v; }
      if (/last.?name|surname|family/.test(l) && /^[a-zA-Z][a-zA-Z .'\-]{1,40}$/.test(v)) { ln = v; }
      if (/name/.test(l) && /^[a-zA-Z][a-zA-Z .'\-]{2,60}$/.test(v)) names.push(v);
    });
    if (fn && ln) names.push(fn + " " + ln);
    var profileUrl = [];
    if (NK) {
      var nk = nkIdentity();
      if (nk.name && names.indexOf(nk.name) === -1) names.push(nk.name);
      if (nk.email && emails.indexOf(nk.email) === -1) emails.push(nk.email);
      if (nk.phone && phones.indexOf(nk.phone) === -1) phones.push(nk.phone);
    }
    if (IS_LI) {
      var li = liIdentity();
      if (li.name && names.indexOf(li.name) === -1) names.push(li.name);
      if (li.url) profileUrl.push(li.url);
      var ct = liContact();
      ct.emails.forEach(function (e) { if (emails.indexOf(e) === -1) emails.push(e); });
      ct.phones.forEach(function (p) { if (phones.indexOf(p) === -1) phones.push(p); });
    }
    return { emails: emails, phones: phones, names: names, files: c.files || [], profileUrl: profileUrl };
  }

  /* confirmation wording must be in the title or a heading, so a page that merely quotes it (a report, an email) does not count */
  function headlineText() {
    var t = document.title + " ";
    document.querySelectorAll("h1,h2,h3,[role=heading]").forEach(function (h) { t += h.innerText + " "; });
    return t;
  }
  function visibleControls() {
    return controls().filter(function (e) { var t = (e.type || "").toLowerCase(); return t !== "hidden" && t !== "submit" && t !== "button"; }).length;
  }
  function pageText() { return document.body ? document.body.innerText : ""; }
  /* The job ad itself, without the site around it. The whole-page text starts with the site's menu and carries the
     "jobs you might like" panel and other jobs' cards: the skill check then found "Java" and "AWS" in a Mobikwik
     wallet job that never named them, and a long ad was cut at 6000 characters before its skills section. */
  function jdText() {
    try {
      var sels = ["#job-details", ".jobs-description__content", ".jobs-box__html-content",             // LinkedIn
                  "section[class*='job-desc']", "[class*='JDC'] ", "[class*='job-desc-container']",   // Naukri
                  "[class*='styles_job-desc']", "[class*='dang-inner-html']",
                  ".job__description",                                                               // Greenhouse
                  "[itemprop=description]", "[class*='job-description']", "[class*='jobDescription']",
                  "[id*='job-description']", "[id*='jobDescription']", "[data-automation-id='jobPostingDescription']"];
      var best = "";
      for (var i = 0; i < sels.length; i++) {
        var els = document.querySelectorAll(sels[i].trim());
        for (var k = 0; k < els.length; k++) {
          var t = String(els[k].innerText || "").trim();
          if (t.length > best.length && t.length < 30000) best = t;
        }
        if (best.length > 400) break;
      }
      if (best.length < 200) {
        /* the posting's own structured data, which every ATS fills in */
        var lds = document.querySelectorAll('script[type="application/ld+json"]');
        for (var j = 0; j < lds.length; j++) {
          var o; try { o = JSON.parse(lds[j].textContent || ""); } catch (e) { continue; }
          var arr = Array.isArray(o) ? o : (o["@graph"] || [o]);
          for (var n = 0; n < arr.length; n++) {
            if (arr[n] && /JobPosting/i.test(String(arr[n]["@type"] || "")) && arr[n].description) {
              var d = document.createElement("div");
              d.innerHTML = String(arr[n].description).replace(/<(script|style)[\s\S]*?<\/\1>/gi, "");
              var dt = String(d.innerText || d.textContent || "").trim();
              if (dt.length > best.length) best = dt;
            }
          }
        }
      }
      if (best.length < 200) {
        /* a career page of the employer's own making: the smallest block that reads like an ad and holds no form */
        var AD_WORDS = [/responsibilit|what you.ll do|your role|the role|duties|aufgaben|taken|wat ga je doen|arbetsuppgifter|teht\u00e4v|missions|\u4ed5\u4e8b\u5185\u5bb9|\u8077\u52d9\u5185\u5bb9/i, /requirement|qualification|what you.ll bring|you have|experience|anforderungen|profil|functie-?eisen|kvalifikation|vaatimu|edellyt|requisiti|\u5fdc\u52df\u8cc7\u683c/i, /about (us|the|you)|who (you|we) are|benefits|skills|\u00fcber uns|wir bieten|wij bieden|vi erbjuder|om oss|tarjoamme|nous offrons|offriamo|\u5f85\u9047|\u798f\u5229\u539a\u751f/i];
        var blocks = document.querySelectorAll("article,section,main,div"), pick = "";
        for (var bq = 0; bq < blocks.length && bq < 4000; bq++) {
          var bx0 = blocks[bq];
          if ((bx0.textContent || "").length < 600 || bx0.querySelector("input:not([type=hidden]),textarea,select") || bx0.closest("nav,footer,header,[data-ys-ui],[role=dialog]")) continue;
          var bt0 = String(bx0.innerText || "").trim();
          if (bt0.length < 600 || bt0.length > 20000 || AD_WORDS.filter(function (w) { return w.test(bt0); }).length < 3) continue;
          if (!pick || bt0.length < pick.length) pick = bt0;
        }
        if (pick) best = pick;
      }
      if (best.length < 200) {
        /* an ad that shares its box with a search form: from its own "Job description" heading */
        var dh = [].slice.call(document.querySelectorAll("h2,h3")).filter(function (h) { return h.offsetParent && /^(full )?(job description|description|stellenbeschreibung|functieomschrijving|arbetsbeskrivning|description du poste)$/i.test(String(h.innerText || "").trim()); })[0];
        for (var du = 0, db = dh && dh.parentElement; db && du < 4; du++, db = db.parentElement) {
          var dx = String(db.innerText || "").trim();
          if (dx.length > 300) { if (dx.length < 20000) best = dx; break; }
        }
      }
      return best.length >= 200 ? best.slice(0, 12000) : "";
    } catch (e) { return ""; }
  }
  /* The job page as it reads with the apply window out of the way. On an Easy Apply the modal sits on
     top of the ad in the same document, so the plain page text carries the form's own words as well
     ("years of experience", the site's own location line). Read the ad, not the form. */
  function jobPageText() {
    var t = pageText();
    try {
      var dropLast = function (s) {
        var at = t.lastIndexOf(s);
        if (at === -1) return;
        t = t.slice(0, at) + t.slice(at + s.length);
      };
      var cut = function (s) {
        s = String(s || "").trim();
        if (s.length < 20) return;
        /* the window is drawn after the ad in the document, so its copy of a line is the last one:
           removing the last copy keeps the ad's own line (his profile headline inside the form can
           repeat the same "Bengaluru, Karnataka, India" the job card shows). */
        if (t.lastIndexOf(s) !== -1) { dropLast(s); return; }
        s.split(/\n+/).forEach(function (ln) {
          ln = ln.trim();
          if (ln.length > 12) dropLast(ln);
        });
      };
      applyBoxes().forEach(function (b) { cut(b.innerText); });
      deepAll("dialog[open], [role=dialog][aria-modal=true]").forEach(function (b) { cut(b.innerText); });
      if (!t.replace(/\s+/g, "")) return pageText();   // everything was cut: keep the original rather than an empty page
    } catch (e) {}
    return t;
  }
  /* Is this page a job application at all? Without this gate every form the consultant types into is
     treated as one: a bank transfer or a support form with an email in it can arm the "submit clicked"
     fallback and be filed - screenshot, page text and answers - as a client's proof. Memoised per address
     for a few seconds because it reads the page text. */
  var ctxUrl = "", ctxVal = false, ctxAt = 0;
  function jobContext() {
    if (ctxUrl === location.href && Date.now() - ctxAt < 4000) return ctxVal;
    var v = false;
    try {
      if (knownJobHost() && /(jobs?|careers?|posting|viewjob|apply|easy-apply|application)/i.test(location.pathname)) v = true;
      if (!v && /(career|job|apply|application|position|vacanc|recruit|hiring|stellen|bewerb|vacature|sollicit|ans[\u00f6o]k|ty\u00f6paik|tyopaik|hakemu|emploi|candidat|postul|\u6c42\u4eba|\u5fdc\u52df)/i.test(location.pathname + " " + document.title)) v = true;
      if (!v) {
        var fs = document.querySelectorAll("input[type=file]");
        for (var i = 0; i < fs.length && !v; i++) {
          var f = fs[i];
          if (/resume|cv|attach|lebenslauf/i.test((f.name || "") + " " + (f.id || "") + " " + (f.getAttribute("accept") || "") + " " + labelFor(f))) v = true;
        }
      }
      if (!v) {
        var t = pageText().slice(0, 20000);
        v = /responsibilit|requirements|qualifications|what you.ll do|about the role/i.test(t) && /\bapply\b/i.test(t);
      }
    } catch (e) { v = false; }
    ctxUrl = location.href; ctxVal = v; ctxAt = Date.now();
    return v;
  }

  /* Everything useful about the job and the confirmation, read only from what the page itself
     states: schema.org JobPosting data, meta tags, headings and reference-number wording. */
  /* --- li-job-fields:start ---
     The role, the company and the place off a LinkedIn page, read from the elements that actually hold them.
     A search page's top card is the job open in the side panel; a job page's own header is the job. A place is a
     locality with a comma in it, never a team line or a pay line: "Industrial Water - Mechanical HVAC & Plumbing"
     is a team, and "Vikhroli, West Mumbai, MH, IN Pune, MH, IN" is two places glued together with no separator.
     Written as a function of the document so a fixture can run the same code the extension runs. */
  function liPlaceOk(v) {
    v = String(v || "").replace(/\s+/g, " ").trim();
    if (!v || v.length > 80) return false;
    if (/(\d+\s*(years?|yrs?)|\u20b9|\$|\u20ac|per (year|month|hour|annum|week)|a year|a month|a day)/i.test(v)) return false;   // pay is not a place
    if (/^(remote|hybrid|on-?site|full-?time|part-?time|contract|temporary|internship|volunteer)$/i.test(v)) return false;   // a work mode is not a place
    if (v.indexOf(",") === -1) return false;                       // LinkedIn writes a place as "City, Region, Country"
    return true;
  }
  function liFirstPlace(v) {
    var parts = String(v || "").split(",").map(function (x) { return x.trim(); }).filter(Boolean), out = [];
    for (var i = 0; i < parts.length; i++) {
      out.push(parts[i]);
      if (/^[A-Z]{2,3}$/.test(parts[i]) && out.length >= 2) break;   // a region or country code closes the place
    }
    return out.join(", ");
  }
  function liJobFields(doc, pathname, title) {
    var out = {};
    function q(sel) { try { return doc.querySelector(sel); } catch (e) { return null; } }
    function t(el) { return el ? String(el.textContent || "").replace(/\s+/g, " ").trim() : ""; }
    var isView = /\/jobs\/view\//.test(String(pathname || ""));
    var card = q(".job-details-jobs-unified-top-card, .jobs-unified-top-card, .jobs-search__job-details--container, .job-view-layout");
    if (!isView && !card) return out;                              // a search page with no job card open is not a job
    var role = t(q(".job-details-jobs-unified-top-card__job-title h1, .job-details-jobs-unified-top-card__job-title, .jobs-unified-top-card__job-title, .job-view-layout h1, .jobs-search__job-details--container h1, h1.t-24"));
    if (role) out.role = role.slice(0, 120);
    var company = t(q(".job-details-jobs-unified-top-card__company-name a, .job-details-jobs-unified-top-card__company-name, .jobs-unified-top-card__company-name a, .jobs-unified-top-card__company-name, .jobs-poster__name"));
    if (!company) company = t(q("main a[href*='/company/'], .jobs-search__job-details--container a[href*='/company/']"));
    if (company && !/^linkedin$/i.test(company)) out.company = company.slice(0, 120);
    /* the card's bullet line: company . place . posted . applicants, sometimes all in one element */
    var bullets = [];
    try {
      bullets = Array.prototype.slice.call(doc.querySelectorAll(".job-details-jobs-unified-top-card__primary-description-container .tvm__text, .job-details-jobs-unified-top-card__primary-description-container span, .jobs-unified-top-card__bullet, .job-details-jobs-unified-top-card__tertiary-description-container span"));
    } catch (e) { bullets = []; }
    for (var i = 0; i < bullets.length; i++) {
      var raw = String(bullets[i].textContent || "").replace(/\s+/g, " ").trim();
      if (!raw) continue;
      var first = raw.split("\u00b7")[0].trim();                   // two bullets in one element: the first is the place
      if (liPlaceOk(first)) { out.place = liFirstPlace(first).slice(0, 120); break; }
    }
    /* the page title is the last honest source: "Role | Company | LinkedIn" on a job page */
    if ((!out.role || !out.company) && isView) {
      var parts = String(title || "").replace(/^\(\d+\)\s*/, "").split(/\s+\|\s+/).map(function (x) { return x.trim(); }).filter(function (x) { return x && !/^linkedin$/i.test(x); });
      if (parts.length >= 2) { if (!out.role) out.role = parts[0].slice(0, 120); if (!out.company) out.company = parts[1].slice(0, 120); }
    }
    return out;
  }
  /* --- li-job-fields:end --- */

  /* The employer's logo, for the client's application cards. Only a picture the page itself ties to this company:
     the job ad's own hiringOrganization logo, or an image whose text is the company's name. A picture that is only
     nearby could be the board's or another job's, so it is left alone and the card shows initials. */
  function companyLogoUrl(company, doc) {
    doc = doc || document;
    var nm = function (s) { return String(s || "").toLowerCase().replace(/[^a-z0-9\u00c0-\uffff]+/g, " ").trim(); };
    var want = nm(company), found = "";
    if (want.length < 2) return "";
    var ok = function (u) {
      try { var x = new URL(String(u || ""), location.href); return x.protocol === "https:" && !/\.svg$/i.test(x.pathname) ? x.href.slice(0, 1000) : ""; }
      catch (e) { return ""; }
    };
    try {
      doc.querySelectorAll('script[type="application/ld+json"]').forEach(function (s) {
        var j;
        try { j = JSON.parse(s.textContent); } catch (e) { return; }
        (Array.isArray(j) ? j : [j]).forEach(function (o) {
          ((o && o["@graph"]) || [o]).forEach(function (g) {
            if (found || !g || [].concat(g["@type"]).indexOf("JobPosting") === -1) return;
            var org = g.hiringOrganization;
            if (!org || nm(org.name) !== want) return;
            var l = Array.isArray(org.logo) ? org.logo[0] : org.logo;
            found = ok(l && typeof l === "object" ? (l.url || l.contentUrl) : l);
          });
        });
      });
      if (found) return found;
      var im = doc.querySelectorAll("img[alt]");
      for (var i = 0; i < im.length && i < 400; i++) {
        var alt = im[i].getAttribute("alt") || "", src = im[i].currentSrc || im[i].src || "";
        var name = nm(alt.replace(/\bcompany logo( for| of)?\b|\blogo( for| of)?\b/ig, " "));
        if (name !== want || !(/\blogo\b/i.test(alt) || /logo/i.test(src))) continue;
        if (im[i].naturalWidth && im[i].naturalWidth < 24) continue;
        if ((found = ok(src))) return found;
      }
    } catch (e) {}
    return "";
  }
  function extractMeta() {
    var m = {};
    try {
      document.querySelectorAll('script[type="application/ld+json"]').forEach(function (s) {
        var j;
        try { j = JSON.parse(s.textContent); } catch (e) { return; }
        (Array.isArray(j) ? j : [j]).forEach(function (o) {
          if (!o) return;
          var graph = o["@graph"] ? o["@graph"] : [o];
          graph.forEach(function (g) {
            if (!g) return;
            var types = Array.isArray(g["@type"]) ? g["@type"] : [g["@type"]];
            if (types.indexOf("JobPosting") === -1) return;
            if (g.title && !m.jobTitle) m.jobTitle = String(g.title).slice(0, 120);
            var org = g.hiringOrganization;
            if (org && org.name && !m.company) m.company = String(org.name).slice(0, 120);
            var loc = g.jobLocation;
            if (loc && !m.location) {
              var l = Array.isArray(loc) ? loc[0] : loc;
              var a = l && l.address;
              if (a) m.location = placeParts([a.addressLocality, a.addressRegion, a.addressCountry]).slice(0, 120);
            }
            var id = g.identifier;
            if (id && id.value && !m.jobId) m.jobId = String(id.value).slice(0, 60);
          });
        });
      });
    } catch (e) {}
    /* the same facts written into the page's own tags (SmartRecruiters and others) */
    try {
      var mj = document.querySelector('[itemtype*="schema.org/JobPosting"]');
      if (mj) {
        var mv = function (s) { var e = mj.querySelector(s); return e ? clean1(e.getAttribute("content") || e.textContent, 120) : ""; };
        if (!m.jobTitle) m.jobTitle = mv('[itemprop=title]');
        if (!m.company) m.company = mv('[itemprop=hiringOrganization] [itemprop=name]');
        if (!m.location) m.location = placeParts([mv('[itemprop=addressLocality]'), mv('[itemprop=addressRegion]'), mv('[itemprop=addressCountry]')]).slice(0, 120);
      }
    } catch (e) {}
    function mt(n) { var e = document.querySelector('meta[property="' + n + '"],meta[name="' + n + '"]'); return e && e.content ? e.content : ""; }
    /* og:site_name is deliberately not used for the employer: it names the website ("Ennismore Careers"), which is
       how the site's own name ended up on a Hoxton job. It is read only as evidence, in the console line. */
    /* LinkedIn: titles come as "Company hiring Title in Place | LinkedIn", and the logged-in app
       renders the job card with stable class names. Read both. */
    if (IS_LI) {
      var ogt = (mt("og:title") || "").match(/^(.*?)\s+hiring\s+(.*?)\s+in\s+(.*?)\s*\|\s*LinkedIn/i);
      if (ogt) { m.company = ogt[1].slice(0, 120); m.jobTitle = ogt[2].slice(0, 120); if (!m.location) m.location = ogt[3].slice(0, 120); }
      /* the card or the job header holds the role, the company and the place; the bullets hold a place only when it
         reads like one, so a team line or a pay line never lands in the place field */
      if (/^linkedin$/i.test(String(m.company || ""))) delete m.company;
      var lif = liJobFields(document, location.pathname, document.title);
      if (lif.role && !m.jobTitle) m.jobTitle = lif.role;
      if (lif.company && !m.company) m.company = lif.company;
      if (lif.place && !m.location) m.location = lif.place;
      /* the current LinkedIn (hashed class names, /jobs/search-results/): the top card reads, line by line,
         company / title / "Place · 2 weeks ago · ...". Find it from the job's own Apply button, outside any apply window. */
      if (!m.jobTitle || !m.company || !m.location) {
        try {
          var boxesNow = applyBoxes();
          var applyBtn = deepAll("button, a").filter(function (b) {
            if (boxesNow.some(function (bx) { return containsDeep(bx, b); })) return false;
            var bt = String(b.innerText || "").replace(/\s+/g, " ").trim().toLowerCase();
            var al = String(b.getAttribute("aria-label") || "").toLowerCase();
            return bt === "easy apply" || bt === "apply" || /apply to this job|apply on company website/.test(al);
          })[0];
          var node = applyBtn, hops = 0, lines = null, at = -1;
          while (node && node.parentElement && hops < 12) {
            node = node.parentElement; hops++;
            lines = String(node.innerText || "").split("\n").map(function (x) { return x.replace(/\s+/g, " ").trim(); }).filter(Boolean);
            at = -1;
            for (var li3 = 1; li3 < lines.length; li3++) { if (lines[li3].indexOf(" · ") > 0) { at = li3; break; } }
            if (at >= 1) break;
          }
          if (at >= 1) {
            if (!m.jobTitle) m.jobTitle = lines[at - 1].slice(0, 120);
            if (!m.company && at >= 2 && !/^linkedin$/i.test(lines[at - 2])) m.company = lines[at - 2].slice(0, 120);
            if (!m.location) m.location = lines[at].split(" · ")[0].trim().slice(0, 120);
          }
        } catch (e) {}
      }
      /* the page title on a job page reads "Job title | Company | LinkedIn" - and so does the two-pane search
         (/jobs/search-results/) for the job open on the right. The title names that job; the card walk above can land
         on a neighbouring card in the list, which once put "Product Manager" in the company field. */
      if (/\/jobs\/(view|search|search-results|collections)\//.test(location.pathname)) {
        var tparts = document.title.replace(/^\(\d+\)\s*/, "").split(/\s+\|\s+/).map(function (x) { return x.trim(); }).filter(function (x) { return x && !/^linkedin$/i.test(x); });
        if (tparts.length === 2 && !/\bjobs?\b/i.test(tparts[1])) {
          if (!m.titleRole) m.titleRole = tparts[0].slice(0, 120);
          m.company = tparts[1].slice(0, 120);
          /* the title wins for the role too: a tab left open for a day still held the earlier job's heading, and one
             AsiaVerify application was filed under the role of the job before it */
          m.jobTitle = tparts[0].slice(0, 120);
        }
      }
      /* the Easy Apply window names the company ("Apply to Acme"), and the confirmation too ("Your application was sent to Acme") */
      deepAll("h1,h2,h3,[role=heading]").forEach(function (h) {
        var ht = txt1(h), ma = ht.match(/^Apply to\s+(.{2,100})$/i) || ht.match(/application was sent to\s+(.{2,100})$/i);
        if (ma && !m.company) m.company = ma[1].replace(/[.!]+$/, "").trim();
      });
      /* /jobs/view/4446724293/ and the slug form /jobs/view/senior-data-analyst-at-exl-4446724293/ */
      var lid = location.pathname.match(/\/jobs\/view\/(?:[^\/]*?-)?(\d{6,})(?:\/|$)/);
      if (lid && !m.jobId) m.jobId = lid[1];
      if (m.company === "LinkedIn") delete m.company;
    }
    /* job id from the address (LinkedIn currentJobId, Indeed jk, generic jobId). Only the id is kept;
       the query string itself is never stored. */
    try {
      var qp = new URLSearchParams(location.search);
      var qid = qp.get("currentJobId") || qp.get("vjk") || qp.get("jk") || qp.get("jobId") || qp.get("job_id") || qp.get("gh_jid");
      if (qid && !m.jobId && /^[A-Za-z0-9_-]{1,40}$/.test(qid)) m.jobId = qid;
    } catch (e) {}
    /* Naukri's confirmation names the job: Applied to "Business Analyst - CEO's Office" */
    var at = pageText().match(/applied to\s*["“]([^"”]{3,120})["”]/i);
    if (at && !m.jobTitle) m.jobTitle = at[1].trim();
    var h1 = [].slice.call(document.querySelectorAll("h1")).filter(function (h) { return h.offsetParent && !NOT_A_JOB_TITLE.test(h.innerText || ""); })[0] || document.querySelector("h1");
    /* no h1 at all: the heading the page's own title starts with ("Role - Employer") is the job */
    if (!m.jobTitle && !(h1 && h1.offsetParent)) {
      var dt0 = String(document.title || "").replace(/\s+/g, " ").trim();
      var h2t = [].slice.call(document.querySelectorAll("h2")).filter(function (h) { var x = String(h.innerText || "").replace(/\s+/g, " ").trim(); return h.offsetParent && x.length > 5 && dt0.indexOf(x) === 0; })[0];
      if (h2t) { m.jobTitle = clean1(h2t.innerText, 120); m.jobTitleSource = "the heading the page is titled with"; }
    }
    if (!m.jobTitle && h1 && !CONFIRM.test(h1.innerText || "")) m.jobTitle = (h1.innerText || "").replace(/\s+/g, " ").trim().slice(0, 120);
    /* LinkedIn's Easy Apply modal covers the job page but does not replace it: the posting's own heading is still
       in the document while the modal is open, and it is the only place the ROLE appears - the modal's confirmation
       names the company alone ("Your application was sent to Kuche7!"). Read it before giving up on the role. */
    if (!m.jobTitle) {
      var linked = document.querySelector('[data-testid="jobsearch-JobInfoHeader-title"], .job-details-jobs-unified-top-card__job-title, .top-card-layout__title, h1.t-24, h1[class*="job-title"]');
      if (linked) {
        var lt = String(linked.innerText || linked.textContent || "").replace(/\s+/g, " ").trim();
        if (lt && !CONFIRM.test(lt) && lt.length <= 120) { m.jobTitle = lt; m.jobTitleSource = "the job heading behind the form"; }
      }
    }
    /* Only now, with every heading on the page read and none of them usable, does the document title supply the
       role - and it is labelled as what it is, because a site's own document title is the weakest source there is. */
    if (!m.jobTitle && m.titleRole) { m.jobTitle = m.titleRole; m.jobTitleSource = "the document title (no heading on the page)"; }
    delete m.titleRole;
    /* the modal's own company line, when the posting header did not give one */
    if (!m.company) {
      var cm = String(pageText()).match(/your application was sent to\s+([^!.\n]{2,80})/i);
      if (cm) { m.company = cm[1].replace(/\s+/g, " ").trim().slice(0, 120); m.companySource = "the confirmation wording on the page"; }
    }
    var t = pageText();
    /* whole words only ("Preferences" is not a reference), and the value must contain a digit */
    var ref = t.match(/\b(?:reference|ref(?:\s*(?:no|number|id))?|application\s*(?:id|number|ref)|req(?:uisition)?\s*(?:id|no))\b\.?\s*[:#.\-]?\s*(?=[A-Z0-9\-\/]*\d)([A-Z0-9][A-Z0-9\-\/]{3,})\b/i);
    if (ref) m.reference = ref[1];
    var jid = t.match(/job\s*id\s*[:#]?\s*([A-Z0-9][A-Z0-9\-]{2,})/i);
    if (jid && !m.jobId) m.jobId = jid[1];
    var locm = t.match(/location\s*[:\u2013\-]\s*([A-Za-z][A-Za-z .,'&\-]{2,60})/i);
    if (locm && !m.location) m.location = locm[1].trim().slice(0, 120);
    /* The job card header most sites print: the role, then "Company - City" on the line under it. Indeed's apply
       form is exactly that, and it is why nine of its captures carried no company at all. Read the header before
       anything else, and never take a work mode ("In person", "Remote") for a place. */
    var WORKMODE = /^(in[\s-]?person|on[\s-]?site|remote|hybrid|work from home|wfh)$/i;
    if (m.location && WORKMODE.test(String(m.location).trim())) m.location = "";
    var hdrLines = t.split(/\n+/).map(function (x) { return x.trim(); }).filter(Boolean);
    for (var hi = 0; hi < Math.min(hdrLines.length, 30); hi++) {
      var hl = hdrLines[hi];
      var hm = hl.match(/^(.{2,80}?)\s+[\u2013\-]\s+([A-Za-z][A-Za-z .,'&\-]{2,60})$/);
      if (!hm) continue;
      var left = hm[1].trim(), right = hm[2].trim();
      if (WORKMODE.test(right) || WORKMODE.test(left)) continue;
      if (/^(home|company reviews|find salaries|employers|skip to|start of main|fields marked|report an issue|privacy|terms)/i.test(left)) continue;
      if (!m.company && left.length >= 2) m.company = left.slice(0, 120);
      if (!m.location) m.location = right.slice(0, 120);
      if (m.company && m.location) break;
    }
    /* SimplyHired: "Role - Employer | Place"; JobsIreland: the employer is the heading right under the role */
    if (!m.company && m.jobTitle && /(^|\.)simplyhired\./i.test(location.hostname)) {
      var shT = String(document.title || "").replace(/\s+/g, " ");
      if (shT.indexOf(m.jobTitle + " - ") === 0) m.company = shT.slice(m.jobTitle.length + 3).split(" | ")[0].trim().slice(0, 120);
    }
    if (!m.company && /(^|\.)jobsireland\.ie$/i.test(location.hostname) && h1) {
      var jiE = [].slice.call(document.querySelectorAll("h2")).filter(function (h) { return h.offsetParent && (h1.compareDocumentPosition(h) & 4); })[0];
      if (jiE) m.company = clean1(jiE.innerText, 120);
    }
    /* An ATS page usually says who is hiring in its own title: "Job Application for <role> at <company>". */
    if (!m.company) {
      var tm = (document.title || "").match(/\bat\s+([A-Z][^|\u2013\-]{1,60})$/);
      if (tm && !/^(the|a|an)\b/i.test(tm[1].trim())) m.company = tm[1].trim().slice(0, 120);
    }
    /* and the place is the short line right under the role heading (greenhouse prints the city there) */
    if (!m.location) {
      var h1e = document.querySelector("h1");
      var sib = h1e && h1e.nextElementSibling;
      for (var si = 0; si < 3 && sib; si++, sib = sib.nextElementSibling) {
        var stx = (sib.innerText || "").trim();
        if (stx && stx.length <= 60 && !/\d/.test(stx) && /^[A-Za-z][A-Za-z .,'&\-]+$/.test(stx) && !WORKMODE.test(stx)) {
          m.location = stx.slice(0, 120);
          break;
        }
      }
    }
    var st = "";
    document.querySelectorAll("[role=alert],.alert,[id*=validation],[id*=success],[id*=confirm],[class*=success],[class*=confirm],[class*=thank],.w-form-done,[class*=form-done],[class*=form-success]").forEach(function (e2) {
      if (e2.offsetParent) st += " " + (e2.innerText || "");
    });
    var cands = st.split(/\n+/);
    cands.push(document.title || "");
    document.querySelectorAll("h1,h2,h3,[role=heading]").forEach(function (h) { cands.push(h.innerText || ""); });
    cands = cands.map(function (x) { return x.replace(/\s+/g, " ").trim(); }).filter(Boolean);
    var best = "";
    for (var i = 0; i < cands.length; i++) {
      if (CONFIRM.test(cands[i]) && (!best || cands[i].length < best.length)) best = cands[i];
    }
    if (best) m.confirmationText = best.slice(0, 300);
    try { m.sf = sfFromPage(m, jobPageText(), t); } catch (e) {}
    try {
      var who = NK ? nkIdentity() : (IS_LI ? liIdentity() : null);
      if (who && who.name) { m.account = (NK ? "Naukri account: " : "LinkedIn account: ") + who.name; m.accountName = String(who.name).slice(0, 80); }
    } catch (e) {}
    if (m.company && /myworkdayjobs\.com$/i.test(location.hostname)) m.company = m.company.replace(/^\d{3,6}\s+(?=[A-Za-z])/, "");      // Workday puts its own number before the employer
    /* a site's menu line, or the board an aggregator copied the ad from, is not the employer: left blank instead */
    if (m.company && (/\b(log ?in|sign (in|up)|register)\b/i.test(m.company) ||
        (/(^|\.)(jora|jooble|talent|jobrapido|recruit)\.[a-z]+$|careerjet\.|adzuna\.|jobsdb\./i.test(location.hostname) && /^(linkedin|indeed|seek|glassdoor|monster|jobstreet|ziprecruiter)$/i.test(m.company)))) { m.company = ""; m.companySource = ""; }
    if (m.company && APPLY_BTN.test(m.company)) { m.company = ""; m.companySource = ""; }      // a button is not an employer
    if (m.jobTitle && NOT_A_JOB_TITLE.test(m.jobTitle)) { m.jobTitleRejected = m.jobTitle; m.jobTitle = ""; }
    return m;
  }

  /* ---- Salesforce object fields, read off the job page ----
     Only what the page states. A field the ad does not mention stays empty: the consultant fills it,
     or the company-to-industry lookup on the server fills it and marks it for review. */
  var SKILL_WORDS = ["sql","python","excel","tableau","power bi","jira","figma","analytics","a/b testing","roadmap","stakeholder management","agile","scrum","api","machine learning","llm","prompt engineering","data analysis","product management","user research","wireframing","mixpanel","amplitude","looker","snowflake","dbt","git","javascript","typescript","react","node","java","salesforce","hubspot","sap","oracle","aws","azure","gcp","kubernetes","docker","confluence","notion","funnel","cohort","attribution","experimentation"];
  function clean1(s, n) { return String(s || "").replace(/\s+/g, " ").trim().slice(0, n || 200); }
  /* Indian states and union territories: "Mumbai, Maharashtra" states the state, not the country. */
  var IN_STATES = ["andhra pradesh", "arunachal pradesh", "assam", "bihar", "chhattisgarh", "delhi", "goa", "gujarat", "haryana", "himachal pradesh", "jammu and kashmir", "jharkhand", "karnataka", "kerala", "madhya pradesh", "maharashtra", "manipur", "meghalaya", "mizoram", "nagaland", "odisha", "orissa", "puducherry", "pondicherry", "punjab", "rajasthan", "sikkim", "tamil nadu", "telangana", "tripura", "uttar pradesh", "uttarakhand", "west bengal", "chandigarh", "ladakh", "andaman and nicobar islands", "dadra and nagar haveli", "daman and diu", "lakshadweep"];
  /* Naukri prints only the city. Salesforce wants the state and country too, so a known Indian city
     fills them, and both are put on the review list because the page itself did not say them. */
  var CITY_STATE = {
    "bengaluru": ["Karnataka", "India"], "bangalore": ["Karnataka", "India"], "mysuru": ["Karnataka", "India"], "mysore": ["Karnataka", "India"],
    "hubballi": ["Karnataka", "India"], "hubli": ["Karnataka", "India"], "belagavi": ["Karnataka", "India"], "mangaluru": ["Karnataka", "India"], "mangalore": ["Karnataka", "India"],
    "hyderabad": ["Telangana", "India"], "warangal": ["Telangana", "India"], "secunderabad": ["Telangana", "India"],
    "mumbai": ["Maharashtra", "India"], "pune": ["Maharashtra", "India"], "nagpur": ["Maharashtra", "India"], "nashik": ["Maharashtra", "India"],
    "thane": ["Maharashtra", "India"], "navi mumbai": ["Maharashtra", "India"], "aurangabad": ["Maharashtra", "India"], "kolhapur": ["Maharashtra", "India"],
    "chennai": ["Tamil Nadu", "India"], "coimbatore": ["Tamil Nadu", "India"], "madurai": ["Tamil Nadu", "India"], "tiruchirappalli": ["Tamil Nadu", "India"],
    "salem": ["Tamil Nadu", "India"], "tirunelveli": ["Tamil Nadu", "India"],
    "delhi": ["Delhi", "India"], "new delhi": ["Delhi", "India"], "gurugram": ["Haryana", "India"], "gurgaon": ["Haryana", "India"], "faridabad": ["Haryana", "India"],
    "noida": ["Uttar Pradesh", "India"], "greater noida": ["Uttar Pradesh", "India"], "ghaziabad": ["Uttar Pradesh", "India"], "lucknow": ["Uttar Pradesh", "India"],
    "kanpur": ["Uttar Pradesh", "India"], "varanasi": ["Uttar Pradesh", "India"], "agra": ["Uttar Pradesh", "India"], "noida extension": ["Uttar Pradesh", "India"],
    "kolkata": ["West Bengal", "India"], "howrah": ["West Bengal", "India"], "siliguri": ["West Bengal", "India"],
    "ahmedabad": ["Gujarat", "India"], "surat": ["Gujarat", "India"], "vadodara": ["Gujarat", "India"], "rajkot": ["Gujarat", "India"], "gandhinagar": ["Gujarat", "India"],
    "jaipur": ["Rajasthan", "India"], "jodhpur": ["Rajasthan", "India"], "udaipur": ["Rajasthan", "India"],
    "indore": ["Madhya Pradesh", "India"], "bhopal": ["Madhya Pradesh", "India"], "jabalpur": ["Madhya Pradesh", "India"],
    "chandigarh": ["Chandigarh", "India"], "mohali": ["Punjab", "India"], "ludhiana": ["Punjab", "India"], "amritsar": ["Punjab", "India"],
    "kochi": ["Kerala", "India"], "cochin": ["Kerala", "India"], "thiruvananthapuram": ["Kerala", "India"], "trivandrum": ["Kerala", "India"],
    "kozhikode": ["Kerala", "India"], "thrissur": ["Kerala", "India"],
    "bhubaneswar": ["Odisha", "India"], "cuttack": ["Odisha", "India"],
    "visakhapatnam": ["Andhra Pradesh", "India"], "vizag": ["Andhra Pradesh", "India"], "vijayawada": ["Andhra Pradesh", "India"], "guntur": ["Andhra Pradesh", "India"],
    "patna": ["Bihar", "India"], "ranchi": ["Jharkhand", "India"], "raipur": ["Chhattisgarh", "India"], "guwahati": ["Assam", "India"],
    "dehradun": ["Uttarakhand", "India"], "goa": ["Goa", "India"], "panaji": ["Goa", "India"], "puducherry": ["Puducherry", "India"], "pondicherry": ["Puducherry", "India"],
    "noida sector 62": ["Uttar Pradesh", "India"], "remote": ["", ""]
  };
  var COUNTRIES = ["india", "united states", "united states of america", "usa", "us", "united kingdom", "uk", "great britain", "canada", "australia", "uae", "united arab emirates", "singapore", "germany", "netherlands", "ireland", "new zealand", "south africa", "saudi arabia", "qatar", "oman", "kuwait", "bahrain", "japan", "malaysia", "philippines", "nigeria", "kenya", "egypt", "poland", "spain", "italy", "france", "sweden", "denmark", "norway", "switzerland", "mexico", "brazil", "indonesia", "vietnam", "thailand", "pakistan", "bangladesh", "sri lanka", "nepal"];
  function sfLocation(loc) {
    var out = { city: "", state: "", province: "", country: "", assumed: [] };
    var s = clean1(loc, 120);
    s = s.replace(/\((?:on-?site|remote|hybrid|wfh|work from home)[^)]*\)/ig, " ");
    s = s.replace(/\b(?:on-?site|remote|hybrid|wfh|work from home)\b/ig, " ");
    s = s.replace(/\([^)]{0,30}\)/g, " ").replace(/\s+/g, " ").replace(/^[\s,\-\u2013\u00b7]+|[\s,\-\u2013\u00b7]+$/g, "").trim();
    if (!s) return out;
    var parts = s.split(",").map(function (x) { return x.trim(); })
      .filter(function (x) { return x && !/^(?:-|\u2013|n\/?a|none|not disclosed|not mentioned)$/i.test(x); });
    function isCountry(x) { return COUNTRIES.indexOf(String(x || "").toLowerCase()) !== -1; }
    var last = parts[parts.length - 1] || "";
    if (parts.length >= 3) { out.city = parts[0]; out.state = parts[1]; out.country = last; }
    else if (parts.length === 2) {
      out.city = parts[0];
      if (isCountry(last)) out.country = last; else out.state = last;
    } else if (isCountry(parts[0])) {
      out.country = parts[0];
    } else if (IN_STATES.indexOf(parts[0].toLowerCase()) !== -1) {
      out.state = parts[0];
    } else {
      out.city = parts[0];
    }
    /* "Bengaluru, Bengaluru, -" is one place named twice, not a city and a state */
    if (out.state && out.city && out.state.toLowerCase() === out.city.toLowerCase()) out.state = "";
    if (out.state && out.country && out.state.toLowerCase() === out.country.toLowerCase()) out.state = "";
    if (!out.country && (IN_STATES.indexOf(String(out.state).toLowerCase()) !== -1)) { out.country = "India"; out.assumed.push("country"); }
    out.province = out.state;
    return out;
  }
  function sfSalary(t) {
    var pats = [
      /[\d.,]+\s?[mk]?\s?(?:INR|USD|EUR|GBP|AED|SGD|₹|\$|€|£)\s*\/?\s*(?:yr|year|annum|mo|month|hr|hour|day)?\s*(?:-|–|to)\s*[\d.,]+\s?[mk]?\s?(?:INR|USD|EUR|GBP|AED|SGD|₹|\$|€|£)\s*\/?\s*(?:yr|year|annum|mo|month|hr|hour|day)?/i,
      /(?:INR|USD|EUR|GBP|AED|SGD|₹|\$|€|£)\s?[\d.,]+\s?[mk]?\s*(?:-|–|to)\s*(?:INR|USD|EUR|GBP|AED|SGD|₹|\$|€|£)?\s?[\d.,]+\s?[mk]?\s*(?:lpa|lakhs?|lacs?|\/yr|per year|a year|annually|per annum|per month|per hour)?/i,
      /[\d.,]+\s?(?:lpa|lakhs?|lacs?)\s*(?:-|–|to)\s*[\d.,]+\s?(?:lpa|lakhs?|lacs?)/i,
      /[\d.,]+\s*(?:-|–|to)\s*[\d.,]+\s*(?:lpa|lakhs?|lacs?)/i
    ];
    for (var i = 0; i < pats.length; i++) { var m = t.match(pats[i]); if (m) return clean1(m[0], 60); }
    return "";
  }
  function sfSalaryType(s) {
    if (!s) return "";
    if (/(?:\/yr|per year|a year|annually|annum|lpa|lakhs?|lacs?)/i.test(s)) return "Annual";
    if (/(?:\/mo|per month|monthly)/i.test(s)) return "Monthly";
    if (/(?:\/hr|per hour|hourly)/i.test(s)) return "Hourly";
    if (/(?:\/day|per day|daily)/i.test(s)) return "Daily";
    return "";
  }
  function sfExperience(t) {
    var out = { min: "", max: "" };
    var m = t.match(/(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*\+?\s*years?/i);
    if (m) { out.min = m[1]; out.max = m[2]; return out; }
    var m2 = t.match(/(?:minimum|at least|min\.?)\s*(?:of\s*)?(\d{1,2})\s*\+?\s*years?/i);
    if (m2) { out.min = m2[1]; return out; }
    var m3 = t.match(/(\d{1,2})\s*\+\s*years?/i);
    if (m3) { out.min = m3[1]; return out; }
    var m4 = t.match(/(\d{1,2})\s*years?(?:\s+of)?\s+(?:experience|exp)\b/i);
    if (m4) out.min = m4[1];
    return out;
  }
  function sfSkills(t) {
    var out = [];
    var sec = t.match(/(?:skills?(?:\s+required)?|must[- ]have|requirements|technical skills)\s*:?\s*((?:.|\n){0,400})/i);
    if (sec) {
      /* a real list: short items, no sentences, no "experience with ..." prose. Anything else falls through
         to the skill vocabulary below, which cannot invent a skill the ad did not name. */
      var items = sec[1].split(/\n\s*\n/)[0].split(/[,;•·\n|]/).map(function (x) { return clean1(x, 40); })
        .filter(function (x) {
          return x.length >= 2 && x.length <= 30 && x.split(/\s+/).length <= 4 && !/…|\.\.\./.test(x) &&
            !/^(?:and|or|the|with|etc|more)$/i.test(x) &&
            !/\b(?:experience with|ability to|knowledge of|strong|excellent|proficiency in|familiarity with)\b/i.test(x) &&
            !/[.!?]$/.test(x) &&
            !/^(?:location|work experience|job description|about(?: us| the role)?|overview|responsibilities|key responsibilities|qualifications|skills|desired skills|experience|education|company|role|department|industry|salary|benefits|job specification)$/i.test(x);
        });
      if (items.length >= 2 && items.length <= 8) items.forEach(function (x) { if (out.indexOf(x) === -1) out.push(x); });
    }
    if (!out.length) {
      var low = t.toLowerCase();
      SKILL_WORDS.forEach(function (w) {
        if (out.length >= 12 || out.indexOf(w) !== -1) return;
        /* whole word only: "git" must not come from "digital", "sql" not from "mysql" */
        var re = new RegExp("(?:^|[^a-z0-9])" + w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "[ -]?") + "(?:$|[^a-z0-9])");
        if (re.test(low)) out.push(w);
      });
    }
    return out.slice(0, 12);
  }
  function sfVisa(t) {
    /* Only an explicit statement counts. "No sponsorship" is checked first: it contains the words
       the Yes pattern looks for. An ad that says nothing stays empty and the server fills its default. */
    var s = String(t || "");
    if (/\b(?:no|not|without)\s+(?:visa\s+)?sponsor(?:ship|ed)?\b|\b(?:cannot|can\s?not|unable\s+to|we\s+do\s+not|we\s+don't)\s+(?:offer\s+|provide\s+)?(?:visa\s+)?sponsor|\bsponsorship\s+(?:is\s+)?not\s+(?:available|offered|provided)\b|\bnot\s+(?:eligible|open|available)\s+(?:for|to)\s+(?:visa\s+)?sponsorship\b/i.test(s)) return "No";
    if (/\b(?:visa\s+)?sponsorship\s+(?:is\s+)?(?:available|provided|offered|supported)\b|\bwe\s+(?:do\s+)?sponsor\b|\bwill\s+sponsor\b|\bvisa\s+sponsored\b/i.test(s)) return "Yes";
    return "";
  }
  function cleanJd(t, n) {
    /* keep the paragraph breaks: a job description pasted into Salesforce should still read like one */
    return String(t || "").replace(/\r/g, "").replace(/[ \t\u00a0]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{3,}/g, "\n\n").trim().slice(0, n || 4000);
  }
  function sfPlace(t) {
    /* "Bengaluru, Karnataka, India · 1 hour ago" on a job card: anchored on the age so a stray
       "Something, else" line elsewhere on the page cannot win. */
    var m = t.match(/([A-Z][A-Za-z.'&-]+(?: [A-Z][A-Za-z.'&-]+)*,\s*[A-Z][A-Za-z.'&-]+(?: [A-Z][A-Za-z.'&-]+)*(?:,\s*[A-Z][A-Za-z.'&-]+(?: [A-Z][A-Za-z.'&-]+)*)?)\s*·\s*(?:\d+\s+(?:minute|hour|day|week|month)s?\s+ago|just now|reposted)/i);
    return m ? clean1(m[1], 120) : "";
  }
  /* One posting per page, or nothing — decided by positive evidence, not by a list of listing addresses. A board I
     have never heard of is then safe by default: unless the page itself shows that it carries a single posting, it
     supplies no pay, employment type, experience, skills or sponsorship. naukri.com's listing pages and instahyre's
     are the reason: they passed the old address test and their whole-page text was read as one job's facts. */
  var SINGLE_POSTING = [
    ".job-details-jobs-unified-top-card", ".jobs-unified-top-card",
    ".job-post", "#app_body .job", ".posting-headline", ".posting-page",
    "[data-automation-id=jobPostingDescription]",
    ".styles_job-desc-container", ".job-desc", ".jd-header",
    "#jobDescriptionText", ".jobsearch-JobComponent",
    ".job-sections", ".job__description", ".job-detail", ".jobDescriptionContent",
    ".job-description", ".jobdescription", ".jobDescription"
  ].join(",");
  function pageCarriesOneJob() {
    try {
      if (NOT_A_JOB_HOST.test(location.hostname)) return false;
      /* 1. the page declares itself a posting */
      var lds = document.querySelectorAll('script[type="application/ld+json"]');
      for (var i = 0; i < lds.length; i++) {
        if (/JobPosting/i.test(lds[i].textContent || "")) return true;
      }
      /* 2. an id in the address */
      var p = String(location.pathname || "");
      /* LinkedIn's two-pane search (/jobs/search/?currentJobId=...) lists jobs on the left and opens ONE on the right:
         with that id in the address and its top card drawn, the page is that one job, not a board */
      if (IS_LI && /\/jobs\/(search|search-results|collections)\//.test(p) &&
          document.title.replace(/^\(\d+\)\s*/, "").split(/\s+\|\s+/).length === 3 && /\|\s*LinkedIn\s*$/i.test(document.title) &&
          !/\bjobs?\b/i.test(document.title.split("|")[1] || "")) return true;
      if (IS_LI && /[?&]currentJobId=\d{6,}/.test(location.search) &&
          deepOne('.job-details-jobs-unified-top-card, .jobs-unified-top-card, .jobs-search__job-details, .jobs-details, .jobs-details__main-content')) return true;
      if (/\/(jobs?|positions|careers|openings|vacanc(?:y|ies)|apply)\/[^\/?#]*\d{4,}/i.test(p)) return true;
      /* 3. exactly one posting block, and it is most of the page: a listing has one per card */
      var els = [];
      try { els = document.querySelectorAll(SINGLE_POSTING); } catch (e) { els = []; }
      if (els.length === 1) {
        var one = String(els[0].innerText || "").length;
        var all = String(document.body.innerText || "").length;
        if (one > 0 && all > 0 && one / all > 0.35) return true;
      }
      return false;
    } catch (e) { return false; }
  }
  /* The posting's own text, not the page's. LinkedIn keeps a "similar jobs" rail under the ad, and each entry
     there carries its own title and pay: reading the page's whole text hands a neighbouring job's figures to this
     one. This returns the description block plus the top card, and nothing from the rail. */
  function liPostingText() {
    try {
      var parts = [];
      var desc = deepOne('.description__text, .show-more-less-html__markup, .jobs-description__content, .jobs-box__html-content, [class*="jobs-description"], #job-details');
      if (desc) parts.push(String(desc.innerText || "").trim());
      var card = deepOne('.job-details-jobs-unified-top-card, .topcard, .job-details-jobs-unified-top-card__content--two-pane, .jobs-unified-top-card');
      if (card) parts.push(String(card.innerText || "").trim());
      if (!parts.length) return "";
      return parts.join("\n").replace(/\s+/g, " ").trim().slice(0, 6000);
    } catch (e) { return ""; }
  }
  function cardText() {
    var card = deepOne(".job-details-jobs-unified-top-card, .jobs-unified-top-card, .jobs-search__job-details--container, .job-view-layout");
    return card ? String(card.innerText || "").replace(/\s+/g, " ").trim().slice(0, 1200) : "";
  }
  /* A posting usually states its employer and its place in structured data before it says them in prose: the
     schema.org JobPosting block (hiringOrganization, jobLocation) and the itemprop attributes every ATS emits.
     Reading those first is what stops a page that names "The Hoxton, Holborn" twice from reporting "not on the
     page". Only what the page itself carries is used; nothing is guessed from the host. */
  function ldJob() {
    try {
      var out = {};
      var lds = document.querySelectorAll('script[type="application/ld+json"]');
      for (var i = 0; i < lds.length; i++) {
        var raw = lds[i].textContent || "";
        if (!/JobPosting/i.test(raw)) continue;
        var j = null;
        try { j = JSON.parse(raw); } catch (e) { continue; }
        var arr = Array.isArray(j) ? j : (j["@graph"] || [j]);
        for (var k = 0; k < arr.length; k++) {
          var o = arr[k] || {};
          if (!/JobPosting/i.test(String(o["@type"] || ""))) continue;
          var org = o.hiringOrganization || {};
          if (org && (org.name || typeof org === "string")) out.company = String(org.name || org).trim();
          var loc = o.jobLocation || (Array.isArray(o.jobLocation) ? o.jobLocation[0] : null) || {};
          var addr = (Array.isArray(loc) ? (loc[0] || {}) : loc).address || {};
          if (addr) {
            out.city = String(addr.addressLocality || "").trim();
            out.state = String(addr.addressRegion || "").trim();
            out.country = String(addr.addressCountry || "").trim();
          }
          if (!out.title && o.title) out.title = String(o.title).trim();
          if (!out.description && o.description) out.description = String(o.description).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
          if (out.company || out.city) return out;
        }
      }
      return out;
    } catch (e) { return {}; }
  }
  var POSTCODE_RE = /\b(?:WC|EC|E|N|NW|SE|SW|W)\d{1,2}[A-Z]?\s?\d[A-Z]{2}\b|\b[A-Z]{2}\s?\d{5}\b/;
  var NAME_RE = /^[A-Z][A-Za-z0-9'&.\- ]{2,40}$/;
  var NOT_A_NAME_RE = /^(careers?|jobs?|home|apply|apply now|contact|about|menu|search|the site|job details|company description|job description|description|location|address|overview|summary|details|share|save|print|take me back|back to jobs|back to search|back)$/i;
  function addressLines(sourceText) {
    return String(sourceText || "").replace(/\r/g, "").split(/\n+/)
      .map(function (s) { return String(s || "").replace(/\s+/g, " ").trim(); })
      .filter(Boolean);
  }
  /* The brand the address block prints, without caring how the block is split across elements.

     The live page renders "THE HOXTON, HOLBORN | 199-206 HIGH HOLBORN, LONDON WC1V 7BD, UK" in two pieces, and the
     pipe may be its own element, so the rule never depends on the pipe: find the line that carries the postcode,
     take its first comma token; if that is not a name (it is the street, so it has digits), take the line above and
     its first comma token; then one more line above. Headings and site words are refused, so the walk cannot pick
     "Job details" as an employer. */
  function employerFromAddressBlock(sourceText) {
    try {
      var lines = addressLines(sourceText || document.body.innerText || "");
      for (var i = 0; i < lines.length; i++) {
        if (!POSTCODE_RE.test(lines[i])) continue;
        /* ONLY the line carrying the postcode, and only the left of the pipe, before its first comma. The page's
           back link sits on the line above the block ("Take me back"), and walking upward picked it as an employer;
           anchoring on the postcode line itself cannot do that. If this line has no name before the postcode,
           refuse - do not climb. */
        var line = lines[i];
        if (line.indexOf("|") < 0) {
          /* no pipe: the name can only be there if the line has a comma before the postcode */
          var before = line.split(POSTCODE_RE)[0] || "";
          if (before.indexOf(",") < 0) return "";
        }
        var left = line.split("|")[0];
        var first = left.split(",")[0].replace(/\s+/g, " ").trim();
        if (!first || !NAME_RE.test(first) || /\d/.test(first) || NOT_A_NAME_RE.test(first)) return "";
        if (first.split(" ").length > 6) return "";      /* a sentence is not an employer */
        /* the address block prints the brand and then the district ("THE HOXTON, HOLBORN | ..."). A single word
           before the comma is the district on its own ("HOLBORN | ..."), which is a place, not an employer. */
        if (first.split(" ").length < 2) return "";
        return first;
      }
      return "";
    } catch (e) { return ""; }
  }
  /* One line in the console naming where the employer came from, on every capture. Four attempts at this field were
     guesses at a page nobody here can open; this makes the next check read the answer instead. */
  function traceEmployer(step, value, extra) {
    try {
      var ld = ldJob();
      var block = (function () {
        var lines = addressLines(String(document.body.innerText || ""));
        for (var i = 0; i < lines.length; i++) {
          if (POSTCODE_RE.test(lines[i])) return lines.slice(Math.max(0, i - 2), i + 1).join("\\n");
        }
        return "(no line with a postcode found)";
      })();
      console.info("YAXIS-EMPLOYER step=" + step + " value=" + JSON.stringify(String(value || "")) +
        " | title=" + JSON.stringify(String(document.title || "")) +
        " | og:site_name=" + JSON.stringify(String((document.querySelector('meta[property="og:site_name"]') || {}).content || "")) +
        " | jsonld.hiringOrganization=" + JSON.stringify(String(ld.company || "")) +
        " | addressBlock=" + JSON.stringify(block) +
        (extra ? " | " + extra : ""));
    } catch (e) {}
  }
  /* The address a page prints, when it prints one: a UK postcode ("London WC1V 6DR"), a US ZIP ("Austin, TX
     78701"), or a plain "District, City". Read from the text only, and only the part that looks like an address -
     a page that prints its address should not report "not on the page". */
  function addressLine(text) {
    try {
      var s = String(text || "");
      var uk = s.match(/\b([A-Z][A-Za-z'\-]+(?:\s+[A-Z][A-Za-z'\-]+)?)\s*,?\s*((?:WC|EC|E|N|NW|SE|SW|W)\d{1,2}[A-Z]?\s?\d[A-Z]{2})\b/);
      if (uk) return uk[1] + ", United Kingdom";
      var uk2 = s.match(/\b(London|Manchester|Birmingham|Leeds|Bristol|Edinburgh|Glasgow|Liverpool|Sheffield|Nottingham|Cambridge|Oxford|Reading|Slough)\b[^.]{0,30}?\b((?:WC|EC|E|N|NW|SE|SW|W)\d{1,2}[A-Z]?\s?\d[A-Z]{2})\b/);
      if (uk2) return uk2[1] + ", United Kingdom";
      var us = s.match(/\b([A-Z][A-Za-z'\- ]{2,30}),\s*([A-Z]{2})\s+(\d{5})\b/);
      if (us) return us[1].trim() + ", " + us[2] + ", United States";
      return "";
    } catch (e) { return ""; }
  }
  function itemprop(prop) {
    try {
      var el = document.querySelector('[itemprop="' + prop + '"]');
      if (!el) return "";
      return String(el.getAttribute("content") || el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    } catch (e) { return ""; }
  }
  function sfFromPage(m, text, rawText) {
    var t = String(text || "");
    var raw = String(rawText || t);
    var ld = ldJob();
    if (!m.company) {
      /* Precedence, in this order, and the first one that yields a real employer wins:
           1. the page's own address block ("THE HOXTON, HOLBORN | 199-206 HIGH HOLBORN, LONDON WC1V 7BD, UK")
           2. the posting's structured data (schema.org hiringOrganization, itemprop)
           3. the posting header's company link
           4. "Role at Employer" in the title
         Anything that is really the site's own name - the domain brand, og:site_name, the title's "| <site>" suffix,
         or a header brand that contains the site's name - is refused rather than passed off as the employer. When
         none of the four yields a name the employer stays blank: an honest gap beats a plausible wrong name that
         nobody will ever correct. */
      var siteWord = (String(location.hostname || "").replace(/\.(?:co|com|ac|gov|org|net)\.[a-z]{2}$/i, ".x").split(".").slice(-2)[0] || "").toLowerCase();
      var siteName = (function () {
        var s = document.querySelector('meta[property="og:site_name"]');
        return s ? String(s.getAttribute("content") || "").trim().toLowerCase() : "";
      })();
      var titleSuffix = (function () {
        var parts = String(document.title || "").split(/[|·•]/);
        return parts.length > 1 ? parts[parts.length - 1].trim().toLowerCase() : "";
      })();
      var siteBrandish = function (v) {
        var s = String(v || "").trim().toLowerCase();
        if (!s) return true;
        if (siteWord && s.indexOf(siteWord) >= 0) return true;
        if (siteName && (s === siteName || s.indexOf(siteName) >= 0)) return true;
        if (titleSuffix && (s === titleSuffix || s.indexOf(titleSuffix) >= 0)) return true;
        if (/^(careers?|jobs?|home|apply|apply now|welcome)$/.test(s)) return true;
        return false;
      };
      var co = "", coFrom = "";
      /* 1. the address block, from the posting text first and then the page body */
      var eb = employerFromAddressBlock(raw) || employerFromAddressBlock(String(document.body.innerText || ""));
      if (eb && !siteBrandish(eb)) { co = eb; coFrom = "the address block on the page"; }
      /* 2. structured data */
      if (!co) {
        var sd = ld.company || itemprop("hiringOrganization") || "";
        if (sd && !siteBrandish(sd)) { co = sd; coFrom = "the posting's own structured data"; }
      }
      /* 3. the posting header's company link */
      if (!co) {
        var cl = document.querySelector('a[href*="/company/"] .topcard__org-name-link, a[href*="/company/"], .topcard__org-name-link, [data-testid="jobsearch-JobInfoHeader-companyName"]');
        if (cl) {
          var ct = String(cl.innerText || cl.textContent || "").replace(/\s+/g, " ").trim();
          if (ct && !siteBrandish(ct) && !APPLY_BTN.test(ct)) { co = ct; coFrom = "the posting's company link"; }
        }
      }
      /* 4. "Role at Employer" in the title */
      if (!co) {
        var at = String(document.title || "").match(/\s+at\s+([^|·•]{2,60})/i);
        if (at && !siteBrandish(at[1])) { co = at[1].trim(); coFrom = "the tab title"; }
      }
      if (co) { m.company = clean1(co, 120); m.companySource = coFrom; }
      else { m.company = ""; m.companySource = ""; }        /* declined: the field is empty, never a fallback */
      /* whatever the earlier readers put there, a value that is really the site's own name is not an employer */
      if (m.company && siteBrandish(m.company)) { m.company = ""; m.companySource = ""; }
      if (m.company && !m.companySource) m.companySource = "the page's own fields, read before this pass";
    }
    var locRaw = m.location || "";
    if (!locRaw && IS_LI) {
      var card = deepOne(".job-details-jobs-unified-top-card__primary-description-container, .jobs-unified-top-card__primary-description, .job-details-jobs-unified-top-card__tertiary-description-container");
      if (card) locRaw = clean1(String(card.innerText || "").split(/[·•|]/)[0], 120);
    }
    if (!locRaw) {
      var lds = placeParts([ld.city, ld.state, ld.country]);
      if (!lds) {
        var ipc = itemprop("addressLocality"), ipr = itemprop("addressRegion"), ipn = itemprop("addressCountry");
        lds = placeParts([ipc, ipr, ipn]);
      }
      locRaw = lds || sfPlace(t) || sfPlace(raw) || addressLine(raw);
      if (lds) m.locationSource = "the posting's own structured data";
      else if (locRaw) m.locationSource = "the address line on the page";
    }
    var loc = sfLocation(locRaw);
    var assumed = (loc.assumed || []).slice();
    var cs = CITY_STATE[String(loc.city || "").toLowerCase()];
    if (cs && (cs[0] || cs[1])) {
      if (!loc.state && cs[0]) { loc.state = cs[0]; assumed.push("state"); }
      if (!loc.country && cs[1]) { loc.country = cs[1]; assumed.push("country"); }
      if (assumed.length) loc.province = loc.state;
    }
    var oneJob = pageCarriesOneJob();
    /* LinkedIn is scoped to the posting itself even on a job page: the page carries a list of similar jobs below it,
       each with its own pay. Elsewhere a single-posting page's own text is the posting. */
    var facts = IS_LI ? (liPostingText() || cardText()) : (oneJob ? t : cardText());
    var sal = oneJob ? sfSalary(facts) : "";
    var exp = oneJob ? sfExperience(facts) : { min: "", max: "" };
    var emp = oneJob ? ((facts.match(/\b(full[- ]time|part[- ]time|contract(?:ual)?|internship|temporary|freelance)\b/i) || [])[1] || "") : "";
    var work = oneJob ? ((facts.match(/\b(remote|hybrid|on[- ]?site|work from home|wfh)\b/i) || [])[1] || "") : "";
    /* a job ad starts at its own heading; everything above it is the site's chrome */
    var jd = facts;
    var jm = t.match(/\n(About the job|Job description|About the role|About this role|Role description|The role|Job summary)\n/i);
    if (jm) jd = t.slice(jm.index + 1);
    return {
      jobLink: location.origin + location.pathname,
      jobName: clean1(m.jobTitle, 160),
      company: clean1(m.company, 120),
      city: loc.city, state: loc.state, province: loc.province, country: loc.country,
      jobDescription: cleanJd(jd, 4000),
      employmentType: clean1(emp, 40),
      workType: clean1(work, 20),
      salary: sal, salaryType: sfSalaryType(sal),
      expMin: exp.min, expMax: exp.max,
      skills: oneJob ? sfSkills(facts) : [],
      capturedAt: new Date().toISOString(),
      /* never guessed here: these are the consultant's or the server's mapping, not the page's */
      domain: "", industry: "", jssIndustry: "", expiryDate: "", companyEmail: "",
      visaSponsorship: oneJob ? sfVisa(facts) : "", occupationCode: "", htaCta: "",
      review: assumed.concat(oneJob ? [] : ["salary", "employmentType", "expMin", "expMax", "skills", "visaSponsorship"]),
      /* one line in the console for every read of the page, naming where the employer came from and what the page
         actually held - the next check reads the answer instead of guessing at it */
      _employerTrace: traceEmployer(String(m.company ? (m.companySource || "the page's own fields") : "no source - employer not read"), m.company,
        "addressCandidate=" + JSON.stringify(employerFromAddressBlock(raw) || employerFromAddressBlock(String(document.body.innerText || "")))),
    };
  }


  /* a job page that opened this tab (a popup apply) is still the job this application is for: its role and
     company are carried in rather than lost, and they are only used where this page states nothing itself */
  var inheritedJob = null;
  /* Some application forms have no file to upload: they ask you to type your experience, education and skills into
     their own fields and build the resume themselves. That is a different act from sending a file, and the record has
     to say which happened, or a receipt reads as if a document went out when none did. */
  /* the site's own file input, never one of ours: the capture panel carries a file picker of its own, and counting
     that as the site offering an upload would make every form look like it takes a file */
  function siteFileInput() {
    var all = document.querySelectorAll('input[type=file]');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (/^jss-/.test(el.id || "")) continue;
      try { if (el.closest && el.closest('[data-ys-ui],#jss-cap-panel,#jss-cap,#jss-pill,#jss-ask,#jss-notajob,#jss-auth')) continue; } catch (e) {}
      return el;
    }
    return null;
  }
  var RESUME_FIELD = /\b(experience|employment|work history|education|qualification|skills?|summary|profile|achievements?)\b/i;
  function resumeBuiltOnSite(c) {
    var out = false, why = "";
    try {
      var nFiles = (c.files || []).length;
      var fi = siteFileInput();
      var hits = (c.fields || []).filter(function (f) {
        return f && String(f.value || "").trim().length > 20 && RESUME_FIELD.test(String(f.label || f.name || ""));
      });
      out = !nFiles && !fi && hits.length >= 2;
      why = "files=" + nFiles + " siteFileInput=" + (fi ? (fi.id || fi.name || "an input") : "none") + " resumeFields=" + hits.length;
    } catch (e) { why = "threw: " + String(e && e.message || e); out = false; }
    /* the rule's inputs and its verdict go in the log: a rule that quietly says no is the hardest kind to find */
    /* straight to the log, not through trace(): trace() only records inside a trace window, so a rule that answers
       no outside that window leaves nothing behind to read */
    send({ type: "trace", ev: "resume-built", d: why + " -> " + out, url: location.origin + location.pathname });
    return out;
  }
  /* when this page was first read: the fallback start for "how long it took" on a form with no fields touched */
  var PAGE_SEEN_AT = new Date().toISOString();
  function base() {
    var m = extractMeta();
    if (inheritedJob) {
      /* a form's own heading ("Please review your application") is not the job */
      if (applyFlowUrl()) {
        if (inheritedJob.role) { m.jobTitle = inheritedJob.role; m.jobTitleSource = "the job page the form was opened from"; }
        if (inheritedJob.company) { m.company = inheritedJob.company; m.companySource = "the job page the form was opened from"; }
      }
      if (!m.jobTitle && inheritedJob.role) { m.jobTitle = inheritedJob.role; m.jobTitleSource = "the job page that opened this tab"; }
      if (!m.company && inheritedJob.company) { m.company = inheritedJob.company; m.companySource = "the job page that opened this tab"; }
      m.openedFrom = inheritedJob.url || "";
    }
    return { url: pageUrl(), title: document.title, time: new Date().toISOString(), meta: m, pageSeenAt: PAGE_SEEN_AT, firstFieldAt: firstFieldAt || "" };
  }

  /* 1. a job page */
  var pillFor = null;
  /* The tag covered the dashboard's own Sign out. It says who an application would file for, and nobody applies for
     a job on the Y-Axis dashboard, so it is not drawn there. Elsewhere it closes to a dot, remembered for that
     client: another client, or a warning, opens it again. */
  function paintPill() {
    if (!IS_TOP) return;
    try {
      chrome.storage.local.get(["backendUrl", "pillMin"], function (o) {
        o = o || {};
        var own = "";
        try { own = new URL(String(o.backendUrl || "")).origin; } catch (e) {}
        if (own && own === location.origin && location.pathname.indexOf("/demo/") !== 0) {
          var was = document.getElementById("jss-pill"); if (was) was.remove();
          return;
        }
        drawPill(String(o.pillMin || ""));
      });
    } catch (e) {}
  }
  function drawPill(minFor) {
    if (/^https?:\/\/(localhost|127\.0\.0\.1):8000$/.test(location.origin) && location.pathname.indexOf("/demo/") !== 0) return;
    try {
      var sig = null;
      if (visibleControls()) { var c = collect(); if (c.fields.length || c.files.length) sig = signals(c); }
      chrome.runtime.sendMessage({ type: "whoAmI", signals: sig }, function (ci) {
        if (chrome.runtime.lastError || !ci) return;
        var el = document.getElementById("jss-pill");
        if (!el) {
          el = document.createElement("div");
          el.id = "jss-pill";
          el.style.cssText = "pointer-events:none;position:fixed;left:14px;bottom:14px;z-index:2147483647;background:#fff;border:1px solid #d8e2d5;border-radius:14px;padding:8px 14px 8px 10px;box-shadow:0 6px 24px rgba(14,47,30,.14);display:flex;align-items:center;gap:8px;font-family:Inter,system-ui,sans-serif;font-size:12.5px;color:#12261b;";
          document.documentElement.appendChild(el);
        }
        var dot = "#1c7a4d", txt = "";
        /* the banner is the loud version of the pill, and it follows the same decision */
        try { paintNoClient(ci); } catch (e) {}
        /* a dead pick is shown as a dead pick however it arrives: by its own source, by the id it carries, or by a
           name that is really an id or a placeholder */
        var looksStale = ci.source === "stale-pick" || !!ci.staleId ||
          (ci.name && (/^u[0-9a-f]{6,}$/i.test(String(ci.name)) || /^the client you picked$/i.test(String(ci.name))));
        if (looksStale) { ci = Object.assign({}, ci, { source: "stale-pick" }); }
        if (ci.source === "auto") txt = "Filing for <b>" + (ci.name || "").replace(/</g, "&lt;") + "</b> <span style=\"color:#1c7a4d;\">· auto-detected</span>";
        else if (ci.source === "picked") txt = "Working on <b>" + (ci.name || "").replace(/</g, "&lt;") + "</b> <span style=\"color:#5c7264;\">· every capture files here</span>";
        else if (ci.source === "signed-in") txt = ci.consultant ? "Consultant mode <span style=\"color:#5c7264;\">· filed by the email or phone on the form</span>" : "Filing for <b>" + (ci.name || "").replace(/</g, "&lt;") + "</b> " + (ci.authOk === false ? "<span style=\"color:#b3362a;\">· sign-in needed</span>" : "<span style=\"color:#5c7264;\">· signed in</span>");
        else if (ci.source === "unsure") { dot = "#b26a00"; txt = "Which client is this for?"; }
        else if (ci.source === "stale-pick") { dot = "#b26a00"; txt = "The client you picked is no longer on the client list - pick again in the extension popup"; }
        else { dot = "#b3261e"; txt = "No client picked yet - choose one in the extension popup"; }
        var html = '<span style="width:8px;height:8px;border-radius:50%;background:' + dot + ';display:inline-block;flex:none;"></span><span>' + txt + '</span>';
        if (ci.source === "unsure" && ci.candidates && ci.candidates.length) {
          ci.candidates.forEach(function (cd) {
            html += '<button data-cid="' + cd.id + '" style="pointer-events:auto;font:inherit;font-size:12px;border:1px solid #b26a00;background:#fff;color:#7a4d00;border-radius:999px;padding:3px 10px;cursor:pointer;">' + (cd.name || cd.id).replace(/</g, "&lt;") + "</button>";
          });
        }
        html += '<span style="color:#5c7264;font-size:11px;">Y-Axis Client Status</span>';
        /* only a settled answer may be closed: "no client", "which client?", a dead pick and a sign-in problem stay */
        var calm = !!ci.id && (ci.source === "auto" || ci.source === "picked" || (ci.source === "signed-in" && ci.authOk !== false));
        var setMin = function (v) {
          try { chrome.storage.local.set({ pillMin: v }); } catch (e) {}
          drawPill(v);
        };
        if (calm && minFor === String(ci.id)) {
          el.style.padding = "0"; el.style.borderRadius = "50%";
          el.innerHTML = '<button type="button" id="jss-pill-open" style="all:unset;pointer-events:auto;box-sizing:border-box;width:26px;height:26px;display:flex;align-items:center;justify-content:center;cursor:pointer;border-radius:50%;"><span style="width:9px;height:9px;border-radius:50%;background:' + dot + ';"></span></button>';
          var op = el.querySelector("#jss-pill-open");
          var tip = "Y-Axis: filing for " + (ci.name || "the picked client") + ". Click to show.";
          op.title = tip; op.setAttribute("aria-label", tip);
          op.onclick = function (e) { e.stopPropagation(); setMin(""); };
          pillFor = ci.id;
          return;
        }
        el.style.padding = "8px 14px 8px 10px"; el.style.borderRadius = "14px";
        if (calm) html += '<button type="button" id="jss-pill-x" title="Shrink to a dot" aria-label="Shrink to a dot" style="all:unset;pointer-events:auto;box-sizing:border-box;width:24px;height:24px;margin:-4px -8px -4px 0;display:flex;align-items:center;justify-content:center;cursor:pointer;border-radius:50%;color:#5c7264;font:17px/1 system-ui;">&times;</button>';
        el.innerHTML = html;
        var px = el.querySelector("#jss-pill-x");
        if (px) px.onclick = function (e) { e.stopPropagation(); setMin(String(ci.id)); };
        el.querySelectorAll("button[data-cid]").forEach(function (b) {
          b.onclick = function () {
            chrome.runtime.sendMessage({ type: "pickClient", clientId: b.getAttribute("data-cid") }, function () { paintPill(); });
          };
        });
        pillFor = ci.id;
      });
    } catch (e) {}
  }
  chrome.storage.onChanged.addListener(function (ch, area) {
    if (!IS_TOP) return;
    if (area === "local" && (ch.clientId || ch.pillMin) && document.getElementById("jss-pill")) paintPill();
    if (area === "local" && (ch.authProblem || ch.token || ch.acct)) authNotice();
  });

  /* While the extension is signed out nothing can be filed. Say it on any page that carries an application form,
     not only on a host we recognise: being signed out is exactly the case where the warning must not depend on
     knowing the site, and a company's own careers page is the most likely place to meet one. */
  function pageHasApplyForm() {
    try {
      if (document.querySelector('input[type=file]')) return true;
      var ctrls = document.querySelectorAll('button, input[type=submit], a[role=button], [type=submit]');
      for (var i = 0; i < ctrls.length && i < 200; i++) {
        var t = String(ctrls[i].innerText || ctrls[i].value || "").trim();
        if (/^(apply|apply now|submit|submit application|send application|easy apply)$/i.test(t)) return true;
      }
      return false;
    } catch (e) { return false; }
  }
  function authNotice() {
    if (!IS_TOP) return;
    if (!KNOWN_JOB_HOST.test(location.hostname) && !pageHasApplyForm()) return;
    try {
      chrome.runtime.sendMessage({ type: "authState" }, function (r) {
        if (chrome.runtime.lastError || !r) return;
        var el = document.getElementById("jss-auth");
        if (!r.problem) { if (el) el.remove(); return; }   // signed in: the notice never survives a sign-in
        if (r.dismissed) { if (el) el.remove(); return; }
        if (!el) {
          el = document.createElement("div");
          el.id = "jss-auth";
          el.style.cssText = "position:fixed;right:14px;bottom:14px;z-index:2147483647;background:#fff2f0;border:1px solid #e44126;border-radius:12px;padding:9px 30px 9px 13px;font-family:Inter,system-ui,sans-serif;font-size:12.5px;line-height:1.45;color:#7a1d10;box-shadow:0 6px 24px rgba(122,29,16,.16);max-width:330px;";
          document.documentElement.appendChild(el);
        }
        var dash = String(r.url || "").replace(/\/+$/, "") + "/dashboard.html";
        el.innerHTML = "<b>Not signed in - applications will not be saved.</b> " + String(r.why || "").replace(/</g, "&lt;") +
          (r.queued ? " <b>" + r.queued + "</b> held." : "") + ' <a href="' + dash + '" target="_blank" rel="noopener" style="color:#a8442f;">Sign in on the dashboard</a>.' +
          '<button id="jss-auth-x" title="Dismiss" aria-label="Dismiss" style="position:absolute;top:4px;right:6px;background:transparent;border:0;color:#a8442f;font:16px/1 system-ui;cursor:pointer;padding:0 4px;">&times;</button>';
        el.style.position = "fixed";
        var xb = el.querySelector("#jss-auth-x");
        if (xb) xb.onclick = function () {
          try { chrome.runtime.sendMessage({ type: "authNoticeDismiss" }, function () { void chrome.runtime.lastError; }); } catch (e) {}
          el.remove();
        };
      });
    } catch (e) {}
  }
  setTimeout(authNotice, 1500);

  /* ---- a deliberate job record ----
     A job page saves nothing by itself. The consultant presses "Capture this job", checks the fields
     the page gave, and only then is a job record sent. The application proof is a separate thing:
     it stays automatic on submit, because that is the client's evidence. */
  /* What a consultant is asked for when logging an application by hand. Eight fields on the form, four behind
     "More details", and nothing else: a person logging an application may not know the salary or the skills, and
     the record saves without them. A field that is no longer asked for is still stored if the page gave it - only
     the questions changed, not the record. */
  var JOB_FIELDS_MAIN = [["jobLink", "Job Link"], ["jobName", "Job Name"], ["company", "Employer"], ["city", "City"],
    ["country", "Country"], ["jobDescription", "Job Description"], ["salary", "Salary"], ["skills", "Skills Required"]];
  var JOB_FIELDS_MORE = [["employmentType", "Employment Type"], ["visaSponsorship", "Visa sponsorship"],
    ["expMin", "Work Experience Min"], ["expMax", "Work Experience Max"]];
  var JOB_FIELDS = JOB_FIELDS_MAIN.concat(JOB_FIELDS_MORE);
  var ON_SAVE = { expiryDate: "capture date + 30 days", visaSponsorship: "what the ad says, else No", createdBy: "you, signed in", industry: "company name lookup", jssIndustry: "company name lookup" };
  function esc1(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (ch) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]; }); }
  /* a sentence that starts with a lowercase word reads like a fragment: the asks are written as clauses ("solve the
     captcha on the page") and are quoted at the start of a sentence */
  function cap1(s) { s = String(s == null ? "" : s); return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
  function jobFieldsFor(sf) {
    var s = sf || {}, out = [];
    JOB_FIELDS.forEach(function (f) {
      var v = s[f[0]];
      if (f[0] === "skills") v = (v && v.length) ? v.join(", ") : "";
      if (f[0] === "jobDescription" && v) { var t = String(v); v = t.slice(0, 160).replace(/\s+/g, " ") + (t.length > 160 ? " ... (" + t.length + " characters)" : ""); }
      if (f[0] === "capturedAt" && v) v = String(v).slice(0, 10);
      out.push([f[1], String(v || ""), ON_SAVE[f[0]] || ""]);
    });
    return out;
  }
  function panelInput(f) {
    /* every field the page gave can be corrected here, and an empty one filled by hand */
    var v = f[1] ? String(f[1]) : "";
    if (f[0] === "jobDescription") {
      return '<textarea id="jssf-' + f[0] + '" rows="3" style="width:100%;box-sizing:border-box;font:12px Inter,system-ui,sans-serif;border:1px solid #d8e2d5;border-radius:8px;padding:6px 8px;color:#12261b;resize:vertical;">' + esc1(v) + '</textarea>';
    }
    return '<input id="jssf-' + f[0] + '" value="' + esc1(v) + '" placeholder="' + esc1(f[2] ? 'filled on save: ' + f[2] : 'not on the page') + '" style="width:100%;box-sizing:border-box;font:12px Inter,system-ui,sans-serif;border:1px solid #d8e2d5;border-radius:8px;padding:6px 8px;color:#12261b;">';
  }
  function readPanelSf(base) {
    /* start from what the page itself recorded, then overwrite only the fields this panel shows: a field that is no
       longer asked for keeps its value instead of being dropped by the save */
    var out = Object.assign({}, base || {});
    JOB_FIELDS.forEach(function (f) {
      var el = document.getElementById("jssf-" + f[0]);
      if (!el) return;
      var v = String(el.value || "").trim();
      if (f[0] === "skills") {
        out.skills = v ? v.split(",").map(function (x) { return x.trim(); }).filter(Boolean).slice(0, 15) : [];
      } else if (v) {
        out[f[0]] = v;
      }
    });
    return out;
  }
  function openJobPanel(sf, meta) {
    var old = document.getElementById("jss-cap-panel");
    if (old) old.remove();
    var allRows = jobFieldsFor(sf);
    function rowHtml(i) {
      var r = allRows[i], f = JOB_FIELDS[i];
      var req = (f[0] === "jobLink" || f[0] === "jobName") ? ' <span style="color:#b3261e;">*</span>' : "";
      return '<div style="display:flex;gap:10px;padding:5px 0;border-top:1px solid #eef2ee;align-items:flex-start;"><div style="flex:0 0 148px;color:#5c7264;font-size:11.5px;padding-top:6px;">' + esc1(r[0]) + req + '</div><div style="flex:1;">' + panelInput([f[0], r[1] && f[0] === "jobDescription" ? String((sf || {})[f[0]] || "") : r[1], r[2]]) + '</div></div>';
    }
    var rows = JOB_FIELDS_MAIN.map(function (f, i) { return rowHtml(i); }).join("");
    var moreRows = JOB_FIELDS_MORE.map(function (f, i) { return rowHtml(JOB_FIELDS_MAIN.length + i); }).join("");
    var p = document.createElement("div");
    p.id = "jss-cap-panel";
    p.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:2147483647;width:460px;max-height:78vh;overflow:auto;background:#fff;border:1px solid #d8e2d5;border-radius:14px;box-shadow:0 12px 40px rgba(14,47,30,.22);font-family:Inter,system-ui,sans-serif;color:#12261b;padding:14px 16px;";
    p.innerHTML = '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">'
      + '<div><b style="font-size:13px;">Capture this job</b><div style="font-size:11.5px;color:#5c7264;margin-top:3px;">Check or correct these, then save. Nothing is sent until you press a save button.</div></div>'
      + '<button id="jss-cap-x" style="pointer-events:auto;font:inherit;font-size:11px;border:1px solid #d8e2d5;background:#fff;color:#5c7264;border-radius:999px;padding:3px 9px;cursor:pointer;">Close</button></div>'
      + '<div style="margin-top:10px;border:1px solid #d8e2d5;border-radius:12px;padding:10px 12px;background:#fbfdfb;">'
      + '<b style="font-size:12.5px;">Log an application by hand</b>'
      + '<div style="font-size:11.5px;color:#5c7264;margin:3px 0 8px;">For an application the extension could not see (a Naukri apply it did not catch). The record says it was entered by hand. It is not captured proof.</div>'
      + '<div style="font-size:11.5px;color:#5c7264;margin-bottom:3px;">Resume that was used</div>'
      + '<input id="jss-cap-resume" type="file" accept=".pdf,.doc,.docx,.txt" style="width:100%;font:11.5px Inter,system-ui,sans-serif;">'
      + '<div style="font-size:11.5px;color:#5c7264;margin:8px 0 3px;">How was it applied?</div>'
      + '<select id="jss-cap-how" style="width:100%;font:12px Inter,system-ui,sans-serif;border:1px solid #d8e2d5;border-radius:8px;padding:6px 8px;color:#12261b;">'
      + '<option value="">Choose how it was applied</option><option>Naukri Easy Apply</option><option>Naukri apply</option><option>LinkedIn Easy Apply</option><option>Company site</option><option>Email</option><option>Other</option></select>'
      + '<div id="jss-cap-mmsg" style="font-size:11.5px;margin-top:8px;min-height:16px;"></div>'
      + '<button id="jss-cap-manual" style="pointer-events:auto;font:600 12px Inter,system-ui,sans-serif;background:#fff;color:#12261b;border:1px solid #12261b;border-radius:999px;padding:8px 16px;cursor:pointer;margin-top:4px;">Save application record</button>'
      + '</div>'
      + '<div style="margin-top:12px;font-size:11.5px;color:#5c7264;">The fields the page gave. Correct any of them here. Only Job Link and Job Name are needed:</div>'
      + rows
      + '<details style="margin-top:8px;"><summary style="cursor:pointer;font-size:11.5px;color:#5c7264;padding:4px 0;">More details</summary>' + moreRows + '</details>' 
      + '<div id="jss-cap-msg" style="font-size:11.5px;margin-top:10px;min-height:16px;"></div>'
      + '<div style="display:flex;gap:8px;margin-top:6px;"><button id="jss-cap-save" style="pointer-events:auto;font:600 12px Inter,system-ui,sans-serif;background:#12261b;color:#fff;border:0;border-radius:999px;padding:8px 16px;cursor:pointer;">Save job record</button>'
      + '<button id="jss-cap-cancel" style="pointer-events:auto;font:12px Inter,system-ui,sans-serif;background:#fff;color:#5c7264;border:1px solid #d8e2d5;border-radius:999px;padding:8px 14px;cursor:pointer;">Cancel</button></div>';
    document.documentElement.appendChild(p);
    /* a resume that could not be placed in the site's own upload widget is said here, where the consultant is
       looking, instead of only in a log line */
    if (resumeProblem) {
      try { var mp = document.getElementById("jss-cap-msg"); if (mp) { mp.style.color = "#b3261e"; mp.textContent = resumeProblem; } } catch (e) {}
    }
    /* A single-page app re-renders the page under us and used to take this panel away mid-click: the click then
       landed on a node that was no longer in the page and the save never happened, which looked exactly like a save
       that worked. Put the panel back if the page removes it, and stop once it is closed. */
    var keepPanel = setInterval(function () {
      try {
        if (p.isConnected) return;
        if (document.getElementById("jss-cap-panel")) return;   // a newer panel is on screen
        document.documentElement.appendChild(p);
      } catch (e) {}
    }, 700);
    function close() { clearInterval(keepPanel); var e = document.getElementById("jss-cap-panel"); if (e) e.remove(); }
    document.getElementById("jss-cap-x").onclick = close;
    document.getElementById("jss-cap-cancel").onclick = close;
    var save = document.getElementById("jss-cap-save");
    save.onclick = function () {
      var msg = document.getElementById("jss-cap-msg");
      save.disabled = true; save.textContent = "Saving..."; msg.style.color = "#5c7264"; msg.textContent = "";
      var sfNow = readPanelSf((meta || {}).sf || {});
      if (!String(sfNow.jobLink || "").trim() || !String(sfNow.jobName || "").trim()) {
        save.disabled = false; save.textContent = "Save job record";
        msg.style.color = "#b3261e";
        msg.textContent = "Job Link and Job Name are needed: without them the record cannot be tied to a job. Everything else can be left empty.";
        return;
      }
      var m2 = Object.assign({}, meta || {}); m2.sf = sfNow;
      chrome.runtime.sendMessage({ type: "captureJob", payload: { url: location.origin + location.pathname, title: document.title, time: new Date().toISOString(), meta: m2, pageText: pageText().slice(0, 6000) } }, function (r) {
        if (chrome.runtime.lastError || !r || !r.ok) {
          save.disabled = false; save.textContent = "Save job record";
          msg.style.color = "#b3261e"; msg.textContent = (r && r.error) || "Could not save. Try again.";
          return;
        }
        msg.style.color = "#1c7a4d"; msg.textContent = "Saved as a job record. It is under Staff jobs, on your name.";
        save.style.display = "none";
        setTimeout(close, 2600);
      });
    };
    var man = document.getElementById("jss-cap-manual");
    man.onclick = function () {
      var msg = document.getElementById("jss-cap-mmsg");
      var inp = document.getElementById("jss-cap-resume");
      var file = inp && inp.files && inp.files[0];
      if (!file) { msg.style.color = "#b3261e"; msg.textContent = "Choose the resume that was used. The record is checked against it."; return; }
      if (file.size > 8 * 1024 * 1024) { msg.style.color = "#b3261e"; msg.textContent = "That file is over 8 MB. Choose a smaller one."; return; }
      man.disabled = true; man.textContent = "Saving..."; msg.style.color = "#5c7264"; msg.textContent = "Reading the resume...";
      var fr = new FileReader();
      fr.onload = function () {
        var b64 = String(fr.result || "").split(",")[1] || "";
        var bufP = file.arrayBuffer ? file.arrayBuffer() : Promise.resolve(new ArrayBuffer(0));
        bufP.then(function (buf) { return crypto.subtle.digest("SHA-256", buf); }).then(function (h) {
          var m2 = Object.assign({}, meta || {}); m2.sf = readPanelSf((meta || {}).sf || {});
          chrome.runtime.sendMessage({ type: "captureManual", payload: {
            url: location.origin + location.pathname, title: document.title, time: new Date().toISOString(),
            meta: m2, pageText: pageText().slice(0, 6000),
            manualHow: (document.getElementById("jss-cap-how") || {}).value || "",
            resume: { name: file.name, size: file.size, sha256: hex(h), dataB64: b64 }
          } }, function (r) {
            if (chrome.runtime.lastError || !r || !r.ok) {
              man.disabled = false; man.textContent = "Save application record";
              msg.style.color = "#b3261e"; msg.textContent = (r && r.error) || "Could not save. Try again.";
              return;
            }
            msg.style.color = "#1c7a4d"; msg.textContent = "Saved as an application record, entered by hand." + (r.matchPct != null ? " Resume match " + r.matchPct + "%." : "");
            man.style.display = "none";
            setTimeout(close, 3200);
          });
        }).catch(function () {
          man.disabled = false; man.textContent = "Save application record";
          msg.style.color = "#b3261e"; msg.textContent = "Could not read that file. Try another.";
        });
      };
      fr.readAsDataURL(file);
    };
  }
  function paintJobButton() {
    if (!IS_TOP) return;
    if (document.getElementById("jss-cap")) return;
    if (!jobContext() || applyContext()) return;
    if (CONFIRM.test(headlineText())) return;
    if (/^https?:\/\/(localhost|127\.0\.0\.1):8000$/.test(location.origin) && location.pathname.indexOf("/demo/") !== 0) return;
    var b = document.createElement("button");
    b.id = "jss-cap";
    b.type = "button";
    b.textContent = "Capture this job";
    b.style.cssText = "position:fixed;left:14px;bottom:56px;z-index:2147483647;background:#12261b;color:#fff;border:0;border-radius:999px;padding:8px 14px;font:600 12px Inter,system-ui,sans-serif;cursor:pointer;box-shadow:0 6px 20px rgba(14,47,30,.28);";
    b.onclick = function () {
      var meta = {}, sf = {};
      try { meta = extractMeta(); } catch (e) {}
      try { sf = (meta && meta.sf) || sfFromPage(meta || {}, jobPageText(), pageText()); } catch (e) {}
      openJobPanel(sf, meta);
    };
    document.documentElement.appendChild(b);
  }

  function checkJob() {
    if (!IS_TOP) return;
    var t = pageText();
    if (CONFIRM.test(headlineText())) return;
    var wording = /responsibilit|requirements|qualifications|what you.ll do|about the role|about the job|aufgaben|anforderungen|(?:ihr|dein) profil|qualifikationen|functieomschrijving|functie-?eisen|wat ga je doen|arbetsuppgifter|kvalifikationer|om (?:jobbet|tj\u00e4nsten)|ty\u00f6teht\u00e4v\u00e4|edellyt\u00e4mme|vaatimukset|missions|votre profil|profil recherch\u00e9|responsabilit|requisiti|\u4ed5\u4e8b\u5185\u5bb9|\u5fdc\u52df\u8cc7\u683c|\u8077\u52d9\u5185\u5bb9/i.test(t) && /\bappl(y|ication)\b|bewerb|sollicit|ans\u00f6k|hakemu|hae paikkaa|postul|candidat|\u5fdc\u52df/i.test(t);
    var known = knownJobHost() && /(jobs?|careers?|posting|viewjob|apply|easy-apply|stelle|vacature|jobb|tyopaik|emploi|offre|recruit|kyujin)/i.test(location.pathname) && /\bappl(y|ication)\b|bewerb|sollicit|ans\u00f6k|hakemu|hae paikkaa|postul|candidat|\u5fdc\u52df/i.test(t);
    if (wording || known) {
      noteJobHost();
      /* a board is not a role, and the page can see that itself: a listing page's title says "jobs | openings |
         careers" across separators. Deciding here means the person is told at once instead of waiting on a server
         answer that has to travel back. The server keeps the same rule as the backstop. */
      var board = looksLikeBoard();
      if (board) sayNotAJob(board);
      else {
        var b = base(); b.type = "jobSeen"; b.applyForm = applyFlowUrl(); b.pageText = t.slice(0, 6000); b.jdText = jdText(); b.logoUrl = companyLogoUrl(b.meta.company);
        try {
          chrome.runtime.sendMessage(b, function (r) {
            if (chrome.runtime.lastError) return;
            if (r && r.ok === false) sayNotAJob(r.why);
          });
        } catch (e) { send(b); }
      }
    }
    if (wording || known || (jobContext() && visibleControls() > 3)) paintPill();   // a job page or an application form: show who it would file for
    paintJobButton();                                                               // and offer the deliberate job record
    if (wording || known || APPLY_URL.test(location.pathname)) watchWalls();         // and put the ask on the page if a step is waiting on the person
  }

/* The site's own name, as it appears on the page, not a guess from the address. */
function siteName() {
  try {
    var m = document.querySelector('meta[property="og:site_name"]');
    if (m && m.content && m.content.trim()) return m.content.trim().slice(0, 60);
    var b = document.querySelector('[class*="logo"],[id*="logo"],[class*="brand"],[id*="brand"]');
    var t = b && (b.getAttribute("aria-label") || b.textContent || "").trim();
    if (t) return t.replace(/\s+/g, " ").slice(0, 60);
    return (location.hostname || "").replace(/^www\./, "");
  } catch (e) { return ""; }
}
  /* 2. form answers, kept up to date as the client types (debounced) */
  var firstFieldAt = "";
  function noteFirstField() {
    if (!firstFieldAt && jobContext()) firstFieldAt = new Date().toISOString();
  }
  try {
    chrome.runtime.onMessage.addListener(function (m, sender, reply) {
      if (m && m.type === "mayConfirm") {
        reply({ ok: !!(mayConfirmHere() && jobContext()), host: location.hostname, title: document.title || "" });
        return true;
      }
    });
  } catch (e) {}
  document.addEventListener("focusin", noteFirstField, true);
  document.addEventListener("input", noteFirstField, true);
  var tm = null;
  function snap() {
    paintPill();
    clearTimeout(tm);
    tm = setTimeout(function () {
      if (!jobContext() || !visibleControls()) return;
      var c = collect(); if (!c.fields.length && !c.files.length) return;
      var b = base(); b.type = "formSnap"; b.fields = c.fields; b.files = c.files; b.signals = signals(c);
      /* decided here, on the page that has the form: by the time the confirmation page is read there is no form left
         to judge, and a rule run there answers "no upload" about a page that no longer exists */
      b.resumeBuiltOnSite = resumeBuiltOnSite(c);
      b.firstFieldAt = firstFieldAt || ""; b.siteName = siteName(); send(b);
    }, 400);
  }
  document.addEventListener("input", snap, true);
  document.addEventListener("change", snap, true);

  /* the resume uploaded in this form: always fingerprinted (name + SHA-256), and COPIED only
     when this client's profile has resume-storage consent on. This is the one file the
     extension ever reads; everything else stays untouched. */
  function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return ("0" + b.toString(16)).slice(-2); }).join(""); }
  var uploadMissed = null;   /* a resume picked for this application that the extension could not read */
  /* Up to 2 MB the file itself is kept; 2-5 MB it is still sent, but only for its text: the server reads it,
     compares it with the base resume and keeps the text and fingerprint, not the file. Over 5 MB it cannot ride in
     the browser's snapshot store, so the person is told at once, beside the box, while they can still act. */
  var RESUME_READ_MAX = 5 * 1024 * 1024;
  function handleResumeFile(file, inp) {
    if (!file) return;
    var nm = String(file.name || "").slice(0, 120);
    if (file.size > RESUME_READ_MAX) {
      uploadMissed = { name: nm, why: "over 5 MB" };
      resumeNote(inp, "This resume is too large to compare",
        "<b>" + escT(nm) + "</b> is " + (file.size / 1048576).toFixed(1) + " MB. Y-Axis reads files up to 5 MB, so it can't be compared with the base resume. A smaller PDF or the Word version can be.");
      return;
    }
    uploadMissed = null;
    file.arrayBuffer().then(function (buf) { return crypto.subtle.digest("SHA-256", buf); }).then(function (h) {
      var info = { name: file.name, sha256: hex(h), size: file.size };
      send({ type: "resumeSeen", name: info.name, sha256: info.sha256, size: info.size });
      chrome.runtime.sendMessage({ type: "wantResumeCopy" }, function (r) {
        if (chrome.runtime.lastError || !r) return;
        if (!r.want) {
          /* copy-keeping off for this client: only the name and fingerprint go, so nothing can be compared - said
             now, beside the box, and not discovered later on the record */
          resumeNote(inp, "This resume won't be compared",
            "Keeping a copy of resumes is off for this client, so only the file's name and fingerprint are saved. The match with the base resume can't be measured. It can be turned on in the client's profile.");
          return;
        }
        var fr = new FileReader();
        fr.onload = function () {
          send({ type: "resumeData", name: info.name, sha256: info.sha256, size: info.size, dataB64: String(fr.result).split(",")[1],
                 textOnly: file.size > 2 * 1024 * 1024 });
        };
        fr.onerror = function () { uploadMissed = { name: nm, why: "the file could not be read" }; };
        fr.readAsDataURL(file);
      });
    }).catch(function () {
      uploadMissed = { name: nm, why: "the file could not be read" };
      resumeNote(inp, "This resume couldn't be read", "The browser did not let Y-Axis read <b>" + escT(nm) + "</b>. Pick the file again, or the consultant attaches it on the application afterwards.");
    });
  }

  /* The resume a site already holds and the person picked in the form (LinkedIn Easy Apply's saved resumes, a
     career site's "use my last resume"): its file name, read from the selected card. Nothing is uploaded, so there
     is no file to fingerprint, but the name says whether it was the base resume or another one. Best effort: a
     site that shows no file name gives null, and the record then says the name was not shown. */
  var FILE_NAME = /([^\n\/\\<>:"|?*]{1,100}\.(?:pdf|docx?|rtf|odt))(?![a-z])/i;
  /* LinkedIn's saved resumes show a PDF/DOC badge, a cut name ("1-...") and the upload date, with no ".pdf" in the
     text: the full name is read from the card's own labels when it has one, else the cut name and date as shown. */
  function liResumeCard(box) {
    try {
      var t = String(box.innerText || "").replace(/\r/g, "");
      if (!/(^|\n)\s*(PDF|DOCX?|RTF)\s*(\n|$)/.test(t)) return null;
      var full = "";
      [box].concat([].slice.call(box.querySelectorAll("[aria-label],[title],input"))).forEach(function (e) {
        var v = (e.getAttribute && (e.getAttribute("aria-label") || e.getAttribute("title"))) || "";
        var m = v.match(FILE_NAME);
        if (!full && m) full = m[1].trim();
      });
      var lines = t.split("\n").map(function (x) { return x.trim(); }).filter(function (x) {
        return x && !/^(PDF|DOCX?|RTF|Download|Downloaded|Selected)$/i.test(x);
      });
      var date = (t.match(/\b\d{1,2}\/\d{1,2}\/\d{4}\b/) || [""])[0];
      var nm = full || (lines.filter(function (x) { return x !== date && !/^(last used|uploaded)/i.test(x); })[0] || "");
      if (!nm) return null;
      return { name: nm.slice(0, 120), how: "picked from the resumes saved on LinkedIn", uploadedOn: date,
               cut: !full && /(\.\.\.|\u2026)$/.test(nm) };
    } catch (e) { return null; }
  }
  /* The resume picked from LinkedIn's saved list never reaches the page as a file, so it can't be read or compared.
     Asked once per picked resume: choose the same file, say it is the base resume, or skip. It is asked when a
     different resume is picked, and again on the review step for one that was already selected, so an application
     does not go out without the question. A file chosen once is used again for the same resume in this tab. */
  var liAsked = null, liPicked = null, liFiles = {};
  /* Other sites load a new page for each step, so what was picked, asked and answered is kept for this tab and tied to
     the Apply click it belongs to. */
  var RS_KEY = "jssResume", rsFor = 0, rsSite = null, rsUp = "", rsSkip = false, rsWanted = false;
  function rsClear() { liAsked = null; liPicked = null; uploadMissed = null; rsSite = null; rsUp = ""; rsSkip = false; rsWanted = false; try { sessionStorage.removeItem(RS_KEY); } catch (e) {} }
  function rsPlain(r) { return r ? { name: r.name, how: r.how, uploadedOn: r.uploadedOn || "" } : null; }
  function rsKeep() {
    if (IS_LI || !IS_TOP || done || seenSent || !(liAsked || rsSite || rsUp || uploadMissed || rsWanted)) return;
    try { sessionStorage.setItem(RS_KEY, JSON.stringify({ at: Date.now(), job: rsFor, asked: rsPlain(liAsked), site: rsPlain(rsSite), missed: uploadMissed, up: rsUp, skip: rsSkip, wanted: rsWanted })); } catch (e) {}
  }
  function resumeFor(at) { if (IS_LI) return; if (rsFor && rsFor !== at) rsClear(); rsFor = at; }
  if (!IS_LI && IS_TOP) try {
    var rs0 = JSON.parse(sessionStorage.getItem(RS_KEY) || "null");
    if (rs0 && Date.now() - rs0.at < 1800000) { rsFor = rs0.job || 0; liAsked = rs0.asked; rsSite = rs0.site; uploadMissed = rs0.missed; rsUp = rs0.up || ""; rsSkip = !!rs0.skip; rsWanted = !!rs0.wanted; }
  } catch (e) {}
  function siteWord() {
    var h = location.hostname, w = [["linkedin", "LinkedIn"], ["indeed", "Indeed"], ["naukrigulf", "Naukrigulf"], ["naukri", "Naukri"], ["instahyre", "Instahyre"], ["wellfound", "Wellfound"], ["foundit", "foundit"], ["bayt", "Bayt"], ["gulftalent", "GulfTalent"], ["glassdoor", "Glassdoor"], ["seek", "SEEK"]];
    for (var i = 0; i < w.length; i++) if (new RegExp("(^|\\.)" + w[i][0] + "\\.", "i").test(h)) return w[i][1];
    return h.replace(/^www\./, "");
  }
  /* where the form being filled in is, on sites other than LinkedIn: a form's own address, or the window that opened
     after Apply. Nowhere else: a profile page also shows a resume, and nothing is being sent there */
  function flowScope() {
    if (CONFIRM.test(headlineText())) return null;
    if (applyFlowUrl()) return document.body;
    if (!applyAsk) return null;
    var q = document.querySelectorAll("[role=dialog],dialog[open],[class*=drawer],[class*=modal],[class*=chatbot]");
    for (var i = 0; i < q.length; i++) if (!ownUi(q[i]) && shown(q[i]) && RESUME_W.test(q[i].innerText || "")) return q[i];
    return null;
  }
  /* LinkedIn's apply window: a native <dialog> now, a role=dialog before */
  function liScope() {
    var all = deepAll("dialog, .jobs-easy-apply-modal, [role=dialog]").filter(function (d) {
      return !(d.tagName === "DIALOG" && !d.open) && !inChat(d) && !(d.closest && d.closest("[data-ys-ui]")) &&
        /\b(apply to|resume|submit application)\b/i.test(d.innerText || "");
    });
    return all[0] || null;
  }
  /* "1-..." in the list and "1-Name.pdf" on the review step are the same resume */
  function sameResume(a, b) {
    var f = function (x) { return String(x || "").toLowerCase().replace(/\s+/g, " ").trim(); };
    var x = f(a), y = f(b), cut = /(\.\.\.|…)$/;
    if (!x || !y) return false;
    if (cut.test(x)) return y.indexOf(x.replace(cut, "")) === 0;
    if (cut.test(y)) return x.indexOf(y.replace(cut, "")) === 0;
    return x === y;
  }
  function liKey(r) { return r.name + "|" + (r.uploadedOn || ""); }
  function liNewApplication() { liAsked = null; liPicked = null; uploadMissed = null; rsUp = ""; upAsked = ""; send({ type: "newApplication" }); }
  function liUse(file, r, anchor) {
    uploadMissed = null;
    resumeKeyNow(function (k) {
      if (!k) return;
      liFiles[k + "|" + liKey(r)] = file;
      if (!IS_LI && file.size <= 1048576) fileB64(file, function (b) { send({ type: "siteFilePut", key: k + "|" + siteWord() + "|" + liKey(r), name: file.name, b64: b }); });
    });
    handleResumeFile(file, anchor); rsKeep();
  }
  function liAsk(r, anchor) {
    if (rsUp && sameResume(rsUp, r.name)) { liAsked = r; return; }
    if (liAsked && (liKey(liAsked) === liKey(r) || ((!liAsked.uploadedOn || !r.uploadedOn) && sameResume(liAsked.name, r.name)))) return;
    /* another resume than the one a file was given for: that file must not be filed with this one */
    if (liAsked) send({ type: "resumeSeen", name: "", sha256: "", size: 0 });
    liAsked = r;
    uploadMissed = { name: r.name, why: "kept on " + siteWord() + ", not read" };
    rsSkip = false; rsKeep();
    resumeKeyNow(function (k) {
      if (liAsked !== r) return;
      var use = function (had) {
        uploadMissed = null; handleResumeFile(had, anchor); rsKeep();
        show("<b>Resume noted.</b> Using " + escT(had.name) + ", the file you chose earlier for " + escT(r.name) + ".", 6000, false);
      };
      var had = k && liFiles[k + "|" + liKey(r)];
      if (had) return use(had);
      if (IS_LI || !k) return liCard(r, anchor);
      /* the next application is a new page: the file chosen for this same saved resume is with the background */
      chrome.runtime.sendMessage({ type: "siteFileGet", key: k + "|" + siteWord() + "|" + liKey(r) }, function (x) {
        if (liAsked !== r) return;
        if (chrome.runtime.lastError || !x || !x.b64) return liCard(r, anchor);
        use(new File([b64ToBytes(x.b64)], x.name));
      });
    });
  }
  function liCard(r, anchor) {
    resumeNote(anchor, "Which file is this resume?",
      siteWord() + " keeps <b>" + escT(r.name) + "</b>" + (r.uploadedOn ? " (uploaded " + escT(r.uploadedOn) + ")" : "") +
      " on its own server, so Y-Axis can't read it. Choose the same file, the one you edited for this job if you changed it, and it will be compared with the job.", 180000, function (c) {
        var go = document.createElement("button"), bs = document.createElement("button");
        go.textContent = "Choose the file";
        go.style.cssText = "background:#e5232d;color:#fff;border-color:#e5232d;margin:0 8px 8px 0";
        bs.textContent = "It's the base resume";
        bs.style.cssText = "margin:0 8px 8px 0";
        var fi = document.createElement("input");
        fi.type = "file"; fi.accept = ".pdf,.doc,.docx,.rtf"; fi.style.display = "none";
        fi.onchange = function () {
          var f = fi.files && fi.files[0]; if (!f) return;
          rpClose(); liUse(f, r, anchor); trace(siteWord() + " resume chosen to match", f.name);
        };
        go.onclick = function () { fi.click(); };
        bs.onclick = function () {
          bs.disabled = true;
          chrome.runtime.sendMessage({ type: "wantBaseResume" }, function (x) {
            if (chrome.runtime.lastError || !x || !x.ok) {
              bs.textContent = "No base resume on file"; return;
            }
            uploadMissed = null; rsSkip = false; rsKeep(); rpClose(); trace(siteWord() + " resume is the base resume", r.name);
          });
        };
        var ok = c.querySelector("#ok"); if (ok) { ok.textContent = "Skip"; ok.onclick = function () { rsSkip = true; rsKeep(); rpClose(); }; c.insertBefore(go, ok); c.insertBefore(bs, ok); } else { c.appendChild(go); c.appendChild(bs); }
        c.appendChild(fi);
      });
  }
  function fileB64(file, cb) { var fr = new FileReader(); fr.onload = function () { cb(String(fr.result).split(",")[1] || ""); }; fr.readAsDataURL(file); }
  /* The same question on every other site: any saved resume the form names, picked or already selected, is asked about
     once, while the form is still open. The file uploaded in this form is already read, so it is not asked about. */
  var rsSeen = "";
  function siteResumeWatch() {
    try {
      var scope = flowScope(); if (!scope) return;
      if (RESUME_W.test(scope.innerText || "")) rsWanted = true;
      var r = siteResumeName(), k = r ? liKey(r) : "";
      if (r && k === rsSeen) {                     /* read the same twice: the page has settled */
        rsSite = r;
        if (!(rsUp && sameResume(rsUp, r.name))) liAsk(r, null);
      }
      rsSeen = k; rsKeep();
    } catch (err) {}
  }
  if (!IS_LI && IS_TOP) setInterval(siteResumeWatch, 1200);
  /* Filed, and the site never showed which resume went (Naukri sends the one on the profile): asked now, on the page. */
  function resumeAfter(m) {
    if (rsSkip) return;
    var g = m.gap || {}, x = { name: "" };
    resumeNote(null, "Which resume went?", escT(g.ask || ("Filed. " + (g.site || "This site") + " did not show which resume was sent.")), 180000, function (c) {
      var go = document.createElement("button"), bs = document.createElement("button"), fi = document.createElement("input"), p = c.querySelector("p");
      go.textContent = "Choose the file"; go.style.cssText = "background:#e5232d;color:#fff;border-color:#e5232d;margin:0 8px 8px 0";
      bs.textContent = "It's the base resume"; bs.style.cssText = "margin:0 8px 8px 0";
      fi.type = "file"; fi.accept = ".pdf,.doc,.docx,.rtf"; fi.style.display = "none";
      var tell = function (mode, resume) {
        go.disabled = bs.disabled = true;
        chrome.runtime.sendMessage({ type: "captureResume", captureId: m.captureId, mode: mode, resume: resume || null }, function (r) {
          if (!chrome.runtime.lastError && r && r.ok) { rpClose(); show("<b>Resume saved</b> on this application.", 6000, false); return; }
          go.disabled = bs.disabled = false; p.textContent = (r && r.error) || "That could not be saved. Try again.";
        });
      };
      fi.onchange = function () {
        var f = fi.files && fi.files[0]; if (!f) return;
        if (f.size > RESUME_READ_MAX) { p.textContent = "That file is over 5 MB. Choose a smaller PDF or the Word version."; return; }
        fileB64(f, function (b) { tell("upload", { name: f.name, dataB64: b }); });
      };
      go.onclick = function () { fi.click(); };
      bs.onclick = function () { tell("base"); };
      var ok = c.querySelector("#ok"); ok.textContent = "Skip"; c.insertBefore(go, ok); c.insertBefore(bs, ok); c.appendChild(fi);
    });
  }
  function liResumeWatch(byHand) {
    if (!IS_LI || !IS_TOP) return;
    try {
      var scope = liScope(); if (!scope) return;
      var r = siteResumeName(); if (!r) return;
      if (r.review) return liAsk(r, scope);
      /* the picker: what LinkedIn selected by itself is only noted; a pick by the person is asked about */
      var k = liKey(r), was = liPicked;
      liPicked = k;
      if (byHand || (was && was !== k)) liAsk(r, r.el || scope);
    } catch (err) {}
  }
  document.addEventListener("change", function (e) {
    var t = evTarget(e);
    if (IS_LI && t && t.type === "radio") setTimeout(function () {
      var r = siteResumeName();
      if (r && r.el && r.el.contains(t)) liResumeWatch(true);
    }, 250);
  }, true);
  if (IS_LI && IS_TOP) setInterval(function () { liResumeWatch(false); }, 1200);
  /* one line at a time: with the lines run together the name swallowed the hint and the badge before it
     ("DOC, DOCX, or PDF format that is less than 2MB PDF 1-Name.pdf") */
  function fileNameIn(raw) {
    var lines = String(raw || "").split(/[\r\n]+/);
    for (var i = 0; i < lines.length; i++) {
      var m = lines[i].replace(/\s+/g, " ").trim().match(/([^\n\/\\<>:"|?*]{1,100}\.(?:pdf|docx?|rtf|odt))(?![a-z])/i);
      if (m && !/(\s|\(|:|,|\/)\.(pdf|docx?|rtf|odt)$/i.test(m[1]) && !/\b(formats?|file types?|accepted|supported|drag|max(imum)?|less than)\b/i.test(m[1])) return m[1].replace(/^(?:PDF|DOCX?|RTF)\s+/, "").replace(/^Download\s+(?=\S)/, "").trim().slice(0, 120);
    }
    return "";
  }
  function siteResumeName() {
    try {
      var scope = (IS_LI ? liScope() : flowScope()) || document.querySelector(".jobs-easy-apply-modal, [role=dialog]") || document;
      if (IS_LI) {
        /* class names on LinkedIn are scrambled: from the selected circle, up to the first box that reads as a
           resume, and never as far as a box that holds a second circle */
        var on = scope.querySelectorAll("input[type=radio]:checked, [role=radio][aria-checked='true']");
        for (var q = 0; q < on.length; q++) {
          for (var bx = on[q], u = 0; bx && bx !== scope && u < 9; bx = bx.parentElement, u++) {
            if (bx.querySelectorAll("input[type=radio],[role=radio]").length > 1) break;
            var c1 = liResumeCard(bx), n1 = c1 ? "" : fileNameIn(bx.innerText);
            if (c1) { c1.el = bx; return c1; }
            if (n1) return { name: n1, how: "picked from the resumes saved on LinkedIn", el: bx };
          }
        }
      }
      var picked = scope.querySelectorAll("input[type=radio]:checked, [aria-checked='true'], [aria-selected='true'], [class*='--selected'], [class*='is-selected']");
      for (var i = 0; i < picked.length; i++) {
        var box = picked[i].closest("label, li, [class*='card'], [class*='document']") || picked[i];
        var t = String(box.innerText || "").replace(/\s+/g, " ");
        if (t.length > 500) continue;
        var m = fileNameIn(box.innerText);
        if (m) return { name: m, how: "selected in the form", el: box };
        var card = liResumeCard(box);
        if (card) return card;
      }
      /* a review step that lists one resume under a Resume heading */
      var names = {};
      var heads = scope.querySelectorAll("h2, h3, h4, legend, [class*='header'], [class*='title']");
      for (var h = 0; h < heads.length; h++) {
        var ht = String(heads[h].innerText || "").trim();
        if (!/^(your |my |attached )?(resume|r\u00e9sum\u00e9|cv|resume ?\/ ?cv|cv ?\/ ?resume|curriculum vitae|(dein |ihr )?lebenslauf|mon cv|votre cv|ansioluettelo|\u5c65\u6b74\u66f8)$/i.test(ht)) continue;
        var sec = heads[h].parentElement;
        for (var up = 0; up < 2 && sec && String(sec.innerText || "").length < 120; up++) sec = sec.parentElement;
        var st = sec ? String(sec.innerText || "").replace(ht, " ").slice(0, 600) : "";
        /* a list to choose from is not a review: its first name is not the picked one */
        if (sec && sec.querySelectorAll("input[type=radio],[role=radio]").length > 1) continue;
        var mm = fileNameIn(st);
        if (mm) names[mm] = 1;
      }
      var list = Object.keys(names);
      if (list.length === 1) return { name: list[0].slice(0, 120), how: "shown on the review step", review: true };
      /* a form that names one document only, whatever its layout, is showing the resume it will send */
      if (!IS_LI && !list.length && flowScope()) {
        var one = {};
        String(flowScope().innerText || "").split(/[\r\n]+/).forEach(function (ln) { var f1 = ln.length < 200 && !/cover.?letter/i.test(ln) && fileNameIn(ln); if (f1) one[f1] = 1; });
        var only = Object.keys(one);
        if (only.length === 1) return { name: only[0], how: "shown in the form" };
      }
    } catch (e) {}
    return null;
  }
  /* Asked every time a person puts a resume in a form, on every site: is this the one for this job? The box names the
     file and says whether it is the base resume. A file the extension itself put in was already chosen, so it is not
     asked about. A form inside a frame (many career pages) asks through the page around it. */
  var ownPut = false, upAsked = "", upAt = 0;
  function askUpload(file, inp) {
    var key = file.name + "|" + file.size + "|" + file.lastModified;
    if (key === upAsked) return;
    upAsked = key; upAt = Date.now();
    file.arrayBuffer().then(function (buf) { return crypto.subtle.digest("SHA-256", buf); }).then(function (h) {
      if (upAsked !== key) return;
      chrome.runtime.sendMessage({ type: "resumePicked", name: file.name, sha256: hex(h), frame: !IS_TOP }, function (r) {
        if (chrome.runtime.lastError || !IS_TOP || uploadMissed) return;
        uploadCard(file.name, (r && r.base) || "", inp);
      });
    }).catch(function () {});
  }
  function uploadCard(name, base, inp) {
    var what = base === "same" ? "It is the same file as the base resume. If it was meant to be changed for this job, choose the changed one."
      : base === "different" ? "It is a different file from the base resume. It will be compared with this job."
      : "It will be saved with this application.";
    resumeNote(inp && inp.isConnected ? inp : null, "Is this the resume for this job?", "<b>" + escT(name) + "</b><br>" + what, 120000, function (c) {
      var ok = c.querySelector("#ok"), other = document.createElement("button");
      ok.textContent = "Yes, this one";
      ok.style.cssText = "background:#e5232d;color:#fff;border-color:#e5232d;margin:0 8px 0 0";
      other.textContent = "Choose another";
      other.onclick = function () {
        upAsked = "";
        /* some sites swap the upload box for a new one once a file is in it */
        var box = inp && inp.isConnected ? inp : [].slice.call(document.querySelectorAll("input[type=file]")).filter(wantsResume)[0];
        if (box) { rpClose(); try { box.click(); } catch (e) {} return; }
        c.querySelector("p").textContent = "Remove the file on the form and upload the right one. It will be asked about again.";
        other.remove(); ok.textContent = "OK";
      };
      c.appendChild(other);
    });
  }
  function onFilePicked(e) {
    var mine = ownPut;
    var t = evTarget(e);
    if (!(t && t.type === "file" && t.files && t.files[0])) return;
    /* a cover letter, photo or certificate added after the resume was filed as the resume */
    if (otherPaper(t)) { trace("not the resume", t.files[0].name); return; }
    rsUp = String(t.files[0].name || ""); rsSkip = false;
    handleResumeFile(t.files[0], t); rsKeep();
    if (!mine && jobContext()) askUpload(t.files[0], t);
  }
  function otherPaper(inp) {
    if (/^(image|video|audio)\//.test(inp.files[0].type || "")) return true;
    if (wantsResume(inp)) { var own = (inp.name || "") + " " + (inp.id || "") + " " + (inp.getAttribute("aria-label") || ""); if (!OTHER_PAPER.test(own.replace(/[_-]+/g, " "))) return false; }
    var w = [inp.name, inp.id, inp.getAttribute("aria-label")];
    try { if (inp.labels && inp.labels[0]) w.push(inp.labels[0].innerText); } catch (e) {}
    for (var b = inp.parentElement, u = 0; b && u < 4; b = b.parentElement, u++) {
      var bt = String(b.innerText || "").trim();
      if (b.querySelectorAll("input[type=file]").length > 1 || bt.length > 200) break;
      if (bt) w.push(bt);
    }
    w = w.join(" ").replace(/[_-]+/g, " ");
    return OTHER_PAPER.test(w) && !RESUME_W.test(w);
  }
  var OTHER_PAPER = /cover ?letter|motivation letter|photo|avatar|passport|certificat|transcript|diploma|portfolio|visa copy|id (card|proof)|anschreiben|motivationsschreiben|motivatiebrief|personligt brev|hakemuskirje|lettre de motivation|zeugnis|lettera di presentazione/i;
  document.addEventListener("change", onFilePicked, true);
  /* a custom widget can set the file and fire only input; listening to both means the resume is read either way */
  document.addEventListener("input", onFilePicked, true);

  /* A form that asks for a resume gets the client's base resume, put in the field by the extension itself.
     Only when the field is empty, only once per field, and only when the form actually asks for a resume or CV:
     filling a file input nobody asked about would be worse than leaving it. */
  var basePut = {};
  /* A file input is identified by what it is (name, id, accept, its label), never by its position in the document:
     a React re-render or a validation error that clears the field renumbers the inputs, and the index-keyed memory
     then thought the field had already been filled and never put the resume in again. */
  function inputKey(inp) {
    var bits = [inp.getAttribute("name") || "", inp.id || "", inp.getAttribute("accept") || "", inp.getAttribute("aria-label") || ""];
    try { if (inp.labels && inp.labels[0]) bits.push(String(inp.labels[0].innerText || "").slice(0, 60)); } catch (e) {}
    return bits.join("|").toLowerCase().replace(/\s+/g, " ").trim() || "file-input";
  }
  var resumeProblem = "";      // said on the panel, not only in a log line nobody reads
  function wantsResume(inp) {
    var acc = (inp.getAttribute("accept") || "").toLowerCase();
    var t = (acc + " " + (inp.name || "") + " " + (inp.id || "") + " " + (inp.getAttribute("aria-label") || "")).toLowerCase();
    if (/resume|cv\b|curriculum|lebenslauf/.test(t) || RESUME_W.test(t)) return true;
    if (/attach/.test(t) && /pdf|msword|officedocument|docx?|rtf|txt/.test(acc)) return true;   // "Attach" + a document type
    var lab = "";
    try { if (inp.labels && inp.labels[0]) lab = inp.labels[0].innerText || ""; } catch (e) {}
    return RESUME_W.test(lab);
  }
  function b64ToBytes(b64) {
    var bin = atob(b64), n = bin.length, out = new Uint8Array(n);
    for (var i = 0; i < n; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function offerBaseResume() {
    if (!IS_TOP || !jobContext()) return;
    var inputs = document.querySelectorAll('input[type=file]');
    for (var i = 0; i < inputs.length; i++) {
      var inp = inputs[i];
      if (!boxShown(inp) || !wantsResume(inp)) continue;
      if (inp.files && inp.files.length) continue;         /* the person already chose one: never overwrite */
      var k = inputKey(inp);
      if (basePut[k]) continue;
      basePut[k] = 1;
      try {
        chrome.runtime.sendMessage({ type: "wantBaseResume" }, function (r) {
          if (chrome.runtime.lastError || !r || !r.ok || !r.b64) return;
          try {
            var bytes = b64ToBytes(r.b64);
            var file = new File([bytes], r.name, { type: "application/pdf" });
            var dt = new DataTransfer();
            dt.items.add(file);
            inp.files = dt.files;
            ownPut = true;
            try { inp.dispatchEvent(new Event("input", { bubbles: true })); inp.dispatchEvent(new Event("change", { bubbles: true })); } finally { ownPut = false; }
            trace("put the base resume in the form", r.name);
          } catch (e) {
            basePut[k] = 0;
            resumeProblem = "The base resume could not be put into this site's upload box (it is a custom widget). Attach it yourself, or record which resume went in the extension.";
            trace("could not put the base resume in the form", String(e.message || e));
          }
        });
      } catch (e) { basePut[k] = 0; }
    }
  }
  /* One prompt per site, wherever a form asks for a resume: use the base resume on file, choose a different one, or
     skip. The answer is remembered for the site, so the person is asked once and not on every application. */
  /* Remembered per CLIENT and site (item 9): "resumeChoice:<clientId>|<host>". A per-site key let one client's Skip
     decide for the next client applied for on the same site. The key comes from the background (which client this
     tab is filed under); with no client known nothing is remembered. Old per-site keys are ignored - asking again is
     the safe answer. */
  var RESUME_MEM = "";
  var resumePromptUp = false;
  function resumeKeyNow(cb) {
    try {
      chrome.runtime.sendMessage({ type: "resumeKey", host: location.hostname }, function (r) {
        if (chrome.runtime.lastError) { RESUME_MEM = ""; cb(""); return; }
        RESUME_MEM = (r && r.key) || ""; cb(RESUME_MEM);
      });
    } catch (e) { RESUME_MEM = ""; cb(""); }
  }
  function resumeChoice(cb) {
    resumeKeyNow(function (k) {
      if (!k) { cb(null); return; }
      try { chrome.storage.local.get([k], function (o) { cb((o || {})[k] || null); }); } catch (e) { cb(null); }
    });
  }
  function rememberResumeChoice(v) {
    if (!RESUME_MEM) return;              /* no client known: nothing to remember it against */
    try { var o = {}; o[RESUME_MEM] = { choice: v, at: Date.now() }; chrome.storage.local.set(o); } catch (e) {}
  }
  /* the box itself is often hidden behind the site's own Upload button */
  function boxShown(inp) {
    for (var e = inp, i = 0; e && i < 4; e = e.parentElement, i++) if (e.offsetParent && e.offsetHeight > 8) return true;
    return false;
  }
  function resumeInputsWaiting() {
    var out = [], inputs = document.querySelectorAll('input[type=file]');
    for (var i = 0; i < inputs.length; i++) {
      var inp = inputs[i];
      if (boxShown(inp) && wantsResume(inp) && !(inp.files && inp.files.length)) out.push(inp);
    }
    return out;
  }
  function askResumeOnce() {
    if (!IS_TOP || resumePromptUp || !jobContext()) return;
    if (rsUp && uploadPending()) return;
    if (!IS_LI && (rsSite || siteResumeName())) return;      // a saved resume is already picked: that one is asked about
    if (rpDismissed && rpDismissed === location.href.split("#")[0]) return;   /* closed for now on this page */
    var waiting = resumeInputsWaiting();
    if (!waiting.length) return;
    resumeChoice(function (ch) {
      if (ch && ch.choice === "skip") return;                          /* decided for this site */
      if (ch && ch.choice === "base") { offerBaseResume(); return; }   /* decided for this site */
      /* nothing remembered in this browser: ask the server what this client decided for this site before asking the
         person again, because the prompt tells them it is remembered */
      try {
        chrome.runtime.sendMessage({ type: "resumeMemory", host: location.hostname }, function (r) {
          if (chrome.runtime.lastError) { paintResumePrompt(waiting[0]); return; }
          var mem = r && r.remembered;
          if (mem && (mem.skipped || mem.choice === "skip")) { rememberResumeChoice("skip"); return; }
          if (mem && (mem.sha256 || mem.name)) {
            if (RESUME_MEM) { var o = {}; o[RESUME_MEM] = { choice: "base", at: Date.now(), fromServer: true }; try { chrome.storage.local.set(o); } catch (e) {} }
            offerBaseResume();
            return;
          }
          paintResumePrompt(waiting[0]);
        });
      } catch (e) { paintResumePrompt(waiting[0]); }
    });
  }
  /* The resume question sits beside the upload box it is about, in the Y-Axis look, not in the notice corner: the
     person is looking at that box when the question matters. It follows the box when the page scrolls, and falls
     back to the bottom-left corner when the box cannot be measured. */
  var rpHost = null, rpRoot = null, rpTimer = 0;
  function rpAnchor(inp) {
    var el = inp;
    try {
      var r0 = inp.getBoundingClientRect();
      if (r0.width < 40 || r0.height < 16) el = inp.closest("label, [class*='upload'], [class*='Upload'], [class*='resume'], [class*='Resume']") || inp.parentElement || inp;
    } catch (e) {}
    return el;
  }
  function rpPlace(inp) {
    if (!rpHost) return;
    var W = window.innerWidth || 800, H = window.innerHeight || 600, cw = Math.min(360, W - 24), ch = rpHost.offsetHeight || 190;
    /* a question about the whole form sits in the top right corner: beside the resume it covered the site's own
       Continue button */
    if (!inp) { rpHost.style.left = Math.round(W - cw - 18) + "px"; rpHost.style.top = "18px"; rpHost.style.width = cw + "px"; rpHost.setAttribute("data-side", "corner"); return; }
    var left = 18, top = H - ch - 64, side = "corner";
    try {
      var r = rpAnchor(inp).getBoundingClientRect();
      if (r.width > 0 && r.bottom > 0 && r.top < H) {
        side = "below";
        left = Math.min(Math.max(12, r.left), W - cw - 12);
        top = r.bottom + 10;
        if (top + ch > H - 12) { top = r.top - ch - 10; side = "above"; }
        if (top < 12) { top = Math.min(H - ch - 12, Math.max(12, r.top)); left = Math.min(W - cw - 12, r.right + 12); side = "beside"; }
      }
    } catch (e) {}
    rpHost.style.left = Math.round(left) + "px";
    rpHost.style.top = Math.round(Math.max(12, top)) + "px";
    rpHost.style.width = cw + "px";
    rpHost.setAttribute("data-side", side);
  }
  function rpClose() {
    resumePromptUp = false;
    if (rpTimer) { clearInterval(rpTimer); rpTimer = 0; }
    window.removeEventListener("scroll", rpOnMove, true);
    window.removeEventListener("resize", rpOnMove, true);
    if (rpHost) { try { rpHost.remove(); } catch (e) {} }
    rpHost = rpRoot = null;
  }
  var rpInp = null, rpDismissed = "";
  /* a short notice beside the upload box: what went wrong with the file just picked, in words, with one button */
  function resumeNote(inp, title, html, keepMs, addButtons) {
    try {
      if (!IS_TOP || (inp && !inp.isConnected)) return;
      if (rpHost) rpClose();
      rpInp = inp;
      rpHost = document.createElement("div"); rpHost.setAttribute("data-ys-ui", "1");
      rpHost.style.cssText = "all:initial;position:fixed;z-index:2147483647;display:block;left:18px;top:18px;width:340px;";
      rpRoot = rpHost.attachShadow({ mode: "closed" });
      rpRoot.innerHTML = '<style>:host{all:initial}'
        + '.c{font:13.5px/1.5 Mulish,"Segoe UI",system-ui,sans-serif;color:#16181d;background:#fff;border:1px solid #f3d9a4;border-radius:16px;box-shadow:0 18px 40px rgba(22,24,29,.18);padding:14px 16px 12px;position:relative;overflow:hidden}'
        + '.c:before{content:"";position:absolute;left:0;top:0;right:0;height:3px;background:#e0a106}'
        + '.k{font:800 10.5px/1 Mulish,system-ui,sans-serif;letter-spacing:.12em;color:#a86b00;text-transform:uppercase}'
        + '.ti{font:800 15px/1.25 Mulish,system-ui,sans-serif;margin:4px 0 6px}'
        + 'p{margin:0 0 10px;color:#4a4f58;font-size:13px}'
        + 'button{font:700 13px/1 Mulish,system-ui,sans-serif;border-radius:999px;padding:9px 16px;cursor:pointer;border:1px solid #d9dce2;background:#fff;color:#16181d}'
        + '</style><div class="c" role="alert"><div class="k">Y-Axis &middot; Resume</div><div class="ti">' + escT(title) + '</div><p>' + html + '</p><button id="ok">OK</button></div>';
      /* behind a modal window everything outside it is dead to clicks: the card then goes inside it */
      var modal = null; try { modal = inp && inp.closest("dialog:modal"); } catch (e) {}
      (modal || document.documentElement).appendChild(rpHost);
      rpPlace(inp);
      window.addEventListener("scroll", rpOnMove, true);
      window.addEventListener("resize", rpOnMove, true);
      rpRoot.getElementById("ok").onclick = function () { rpClose(); };
      if (addButtons) addButtons(rpRoot.querySelector(".c"));
      var mine = rpHost; setTimeout(function () { if (rpHost === mine) rpClose(); }, keepMs || 20000);
      trace("resume note: " + title, location.hostname);
    } catch (e) {}
  }
  function rpOnMove() { if (rpHost) rpPlace(rpInp); }
  function uploadPending() { return !!upAsked && Date.now() - upAt < 600000; }
  function paintResumePrompt(inp) {
    if ((inp.files && inp.files.length) || (rsUp && uploadPending())) return;
    if (rpHost) rpClose();
    resumePromptUp = true;
    rpInp = inp;
    rpHost = document.createElement("div"); rpHost.setAttribute("data-ys-ui", "1");
    rpHost.style.cssText = "all:initial;position:fixed;z-index:2147483647;display:block;left:18px;top:18px;width:340px;";
    rpRoot = rpHost.attachShadow({ mode: "closed" });
    var site = String(location.hostname || "").replace(/^www\./, "");
    rpRoot.innerHTML = '<style>'
      + ':host{all:initial}'
      + '.c{font:13.5px/1.5 Mulish,"Segoe UI",system-ui,sans-serif;color:#16181d;background:#fff;border:1px solid #e6e8ec;border-radius:16px;'
      + 'box-shadow:0 18px 40px rgba(22,24,29,.18),0 2px 6px rgba(22,24,29,.08);padding:14px 16px 12px;position:relative;overflow:hidden}'
      + '.c:before{content:"";position:absolute;left:0;top:0;right:0;height:3px;background:linear-gradient(90deg,#e3262f,#f0644a)}'
      + '.hd{display:flex;align-items:center;gap:9px;margin-bottom:6px}'
      + '.ic{width:30px;height:30px;border-radius:10px;background:#fdecec;color:#e3262f;display:grid;place-items:center;flex:none}'
      + '.ic svg{width:16px;height:16px}'
      + '.k{font:800 10.5px/1 Mulish,system-ui,sans-serif;letter-spacing:.12em;color:#b8202a;text-transform:uppercase}'
      + '.ti{font:800 15px/1.25 Mulish,system-ui,sans-serif;margin-top:3px}'
      + '.x{position:absolute;right:10px;top:10px;border:0;background:transparent;color:#8a8f98;font-size:18px;line-height:1;cursor:pointer;padding:4px}'
      + 'p{margin:4px 0 10px;color:#4a4f58;font-size:13px}'
      + '.b{display:flex;flex-direction:column;gap:7px}'
      + 'button.p,button.s{font:700 13px/1 Mulish,system-ui,sans-serif;border-radius:999px;padding:10px 14px;cursor:pointer;text-align:center}'
      + 'button.p{border:0;color:#fff;background:linear-gradient(100deg,#e3262f,#f0644a);box-shadow:0 6px 14px rgba(227,38,47,.25)}'
      + 'button.s{border:1px solid #d9dce2;background:#fff;color:#16181d}'
      + 'button.p:hover{filter:brightness(.95)}button.s:hover{background:#f5f6f8}'
      + '.f{display:flex;justify-content:space-between;align-items:center;margin-top:9px;font-size:11.5px;color:#8a8f98}'
      + '.f a{color:#6a6f78;text-decoration:underline;cursor:pointer;white-space:nowrap;margin-left:10px}'
      + '</style>'
      + '<div class="c" role="dialog" aria-label="Which resume for this application">'
      + '<button class="x" id="rx" title="Ask me later" aria-label="Close">&times;</button>'
      + '<div class="hd"><span class="ic"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg></span>'
      + '<div><div class="k">Y-Axis &middot; Resume</div><div class="ti">Which resume for this application?</div></div></div>'
      + '<p>This form asks for a resume.</p>'
      + '<div class="b"><button class="p" id="rbase">Use the base resume on file</button>'
      + '<button class="s" id="rupl">Upload a tailored one</button></div>'
      + '<div class="f"><span>' + (RESUME_MEM ? 'Asked once for this client on ' + escT(site) : 'No client picked: not remembered') + '</span><a id="rskip">Skip for this site</a></div>'
      + '</div>';
    document.documentElement.appendChild(rpHost);
    rpPlace(inp);
    window.addEventListener("scroll", rpOnMove, true);
    window.addEventListener("resize", rpOnMove, true);
    rpTimer = setInterval(function () { if (!document.contains(inp) || (inp.files && inp.files.length)) { rpClose(); return; } rpPlace(inp); }, 800);
    reportBlocked("resume-choice");
    rpRoot.getElementById("rbase").onclick = function () { reportBlocked(""); rememberResumeChoice("base"); rpClose(); offerBaseResume(); trace("resume prompt: base resume chosen", location.hostname); };
    rpRoot.getElementById("rupl").onclick = function () { reportBlocked(""); rememberResumeChoice("upload"); rpClose(); try { inp.click(); } catch (e) {} trace("resume prompt: choosing a file", location.hostname); };
    rpRoot.getElementById("rskip").onclick = function () { reportBlocked(""); rememberResumeChoice("skip"); rpClose(); trace("resume prompt: skipped for this site", location.hostname); };
    /* closing is "not now": nothing is remembered, and the question comes back on the next form that asks */
    rpRoot.getElementById("rx").onclick = function () { reportBlocked(""); rpDismissed = location.href.split("#")[0]; rpClose(); trace("resume prompt: closed for now", location.hostname); };
  }


  /* the person's choice for this site is the trigger: the popup records "use your base resume" and then asks this
     page to put it in the field. Nothing is filled unbidden. */
  chrome.runtime.onMessage.addListener(function (m, sender, respond) {
    if (m && m.type === "useBaseResume") {
      try {
        chrome.runtime.sendMessage({ type: "wantBaseResume" }, function (r) {
          if (chrome.runtime.lastError || !r || !r.ok || !r.b64) { if (respond) respond({ ok: false }); return; }
          var done = false;
          var inputs = document.querySelectorAll('input[type=file]');
          for (var i = 0; i < inputs.length; i++) {
            var inp = inputs[i];
            if (!boxShown(inp) || !wantsResume(inp)) continue;
            if (inp.files && inp.files.length) continue;
            try {
              var file = new File([b64ToBytes(r.b64)], r.name, { type: "application/pdf" });
              var dt = new DataTransfer();
              dt.items.add(file);
              inp.files = dt.files;
              ownPut = true;
              try { inp.dispatchEvent(new Event("input", { bubbles: true })); inp.dispatchEvent(new Event("change", { bubbles: true })); } finally { ownPut = false; }
              done = true;
              trace("put the base resume in the form", r.name);
            } catch (e) { trace("could not put the base resume in the form", String(e.message || e)); }
          }
          if (respond) respond({ ok: done, name: r.name });
        });
      } catch (e) { if (respond) respond({ ok: false }); }
      return true;
    }
  });

  /* 3. a submit. Fires before the page navigates, so the answers are saved first. */
  /* appLike: the form carries an applicant identity (email/phone) or a resume, and the button is
     not a step/search button. Only such a submit may later be filed as "Submit clicked, unconfirmed". */
  var STEP_BTN = /^(next|continue|save|save (and|&) continue|search|find|filter|review|back|discard|cancel|close|dismiss|remove|delete|withdraw|sign in|log ?in|subscribe|upload|weiter|zur\u00fcck|speichern|abbrechen|suchen|volgende|vorige|terug|opslaan|annuleren|zoeken|n\u00e4sta|tillbaka|spara|avbryt|seuraava|takaisin|tallenna|suivant|retour|enregistrer|annuler|rechercher|avanti|indietro|salva|annulla)\b/i;
  /* #20: the button that OPENS an application. Never a submit intent, whatever else is on the page. */
  var APPLY_BTN = /^(easy apply|apply|apply now|quick apply|1-click apply|one[- ]click apply|apply (for|to) (this |the )?(job|position|role)( online)?|apply (with|on) indeed|apply online|i['\u2019]?m interested|apply on company (site|website)|apply (?:here|directly|today|on(?:line| (?:the )?(?:website|site)))|apply (?:for|to) (?:this |the )?(?:job|position|role|vacancy)(?: online| now)?|(?:jetzt |online |direkt |hier |schnell |einfach )?bewerben|schnellbewerbung|expressbewerbung|zur bewerbung|(?:jetzt )?auf (?:diese )?(?:stelle|job) bewerben|(?:direct |nu |online )?solliciteren|solliciteer(?: nu| direct| hier| op deze vacature)?|ans\u00f6k(?: nu| h\u00e4r| direkt)?|ans\u00f6k om jobbet|s\u00f6k (?:jobbet|tj\u00e4nsten)|hae(?: nyt| paikkaa| ty\u00f6paikkaa| t\u00e4h\u00e4n ty\u00f6h\u00f6n)?|j\u00e4t\u00e4 hakemus|t\u00e4yt\u00e4 hakemus|(?:je )?postule[rz]?(?: maintenant| en ligne| ici| \u00e0 cette offre)?|candidature simplifi\u00e9e|candidati(?: ora| subito| qui)?|(?:\u4eca\u3059\u3050|\u3053\u306e\u6c42\u4eba\u306b|\u3053\u306e\u4ed5\u4e8b\u306b)?\u5fdc\u52df(?:\u3059\u308b|\u753b\u9762\u3078(?:\u9032\u3080)?|\u30d5\u30a9\u30fc\u30e0\u3078)?)$/i;
  /* (b) only a final submit-like control counts: Easy Apply's Next / Review / resume upload are steps */
  function isFinalSubmit(t) {
    t = String(t || "").replace(/\s+/g, " ").trim();
    if (!t || t.length > 40 || APPLY_BTN.test(t) || STEP_BTN.test(t)) return false;
    if (/^(?:(?:jetzt )?(?:bewerbung )?(?:absenden|abschicken|einreichen)|bewerbung (?:senden|versenden)|(?:sollicitatie )?(?:verzenden|versturen)|verstuur(?: (?:je |mijn )?sollicitatie)?|skicka(?: in)?(?: (?:din |min )?ans\u00f6kan)?|l\u00e4het\u00e4(?: hakemus)?|envoyer(?: (?:ma |la |votre )?candidature)?|soumettre(?: (?:ma |la )?candidature)?|invia(?: (?:la )?candidatura)?|(?:\u5fdc\u52df\u3092)?(?:\u9001\u4fe1|\u78ba\u5b9a)(?:\u3059\u308b)?)$/i.test(t)) return true;
    if (/\b(next|continue|review|upload|save|back|cancel|search)\b/i.test(t)) return false;
    return /^(submit\b|send( my| your)? application|finish\b|complete( your| my)? application|confirm and submit)/i.test(t);
  }
  var lastFinalSubmit = 0;
  /* LinkedIn's last step is a review: a summary and "Submit application", often with nothing left to fill in. The
     click used to count only when form boxes were in view, so those submits left no trace, and closing the tab lost
     them. On LinkedIn the button's own words, or the apply address, are enough. */
  function liSubmit(btnText) {
    if (!IS_LI) return applyFlowUrl() && isFinalSubmit(btnText);      // Indeed's review step has no boxes to fill in either
    return isFinalSubmit(btnText) && (/^submit( my| your)? application\b/i.test(String(btnText || "").trim()) || applyContext());
  }
  function intent(why, btnText) {
    /* A submit inside an apply window counts even when the job details could not be read: dropping it
       silently is how a real application goes missing with no record anywhere. */
    var inApplyWin = applyContext() || liSubmit(btnText);
    if (!jobContext() && !inApplyWin) return;   // a submit on a page that is not a job application is not an application
    var c = collect(); var b = base(); b.type = "submitIntent"; b.fields = c.fields; b.files = c.files; b.signals = signals(c); b.why = why;
    /* the last moment the form still exists: after the submit the page is replaced by the confirmation, and a rule
       asked about the resume there would be judging a page that no longer has a form on it */
    b.resumeBuiltOnSite = resumeBuiltOnSite(c);
    b.canConfirm = mayConfirmHere();       // asked now: a tab that is closed next cannot be asked later
    seenSent = false;
    var sr = siteResumeName() || rsSite;
    if (!IS_LI && sr && rsUp && sameResume(rsUp, sr.name)) sr = null;      // the file uploaded in this form, already read
    b.resumeWanted = rsWanted || RESUME_W.test(pageText().slice(0, 20000));
    b.siteResume = sr ? { name: sr.name, how: sr.how, uploadedOn: sr.uploadedOn || "" } : null;
    /* LinkedIn showed no name at all: the question is asked after filing instead of never */
    if (IS_LI && inApplyWin && !sr && !liAsked && !uploadMissed && isFinalSubmit(String(btnText || ""))) uploadMissed = { name: "", why: "LinkedIn did not show which one" };
    b.resumeUploadMissed = uploadMissed;
    /* Inside an apply window a submit click counts even with few fields read: LinkedIn's review step
       shows almost no inputs, which is why an Easy Apply submission had no fallback when the toast was
       missed and the application was lost with no record at all. */
    var inApply = applyContext() || liSubmit(btnText);
    b.appLike = (c.files.length > 0 || b.signals.emails.length > 0 || b.signals.phones.length > 0 || inApply)
      && (c.fields.length >= 3 || inApply) && !STEP_BTN.test(String(btnText || "").trim())
      && !APPLY_BTN.test(String(btnText || "").replace(/\s+/g, " ").trim());   // #20: "Apply" opens, it does not submit
    send(b);
    if (b.appLike) applyAsk = null;       // from here the background waits for the confirmation, and asks if none comes
    /* LinkedIn never reloads after Easy Apply: the confirmation is drawn on this same page, so the wait for it starts
       here, at the submit, not only after a page load */
    if (b.appLike && isFinalSubmit(String(btnText || ""))) {
      lastFinalSubmit = Date.now();
      recentIntent = true;
      setTimeout(function () { recentIntent = false; }, 180000);
      [700, 1500, 3000, 6000].forEach(function (ms) { setTimeout(checkConfirm, ms); });
    }
    /* the picture can only be taken of a tab that is on screen: say so at the one moment it matters */
    if (IS_TOP && b.appLike && !keepTabShown) {
      keepTabShown = true;
      show("<b>Keep this tab open and in front</b> until the confirmation shows. The proof picture is taken from this tab.", 9000, false);
    }
  }
  var keepTabShown = false;
  /* The site has said yes. Told to the background at once, before the wait for a good picture: that wait takes about
     three seconds on LinkedIn, and a tab closed inside it used to take the whole application with it. */
  var seenSent = false;
  function announceSeen(how, text) {
    if (seenSent || !IS_TOP) return;
    seenSent = true;
    try { sessionStorage.removeItem(RS_KEY); } catch (e) {}      // the next application in this tab starts with no resume picked
    applyAsk = null; missClear("here");
    try {
      var b = base(); b.type = "confirmSeen"; b.how = how; b.logoUrl = companyLogoUrl(b.meta.company);
      if (text && !b.meta.confirmationText) b.meta.confirmationText = String(text).replace(/\s+/g, " ").trim().slice(0, 300);
      b.shotRegion = proofRegion();
      send(b);
    } catch (e) { /* the normal capture still follows */ }
  }
  document.addEventListener("submit", function (e) {
    var sb = e.submitter; var sbt = sb ? (sb.innerText || sb.value || "") : "";
    if (isFinalSubmit(sbt)) lastFinalSubmit = Date.now();
    intent("submit event", sbt);
  }, true);
  document.addEventListener("click", function (e) {
    var el = evTarget(e).closest && evTarget(e).closest("button, input[type=submit], [role=button]");
    if (!el) return;
    /* real submit buttons inside a form are covered by the submit event; script-driven buttons
       (type=button, divs with role=button - Keka, Workday, LinkedIn Easy Apply) are not */
    if (el.closest("form") && (el.getAttribute("type") || (el.tagName === "BUTTON" ? "submit" : "")).toLowerCase() === "submit") return;
    /* LinkedIn's Review step shows few or no fields, so a submit inside the open apply window counts on its own */
    var inApplyBox = IS_LI && applyBoxes().some(function (bx) { return containsDeep(bx, el); });
    /* #20 / (b): only a final submit-like control; "Apply" / "Apply now" / "Easy Apply" and Easy Apply's Next or Review
       steps never are, however many controls the page shows */
    if (isFinalSubmit(el.innerText || el.value || "") && (visibleControls() > 3 || inApplyBox || liSubmit(el.innerText || el.value || ""))) intent("button click", el.innerText || el.value || "");
  }, true);

  /* 4. the confirmation. Page load, or a single-page app that changes in place.
     Accepted as confirmation: the wording in the title or a heading when the form is gone,
     or the wording inside a dedicated status region (alert/validation/success block), even if the
     form is still on the page (Keka keeps the form under its "already reviewing" notice). */
  function statusText() {
    var t = "";
    document.querySelectorAll("[role=alert],.alert,[id*=validation],[id*=success],[id*=confirm],[class*=success],[class*=confirm],[class*=thank],.w-form-done,[class*=form-done],[class*=form-success]").forEach(function (e) {
      if (e.offsetParent) t += " " + (e.innerText || "");
    });
    return t;
  }
  var done = false, lastAct = 0, applyClick = null, chatAnswers = [];
  /* 0. the site's own request. A 2xx to an apply endpoint is the strongest confirmation there is: the
     application reached the site's own server, whatever the page then chose to draw. net.js runs in the
     page's world and reports only method, host, path, status and ids - never a request body. */
  var netSignal = null, netSeen = 0, netWait = null;
  var NET_HOW = "the site's own success response", NET_WAIT_MS = 6000;
  /* (d) net.js puts a random per-page nonce on <html data-ys-net> before any page script runs; it is read here
     once and taken off, and a report without it (the page's own postMessage, another frame) is ignored. */
  var NET_NONCE = (function () {
    try { var de = document.documentElement, n = (de && de.getAttribute("data-ys-net")) || ""; if (n) de.removeAttribute("data-ys-net"); return n; }
    catch (e) { return ""; }
  })();
  /* a 2xx alone may be filed (as network-only, for review) only after a final submit, or after a one-click Apply
     off LinkedIn that opened no form - never after Easy Apply's Apply / Next / Review steps */
  function netOnlyMayFile() {
    if (lastFinalSubmit && Date.now() - lastFinalSubmit < 120000) return true;
    return !IS_LI && !!applyClick && Date.now() - applyClick.t < 300000 && !applyBoxes().length && visibleControls() <= 3;
  }
  window.addEventListener("message", function (e) {
    if (e.source !== window || !e.data || !e.data.__yaxNet) return;
    if (!NET_NONCE || e.data.n !== NET_NONCE) return;
    var d = e.data.ev || {};
    if (d.kind !== "apply" || !d.host) return;
    netSeen++;
    trace("network", d.method + " " + d.host + d.path + " -> " + (d.status || "no response"));
    var hot = (applyClick && Date.now() - applyClick.t < 300000) || recentIntent || Date.now() < traceUntil;
    if (!d.ok || !hot) return;
    if (!netSignal) netSignal = d;
    if (done || netWait || !mayConfirmHere()) return;
    /* #19: the site's 2xx is a HINT. Keep looking at the page for a few seconds: the page confirming makes it
       "both"; if nothing on the page confirms, it is filed as "network-only" - unconfirmed, needs review. */
    var started = Date.now();
    netWait = setInterval(function () {
      checkConfirm();
      if (done) { clearInterval(netWait); netWait = null; return; }
      if (Date.now() - started < NET_WAIT_MS) return;
      clearInterval(netWait); netWait = null;
      if (!netOnlyMayFile()) { trace("network reply not filed", "no final submit was clicked and nothing on the page confirmed"); return; }
      confirmVia(NET_HOW, "HTTP " + d.status + " to " + d.method + " " + d.path);
    }, 500);
  }, false);
  /* ---- recorder: for 90 s after an apply/submit click (also across the next page loads in this tab)
     note what the site does - clicked control, new short visible texts, address/title changes,
     buttons that change text. Never the values typed into fields. Sent only to the local server. ---- */
  var traceUntil = 0, traceN = 0, recentIntent = false, lastTitle = document.title;
  function trace(ev, d) {
    if (Date.now() > traceUntil || traceN > 60) return;
    traceN++;
    send({ type: "trace", ev: ev, d: String(d || "").replace(/\s+/g, " ").slice(0, 240), url: location.origin + location.pathname, title: document.title.slice(0, 120) });
  }
  try {
    /* every frame asks: a frame needs to know that a submit just happened in this tab before it may
       treat its own thank-you page as the confirmation of that application */
    chrome.runtime.sendMessage({ type: "traceState" }, function (r) {
      if (chrome.runtime.lastError || !r) return;
      if (IS_TOP && r.until > Date.now()) { traceUntil = r.until; trace("page loaded", "h1: " + ((document.querySelector("h1") || {}).innerText || "")); }
      if (r.recentIntent) { recentIntent = true; setTimeout(function () { recentIntent = false; }, 30000); checkConfirm(); }
    });
  } catch (e) {}
  /* a popup apply: the apply button opened this tab, so this tab is the application's own page even though
     it carries no form. Take the parent job's role and company, and let a confirmation land here. */
  try {
    chrome.runtime.sendMessage({ type: "parentJob" }, function (r) {
      if (chrome.runtime.lastError || !r || !r.job) return;
      inheritedJob = r.job; recentIntent = true;
      setTimeout(function () { recentIntent = false; }, 300000);
      trace("opened by an apply click", (r.job.role || "role not on the parent page") + " @ " + (r.job.company || "company not on the parent page") + " from " + (r.job.url || ""));
      setTimeout(checkConfirm, 1500);
    });
  } catch (e) {}
  document.addEventListener("click", function (e) {
    if (!IS_TOP) return;
    var el = evTarget(e).closest && evTarget(e).closest("button,[role=button],a,input[type=submit],input[type=button]");
    if (!el) return;
    var t = (el.innerText || el.value || "").replace(/\s+/g, " ").trim();
    if ((/apply|submit|send|finish|confirm/i.test(t) || APPLY_BTN.test(t) || isFinalSubmit(t)) && t.length < 60) {
      traceUntil = Date.now() + 90000; traceN = 0;
      send({ type: "traceStart", until: traceUntil });
      trace("clicked", el.tagName + (el.id ? "#" + el.id : "") + " ." + String(el.className || "").slice(0, 60) + ' "' + t + '"');
    } else if (Date.now() < traceUntil) trace("clicked", '"' + t.slice(0, 60) + '"');
  }, true);
  document.addEventListener("click", function () { lastAct = Date.now(); }, true);
  document.addEventListener("keydown", function () { lastAct = Date.now(); }, true);

  /* Ways a site can confirm an application (each one files the capture):
     1. a thank-you page: wording in the title/heading and the form is gone
     2. a status block on the page (alert / success / Webflow w-form-done ...)
     3. a toast or modal that appears after the person acted (Naukri "You have successfully applied",
        LinkedIn "Your application was sent", Indeed) - only NEW, short, visible text, within 3 min of a click
     4. one-click apply: the person clicks "Apply" and that button (or another) turns into "Applied" */
  /* ---- is the page ready to be photographed? ----
     A frame taken through a loading scrim, or with a promo sitting over the middle, is not proof of anything.
     LinkedIn in particular puts its own promos ("Turn your resume into a profile", Premium) over the page at
     the moment an application lands. Those are waited out, and dismissed by their own close control when they
     have one, before the picture is taken. */
  function blockingOverlay() {
    var vw = window.innerWidth || 1, vh = window.innerHeight || 1;
    var els = document.querySelectorAll('[aria-busy="true"],[class*=spinner],[class*=Spinner],[class*=loading],[class*=Loading],[class*=overlay],[class*=Overlay],[class*=scrim],[class*=backdrop]');
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      if (!e.offsetParent) continue;
      if (e.getAttribute("aria-busy") === "true") return true;
      var r = e.getBoundingClientRect();
      if (r.width >= vw * 0.5 && r.height >= vh * 0.5) return true;
    }
    return false;
  }
  var PROMO = /turn your resume into a profile|try premium|premium for free|upgrade to premium|reactivate premium|looking for talent|set your job alerts/i;
  function promoState() {
    var boxes = document.querySelectorAll('[role=dialog],[role=alertdialog],.artdeco-modal,dialog');
    var txt = "";
    for (var i = 0; i < boxes.length; i++) if (boxes[i].offsetParent) txt += " " + (boxes[i].innerText || "");
    if (!txt.trim()) return "";
    if (CONFIRM.test(txt)) return "";
    if (!PROMO.test(txt)) return "";
    var d = document.querySelector('[role=dialog],.artdeco-modal,dialog');
    if (d) {
      var x = d.querySelector('button[aria-label*="Dismiss" i],button[aria-label*="Close" i],.artdeco-modal__dismiss,button[data-test-modal-close-btn]');
      if (x) { try { x.click(); trace("dismissed a promo", (txt.trim() || "").slice(0, 60)); } catch (e) {} return "dismissed"; }
    }
    return "blocked";
  }
  /* LinkedIn also runs promos that are not in a dialog at all: a sticky panel that slides over the page and stays
     there. Looking only inside [role=dialog] missed those, so the page itself is checked for a fixed or sticky
     element that covers more than about a fifth of the screen and carries promo wording. Static sidebars do not
     count, or every LinkedIn page would look blocked. */
  function promoOverlay() {
    var vw = window.innerWidth || 1, vh = window.innerHeight || 1, area = vw * vh;
    var els = document.querySelectorAll("div,section,aside,dialog,[role=dialog],.artdeco-modal");
    for (var i = 0; i < els.length; i++) {
      var e = els[i];
      if (!e.offsetParent) continue;
      var cs;
      try { cs = getComputedStyle(e); } catch (err) { continue; }
      if (cs.position !== "fixed" && cs.position !== "sticky") continue;
      var r = e.getBoundingClientRect();
      if (r.width * r.height < area * 0.2) continue;
      var txt = e.innerText || "";
      if (!txt.trim() || CONFIRM.test(txt) || !PROMO.test(txt)) continue;
      return e;
    }
    return null;
  }
  function notReadyWhy() {
    if (blockingOverlay()) return "a loading overlay was still on the page";
    if (promoState() === "blocked") return "a promotion was covering the page";
    if (promoOverlay()) return "a promotion was sitting over the page";
    return "";
  }

  /* ---- the ask at the moment of blocking ----
     A job that cannot be taken to an application is not a failure to report later: the person is standing on the
     page, and the one step that unblocks it is theirs. So the reason is recorded on the job, the ask is put on the
     page beside it, and when they have done that step the same job carries on instead of starting over. Nothing
     here touches the page's own controls. */
  var ASKS = {
    captcha: "solve the captcha on the page",
    "sign-in": "sign in on the page",
    "account-required": "create the account this site asks for",
    "resume-choice": "choose which resume should go",
    "form-undrivable": "finish this form yourself"
  };
  var CAPTCHA_SEL = 'iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"],[class*="captcha"],[id*="captcha"],[data-sitekey]';
  var SIGNIN_TXT = /sign in to (continue|apply|your account)|log in to (continue|apply)|you (need|must) to (sign|log) in|please (sign|log) in to/i;
  var ACCOUNT_TXT = /create (an )?account|register (to|an account)|sign up to (apply|continue)|new account to apply/i;
  var APPLY_URL = /apply|application|candidate|register|postul|bewerben/i;

  function shown(el) {
    try {
      var r = el.getBoundingClientRect();
      if (!(r.width > 16 && r.height > 10)) return false;
      var st = getComputedStyle(el);
      return st.visibility !== "hidden" && st.display !== "none" && st.opacity !== "0";
    } catch (e) { return false; }
  }
  /* The "protected by reCAPTCHA" badge in the corner (reCAPTCHA v3 / invisible, and invisible hCaptcha) checks the
     visitor in the background: there is nothing for anyone to solve. Only a checkbox or a picture challenge is a
     captcha that needs the person. Treating the badge as one put "Solve the captcha" over forms with nothing to solve. */
  function quietCaptcha(el) {
    try {
      if (el.closest(".grecaptcha-badge, .grecaptcha-logo")) return true;
      var src = String(el.getAttribute("src") || "");
      if (/[?&]size=invisible\b/i.test(src)) return true;
      if (/recaptcha\/(?:api2|enterprise)\/bframe/i.test(src)) return false;   /* the picture challenge itself */
      var sized = el.closest("[data-size]");
      if (sized && /invisible/i.test(sized.getAttribute("data-size") || "")) return true;
      if (el.tagName !== "IFRAME") {
        /* a wrapper element: a captcha only if it holds a visible challenge frame, not just the badge */
        var fr = el.querySelectorAll('iframe[src*="recaptcha"],iframe[src*="hcaptcha"],iframe[src*="turnstile"]');
        if (!fr.length) return !el.hasAttribute("data-sitekey") || /invisible/i.test(el.getAttribute("data-size") || "") || el.tagName === "BUTTON" || el.tagName === "INPUT";
        for (var i = 0; i < fr.length; i++) if (shown(fr[i]) && !quietCaptcha(fr[i])) return false;
        return true;
      }
    } catch (e) {}
    return false;
  }
  function wallOnPage() {
    if (!IS_TOP) return "";
    var els = document.querySelectorAll(CAPTCHA_SEL);
    for (var i = 0; i < els.length; i++) if (shown(els[i]) && !quietCaptcha(els[i])) return "captcha";
    var t = pageText().slice(0, 20000);
    var pw = deepOne('input[type=password]');
    if (SIGNIN_TXT.test(t) && (pw || /sign-?in|log-?in/i.test(location.pathname))) return "sign-in";
    if (ACCOUNT_TXT.test(t) && APPLY_URL.test(location.pathname + location.search) && pw) return "account-required";
    return "";
  }
  var blockedNow = "", blockSent = "", wallBlocked = "";
  function reportBlocked(kind, ask) {
    var page = location.origin + location.pathname + location.search;
    var key = page + "|" + kind;
    if (kind) {
      blockedNow = kind;
      /* only a wall is cleared by the page itself: a resume choice is the person's, and it clears when they choose,
         not because no captcha is on the page */
      wallBlocked = (kind === "captcha" || kind === "sign-in" || kind === "account-required") ? kind : "";
      if (blockSent === key) return;
      blockSent = key;
    } else { blockedNow = ""; blockSent = ""; wallBlocked = ""; }
    send({ type: "jobBlocked", kind: kind, ask: ask || (ASKS[kind] || ""), url: page, title: document.title });
  }
  /* A page the catalogue refused gets its own element for the same reason the ask does: a notice in the shared slot
     is a notice another message can paint over, and then the person never learns why nothing was saved. */
  var BOARD_TITLE = /\b(jobs?|openings?|vacanc(?:y|ies)|careers?)\b/i;
  function looksLikeBoard() {
    /* One posting on the page settles it: a title that happens to contain "jobs" ("... | LinkedIn Jobs") is the
       site's name, not a listing. Without this the toast contradicted a panel that had just read the role. */
    try { if (pageCarriesOneJob()) return ""; } catch (e) {}
    if (/\/description\/?$/i.test(location.pathname) && /[?&]jobid=/i.test(location.search)) return "";      // JobsIreland: one job under a "Search Jobs" title
    var t = String(document.title || "").replace(/\s+/g, " ").trim();
    if (!BOARD_TITLE.test(t)) return "";
    var sep = /[|\u00b7\u2022]|\s[-\u2013\u2014]\s/.test(t);
    var role = /\b(advis|coach|counsel|guidance|services?|develop|pathway|relations)\b/i.test(t);
    if (role && !sep) return "";              /* "Career Coach" is a role, not a board */
    return sep ? "the page names a board, not one role" : "";
  }
  function sayNotAJob(why) {
    var old = document.getElementById("jss-notajob");
    if (old) { try { old.remove(); } catch (e) {} }
    var el = document.createElement("div");
    el.setAttribute("data-ys-ui", "1");
    el.setAttribute("id", "jss-notajob");
    el.style.cssText = "all:initial;position:fixed;z-index:2147483647;left:18px;bottom:64px;display:block;" +
      "max-height:calc(100vh - 96px);max-width:min(360px,calc(100vw - 36px));overflow-y:auto;overflow-x:hidden;";
    var r = el.attachShadow({ mode: "closed" });
    r.innerHTML = '<style>' + NOTICE_CSS + '</style><div class="b"><div class="t">NOT SAVED AS A JOB</div><div>' +
      esc1(why || "this page is not a single job") + '. It was not put on the board: a listing page or a confirmation screen ' +
      'is not a role. Open the posting itself and it will be captured.</div></div>';
    document.documentElement.appendChild(el);
    var x = r.querySelector("button.x");
    if (x) x.onclick = function () { try { el.remove(); } catch (e) {} };
    setTimeout(function () { try { el.remove(); } catch (e) {} }, 20000);
  }
  var askHost = null;
  function clearAsk() {
    if (askHost) { try { askHost.remove(); } catch (e) {} askHost = null; }
  }
  /* The needs-you panel used to be painted fresh on every load, so answering it lasted until the next reload: the
     wall is still on the page, watchWalls sees it again, and the buttons come back. Its answer is remembered per
     site and per kind, exactly like the resume prompt's, and checked before anything is painted. */
  var ASK_MEM = "askDismissed:" + location.hostname;
  function askRemembered(kind, cb) {
    try {
      chrome.storage.local.get([ASK_MEM], function (o) {
        var m = ((o || {})[ASK_MEM]) || {};
        cb(!!m[kind]);
      });
    } catch (e) { cb(false); }
  }
  function rememberAsk(kind) {
    try {
      chrome.storage.local.get([ASK_MEM], function (o) {
        var m = ((o || {})[ASK_MEM]) || {};
        m[kind] = Date.now();
        var p = {}; p[ASK_MEM] = m;
        chrome.storage.local.set(p);
        trace("ask panel: answered for this site", kind);
      });
    } catch (e) {}
  }
  function askPanel(kind) {
    clearAsk();
    askRemembered(kind, function (seen) {
      if (seen) { trace("ask panel: not asked again for this site", kind); return; }
      paintAsk(kind);
    });
  }
  function paintAsk(kind) {
    /* its own element, not the shared notice slot: a sign-in hint or a capture result arriving a second later used to
       paint over the ask, and the one thing the person needed was the thing that vanished. */
    clearAsk();
    askHost = document.createElement("div");
    askHost.setAttribute("data-ys-ui", "1");
    askHost.setAttribute("id", "jss-ask");
    askHost.style.cssText = "all:initial;position:fixed;z-index:2147483647;left:18px;bottom:64px;display:block;" +
      "max-height:calc(100vh - 96px);max-width:min(360px,calc(100vw - 36px));overflow-y:auto;overflow-x:hidden;";
    var r = askHost.attachShadow({ mode: "closed" });
    r.innerHTML = '<style>' + NOTICE_CSS + '</style><div class="b"><div class="t">NEEDS YOU</div>' +
      '<div style="font-weight:600;margin-bottom:5px">This job is waiting on you</div>' +
      '<div>' + esc1(cap1(ASKS[kind] || "finish this step")) + '. It stays on the board with that reason until it is done, then carries on from here.</div>' +
      '<button id="ysdone">I have done it, carry on</button>' +
      '<button id="ysskip">Skip for this site</button></div>';
    document.documentElement.appendChild(askHost);
    var sk = r.querySelector("#ysskip");
    if (sk) sk.onclick = function () {
      rememberAsk(kind);
      clearAsk();
      show('<div class="t">SKIPPED</div><div>This site will not ask again on this browser. The job keeps its reason on the board until it is done.</div>', 9000);
    };
    var b = r.querySelector("#ysdone");
    if (!b) return;
    b.onclick = function () {
      var still = wallOnPage();
      if (still) {
        r.querySelector(".b").innerHTML = '<div class="t">STILL WAITING</div><div>' + esc1(ASKS[still] || "finish this step") +
          ' first. The job stays where it is until then.</div>';
        return;
      }
      reportBlocked("");
      rememberAsk(kind);          /* answered once: the panel does not come back on the next load */
      clearAsk();
      show('<div class="t">CARRYING ON</div><div>That step is done. Finish the application and the proof is filed against this same job.</div>', 9000);
    };
  }
  var wallsWatched = false;
  function watchWalls() {
    if (!IS_TOP || wallsWatched) return;
    wallsWatched = true;
    var n = 0;
    var iv = setInterval(function () {
      var k = wallOnPage();
      if (k && k !== blockedNow) { reportBlocked(k); askPanel(k); }
      else if (!k && wallBlocked) {
        reportBlocked("");
        clearAsk();
        show('<div class="t">CARRYING ON</div><div>That step is done. Finish the application and the proof is filed against this same job.</div>', 8000);
      }
      if (++n > 40) clearInterval(iv);        /* about two minutes: a page left open is not watched forever */
    }, 3000);
  }

  var liConfirmedAt = 0;
  function confirmVia(how, text) {
    if (done) return;
    done = true;
    /* this submit is answered: LinkedIn's address change right after clears "done", and the same submit must not
       confirm a second time */
    if (IS_LI) { lastFinalSubmit = 0; recentIntent = false; liConfirmedAt = Date.now(); }
    announceSeen(how, text);
    /* give the site a moment to finish drawing the confirmation, then wait out anything that would ruin the
       frame: a loading scrim, or a promo over the middle. Bounded at 14 s; after that the capture is still
       filed, but the proof is marked doubtful instead of being called proof. */
    var waited = 0, why = "";
    var tick = setInterval(function () {
      why = notReadyWhy();
      waited += 600;
      if (!why || waited >= 14000) {
        clearInterval(tick);
        if (why) trace("shooting anyway", why);
        sendConfirm(how, text, why);
      }
    }, 600);
  }
  /* ---- where the confirmation appears, per site ----
     A screenshot is proof, so it has to frame the thing that says "applied", not whatever happened to be on
     screen. Each rule names the element to frame on that family of sites; the generic rule is the last resort
     for a company's own careers page. If no element can be found the frame is the viewport, and the capture
     says so rather than pretending the picture is of the confirmation. */
  var SHOT_RULES = [
    { id: "linkedin", name: "the Easy Apply window", host: /(^|\.)linkedin\.com$/i,
      sel: "[role=dialog],[role=alertdialog],.artdeco-modal,.artdeco-toast-item,dialog" },
    { id: "naukri", name: "the applied banner", host: /(^|\.)naukri(gulf)?\.com$/i,
      sel: ".apply-message,.success-message,[class*=applied],[class*=success],[role=alert]" },
    { id: "workday", name: "the confirmation panel", host: /(workday|myworkdayjobs|wd[0-9]+\.myworkday)/i,
      sel: "[data-automation-id*=confirmation],[data-automation-id*=success],[data-automation-id*=toast],h1" },
    { id: "salesforce", name: "the success toast", host: /(salesforce|force\.com|\.site\.com|sapsf)/i,
      sel: ".slds-notify,.slds-notify_toast,.slds-theme_success,[class*=toast]" },
    { id: "greenhouse", name: "the confirmation block", host: /greenhouse\.io/i,
      sel: "#application_confirmation,.application-confirmation,[class*=confirmation],h1" },
    { id: "lever", name: "the confirmation block", host: /lever\.co/i,
      sel: ".application-confirmation,[class*=confirmation],h1" },
    { id: "generic", name: "the confirmation area", host: /.*/,
      sel: "[role=alert],[class*=success],[class*=confirm],[id*=success],[id*=confirm],h1,main" }
  ];
  function shotRuleFor(host) {
    for (var i = 0; i < SHOT_RULES.length; i++) if (SHOT_RULES[i].host.test(host)) return SHOT_RULES[i];
    return SHOT_RULES[SHOT_RULES.length - 1];
  }
  /* the tightest element whose own text carries the confirmation wording, scrolled into view so a
     confirmation below the fold is inside the frame the screenshot takes */
  /* What proves the application is two things on one page: the posting's own header - role, company, where,
     pay, as the site renders them - and the site's confirmation. When both are on screen the proof is the span
     from the header to the confirmation; when the header is not there, it falls back to the confirmation alone. */
  function headerTop() {
    try {
      var cands = [].slice.call(document.querySelectorAll("h1, [class*='job-title'], [class*='jobTitle'], [data-testid*='job-title']"));
      var best = null;
      for (var i = 0; i < cands.length; i++) {
        var e = cands[i];
        if (!e.offsetParent) continue;
        var t = (e.innerText || "").replace(/\s+/g, " ").trim();
        if (!t || t.length < 3 || t.length > 160) continue;
        var r = e.getBoundingClientRect();
        if (r.top < -40) continue;
        if (!best || r.top < best.top) best = { top: r.top, el: e };
      }
      return best;
    } catch (e) { return null; }
  }
  function proofRegion() {
    var conf = shotRegion();
    if (!conf || !conf.found) return conf;
    var head = headerTop();
    if (!head) return conf;
    var vw = window.innerWidth || 1, vh = window.innerHeight || 1;
    var top = Math.max(0, Math.round(head.top) - 8);
    var bottom = Math.min(vh, conf.y + conf.h + 8);
    if (!(bottom > top + 60)) return conf;          /* no room for a meaningful span: keep the confirmation */
    return { rule: conf.rule, name: conf.name, found: true, x: 0, y: top, w: vw, h: bottom - top,
             vw: vw, vh: vh, dpr: window.devicePixelRatio || 1, text: conf.text, spansHeader: true };
  }
  function shotRegion() {
    if (!IS_TOP) return null;
    var rule = shotRuleFor(location.hostname);
    var best = null;
    try {
      /* LinkedIn's "Your application was sent" window is a fixed <dialog>, sometimes in a shadow root: neither has an
         offsetParent, so it was on screen, in the picture, and still reported as not found */
      var els = deepAll(rule.sel);
      for (var i = 0; i < els.length; i++) {
        var e = els[i];
        if (!e.offsetParent && !visibleEl(e)) continue;
        var t = (e.innerText || "").replace(/\s+/g, " ").trim();
        if (!t || t.length > 400) continue;
        if (!CONFIRM.test(t)) continue;
        if (!best || t.length < best.t.length) best = { el: e, t: t };
      }
      if (!best && confirmHint && confirmHint.el && confirmHint.el.offsetParent) best = { el: confirmHint.el, t: confirmHint.t };
      /* LinkedIn redraws the panel: the line that was found a moment ago may be a new element by now */
      if (!best && IS_LI && liConfirmedAt) { var again = tightConfirmEl(liStatusEl()); if (again) best = again; }
      if (!best) return { rule: rule.id, name: rule.name, found: false };
      try { best.el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" }); } catch (err) {}
      var r = best.el.getBoundingClientRect();
      var vw = window.innerWidth || 1, vh = window.innerHeight || 1;
      return { rule: rule.id, name: rule.name, found: true,
               x: Math.max(0, Math.round(r.left)), y: Math.max(0, Math.round(r.top)),
               w: Math.min(vw, Math.round(r.width)), h: Math.min(vh, Math.round(r.height)),
               vw: vw, vh: vh, dpr: window.devicePixelRatio || 1, text: best.t.slice(0, 120) };
    } catch (e) { return { rule: rule.id, name: rule.name, found: false }; }
  }

  /* #21/#22: on LinkedIn, ask BEFORE the shot is framed whether the signed-in account is the client's. A clear
     mismatch files nothing and says so here; no answer within 3 s and the capture goes on (the background checks
     again before captureVisibleTab). */
  function sendConfirm(how, text, blockedWhy) {
    if (!IS_TOP && !jobContext() && !recentIntent) return;
    if (!mayConfirmHere()) return;
    if (!IS_LI) return sendConfirmNow(how, text, blockedWhy);
    var meta0 = {};
    try { meta0 = extractMeta() || {}; } catch (e) {}
    var acc = String(meta0.accountName || "").trim();
    if (!acc) return sendConfirmNow(how, text, blockedWhy);    /* not read: filed, marked accountNotRead by the background */
    var answered = false;
    var go = function (r) {
      if (answered) return;
      answered = true;
      if (r && r.mismatch) {
        trace("not filed: wrong LinkedIn account", acc);
        show('<div class="t">NOT FILED</div>' + String(r.text || ""), 30000, false);
        return;
      }
      sendConfirmNow(how, text, blockedWhy);
    };
    setTimeout(function () { go(null); }, 3000);
    try {
      chrome.runtime.sendMessage({ type: "accountCheck", url: location.origin + location.pathname, meta: { accountName: acc, account: meta0.account || "" } }, function (r) {
        if (chrome.runtime.lastError) { go(null); return; }
        go(r);
      });
    } catch (e) { go(null); }
  }
  function sendConfirmNow(how, text, blockedWhy) {
    paintPill();
    var b = base(); b.type = "confirmation"; b.logoUrl = companyLogoUrl(b.meta.company); b.how = how; b.pageText = pageText().slice(0, 1500);
    b.shotRegion = proofRegion();   // the job header down to the confirmation, so the picture proves both
    if (blockedWhy) b.proofBlocked = String(blockedWhy).slice(0, 120);
    if (b.shotRegion && b.shotRegion.found === false) b.proofBlocked = (b.proofBlocked ? b.proofBlocked + "; " : "") + "no element on this page carried the confirmation wording";
    /* which signal confirmed this: the site's own 2xx, a change on the page, or both */
    if (netSignal) {
      b.net = { host: netSignal.host, path: netSignal.path, method: netSignal.method, status: netSignal.status, ids: netSignal.ids || [], at: netSignal.at };
      b.confirmedBy = (how === NET_HOW) ? "network-only" : "both";
    } else {
      b.confirmedBy = "state";
    }
    if (text && !b.meta.confirmationText) b.meta.confirmationText = text.replace(/\s+/g, " ").trim().slice(0, 300);
    var cc = collect();
    if (chatAnswers.length) cc.fields = withChat(cc.fields.concat(chatAnswers));
    b.fields = cc.fields; b.files = cc.files;
    if (resumeBuiltOnSite(cc)) b.resumeBuiltOnSite = true;
    if (cc.fields.length || cc.files.length) b.signals = signals(cc);
    send(b);
  }
  /* The element that actually carried the confirmation wording at the moment the site confirmed. Detection reads a
     dialog's combined text, which is far longer than the shot rule accepts, so without this the shot search finds
     nothing on a page that plainly says "your application was sent" and falls back to the viewport - the pre-submit
     form, presented as the confirmation. Kept as the shot's target, not as a second way to detect. */
  var confirmHint = null;
  function tightConfirmEl(root) {
    try {
      if (!root) return null;
      /* the element itself counts too: LinkedIn's status line is one small element with nothing inside it, and looking
         only inside it found nothing, so the proof was filed as "nothing carried the wording" */
      var best = null, all = [root].concat(deepAll("*", root));
      for (var i = 0; i < all.length; i++) {
        var e = all[i];
        if (!e.offsetParent) continue;
        if (e.querySelector("input,textarea,select")) continue;      // a container of fields is the form, not the wording
        var t = (e.innerText || "").replace(/\s+/g, " ").trim();
        if (!t || t.length > 2000 || !CONFIRM.test(t)) continue;
        if (!best || t.length < best.t.length) best = { el: e, t: t };
      }
      return best;
    } catch (e) { return null; }
  }
  /* LinkedIn's own "Application status - Application submitted now" line on the job panel */
  function liStatusEl() {
    var ls = deepAll("section,div,li,p,span").filter(function (e) {
      if (!e.offsetParent || inChat(e) || ownUi(e)) return false;
      var tx = String(e.innerText || "").replace(/\s+/g, " ").trim();
      return tx.length <= 160 && /\bapplication submitted\b/i.test(tx);
    });
    return ls.length ? ls[ls.length - 1] : null;
  }
  function liDialogText() {
    var t = "";
    deepAll('[role=dialog],[role=alertdialog],[role=alert],.artdeco-toast-item,.artdeco-modal,dialog').forEach(function (e) {
      if (inChat(e)) return;                       // a recruiter's message is not a confirmation
      t += " " + (e.innerText || "");
    });
    return t;
  }
  function checkConfirm() {
    if (done) return;
    if (!mayConfirmHere()) return;
    /* a frame confirms only when it is the application form itself, or when the tab just submitted */
    if (!IS_TOP && !jobContext() && !recentIntent) return;
    /* measured from the click that submitted, not from the last thing touched: an apply window left open on a review
       step confirmed on wording that was already there before anyone clicked */
    /* either click opens this check. LinkedIn changes the address a second after Submit, and that wipes applyClick:
       the window said "Your application was sent" with nobody reading it. The submit is not wiped. */
    if (IS_LI && ((applyClick && Date.now() - applyClick.t < 180000) || (lastFinalSubmit && Date.now() - lastFinalSubmit < 180000))) {
      /* the apply window itself says "Your application was sent to X" before any toast appears */
      var boxes = applyBoxes();
      for (var bi = 0; bi < boxes.length; bi++) {
        var bt = String(boxes[bi].innerText || "").replace(/\s+/g, " ").trim();
        if (bt && CONFIRM.test(bt)) { confirmHint = tightConfirmEl(boxes[bi]); return confirmVia("LinkedIn apply window", (bt.match(CONFIRM) || [""])[0]); }
      }
      var lt = liDialogText(); if (CONFIRM.test(lt)) { confirmHint = tightConfirmEl(applyBoxes()[0] || document.body); return confirmVia("LinkedIn confirmation", (lt.match(CONFIRM) || [""])[0]); }
    }
    if (IS_LI) {
      /* the current LinkedIn closes the window and writes "Application status - Application submitted now" on the job
         panel; read only within 3 minutes of a submit clicked in this page */
      /* the window's own "Your application was sent to X" makes the better picture, so it gets 2.5 s to be drawn */
      if (lastFinalSubmit && Date.now() - lastFinalSubmit < 180000) {
        var lsEl = liStatusEl();
        if (lsEl) {
          confirmHint = tightConfirmEl(lsEl);
          if (Date.now() - lastFinalSubmit > 2500) return confirmVia("LinkedIn application status", "Application submitted");
          announceSeen("LinkedIn application status", "Application submitted");
        }
      }
    }
    if (CONFIRM.test(headlineText()) && visibleControls() <= 3) return confirmVia("confirmation page");
    if (CONFIRM_PATH.test(location.pathname) && (CONFIRM.test(headlineText()) || CONFIRM.test(pageText().slice(0, 3000)))) return confirmVia("confirmation address", (headlineText().match(CONFIRM) || pageText().match(CONFIRM) || [""])[0]);
    var st = statusText();
    if (CONFIRM.test(st)) return confirmVia("status message", (st.match(CONFIRM) || [""])[0]);
    /* a button that now reads "Applied" is not proof on its own: a filter chip with that word appeared in the
       20-second window and filed a confirmed application. The site's own success wording, a confirmation address
       or a status message are the signals; the button alone is not. */
    if (recentIntent && !(IS_LI && lastFinalSubmit && Date.now() - lastFinalSubmit < 2500)) {
      /* we just came from a submit/apply in this tab: the confirmation may sit in plain text, not a heading */
      var blocks = document.querySelectorAll("p,div,span,li,section");
      for (var i = 0; i < blocks.length; i++) {
        var bl = blocks[i]; if (!bl.offsetParent || bl.children.length > 4) continue;
        if (ownUi(bl) || inLiveForm(bl)) continue;      // (e) not our own notice, not a form still being filled
        var bt = (bl.innerText || "").trim();
        if (bt.length > 8 && bt.length <= 300 && CONFIRM.test(bt)) return confirmVia("confirmation text after submit", bt);
      }
    }
  }
  /* ---- asked at the moment it is missing ----
     One box, bottom left, one entry per application. It is our own element in a shadow root, so its words are never
     read as the site's confirmation and it is hidden while a picture is taken. */
  var missBox = null, missItems = {};
  function missClear(key) {
    var it = missItems[key];
    if (it) { try { it.remove(); } catch (e) {} delete missItems[key]; }
    if (missBox && !Object.keys(missItems).length) { try { missBox.remove(); } catch (e) {} missBox = null; }
  }
  function missPaint(key, title, text, buttons) {
    if (!IS_TOP) return;
    missClear(key);
    if (!missBox || !missBox.isConnected) {
      missItems = {};
      missBox = document.createElement("div");
      missBox.id = "jss-miss"; missBox.setAttribute("data-ys-ui", "1");
      missBox.style.cssText = "all:initial;position:fixed;z-index:2147483647;left:14px;bottom:104px;display:block;max-width:min(380px,calc(100vw - 36px));max-height:calc(100vh - 130px);overflow-y:auto;padding:0 14px 14px 0;";
      missBox.attachShadow({ mode: "open" }).innerHTML = "<style>.i{background:#fff;color:#12261b;border:1px solid #e0b4ae;border-left:5px solid #e44126;border-radius:12px;" +
        "box-shadow:0 10px 30px rgba(20,25,32,.28);padding:13px 15px;margin-top:10px;font:14px/1.45 system-ui,sans-serif}.t{font-weight:700;color:#b3261e;margin-bottom:4px}" +
        "button{font:600 13px system-ui,sans-serif;margin:10px 8px 0 0;padding:9px 15px;border-radius:999px;border:1px solid #cfd5da;background:#fff;color:#444c56;cursor:pointer}" +
        "button.p{background:#12261b;border-color:#12261b;color:#fff}button:focus-visible{outline:2px solid #e44126;outline-offset:2px}button:disabled{opacity:.6}</style>";
      document.documentElement.appendChild(missBox);
    }
    var el = document.createElement("div"); el.className = "i"; el.setAttribute("role", "alert");
    var t = document.createElement("div"); t.className = "t"; t.textContent = title; el.appendChild(t);
    var x = document.createElement("div"); x.textContent = text; el.appendChild(x);
    buttons.forEach(function (b, i) {
      var n = document.createElement("button"); n.type = "button"; n.textContent = b[0]; if (!i) n.className = "p";
      n.onclick = function () { b[1]({ text: function (s) { x.textContent = s; }, close: function () { missClear(key); }, off: function (v) { n.disabled = v; } }); };
      el.appendChild(n);
    });
    missItems[key] = el;
    missBox.shadowRoot.appendChild(el);
  }
  function ask1(msg, ui, okText) {
    ui.off(true);
    try {
      chrome.runtime.sendMessage(msg, function (r) {
        if (chrome.runtime.lastError || !r || !r.ok) { ui.off(false); ui.text("That did not work: " + String((r && r.error) || "the extension did not answer") + "."); return; }
        if (okText) { ui.text(okText); setTimeout(ui.close, 6000); } else ui.close();
      });
    } catch (e) { ui.off(false); paintRefresh(); }
  }
  /* the person says it was sent: filed on their word, with the page as it is now, and marked as captured by hand */
  function captureNow(ui) {
    if (!alive()) { paintRefresh(); return; }
    ui.close();
    done = true; applyAsk = null; seenSent = true;
    var c = collect(), b = base(); b.type = "manual"; b.fields = c.fields; b.files = c.files; b.pageText = pageText().slice(0, 1500);
    b.how = "a Y-Axis staff member on the page, who pressed Capture now"; b.logoUrl = companyLogoUrl(b.meta.company); b.shotRegion = proofRegion();
    if (c.fields.length || c.files.length) b.signals = signals(c);
    send(b);
  }
  function paintRefresh() {
    missPaint("refresh", "Refresh this page first", "The extension was updated while this page was open, so nothing on this page can be saved. Refresh before you apply. If you already sent an application here, refresh, then open the extension and press \"Capture this page now\".",
      [["Refresh the page", function () { location.reload(); }]]);
  }
  function missAsk(m) {
    var who = [m.role, m.company].map(function (s) { return String(s || "").trim(); }).filter(Boolean).join(" at ") || "this application";
    var key = m.away ? String(m.key) : "here";
    var shut = ["Close", function (ui) { ui.close(); }];
    var now = ["It was sent, capture now", captureNow];
    var go = ["Go to that tab", function (ui) { ask1({ type: "missGo", tabId: m.tid }, ui); }];
    var no = ["It was not sent", function (ui) { ask1({ type: "missNo", tabId: m.away ? m.tid : 0 }, ui); }];
    var open = function (label) { return [label, function (ui) { ask1({ type: "missOpen", kind: m.kind, url: m.url, captureId: m.captureId, role: m.role, company: m.company }, ui); }]; };
    if (m.kind === "off") return missPaint(key, "Automatic capture is off", "This application will not be saved until capture is turned on.", [["Turn it on", function (ui) { ask1({ type: "missWatch" }, ui, "Capture is on. Carry on with the application."); }], shut]);
    if (m.kind === "submit") return m.away
      ? missPaint(key, "Check your other tab", "Submit was clicked for " + who + ", but the site has not confirmed it yet.", [go, no])
      : missPaint(key, "Did this application go through?", "Submit was clicked for " + who + ", but no confirmation has been seen yet. If the page shows it was sent, capture it now. If the form shows an error, fix it and submit again.", [now, no]);
    if (m.kind === "unsure") return m.away
      ? missPaint(key, "Check your other tab", who + " is saved as unconfirmed, because no confirmation was seen.", [go, shut])
      : missPaint(key, "Saved, but not confirmed", "No confirmation was seen for " + who + ". If the site shows it was sent, capture it now so it has proof.", [now, shut]);
    if (m.kind === "pic") return missPaint(key, "Proof picture still needed", who + " is saved, but its picture can only be taken while its tab is in front.", [go, shut]);
    if (m.kind === "closed-nopic") return missPaint(key, "Tab closed before the picture", who + " is saved without a proof picture. Open the job again to take it.", [open("Open the job again"), shut]);
    if (m.kind === "closed-unsure") return missPaint(key, "Tab closed right after Submit", who + " is saved as unconfirmed. Open the job again to check it was sent and capture it.", [open("Open the job again"), shut]);
    if (m.kind === "closed-form") return missPaint(key, "Did you send this application?", "The tab with the apply form for " + who + " was closed and nothing was captured.", [open("Yes, open it to capture"), ["No, not sent", function (ui) { ui.close(); }]]);
    if (m.kind === "reopened-nopic") return missPaint(key, "Take the proof picture", "When the page shows that " + who + " was applied to, take the picture.", [["Take the picture now", function (ui) {
      ui.text("Taking the picture. Hold the page still for a moment."); ask1({ type: "proofTake", captureId: m.captureId }, ui, "Proof added to this application."); }], shut]);
    if (m.kind === "reopened") return missPaint(key, "Did this application go through?", "When the page shows that " + who + " was applied to, capture it now.", [now, shut]);
  }
  /* An apply form that closes, or a one-click Apply that nothing answers, with nothing captured: no submit was
     recognised, so nobody but the person knows. They are asked once, while the page is still open. */
  var applyAsk = null, ASK_KEY = "jssApplyAsk";
  function postingId() { var m = (location.pathname + location.search).match(/\d{6,}/); return m ? m[0] : ""; }
  function applyOver() { applyAsk = null; try { sessionStorage.removeItem(ASK_KEY); } catch (e) {} send({ type: "missOver" }); }
  function watchApply(role, company) {
    applyAsk = { at: Date.now(), role: role, company: company, id: postingId(), opened: false, gone: 0, asked: false };
    try { sessionStorage.setItem(ASK_KEY, JSON.stringify(applyAsk)); } catch (e) {}
  }
  function formShowing() {
    if (IS_LI) return applyContext();
    if (applyFlowUrl() && !CONFIRM.test(headlineText())) return true;
    if (visibleControls() > 3 || document.querySelector("input[type=password]")) return true;
    var q = document.querySelectorAll("[class*=chatbot],[class*=drawer],[role=dialog],dialog[open]");
    for (var i = 0; i < q.length; i++) if (!ownUi(q[i]) && shown(q[i])) return true;
    return false;
  }
  if (IS_TOP) {
    try {
      var kept = JSON.parse(sessionStorage.getItem(ASK_KEY) || "null");
      if (kept && Date.now() - kept.at < 300000) { applyAsk = kept; applyAsk.gone = 0; } else sessionStorage.removeItem(ASK_KEY);
    } catch (e) {}
    /* the background knows which application is still open in this tab. A site's form can live on another address or in
       a new tab (Indeed's does), where this page's own memory is empty; and an application captured there must not be
       asked about again when the person comes back here */
    var applyStill = function (again) {
      try {
        chrome.runtime.sendMessage({ type: "applyStill", flow: applyFlowUrl() }, function (r) {
          if (chrome.runtime.lastError || !r) return;
          if (r.at) {
            resumeFor(r.at);
            if (!applyAsk && !done) applyAsk = { at: r.at, role: r.role || "", company: r.company || "", id: "", opened: false, gone: 0, asked: false };
          } else if (kept && applyAsk === kept) { applyAsk = null; try { sessionStorage.removeItem(ASK_KEY); } catch (e) {} }
          else if (again && applyFlowUrl()) setTimeout(function () { applyStill(false); }, 1500);
        });
      } catch (e) {}
    };
    setTimeout(function () { applyStill(true); }, 0);
    setInterval(function () {
      var a = applyAsk;
      if (!a) return;
      if (done) { applyAsk = null; try { sessionStorage.removeItem(ASK_KEY); } catch (e) {} return; }
      if (Date.now() - a.at > 1800000) { applyOver(); return; }
      if (document.hidden) { if (!IS_LI && !a.opened && Date.now() - a.at < 4000) applyOver(); return; }   // Apply opened the employer's own site in a new tab: that tab is watched
      if (IS_LI && a.id && postingId() && postingId() !== a.id && !applyContext()) { applyOver(); return; }
      if (formShowing()) { a.opened = true; a.gone = 0; return; }
      a.gone++;
      if (a.gone < (IS_LI ? 4 : 10) || (IS_LI && !a.opened)) return;
      applyAsk = null;
      try { sessionStorage.removeItem(ASK_KEY); } catch (e) {}
      var who = [a.role, a.company].filter(Boolean).join(" at ") || "this job";
      missPaint("here", "Did you send this application?", "Nothing was captured for " + who + ". If the site shows it was sent, capture it now.",
        [["It was sent, capture now", captureNow], ["No, not sent", function (ui) { ui.close(); send({ type: "missNo" }); }]]);
    }, 1000);
    document.addEventListener("click", function (e) {
      var el = evTarget(e).closest && evTarget(e).closest("button,[role=button]");
      if (el && applyAsk && IS_LI && applyContext() && /^(discard|save)$/i.test(String(el.innerText || "").trim())) applyOver();
    }, true);
  }
  function appliedButtons() {
    var n = 0;
    document.querySelectorAll("button,[role=button],a,span,div").forEach(function (e) {
      if (e.children.length > 2 || !e.offsetParent) return;
      if (/^\s*(already\s+)?applied\s*(✓)?\s*$/i.test(e.innerText || "")) n++;
    });
    return n;
  }
  /* 4. one-click apply buttons (Naukri, Indeed, Instahyre, LinkedIn job cards) */
  document.addEventListener("click", function (e) {
    if (!IS_TOP) return;
    var el = evTarget(e).closest && evTarget(e).closest("button,[role=button],a,input[type=submit]");
    if (!el) return;
    var t = (el.innerText || el.value || "").replace(/\s+/g, " ").trim().replace(/\s*\(?opens in (a )?new (tab|window)\)?\.?$/i, "");
    var opens = APPLY_BTN.test(t) && !/^apply on company/i.test(t);
    if (!alive() && (isFinalSubmit(t) || opens)) { paintRefresh(); return; }
    if (opens) {
      /* a new Easy Apply: the last application's Submit and its replies end here. A reply that came while the next
         form was still on its resume step was filed as that job's application, two minutes before its own Submit */
      if (IS_LI && /^easy apply$/i.test(t)) {
        lastFinalSubmit = 0; recentIntent = false; netSignal = null; liConfirmedAt = 0;
        if (netWait) { clearInterval(netWait); netWait = null; }
        liNewApplication();
      }
      /* the work on this application starts here: not when the tab was opened an hour ago, nor on the job before it */
      if (!IS_LI && (done || seenSent)) rsClear();
      firstFieldAt = new Date().toISOString();
      applyClick = { t: Date.now(), applied: appliedButtons() };
      /* the page the person clicked Apply on IS the job page: keep its details now (title, company,
         description), before the site moves to its confirmation page */
      /* an apply-flow page holds the form, not the ad: it may add fields to the application but it must never
         replace the posting that was read on the job page itself */
      if (!CONFIRM.test(headlineText()) && !isApplyFlowPage()) { noteJobHost(); var jb = base(); jb.type = "jobSeen"; jb.pageText = pageText().slice(0, 6000); jb.jdText = jdText(); jb.logoUrl = companyLogoUrl(jb.meta.company); send(jb); }
      /* tell the extension which job this click belongs to, so a popup tab it opens inherits the role and
         company instead of filing an application with neither */
      var jm = extractMeta();
      var mayAsk = (IS_LI ? /^easy apply$/i.test(t) : (jobContext() && mayConfirmHere()));      // LinkedIn's plain Apply opens the employer's site
      missClear("here");
      if (mayAsk) watchApply(jm.jobTitle || "", jm.company || "");
      send({ type: "applyClicked", watchForm: mayAsk, job: { url: pageUrl(), title: document.title, role: jm.jobTitle || "", company: jm.company || "" } });
      done = false;   // a new application may start on the same page
      confirmHint = null;
      var k = 0, iv2 = setInterval(function () { checkConfirm(); if (done || ++k > 40) clearInterval(iv2); }, 500);
      var b = base(); b.type = "submitIntent"; var c = collect(); b.fields = c.fields; b.files = c.files; b.signals = signals(c); b.why = "apply button: " + t;
      b.appLike = false;   // a one-click apply only counts once the site confirms it
      send(b);
    }
  }, true);
  /* The button that actually submits is rarely called "Apply": LinkedIn's Easy Apply window ends on "Submit
     application", Workday on "Submit", most ATSs on "Send application". Those clicks started no wait at all, so the
     confirmation was only ever caught if it happened to appear inside the 20-second window opened by the first Apply
     click. This gives a submit its own wait: eight seconds, half a second at a time, then it stops. */
  document.addEventListener("click", function (e) {
    if (!IS_TOP) return;
    var el = evTarget(e).closest && evTarget(e).closest("button,[role=button],a,input[type=submit]");
    if (!el) return;
    var t = (el.innerText || el.value || "").replace(/\s+/g, " ").trim();
    if (!isFinalSubmit(t)) return;
    lastFinalSubmit = Date.now();
    if (done) return;
    var k = 0, iv = setInterval(function () {
      checkConfirm();
      if (done || ++k > 16) clearInterval(iv);       // 16 x 500 ms = eight seconds
    }, 500);
  }, true);
  /* chatbot questions (Naukri's recruiter questions, some ATS bots): typed answers vanish into chat
     bubbles after Enter, so keep each answer when it is sent */
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Enter" || e.shiftKey) return;
    var el = e.target;
    if (!el || !(el.isContentEditable || el.tagName === "TEXTAREA" || el.tagName === "INPUT")) return;
    if (!el.closest('[class*=chat],[class*=Chat],[id*=chat],[class*=bot],[class*=drawer]')) return;
    var v = (el.isContentEditable ? el.innerText : el.value || "").trim();
    if (!v || SENSITIVE.test(labelFor(el))) return;
    var q = "", node = el;
    for (var up = 0; up < 8 && node && !q; up++) {
      node = node.parentElement; if (!node) break;
      var bubbles = node.querySelectorAll('[class*=bot],[class*=Bot],[class*=question],[class*=msg],[class*=Msg],[class*=message],li');
      for (var i = bubbles.length - 1; i >= 0; i--) {
        var bb = bubbles[i]; if (bb.contains(el) || bb.querySelector("input,textarea,[contenteditable]")) continue;
        if (/user|self|sent|right/i.test(bb.className || "")) continue;   // the person's own replies
        var bt = (bb.innerText || "").trim(); if (bt && bt !== v && bt.length < 300) { q = bt; break; }
      }
    }
    chatAnswers.push({ label: (q || "Chat answer " + (chatAnswers.length + 1)).slice(0, 80), name: "chat", type: "chat", value: v.slice(0, 2000) });
  }, true);
  /* 3. toasts / modals: look only at text that was just added, is visible and short */
  function newNodeText(muts) {
    var t = [];
    muts.forEach(function (m) {
      if (m.type === "characterData" && m.target.parentElement) t.push(m.target.parentElement.innerText || "");
      (m.addedNodes || []).forEach(function (nd) {
        if (nd.nodeType === 3 && nd.parentElement) t.push(nd.parentElement.innerText || "");
        else if (nd.nodeType === 1 && (nd.offsetParent || getComputedStyle(nd).position === "fixed")) t.push(nd.innerText || "");
      });
    });
    return t.filter(function (x) { return x && x.length <= 400; });
  }
  /* (e) new confirmation wording counts only on an element that is visible, is not our own UI, and is not inside a
     form or dialog that still has fields to fill (a form's help text quoting "application submitted" is not proof) */
  function ownUi(el) {
    try { return !!(el && el.closest && el.closest('[data-ys-ui],#jss-pill,#jss-auth,#jss-cap-panel,#jss-cap,#jss-notajob,#jss-ask,#jss-proof,#jss-noclient')); } catch (e) { return false; }
  }
  var EDITABLE = 'input:not([type]),input[type=text],input[type=email],input[type=tel],input[type=number],input[type=url],input[type=file],input[type=date],textarea,select';
  function inLiveForm(el) {
    try {
      var f = el && el.closest && el.closest("form,dialog,[role=dialog]");
      if (!f) return false;
      var eds = f.querySelectorAll(EDITABLE);
      for (var i = 0; i < eds.length; i++) {
        var x = eds[i];
        if (x.disabled || x.readOnly || x.getAttribute("aria-hidden") === "true") continue;
        if (x.offsetParent || x.type === "file") return true;
      }
      return false;
    } catch (e) { return false; }
  }
  function visibleEl(el) {
    try {
      if (!el || !el.getBoundingClientRect) return false;
      if (!el.offsetParent && getComputedStyle(el).position !== "fixed") return false;
      var r = el.getBoundingClientRect(), cs = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && cs.visibility !== "hidden" && cs.opacity !== "0";
    } catch (e) { return false; }
  }
  function confirmNodeHit(muts) {
    var seen = [];
    for (var i = 0; i < muts.length; i++) {
      var m = muts[i], cand = [];
      if (m.type === "characterData" && m.target.parentElement) cand.push(m.target.parentElement);
      (m.addedNodes || []).forEach(function (nd) {
        if (nd.nodeType === 3 && nd.parentElement) cand.push(nd.parentElement);
        else if (nd.nodeType === 1) cand.push(nd);
      });
      for (var j = 0; j < cand.length; j++) {
        var el = cand[j];
        if (seen.indexOf(el) !== -1) continue;
        seen.push(el);
        var t = el.innerText || "";
        if (!t || t.length > 400 || !CONFIRM.test(t)) continue;
        if (!visibleEl(el) || ownUi(el) || inChat(el) || inLiveForm(el)) continue;
        confirmNodeHit.el = el;
        return t;
      }
    }
    return "";
  }
  checkJob(); checkConfirm();
  /* sites that draw the job after load (Naukri, LinkedIn, Workday): look again a little later */
  [1500, 4000, 8000].forEach(function (ms) { setTimeout(function () { if (!done) checkJob(); }, ms); });
  var n = 0, iv = setInterval(function () { checkConfirm(); if (done || ++n > 20) clearInterval(iv); }, 800);
  /* single-page apps (LinkedIn, Workday, Naukri) move between jobs without a page reload:
     watch the address bar and re-run detection when it changes */
  var lastUrl = location.href;
  setInterval(function () {
    if (document.title !== lastTitle) { lastTitle = document.title; trace("title changed", document.title); }
    if (location.href === lastUrl) return;
    trace("address changed", location.origin + location.pathname);
    lastUrl = location.href;
    /* LinkedIn's address change right after a confirmed submit is the same application; the next Apply click starts a new one */
    if (!(liConfirmedAt && Date.now() - liConfirmedAt < 5000)) done = false;
    pillFor = null; applyClick = null; chatAnswers = []; chatSnap = [];
    var old = document.getElementById("jss-pill"); if (old) old.remove();
    checkJob(); checkConfirm();
  }, 1000);
  /* real forms can sit for minutes before the confirmation renders; keep watching DOM changes for the
     life of the page (never disconnect: the next application in a single-page app needs it too) */
  var moT = null, pendingMuts = [];
  var mo = new MutationObserver(function (muts) {
    if (Date.now() < traceUntil) newNodeText(muts).filter(function (x) { return x.trim().length > 2 && x.length <= 240; }).slice(0, 3).forEach(function (x) { trace("text appeared", x); });
    if (done) return;
    if (applyClick && Date.now() - applyClick.t < 180000) {
      var hit = confirmNodeHit(muts);
      if (hit) { confirmHint = tightConfirmEl(confirmNodeHit.el); return confirmVia("pop-up message", hit); }
    }
    clearTimeout(moT); moT = setTimeout(checkConfirm, 300);   // throttle the full-page checks
  });
  if (document.body) mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  /* open shadow roots (LinkedIn's apply window) are invisible to the observer above: attach to each one as it appears */
  var seenRoots = [];
  function watchShadows() {
    if (!IS_TOP || !knownJobHost() || !document.body) return;
    var all = document.querySelectorAll("*");
    (function walk(list) {
      for (var i = 0; i < list.length; i++) {
        var sr = list[i].shadowRoot;
        if (sr && seenRoots.indexOf(sr) === -1) { seenRoots.push(sr); mo.observe(sr, { childList: true, subtree: true, characterData: true }); walk(sr.querySelectorAll("*")); }
      }
    })(all);
  }
  setInterval(watchShadows, 1500); watchShadows();
  /* a form can appear long after the page loads (an apply window, a step two), so the resume prompt is checked for
     rather than triggered once */
  setInterval(askResumeOnce, 2500);

  /* Applied before? Asked once per job page, so a consultant sees it before applying a second time for the same
     client. The page is not blocked: a second application can be right, and it is then filed as a re-apply. */
  var appliedAsked = "";
  function escT(s) { return String(s || "").replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function checkAppliedBefore() {
    if (!IS_TOP) return;
    var here = location.href.split("#")[0];
    if (here === appliedAsked || !jobContext()) return;
    appliedAsked = here;
    var m = {}; try { m = extractMeta() || {}; } catch (e) {}
    try {
      chrome.runtime.sendMessage({ type: "appliedBefore", url: here, jobId: m.jobId || "" }, function (r) {
        if (chrome.runtime.lastError || !r || !r.applied || !r.applied.length) return;
        var a = r.applied[0], d = "";
        try { d = new Date(a.time).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }); } catch (e) {}
        show("<b>Already applied for this client</b>" + (d ? " on " + escT(d) : "") + (a.receiptNo ? " (" + escT(a.receiptNo) + ")" : "") +
             (r.applied.length > 1 ? ", " + r.applied.length + " times in all" : "") +
             ". If you apply again it is filed as a re-apply, linked to the first one.", 0, true);
        trace("applied before", (a.id || "") + " " + (a.time || ""));
      });
    } catch (e) {}
  }
  setInterval(checkAppliedBefore, 3000);

  /* on-page messages from the extension */
  var host = null, root = null;
  var NOTICE_CSS = '.b{font:14px/1.45 system-ui,sans-serif;background:#212121;color:#fff;border-left:5px solid #e44126;' +
    'padding:12px 30px 12px 16px;max-width:340px;box-sizing:border-box;box-shadow:0 6px 24px rgba(0,0,0,.35);position:relative}' +
    '.t{font:11px ui-monospace,monospace;letter-spacing:.08em;color:#ffb4a6;margin-bottom:4px}' +
    'button{font:inherit;margin-top:10px;background:#e44126;color:#fff;border:0;padding:8px 14px;cursor:pointer;margin-right:8px}' +
    'button.g{background:transparent;border:1px solid #777}button.x{position:absolute;top:6px;right:8px;margin:0;padding:0 6px;' +
    'background:transparent;color:#bbb;font-size:16px;line-height:1}';
  function ui() {
    if (host) return root;
    /* bottom-left: chatbots and messaging live bottom-right. The stack is capped to the window and scrolls inside
       itself, so a notice can never be cut off at the bottom of a short laptop screen: the newest notice sits at the
       bottom and the ones before it stack upward. */
    host = document.createElement("div"); host.setAttribute("data-ys-ui", "1");
    host.style.cssText = "all:initial;position:fixed;z-index:2147483647;left:18px;bottom:64px;display:block;" +
      "max-height:calc(100vh - 96px);max-width:min(360px,calc(100vw - 36px));overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;";
    root = host.attachShadow({ mode: "closed" });
    document.documentElement.appendChild(host);
    return root;
  }
  function show(html, ms, dismissible) {
    var r = ui();
    if (!r) return r;
    var key = String(html).replace(/\s+/g, " ").slice(0, 300);
    var paint = function () {
      r.innerHTML = '<style>' + NOTICE_CSS + '</style><div class="b">' + html
        + (dismissible === false ? "" : '<button class="x" title="Dismiss" aria-label="Dismiss">&times;</button>') + "</div>";
      try { host.scrollTop = host.scrollHeight; } catch (e) {}
      var x = r.querySelector("button.x");
      if (x) x.onclick = function () {
        try { chrome.runtime.sendMessage({ type: "noticeDismiss", key: key }, function () { void chrome.runtime.lastError; }); } catch (e) {}
        r.innerHTML = "";
      };
    };
    if (dismissible === false) { paint(); } else {
      try {
        chrome.runtime.sendMessage({ type: "noticeSeen", key: key }, function (o) {
          if (chrome.runtime.lastError) return paint();
          if (o && o.seen) { r.innerHTML = ""; return; }
          paint();
        });
      } catch (e) { paint(); }
    }
    if (ms) setTimeout(function () { if (r) r.innerHTML = ""; }, ms);
    return r;
  }
  /* the site can hand this extension a sign-in, but only from its own origin. Nothing is written to the
     page's storage: the token goes straight to the extension's own storage, so a client-facing page never
     holds a credential it could read back. */
  window.addEventListener("message", function (e) {
    if (!e.data || e.data.__yaxSignIn !== 1) return;
    if (e.origin !== location.origin) return;
    try {
      chrome.runtime.sendMessage({ type: "siteSignIn", token: String(e.data.token || ""), name: String(e.data.name || ""), origin: e.origin, refresh: String(e.data.refresh || "") }, function (r) {
        if (chrome.runtime.lastError || !r || !r.ok) return;
        try { window.postMessage({ __yaxSignedIn: 1, name: r.name || e.data.name || "" }, location.origin); } catch (err) {}
      });
    } catch (err) {}
  }, false);

  chrome.runtime.onMessage.addListener(function (m, sender, respond) {
    if (m && m.type === "ping") { if (respond) respond({ ok: true, url: location.href }); return; }
    if (m && m.type === "reframe") {
      /* measured again just before the picture: the confirmation was framed when it appeared, and the page can have
         moved since (a slow tab, a banner, the person scrolling) */
      if (!IS_TOP) return;
      var fr = null; try { fr = proofRegion(); } catch (e) {}
      if (respond) respond(fr || null);
      return;
    }
    if (m && m.type === "wantSiteToken") {
      /* the background needs a sign-in and this is an open dashboard tab: ask the page for one. The page answers
         with the same __yaxSignIn message a person pressing "Sign the extension in" produces, which the listener
         above already hands to the extension's storage. */
      try { window.postMessage({ __yaxWantToken: 1 }, location.origin); } catch (e) {}
      if (respond) respond({ ok: true, asked: true });
      return;
    }
    if (m && m.type === "siteToken") {
      /* #17: never written. Putting the extension's staff token into the page's localStorage (jssTok/jssRole) took
         over whatever session the tab had - a client's own dashboard included - and bounced them out. The page's
         session is the page's; an older build that still sends this is ignored. */
      if (respond) respond({ ok: false, ignored: true });
      return;
    }
    if (m && m.type === "notAJob") {
      if (IS_TOP) sayNotAJob(m.why);
      if (respond) respond({ ok: true });
      return;
    }
    if (!IS_TOP || m.type !== "ui") return;
    if (m.kind === "ok") show('<div class="t">JOB SEARCH STUDIO</div>' + m.text, 6000);
    else if (m.kind === "confirm") {   /* a prompt, not a notice: no x */
      var btns = (m.candidates || []).map(function (cd) { return '<button data-cid="' + cd.id + '">' + String(cd.name || cd.id).replace(/</g, "&lt;") + "</button>"; }).join("");
      var rc = show('<div class="t">CONFIRM THE CLIENT</div>' + m.text + "<br>" + (btns || "Open the extension to pick one."));
      rc.querySelectorAll("button[data-cid]").forEach(function (b) {
        b.onclick = function () {
          chrome.runtime.sendMessage({ type: "pickClient", clientId: b.getAttribute("data-cid") }, function () { paintPill(); });
          rc.innerHTML = '<div class="b"><div class="t">JOB SEARCH STUDIO</div>Noted. This and future captures file under that client.</div>';
          setTimeout(function () { rc.innerHTML = ""; }, 4000);
        };
      });
    }
    else if (m.kind === "error") show('<div class="t">JOB SEARCH STUDIO</div>' + m.text, 9000);
    else if (m.kind === "info") show('<div class="t">JOB SEARCH STUDIO</div>' + m.text, 8000);   /* "Filed for X", "folded into": sent, never shown */
    else if (m.kind === "warn") show('<div class="t">JOB SEARCH STUDIO</div>' + m.text, 15000);   /* unconfirmed / network-only: was sent but never shown */
    else if (m.kind === "account") show('<div class="t">NOT FILED</div>' + m.text, 30000, false);   /* #21: wrong account, nothing filed */
    else if (m.kind === "held") {
      /* a held capture says what it is short of, with a box for each, and the client to file it under. Its own element
         again: this panel is the whole point of the message and must not be painted over. */
      var oldh = document.getElementById("jss-held");
      if (oldh) { try { oldh.remove(); } catch (e) {} }
      var hh = document.createElement("div");
      hh.setAttribute("data-ys-ui", "1");
      hh.setAttribute("id", "jss-held");
      hh.style.cssText = "all:initial;position:fixed;z-index:2147483647;left:18px;bottom:64px;display:block;" +
        "max-height:calc(100vh - 96px);max-width:min(380px,calc(100vw - 36px));overflow-y:auto;overflow-x:hidden;";
      var rh = hh.attachShadow({ mode: "closed" });
      var miss = m.missing || [];
      var rows = miss.map(function (f) {
        return '<label style="display:block;margin:6px 0 2px;font-size:12px;color:#cfcfcf">' + esc1(f.label) + '</label>' +
          '<input data-k="' + esc1(f.key) + '" data-l="' + esc1(f.label) + '" style="width:100%;box-sizing:border-box;padding:6px;font:13px system-ui">';
      }).join("");
      var cands = (m.candidates || []).map(function (cd) { return '<button class="g" data-cid="' + esc1(cd.id) + '">' + esc1(cd.name || cd.id) + '</button>'; }).join("");
      rh.innerHTML = '<style>' + NOTICE_CSS + '</style><div class="b"><div class="t">HELD - FINISH THIS CAPTURE</div>' +
        '<div>' + esc1(m.text || "This application is held.") + '</div>' +
        (miss.length ? '<div style="margin-top:6px">Missing: <b>' + miss.map(function (f) { return esc1(f.label); }).join(", ") + '</b></div>' + rows : "") +
        (cands ? '<div style="margin-top:8px">File it under: ' + cands + '</div>' : '') +
        '<button id="ysh-save">Save this capture</button><button class="g" id="ysh-later">Later</button>' +
        '<div id="ysh-msg" style="margin-top:8px;font-size:12px"></div></div>';
      document.documentElement.appendChild(hh);
      var chosen = m.clientId && m.clientId !== "unassigned" ? m.clientId : "";
      rh.querySelectorAll("button[data-cid]").forEach(function (b) {
        b.onclick = function () {
          chosen = b.getAttribute("data-cid");
          rh.querySelectorAll("button[data-cid]").forEach(function (x) { x.style.outline = ""; });
          b.style.outline = "2px solid #e44126";
        };
      });
      var msg = rh.querySelector("#ysh-msg");
      rh.querySelector("#ysh-save").onclick = function () {
        var fields = Array.prototype.map.call(rh.querySelectorAll("input[data-k]"), function (i) {
          return { label: i.getAttribute("data-l"), value: i.value.trim() };
        }).filter(function (f) { return f.value; });
        if (!chosen && !fields.length) { msg.textContent = "Pick the client, or fill one of the boxes."; return; }
        msg.textContent = "Saving...";
        chrome.runtime.sendMessage({ type: "fixCapture", captureId: m.captureId, clientId: chosen, fields: fields }, function (r) {
          if (chrome.runtime.lastError) { msg.textContent = "Could not save: the extension was reloaded."; return; }
          if (r && r.ok) {
            msg.innerHTML = "Saved" + (r.receiptNo ? " - receipt " + esc1(r.receiptNo) : "") + ". This application is filed.";
            setTimeout(function () { try { hh.remove(); } catch (e) {} }, 4000);
          } else msg.textContent = "Could not save: " + ((r && r.error) || "the server said no");
        });
      };
      rh.querySelector("#ysh-later").onclick = function () { try { hh.remove(); } catch (e) {} };
    }
    else if (m.kind === "auth") {
      /* shown every time, not once: a person who applies again while signed out has to be told again, and a notice
         remembered as "seen" would leave them applying into a silent queue */
      show('<div class="t">SIGN IN AGAIN</div>' + m.text, 0, false);
    }
    else if (m.kind === "blocked") {
      var r = show('<div class="t">CAPTURE BLOCKED</div>' + m.text + '<br><button id="go">Capture this page now</button><button class="g" id="no">Not now</button>');
      r.getElementById("go").onclick = function () { r.innerHTML = ""; var c = collect(); var b = base(); b.type = "manual"; b.fields = c.fields; b.files = c.files; b.pageText = pageText().slice(0, 1500); if (resumeBuiltOnSite(c)) b.resumeBuiltOnSite = true; if (c.fields.length || c.files.length) b.signals = signals(c); send(b); };
      r.getElementById("no").onclick = function () { r.innerHTML = ""; };
    }
  });
  /* one plain element per purpose: a notice painted into a shared slot can be painted over, and a control inside a
     closed shadow root cannot be reached by anything except a person's own click. This one is a plain button in the
     page's DOM, so both a person and a test can press it. */
  function plainBox(id) {
    var el = document.getElementById(id);
    if (!el) {
      el = document.createElement("div");
      el.id = id;
      el.setAttribute("data-ys-ui", "1");
      el.style.cssText = "all:initial;position:fixed;z-index:2147483646;left:18px;bottom:18px;display:block;" +
        "max-width:min(380px,calc(100vw - 36px));background:#fff;color:#12261b;border:1px solid #e0b4ae;border-radius:12px;" +
        "box-shadow:0 10px 30px rgba(14,47,30,.18);padding:12px 14px;font:13px/1.45 Inter,system-ui,sans-serif;";
      document.documentElement.appendChild(el);
    }
    return el;
  }
  /* An application filed with no client picked is held for review and reaches the consultant as a queue row hours
     later. Saying so in the pill is not enough: the banner is unmissable, it sits at the top of the page, and it
     names what to do. */
  function paintNoClient(ci) {
    var el = document.getElementById("jss-noclient");
    var bad = ci && (ci.source === "none" || ci.source === "unsure" || ci.source === "stale-pick");
    if (!bad) { if (el) { try { el.remove(); } catch (e) {} } return; }
    if (!el) {
      el = document.createElement("div");
      el.id = "jss-noclient";
      el.setAttribute("data-ys-ui", "1");
      el.style.cssText = "all:initial;position:fixed;z-index:2147483646;top:0;left:0;right:0;display:block;" +
        "background:#b3261e;color:#fff;font:600 13px/1.4 Inter,system-ui,sans-serif;padding:10px 16px;text-align:center;" +
        "box-shadow:0 2px 10px rgba(0,0,0,.18);";
      document.documentElement.appendChild(el);
    }
    el.textContent = (ci.source === "stale-pick"
      ? "No client picked: the client you picked is no longer on the client list. "
      : "No client picked - an application filed now is held for review, not filed under anyone. ") +
      "Pick the client in the extension popup before you apply.";
  }
  function paintProofPrompt(cap, m) {
    var el = plainBox("jss-proof");
    var who = [String((m && m.company) || "").trim(), String((m && m.role) || "").trim()].filter(Boolean).join(" · ");
    var btn = function (label, act) {
      var b = document.createElement("button");
      b.textContent = label;
      b.style.cssText = "all:initial;display:inline-block;margin-top:9px;margin-right:8px;cursor:pointer;font:600 12.5px Inter,system-ui,sans-serif;" +
        "background:" + (act === "take" ? "#12261b" : "#fff") + ";color:" + (act === "take" ? "#fff" : "#5c7264") + ";" +
        "border:1px solid " + (act === "take" ? "#12261b" : "#d8e2d5") + ";border-radius:999px;padding:7px 14px;";
      return b;
    };
    el.innerHTML = "";
    var title = document.createElement("div");
    title.textContent = "PROOF NOT CAPTURED";
    title.style.cssText = "all:initial;display:block;font:700 11px Inter,system-ui,sans-serif;letter-spacing:.08em;color:#b3261e;margin-bottom:5px;";
    el.appendChild(title);
    var body = document.createElement("div");
    body.textContent = "No screenshot was filed with this application" + (who ? " (" + who + ")" : "") + ". " + String((m && m.why) || "");
    el.appendChild(body);
    var take = btn("Take the screenshot now", "take");
    take.onclick = function () {
      body.textContent = "Taking the screenshot - hold the page still for a moment.";
      take.disabled = true;
      try {
        chrome.runtime.sendMessage({ type: "proofTake", captureId: cap }, function (res) {
          if (chrome.runtime.lastError) { body.textContent = "Not taken: Chrome closed the connection before the picture was filed. Use the extension icon to capture this page."; return; }
          if (res && res.ok) { el.innerHTML = ""; var ok = document.createElement("div"); ok.textContent = "PROOF ADDED - the screenshot is now on this application's record."; el.appendChild(ok); setTimeout(function () { try { el.remove(); } catch (e) {} }, 8000); return; }
          body.textContent = "Not taken: " + String((res && res.error) || "the picture could not be filed");
          take.disabled = false;
        });
      } catch (e) { body.textContent = "Not taken: " + String(e.message || e); take.disabled = false; }
    };
    var no = btn("Not now", "no");
    no.onclick = function () { try { el.remove(); } catch (e) {} };
    el.appendChild(take);
    el.appendChild(no);
  }

  chrome.runtime.onMessage.addListener(function (m, s, reply) {
    if (!IS_TOP) return;
    if (m.type === "collectNow") { var c = collect(); var b = base(); b.fields = c.fields; b.files = c.files; b.pageText = pageText().slice(0, 6000); if (c.fields.length || c.files.length) b.signals = signals(c); reply(b); }
    if (m.type === "uploadAsk") { rsUp = m.name; uploadCard(m.name, m.base, null); if (reply) reply({ ok: true }); return; }
    if (m.type === "resumeGapAsk") { resumeAfter(m); if (reply) reply({ ok: true }); return; }
    if (m.type === "missAsk") { missAsk(m); if (reply) reply({ ok: true }); return; }
    if (m.type === "missClear") {
      missClear(m.away ? String(m.key) : "here");
      if (!m.away) { var pp = document.getElementById("jss-proof"); if (pp && !/PROOF ADDED/.test(pp.textContent)) pp.remove(); }
      if (reply) reply({ ok: true });
      return;
    }
    if (m.type === "advertOverlay") { if (reply) reply({ on: !!promoOverlay() }); return; }
    if (m.type === "proofPrompt") {
      /* The picture is missing and the page is still here. Say so now, with a button that takes it, instead of
         leaving a gap that only shows up on the record weeks later.
         It lives in the page's own DOM, not inside the closed shadow root the notices use: a button a person can see
         but a script cannot click is a button that cannot be proven to work, and this one has to be. */
      paintProofPrompt(String(m.captureId || ""), m);
      return;
    }
    if (m.type === "hideOwnUI") {
      /* our own pills, notices and buttons are not part of the page. A screenshot that shows them turns a proof of
         the application into a picture of our toolbar, and a client reading the receipt sees our warnings, so they
         are hidden while the picture is taken and put back straight after. */
      var ours = document.querySelectorAll("#jss-pill,#jss-auth,#jss-cap-panel,#jss-cap,#jss-notajob,#jss-ask,#jss-proof,#jss-noclient,[data-ys-ui]");
      for (var hi = 0; hi < ours.length; hi++) ours[hi].style.visibility = m.on ? "hidden" : "";
      /* and a rule on the document itself, so a notice that appears in the next half second - "application
         detected", a warning, the prompt above - is hidden too instead of landing inside the frame */
      var st = document.getElementById("jss-hide-ui");
      if (m.on) {
        if (!st) {
          st = document.createElement("style"); st.id = "jss-hide-ui";
          st.textContent = "#jss-pill,#jss-auth,#jss-cap-panel,#jss-cap,#jss-notajob,#jss-ask,#jss-proof,#jss-noclient,[data-ys-ui]{visibility:hidden !important}";
          (document.head || document.documentElement).appendChild(st);
        }
      } else if (st) { st.remove(); }
      if (reply) reply({ ok: true, hidden: ours.length });
      return;
    }
  });
})();

