/* The journey of one application, said the same way on the dashboard card and on the application page:
   how it matched, the resume, the questions, the sending, the proof and the employer's reply. Every step is read
   from the record the server sent (the job's effort, resume, proof, stage and events); nothing is assumed. A step
   with nothing on the record is left out rather than shown as "not recorded". */
(function(){
  function esc(s){return String(s==null?"":s).replace(/[&<>"']/g,function(c){return{"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]});}
  var P={
    target:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/>',
    file:'<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>',
    form:'<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 9h8M8 13h8M8 17h5"/>',
    mail:'<path d="M22 2L11 13"/><path d="M22 2l-7 20-4-9-9-4z"/>',
    shield:'<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/>',
    check:'<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    reply:'<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 6 6v5"/>',
    spark:'<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/><path d="M19 16v4M17 18h4"/>'
  };
  function ic(k){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+P[k]+'</svg>';}
  function day(d){var x=new Date(d||"");return isNaN(x.getTime())?"":x.toLocaleDateString("en-IN",{day:"numeric",month:"short",timeZone:"Asia/Kolkata"});}
  function lastEvent(j,re){var x=(j.events||[]).filter(function(e){return re.test(e.kind||"")});return x.length?x[x.length-1]:null;}

  /* the proof state: "ok" a confirmation page was saved, "wait" sent but the employer has not confirmed,
     "check" sent with no picture saved yet */
  function proofState(j){
    if(j.proof&&j.proof.screenshot)return "ok";
    if(j.status==="unconfirmed"||j.unconfirmed)return "wait";
    return "check";
  }
  function resumeWord(j){
    var r=j.resume||{},k=r.kind||"";
    if((j.tailored&&j.tailored.ready)||k==="tailored")return "Tailored for this job";
    if(k==="built-on-site")return "Typed on the site";
    if(r.name)return "Sent";
    return "";
  }
  function answersN(j){var a=(j.effort||{}).answers;return typeof a==="number"?a:(a&&a.length)||0;}
  function reply(j){
    var st=String(j.stage||"Applied").toLowerCase();
    if(st==="offer")return ["Offer","ok"];
    if(st==="interview")return ["Interview","ok"];
    if(st==="shortlisted")return ["Shortlisted","ok"];
    if(st==="rejected")return ["Not selected","no"];
    return ["Waiting","now"];
  }
  /* the resume step's second line: what changed, as the ad's skills found in the base resume and in the one sent */
  function resumeLine(j,rw){
    var k=(j.effort||{}).skills;
    if(k&&k.total&&k.base!=null&&k.base!==k.sent)return k.base+" \u2192 "+k.sent+" of "+k.total+" skills";
    return rw;
  }
  /* Only steps that really happened are shown. A step with nothing behind it ("None asked", a match % worked out
     over two skills) is left out: an empty step reads as work that was skipped, and a 100% over a handful of
     keywords reads as a promise. */
  function steps(j){
    var e=j.effort||{},S=[],ps=proofState(j),r=reply(j),n=answersN(j),rw=resumeWord(j);
    var k=e.skills,tl=e.resumeKind==="tailored"||rw==="Tailored for this job";
    if(e.resumeKind==="pending")S.push(["Resume","Not compared yet","warn","file"]);
    else if(tl){
      /* a resume changed for this job is its own step: the base resume, then what it became */
      S.push(["Base resume",k&&k.total>=3&&k.base!=null?(k.basePct!=null?k.basePct+"% \u00b7 ":"")+k.base+"/"+k.total+" skills":"On file","ok","file"]);
      S.push(["Tailored",k&&k.total>=3?(k.pct!=null?k.pct+"% \u00b7 ":"")+k.sent+"/"+k.total+" skills":"For this job","tl","spark",
              k&&k.total>=3&&k.basePct!=null&&k.pct!=null?k.basePct+"\u2192"+k.pct+"%":""]);
    }else if(rw)S.push(["Resume",k&&k.total>=3&&k.pct!=null?rw+" \u00b7 "+k.pct+"% match":rw,"ok","file"]);
    if(n)S.push(["Questions",n+" answered","ok","form"]);
    S.push(["Sent",day(j.date)||"Sent","ok","mail"]);
    S.push(["Proof",ps==="ok"?"Saved":ps==="wait"?"Waiting":"Being checked",ps==="ok"?"ok":"warn","shield"]);
    S.push(["Reply",r[0],r[1],"reply"]);
    return S;
  }
  /* the full row, for the application page */
  window.yxJourney=function(j){
    var S=steps(j);
    return '<div class="yx-jr" style="--n:'+S.length+'" role="list" aria-label="What happened to this application">'+S.map(function(s){
      return '<div class="s j-'+s[2]+'" role="listitem"><i>'+(s[2]==="warn"?ic("clock"):s[2]==="now"?ic("clock"):ic(s[2]==="no"?"reply":s[3]))+'</i><b>'+esc(s[0])+'</b><small>'+esc(s[1])+'</small></div>';
    }).join("")+'</div>';
  };
  /* the compact row, for a card: dots joined by a line, the step's name under each */
  window.yxMiniJourney=function(j){
    var S=steps(j);
    return '<div class="yx-mj" style="--n:'+S.length+'" aria-label="'+esc(S.map(function(s){return s[0]+": "+s[1]}).join(", "))+'">'+S.map(function(s){
      return '<span class="s j-'+s[2]+'"><i></i><b>'+esc({"Base resume":"Base","Questions":"Answers"}[s[0]]||s[0])+'</b>'+(s[4]?'<small>'+esc(s[4])+'</small>':'')+'</span>';
    }).join("")+'</div>';
  };
  /* the banner at the top of the application page */
  window.yxBanner=function(j,company,receiptNo){
    var ps=proofState(j),site=(j.effort||{}).site||"",who=company||site.replace(/^www\./,"");
    var t=ps==="ok"?["Confirmed by "+(who||"the employer"),"Their confirmation page was saved the moment it was sent."]
      :ps==="wait"?["Sent: waiting for the employer's confirmation","It counts as confirmed once "+(who||"the employer")+" confirms it, by email or on the site."]
      :["Proof being checked","Sent on "+(day(j.date)||"the date on the receipt")+". The receipt is on file; your consultant is adding the employer's confirmation."];
    return '<div class="yx-ban '+ps+'"><span class="bi">'+(ps==="ok"?ic("check"):ic("clock"))+'</span><span class="bt"><b>'+esc(t[0])+'</b><span>'+esc(t[1])+'</span></span>'+
      (receiptNo?'<span class="no">Receipt<b>'+esc(receiptNo)+'</b></span>':'')+'</div>';
  };
  /* the small badges on a card: proof, resume, questions */
  window.yxBadges=function(j){
    var ps=proofState(j),rw=resumeWord(j),n=answersN(j),b=[];
    b.push(ps==="ok"?'<span class="yb ok">'+ic("check")+'Confirmed</span>':ps==="wait"?'<span class="yb warn">Waiting to confirm</span>':'<span class="yb warn">Proof being checked</span>');
    if((j.effort||{}).resumeKind==="tailored")b.push('<span class="yb tl">Tailored resume</span>');
    else if((j.effort||{}).resumeKind==="pending")b.push('<span class="yb warn">Resume not compared</span>');
    else if(rw)b.push('<span class="yb">'+esc(rw==="Sent"?((j.effort||{}).resumeKind==="base"?"Base resume sent":"Resume sent"):rw)+'</span>');
    if(n)b.push('<span class="yb">'+n+(n===1?" question":" questions")+' answered</span>');
    if(j.reapplyOf)b.push('<span class="yb warn">Re-applied</span>');
    var w=(j.effort||{}).written||[];
    if(w.length){var cl=w.filter(function(x){return /cover/i.test(x.label)})[0];
      b.push('<span class="yb ok">'+(cl?'Cover letter written':(w.length===1?'1 written answer':w.length+' written answers'))+'</span>');}
    return '<span class="yx-bs">'+b.join("")+'</span>';
  };
  window.yxInitials=function(name){
    var w=String(name||"").replace(/^www\./i,"").replace(/\.[a-z.]+$/i,"").split(/[\s.\-_]+/).filter(Boolean);
    return ((w[0]||"?").charAt(0)+(w[1]?w[1].charAt(0):(w[0]||"").charAt(1))).toUpperCase();
  };
  /* the company's mark: its real logo when a job page gave one, its initials until then or if the file is gone */
  window.yxLogo=function(name,logo,cls){
    var ok=/^\/api\/p\/logo\/[0-9a-f]{24}\.png\?v=\d+$/.test(String(logo||""));
    return '<span class="'+cls+(ok?' has':'')+'" aria-hidden="true">'+(ok?'<img src="'+logo+'" alt="" loading="lazy" onerror="this.parentNode.classList.remove(\'has\');this.remove()">':'')+'<i>'+esc(yxInitials(name))+'</i></span>';
  };
  window.yxProofState=proofState;
  /* a detail the capture missed and the AI read from the saved job page: marked, with the words it came from */
  window.yxAI=function(j,field){
    var q=(j&&j.aiFilled||{})[field];if(q==null)return "";
    var src=(j.aiFilledFrom||{})[field]||"the saved job page";
    return ' <span class="yx-ai" tabindex="0" title="'+esc('Read by AI from '+src+': “'+q+'”')+'" aria-label="Read by AI from '+esc(src)+'">AI</span>';
  };
})();
