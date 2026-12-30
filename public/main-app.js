(() => {
  'use strict';
  const today = new Date();
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
  let appReleaseVersion='';
  let state={employees:[],customers:[],sites:[],shifts:[],absences:[],requests:[],coverages:[],changeLog:[],changeSeen:{},scheduleArchives:[],company:{},users:[],timeTracking:{devices:[],tags:[],events:[],corrections:[]}}, view='dashboard', search='', month=new Date(today.getFullYear(),today.getMonth(),1), selectedSiteIds=[], employeeFilter='all', shiftListFilter='all', shiftStatusFilter='all', modalMode=null, legalDoc='impressum-hersteller', legalReturn='dashboard', appVersion=0, csrfToken='', saveTimer=null;
  const currentUser=()=> (state.users||[]).find(u=>u.id===state.activeUserId)||(state.users||[])[0]||{id:'',name:'',email:'',role:'employee'};
  const currentRole=()=>currentUser().role;
  const isEmployee=()=>currentRole()==='employee';
  // Ausgeschiedene und archivierte Mitarbeiter erscheinen nicht mehr in der Planung.
  // Ausgeschiedene und archivierte Mitarbeiter erscheinen nicht mehr in der Planung.
  // Ein Austrittsdatum wirkt ebenso: Wer zum Ende eines Monats gekündigt ist,
  // wird ab dem Folgemonat nicht mehr eingeplant (Monatsende zählt noch dazu).
  const isPlanable=e=>{
    if(!e||['Ausgeschieden','Archiviert'].includes(e.status))return false;
    if(!e.exitDate)return true;
    const exit=dateObj(e.exitDate);
    if(Number.isNaN(exit.getTime()))return true;
    const monthEnd=new Date(month.getFullYear(),month.getMonth()+1,0);
    return exit >= monthEnd;
  };
  const canPlan=()=>['management','admin','dispatcher','site_lead'].includes(currentRole());
  const isFullScope=()=>['management','admin','dispatcher'].includes(currentRole());
  const canManageUsers=()=>['management','admin'].includes(currentRole());
  const canManageCompany=()=>['management','admin'].includes(currentRole());
  // Aufbewahrung der Datenbank-Backups (Server: BACKUP_RETENTION_DAYS, Standard 7)
  const BACKUP_RETENTION_DAYS=7;
  const mutatingActions=new Set([
    'new-shift','edit-shift','delete-shift','delete-customer','delete-site','new-employee','edit-employee','new-customer','edit-customer','new-site','edit-site',
    'new-user','edit-user','new-coverage','delete-coverage','new-absence','edit-absence','delete-absence','new-request',
    'request-withdraw','request-approve','request-reject','add-shift-model','remove-shift-model','remove-temp-assignment',
    'add-temp-assignment','remove-logo','clear-smtp-pass','clear-highlights','toggle-change-highlight','ack-changes',
    'confirm-send-matrices','send-all-matrices','send-selected-matrices','test-server-mail','new-time-account','manual-time-event',
    'create-backup','restore-backup','delete-backup','upload-backup','activate-time-device','suspend-time-device','disable-time-device','approve-time-device','reassign-time-device','rename-time-device','new-time-tag','assign-time-tag','register-discovered-tag','toggle-time-tag','delete-time-tag',
    'request-time-correction','approve-time-correction','reject-time-correction'
  ]);
  const isMutatingAction=a=>mutatingActions.has(a);
  const COMPANY_REQUIRED=['name','street','zip','city','phone','email','managingDirector','registerCourt','registerNumber','vatId','permitAuthority','chamber','insurer','privacyEmail'];
  const companyMissing=()=>COMPANY_REQUIRED.filter(k=>!String((state.company||{})[k]||'').trim());
  const companyTokenLabels={companyName:'Firmenname',legalForm:'Rechtsform',street:'Straße und Hausnummer',zip:'PLZ',city:'Ort',country:'Land',phone:'Telefon',email:'E-Mail',website:'Website',managingDirector:'Geschäftsführung',registerCourt:'Registergericht',registerNumber:'Registernummer',vatId:'USt-IdNr.',permitAuthority:'Erlaubnisbehörde',permitNumber:'Aktenzeichen',chamber:'IHK',insurer:'Versicherer',insurerAddress:'Versicherungsanschrift',insuranceScope:'Geltungsbereich',privacyEmail:'Datenschutz-E-Mail',dpoName:'Datenschutzbeauftragte:r',dpoEmail:'DSB-E-Mail',supervisoryAuthority:'Aufsichtsbehörde',vsbg:'VSBG-Erklärung'};
  const fillCompanyTokens=html=>html.replace(/\{\{(\w+)\}\}/g,(_,key)=>{const v=String((key==='companyName'?state.company?.name:state.company?.[key])||'').trim();return v?safe(v):`<span class="ph">[${companyTokenLabels[key]||key}]</span>`;});
  const canEditMaster=()=>['management','admin','dispatcher'].includes(currentRole());
  const activeCoverages=()=>{const u=currentUser(),t=ymd(today);return (state.coverages||[]).filter(c=>c.userId===u.id&&c.from<=t&&t<=c.to);};
  const scopedSiteIds=()=>isFullScope()?state.sites.map(s=>s.id):(isEmployee()?[]:[...new Set([...(currentUser().siteIds||[]),...activeCoverages().map(c=>c.siteId)])]);
  const scopedSites=()=>state.sites.filter(s=>scopedSiteIds().includes(s.id));
  const scopedEmployees=()=>isFullScope()?state.employees:state.employees.filter(e=>(e.sites||[]).some(id=>scopedSiteIds().includes(id))||scopedSiteIds().some(sid=>tempOverlapsMonth(e,sid))||state.shifts.some(s=>s.employeeId===e.id&&scopedSiteIds().includes(s.siteId)));
  const monthBounds=()=>[ymd(new Date(month.getFullYear(),month.getMonth(),1)),ymd(new Date(month.getFullYear(),month.getMonth()+1,0))];
  const tempOverlapsMonth=(e,siteId)=>{const [a,b]=monthBounds();return (e.tempAssignments||[]).some(t=>t.siteId===siteId&&t.from<=b&&t.to>=a);};
  const tempActiveOn=(e,siteId,date)=>(e.tempAssignments||[]).some(t=>t.siteId===siteId&&t.from<=date&&date<=t.to);
  const eligibleForSite=(e,siteId,date)=>!!e&&((e.sites||[]).includes(siteId)||tempActiveOn(e,siteId,date));
  const tempAssignmentLabel=t=>`${siteLabel(t.siteId)} (${fmtDate(dateObj(t.from),{day:'2-digit',month:'2-digit'})}–${fmtDate(dateObj(t.to),{day:'2-digit',month:'2-digit'})})`;

  const scopedAbsences=()=>{const ids=new Set(scopedEmployees().map(e=>e.id));return isFullScope()?state.absences:state.absences.filter(a=>ids.has(a.employeeId));};
  const logChange=e=>{(state.changeLog=state.changeLog||[]).push({id:id('chg'),at:new Date().toISOString(),byId:currentUser().id,byName:currentUser().name,byRole:roleNames[currentRole()]||currentRole(),...e});};
  const changeKey=(employeeId,date)=>`${employeeId}|${date}`;
  const changesSince=days=>{const cut=Date.now()-days*86400000;return (state.changeLog||[]).filter(c=>new Date(c.at).getTime()>=cut);};
  const highlightCutoffFor=c=>{const seen=c.employeeId?(state.changeSeen?.[c.employeeId]||''):'';const b=state.highlightsClearedAt||'';return seen>b?seen:b;};
  const unseenChangesFor=empId=>{const cut=highlightCutoffFor({employeeId:empId});return (state.changeLog||[]).filter(c=>c.employeeId===empId&&c.action!=='angelegt'&&!c.dismissed&&(!cut||c.at>cut));};
  // Times are shown in the company time zone so a terminal or tablet with a
  // different device time zone cannot display them shifted by an hour.
  const DISPLAY_TIME_ZONE='Europe/Berlin';
  const fmtChangeTime=iso=>new Intl.DateTimeFormat('de-DE',{timeZone:DISPLAY_TIME_ZONE,day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date(iso));
  // Für Buchungsereignisse zählt die gebuchte Zeit (effective_time), nicht die
  // Aufnahmezeit (server_time): Eine Nachbuchung für gestern wird heute erfasst
  // und sonst mit dem heutigen Datum angezeigt.
  const fmtEventChangeTime=ev=>fmtChangeTime(ev?.effective_time||ev?.server_time);
  const scopeHint=()=>currentRole()==='site_lead'?`<div class="notice-strip scope-hint"><b>Objektbereich:</b> Sichtbar sind nur Daten der zugewiesenen Objekte${activeCoverages().length?` sowie der aktiven Vertretung (${activeCoverages().map(c=>safe(siteLabel(c.siteId))).join(', ')})`:''}. Andere Objekte und deren Personal sind ausgeblendet.</div>`:'';
  const coverageNotice=()=>{const cs=activeCoverages();if(!cs.length)return'';const parts=cs.map(c=>{const until=fmtDate(dateObj(c.to),{day:'2-digit',month:'2-digit',year:'numeric'});return `${safe(siteLabel(c.siteId))}${c.note?` (${safe(c.note)})`:''} bis ${until}`;});return `<div class="notice-strip coverage-strip"><b>Krankheitsvertretung aktiv:</b> Temporärer Zugriff auf ${parts.join(', ')}. Nach Ablauf gilt wieder nur der eigene Objektbereich.</div>`;};


  const linkedEmployee=()=>{const u=currentUser();return u.employeeId?employeeBy(u.employeeId):null;};
  const roleNames={management:'Geschäftsführung',admin:'Administrator',dispatcher:'Disposition / Verwaltung',site_lead:'Objektleitung',employee:'Mitarbeiter'};
  const greeting=()=>{const h=new Date().getHours();const name=(currentUser().name||'').trim().split(/\s+/)[0]||'zusammen';const [text,icon]=h>=5&&h<11?['Guten Morgen','☀️']:h>=11&&h<18?['Guten Tag','👋']:['Guten Abend','🌙'];return `${text}, ${safe(name)} <span class="fs-23">${icon}</span>`;};
  const page=document.querySelector('#page'), modalRoot=document.querySelector('#modal-root'), toastRoot=document.querySelector('#toast-root');
  const safe=(s='')=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  // Antwort als JSON lesen - auch wenn der Server HTML oder nichts liefert.
  // Verhindert "JSON.parse: unexpected character" im Browser bei Fehlerseiten.
  async function readJson(res){
    try{ return await res.json(); }
    catch(_){ return {}; }
  }
  const saveNow=async()=>{
    if(!csrfToken) return false;
    clearTimeout(saveTimer);
    try{
      const res=await fetch('/api/state',{method:'PATCH',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({version:appVersion,state})});
      if(res.status===409){toast('Der Stand wurde zwischenzeitlich geändert. Bitte Seite neu laden.',true);return false;}
      if(res.status===401){location.href='/';return false;}
      if(res.status===413){const data=await readJson(res);toast(data.error||'Der Datensatz ist zu groß. Die Änderung wurde nicht gespeichert.',true);return false;}
      if(!res.ok){const data=await readJson(res);toast(data.error||'Speichern fehlgeschlagen.',true);return false;}
      const data=await readJson(res);appVersion=data.version;return true;
    }catch(_){toast('Server nicht erreichbar. Änderungen nicht gespeichert.',true);return false;}
  };
  const save=()=>{
    if(!csrfToken) return;
    clearTimeout(saveTimer);
    saveTimer=setTimeout(()=>{saveNow().catch(()=>{});},250);
  };
  const id=prefix=>`${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,6)}`;
  const initials=e=>`${(e.first||'?')[0]}${(e.last||'')[0]}`.toUpperCase();
  const fullName=e=>`${e.first} ${e.last}`;
  const siteBy=id=>state.sites.find(s=>s.id===id);
  const customerBy=id=>state.customers.find(c=>c.id===id);
  const employeeBy=id=>state.employees.find(e=>e.id===id);
  const fmtDate=(date,opts={day:'numeric',month:'short'})=>new Intl.DateTimeFormat('de-DE',opts).format(date);
  const dateObj=s=>{const [a,b,c]=s.split('-').map(Number);return new Date(a,b-1,c);};
  const timeToMin=s=>{const [h,m]=s.split(':').map(Number);return h*60+m;};
  const shiftDuration=sh=>{let dur=timeToMin(sh.end)-timeToMin(sh.start);if(dur<=0)dur+=1440;return dur;};
  function toast(msg,error=false){toastRoot.innerHTML=`<div class="toast ${error?'error':''}">${safe(msg)}</div>`;setTimeout(()=>toastRoot.innerHTML='',3000);}
  function pageTitle(eyebrow,title,sub,action=''){return `<div class="page-heading"><div><div class="eyebrow">${eyebrow}</div><h1>${title}</h1><div class="subheading">${sub}</div></div><div class="page-actions">${action}</div></div>`;}
  function stat(label,value,note,icon,color=''){return `<div class="stat-card"><div class="stat-top"><span>${label}</span><span class="stat-icon ${color}">${icon}</span></div><div class="stat-value">${value}</div><div class="stat-foot">${note}</div></div>`;}
  function pill(text,color='gray'){return `<span class="pill pill-${color}">${safe(text)}</span>`;}
  function siteLabel(sid){return siteBy(sid)?.name||'Objekt entfernt';}
  function currentShifts(){return state.shifts.filter(s=>s.date===ymd(today));}
  function alerts(){
    const list=[];const current=currentShifts().filter(s=>scopedSiteIds().includes(s.siteId));
    const todayUnfilled=current.filter(s=>!s.employeeId); if(todayUnfilled.length)list.push({type:'red',icon:'!',text:`<b>${todayUnfilled.length} offene Schicht${todayUnfilled.length>1?'en':''} heute</b> – ${safe(siteLabel(todayUnfilled[0].siteId))} benötigt noch eine Besetzung.`,age:'Jetzt'});
    const future=state.shifts.filter(s=>!s.employeeId&&s.date>=ymd(today)&&scopedSiteIds().includes(s.siteId)).slice(0,4); if(!todayUnfilled.length&&future.length)list.push({type:'orange',icon:'!',text:`<b>${future.length} offene Schicht${future.length>1?'en':''}</b> in der Planung – bitte Besetzung prüfen.`,age:'Planung'});
    for(const a of scopedAbsences().filter(a=>a.date>=ymd(today)).slice(0,2)){const e=employeeBy(a.employeeId);if(e)list.push({type:'orange',icon:'↗',text:`<b>${safe(fullName(e))}</b> ist am ${fmtDate(dateObj(a.date))} als ${safe(a.type.toLowerCase())} eingetragen.`,age:'Abwesenheit'});}
    return list;
  }
  function dashboard(){
    const sites=scopedSites(),emps=scopedEmployees();
    const nOpen=state.shifts.filter(s=>!s.employeeId&&s.date>=ymd(today)&&scopedSiteIds().includes(s.siteId)).length, todayS=currentShifts().filter(s=>scopedSiteIds().includes(s.siteId)), occupied=todayS.filter(s=>s.employeeId).length, under=sites.filter(site=>{const cnt=todayS.filter(s=>s.siteId===site.id&&s.employeeId).length;return cnt<site.need;}).length;
    const d=new Intl.DateTimeFormat('de-DE',{weekday:'long',day:'numeric',month:'long'}).format(today);
    const shifts=todayS.slice().sort((a,b)=>a.start.localeCompare(b.start));
    const shiftRows=shifts.length?shifts.map(s=>{const site=siteBy(s.siteId),emp=employeeBy(s.employeeId);return `<div class="today-row"><div class="time-range">${safe(s.start)}–${safe(s.end)}</div><span class="row-dot ${emp?'green':'orange'}"></span><div class="shift-name">${safe(s.label||'Dienst')}<div class="shift-sub">${emp?safe(fullName(emp)):'Besetzung offen'}</div></div><div class="site-name"><strong>${safe(site?.name||'Unbekanntes Objekt')}</strong>${safe(site?.customerId?customerBy(site.customerId)?.name||'':'' )}</div>${emp?pill('Besetzt','green'):pill('Offen','orange')}</div>`;}).join(''):'<div class="empty-state">Heute sind keine Schichten geplant.</div>';
    const alertItems=alerts();
    return `${pageTitle(d.split(', ')[0].toLocaleUpperCase('de-DE') + ', ' + d.slice(d.indexOf(', ')+2).toLocaleUpperCase('de-DE'),greeting(),'Hier ist die aktuelle Lage für deinen Betrieb.','<button class="btn btn-primary" data-action="new-shift">＋ Dienst anlegen</button>')}${coverageNotice()}${scopeHint()}<div class="grid stats-grid">${stat('Mitarbeiter',emps.length,`<strong>${emps.filter(e=>e.status==='Aktiv').length} aktiv</strong> · ${emps.filter(e=>e.status!=='Aktiv').length} abwesend`,'♙')}${stat('Kunden & Objekte',`${new Set(sites.map(s=>s.customerId)).size} <span class="fs-14-muted">/ ${sites.length}</span>`,'Aktive Kunden / Einsatzorte','⌂','green')}${stat('Einsätze heute',todayS.length,`${occupied} besetzt · ${todayS.length-occupied} offen`,'◷','orange')}${stat('Offene Schichten',nOpen,`${under} Objekt${under!==1?'e':''} heute unterbesetzt`,'!','red')}</div><div class="grid dashboard-grid"><section class="panel"><div class="panel-head"><div><h2>Heutige Einsätze</h2><p>${d} · ${todayS.length} geplante Schichten</p></div><button class="text-link" data-nav="schedule">Zum Dienstplan →</button></div><div class="today-list">${shiftRows}</div></section><section class="panel"><div class="panel-head"><div><h2>Besetzung im Überblick</h2><p>Aktueller Stand des Tages</p></div></div><div class="mini-stat"><span class="mini-icon">✓</span><div class="mini-content"><b>${todayS.length?Math.round(occupied/todayS.length*100):100}%</b><span>der Schichten besetzt</span></div><span class="mini-trend">${occupied} / ${todayS.length}</span></div><div class="mini-stat"><span class="mini-icon" class="badge-warn">⌂</span><div class="mini-content"><b>${under}</b><span>Objekte unter Sollbesetzung</span></div></div><div class="mini-stat"><span class="mini-icon" class="badge-danger">♧</span><div class="mini-content"><b>${scopedAbsences().filter(a=>a.date===ymd(today)).length}</b><span>Abwesenheiten heute</span></div></div></section></div><section class="panel alerts-panel"><div class="panel-head"><div><h2>Aufmerksamkeit erforderlich</h2><p>Offene Punkte für die Disposition</p></div>${alertItems.length?pill(`${alertItems.length} Hinweise`,'orange'):pill('Alles im grünen Bereich','green')}</div>${alertItems.length?alertItems.map(a=>`<div class="alert-row"><span class="alert-mark ${a.type}">${a.icon}</span><div class="alert-text">${a.text}</div><span class="alert-age">${a.age}</span></div>`).join(''):'<div class="empty-state">Aktuell keine offenen Hinweise.</div>'}</section><div class="section-bar"><div><h2>Objektstatus</h2><p>Heutige Besetzung nach Einsatzort</p></div><button class="text-link" data-nav="sites">Alle Objekte →</button></div><div class="grid cards-grid">${sites.map(s=>{const shiftsHere=todayS.filter(x=>x.siteId===s.id),filled=shiftsHere.filter(x=>x.employeeId).length,ratio=s.need?Math.min(100,Math.round(filled/s.need*100)):100;return `<article class="card object-card"><div class="object-top"><span class="object-icon">⌂</span>${ratio>=100?pill('Soll erfüllt','green'):pill('Unterbesetzt','orange')}</div><h3>${safe(s.name)}</h3><div class="object-client">${safe(customerBy(s.customerId)?.name||'Kein Kunde zugeordnet')}</div><div class="object-address">${safe(s.address)}</div><div class="object-meta"><span>Heute geplant <b>${shiftsHere.length}</b></span><span>Besetzung <b>${filled}/${s.need}</b></span></div></article>`;}).join('')}</div><div class="app-version-footer"><span>Wachtwerk Pro</span><span class="app-version">Version ${safe(String(appReleaseVersion || '—'))}</span></div>`;
  }
  function schedule(){
    const monthName=new Intl.DateTimeFormat('de-DE',{month:'long',year:'numeric'}).format(month);
    const monthLabel=monthName.charAt(0).toUpperCase()+monthName.slice(1);
    const monthKey=`${month.getFullYear()}-${String(month.getMonth()+1).padStart(2,'0')}`;
    const days=new Date(month.getFullYear(),month.getMonth()+1,0).getDate();
    const targetSites=selectedSiteIds.map(siteBy).filter(Boolean);
    const monthShifts=state.shifts.filter(s=>s.date.startsWith(monthKey));
    const visible=monthShifts.filter(s=>selectedSiteIds.includes(s.siteId));
    const people=state.employees.filter(e=>isPlanable(e)&&selectedSiteIds.some(id=>(e.sites||[]).includes(id)||tempOverlapsMonth(e,id)));
    const filtered=people.filter(e=>(employeeFilter==='all'||e.id===employeeFilter)&&(`${fullName(e)} ${e.number} ${e.role}`).toLowerCase().includes(search.toLowerCase()));
    const shiftCode=s=>{const custom=String(s.code||'').trim().toUpperCase();if(custom)return custom.slice(0,3);const label=(s.label||'').toLocaleLowerCase('de-DE'),start=s.start||'';if(label.includes('früh')||start==='06:00')return'F';if(label.includes('spät')||start==='14:00')return'S';if(label.includes('nacht')||start==='22:00'||timeToMin(s.end)<=timeToMin(start))return'N';return'T';};
    const dayMeta=Array.from({length:days},(_,i)=>{const d=new Date(month.getFullYear(),month.getMonth(),i+1);return{date:ymd(d),day:i+1,weekday:['So','Mo','Di','Mi','Do','Fr','Sa'][d.getDay()],weekend:d.getDay()===0||d.getDay()===6};});
    const heads=dayMeta.map(d=>`<th class="date-col ${d.weekend?'weekend':''} ${d.date===ymd(today)?'today-col':''}"><span class="matrix-day-number">${String(d.day).padStart(2,'0')}</span><span class="week-day">${d.weekday}</span></th>`).join('');
    const recentChanges=changesSince(30).filter(c=>selectedSiteIds.includes(c.siteId));
    const highlightChanges=recentChanges.filter(c=>c.action!=='angelegt'&&!c.dismissed&&(!highlightCutoffFor(c)||c.at>highlightCutoffFor(c)));const changeByCell=new Map();highlightChanges.forEach(c=>{if(c.employeeId&&c.date)changeByCell.set(changeKey(c.employeeId,c.date),c);});
    const changeRows=recentChanges.slice().sort((a,b)=>b.at.localeCompare(a.at)).slice(0,15);
    const archiveRows=(state.scheduleArchives||[]).filter(a=>a.month===monthKey&&selectedSiteIds.includes(a.siteId)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    const archivePanel=`<section class="panel table-panel archive-panel"><div class="panel-head"><div><h2>Dienstplan-Versionen</h2><p>Gespeicherte Objekt-Monat-Versionen – automatisch beim erfolgreichen Versand.</p></div><button class="btn btn-sm" data-action="load-archives">Server-Versionen laden</button></div><div class="data-table-wrap"><table><thead><tr><th>VERSION</th><th>OBJEKT</th><th>MONAT</th><th>GESENDET</th><th>VON</th><th>EMPFÄNGER</th><th>SPEICHERORT</th></tr></thead><tbody>${archiveRows.map(a=>`<tr><td><b>v${a.version}</b></td><td>${safe(a.siteName)}</td><td>${safe(a.monthLabel||a.month)}</td><td>${safe(fmtChangeTime(a.createdAt))}</td><td>${safe(a.createdBy||'—')}</td><td>${a.recipients||0}</td><td>${a.storage==='server'?pill('Server','green'):pill('Lokal','orange')}</td></tr>`).join('')||'<tr><td colspan="7"><div class="empty-state">Noch keine Version gespeichert. Beim nächsten Versand wird automatisch eine Objekt-Monat-Version angelegt.</div></td></tr>'}</tbody></table></div></section>`;

    const changeTable=`<section class="panel table-panel change-panel"><div class="panel-head"><div><h2>Änderungen im Dienstplan</h2><p>Wer hat wann was geändert – sichtbar nur für Disposition und Objektleitung, nicht im Mitarbeiterportal.</p></div><button class="btn btn-sm" data-action="clear-highlights">Alle Markierungen entfernen</button></div><div class="data-table-wrap"><table><thead><tr><th>ZEIT</th><th>OBJEKT</th><th>MITARBEITER</th><th>ÄNDERUNG</th><th>VON</th><th>GRUND</th><th></th></tr></thead><tbody>${changeRows.map(c=>{const emp=c.employeeId?employeeBy(c.employeeId):null;return `<tr class="${c.dismissed?'change-dismissed':''}"><td>${safe(fmtChangeTime(c.at))}</td><td>${safe(siteLabel(c.siteId))}</td><td>${emp?safe(fullName(emp)):'—'}</td><td>${safe(c.detail)}</td><td>${safe(c.byName)}<small class="cell-sub">${safe(c.byRole||'')}</small></td><td>${safe(c.reason||'—')}</td><td><button class="table-actions" data-action="toggle-change-highlight" data-id="${c.id}" aria-label="Markierung umschalten" title="${c.dismissed?'Markierung wieder anzeigen':'Markierung entfernen'}">${c.dismissed?'↺':'✕'}</button></td></tr>`;}).join('')||'<tr><td colspan="7"><div class="empty-state">Noch keine Änderungen im gewählten Zeitraum.</div></td></tr>'}</tbody></table></div></section>`;
    const rows=filtered.map(e=>{
      const employeeShifts=visible.filter(s=>s.employeeId===e.id);
      const planned=employeeShifts.reduce((sum,s)=>sum+shiftDuration(s)/60,0);
      const captured=Number(e.actualHoursByMonth?.[monthKey]||0);
      const actual=captured||planned;
      const cells=dayMeta.map(d=>{
        const assigned=employeeShifts.filter(s=>s.date===d.date);
        const absence=state.absences.find(a=>a.employeeId===e.id&&a.date===d.date);
        const codes=assigned.map(s=>shiftCode(s));
        const content=assigned.length?assigned.map(s=>{const code=shiftCode(s);return `<button class="shift-chip code-${code.toLowerCase()}" data-action="edit-shift" data-id="${s.id}" title="${safe(s.label||code)} · ${safe(s.start)}–${safe(s.end)}${selectedSiteIds.length>1?` · ${safe(siteLabel(s.siteId))}`:''}">${code}</button>`;}).join(''):(absence?`<span class="shift-code absence" title="${safe(absence.type)}">${/krank/i.test(absence.type)?'K':/frei/i.test(absence.type)?'F':/wunsch/i.test(absence.type)?'W':'U'}</span>`:'<span class="shift-free">-</span>');
        const chg=changeByCell.get(changeKey(e.id,d.date));return `<td class="date-cell ${d.weekend?'weekend':''} ${d.date===ymd(today)?'today-col':''} ${chg?'changed-cell':''}" data-cell-employee="${e.id}" data-cell-date="${d.date}" title="${chg?`Geändert ${fmtChangeTime(chg.at)} von ${chg.byName}: ${chg.detail} (${chg.reason||''})`:''}">${content}<button class="add-shift" data-action="new-shift-cell" data-employee="${e.id}" data-date="${d.date}" title="Dienst hinzufügen">＋</button></td>`;
      }).join('');
      return `<tr class="person-row"><td><div class="matrix-person"><span class="person-dot">${initials(e)}</span><div><b>${safe(fullName(e))}</b><small>${safe(e.role)}${e.status!=='Aktiv'?` · ${safe(e.status)}`:''}${selectedSiteIds.some(id=>tempOverlapsMonth(e,id)&&!((e.sites||[]).includes(id)))?' · temporär':''}</small></div></div></td>${cells}<td class="hours-col planned-hours" title="Vertragliche Monatsstunden">${safe(e.hours||0)}</td><td class="hours-col actual-hours" title="Ist-Stunden aus den geplanten Schichten dieses Monats">${actual.toFixed(1)}</td></tr>`;
    }).join('');
    const coverageRow=(site,pattern)=>`<tr class="coverage-row cover-${pattern.code.toLowerCase()}"><td><span class="coverage-shift">${safe(pattern.label)} (${pattern.code})</span><small class="coverage-time">${safe(pattern.start)}–${safe(pattern.end)}</small></td>${dayMeta.map(d=>{const matching=visible.filter(s=>s.siteId===site.id&&s.date===d.date&&s.label===pattern.label&&s.start===pattern.start&&s.end===pattern.end);const filled=matching.filter(s=>s.employeeId).length;return `<td class="${d.weekend?'weekend':''} ${d.date===ymd(today)?'today-col':''} ${filled<matching.length?'coverage-cell-open':''}" title="${filled} besetzt, ${matching.length-filled} offen">${filled}/${matching.length}</td>`;}).join('')}<td class="hours-col"></td><td class="hours-col"></td></tr>`;
    const totalOpen=visible.filter(s=>!s.employeeId).length, totalFilled=visible.length-totalOpen;
    const totalIst=filtered.reduce((sum,e)=>sum+visible.filter(s=>s.employeeId===e.id).reduce((a,s)=>a+shiftDuration(s)/60,0),0);
    // __BUILD_LEGEND_MODELS_START__
    const buildLegendModels=models=>{const codeOf=m=>{const c=String(m.code||'').trim().toUpperCase();if(c)return c.slice(0,3);const label=(m.label||'').toLocaleLowerCase('de-DE'),start=m.start||'';if(label.includes('früh')||start==='06:00')return'F';if(label.includes('spät')||start==='14:00')return'S';if(label.includes('nacht')||start==='22:00'||(m.end&&m.start&&m.end<=start))return'N';return'T';};const normLabel=m=>{const c=codeOf(m);const lab=String(m.label||m.code||'Dienst');return lab.toLowerCase().startsWith(`${c} `.toLowerCase())?lab.slice(c.length+1):lab;};return [...new Map(models.map(m=>{const c=codeOf(m);return [`${c}|${m.start}|${m.end}`,{code:c,label:normLabel(m),start:m.start,end:m.end}];})).values()];};
    // __BUILD_LEGEND_MODELS_END__
    const legendModels=buildLegendModels([...scopedSites().filter(s=>selectedSiteIds.includes(s.id)).flatMap(s=>(s.shiftModels||[])),...visible.map(s=>({code:shiftCodeOf(s),label:s.label||s.code||'Dienst',start:s.start,end:s.end}))]);
    const coverageRows=targetSites.flatMap(site=>{const models=(site.shiftModels||[]).map(m=>({code:shiftCodeOf(m),label:m.label,start:m.start,end:m.end}));const siteShifts=visible.filter(s=>s.siteId===site.id).map(s=>({code:shiftCode(s),label:s.label||'Dienst',start:s.start,end:s.end}));const unique=[...new Map([...models,...siteShifts].map(p=>[`${p.code}|${p.start}|${p.end}`,p])).values()];const group=selectedSiteIds.length>1?`<tr class="coverage-group"><td colspan="${days+3}">${safe(site.name)}</td></tr>`:'';return group+unique.map(pattern=>coverageRow(site,pattern)).join('');}).join('');
    const objectName=targetSites.map(s=>s.name).join(' · ')||'Kein Objekt ausgewählt';
    return `${pageTitle('DISPOSITION','Dienstplanung','Objekt- und schichtbezogener Monatsplan – mehrere Schichtmodelle je Standort, Stunden und Besetzung auf einen Blick.','<button class="btn" data-action="generate-standard-shifts">＋ Stammdienste übernehmen</button><button class="btn" data-action="export-shifts">⇩ CSV-Export</button>'+((state.company?.emailEnabled)?'<button class="btn" data-action="send-all-matrices">✉ Alle Matrizen</button><button class="btn" data-action="send-selected-matrices">✉ Objekt-Matrizen</button>':'')+'<button class="btn" data-action="print-matrix">▣ PDF exportieren / drucken</button><button class="btn btn-primary" data-action="new-shift">＋ Dienst anlegen</button>')}${coverageNotice()}<div class="notice-strip"><b>Ist-Stunden:</b> Die Ist-Stunden werden aus den geplanten Schichten des Monats berechnet. Eine separate Zeiterfassung (Kommen/Gehen, Nachweise) ist nicht enthalten; die Werte sind daher Plan-Ist-Werte, keine tatsächlich gestempelte Arbeitszeit. Konfliktprüfungen erfolgen beim Speichern und sind keine Rechtskonformitätsgarantie.</div><section class="panel" id="matrix-panel"><div class="print-head">${state.company?.logoDataUrl?`<img class="print-logo" src="${safe(state.company.logoDataUrl)}" alt="Firmenlogo">`:''}<div class="print-brand">Wachtwerk · ${safe(state.company?.name||'Unternehmen')}</div><h1>Monats-Dienstplan</h1><div class="print-meta"><span><b>Objekt / Standort:</b> ${safe(objectName)}</span><span><b>Monat / Jahr:</b> ${safe(monthLabel)}</span></div></div><div class="schedule-toolbar"><div class="month-switch"><button class="square-btn" data-action="prev-month" aria-label="Vorheriger Monat">‹</button><strong>${safe(monthLabel)}</strong><button class="square-btn" data-action="next-month" aria-label="Nächster Monat">›</button><button class="btn btn-sm" data-action="this-month">Heute</button></div><div class="schedule-legend"><span><i class="legend-dot" class="bg-green"></i>Früh (F)</span><span><i class="legend-dot" class="bg-blue-soft"></i>Spät (S)</span><span><i class="legend-dot" class="bg-purple"></i>Nacht (N)</span><span><i class="legend-dot" class="bg-orange"></i>Urlaub / Krank</span></div></div><div class="matrix-context"><div><span>Objekt / Standort</span><strong>${safe(objectName)}</strong></div><div><span>Monat / Jahr</span><strong>${safe(monthLabel)}</strong></div>${state.company?.logoDataUrl?`<div class="matrix-logo"><img src="${safe(state.company.logoDataUrl)}" alt="Firmenlogo"></div>`:''}</div><div class="filters-row" class="pad-14-my-12"><div class="filters-left"><fieldset class="object-picker"><legend>Objekte (max. 3)</legend>${scopedSites().map(s=>`<label class="object-choice"><input type="checkbox" data-site-choice value="${s.id}" ${selectedSiteIds.includes(s.id)?'checked':''}> ${safe(s.name)}</label>`).join('')}</fieldset><select class="select" id="employee-filter"><option value="all">Alle Mitarbeiter</option>${people.map(e=>`<option value="${e.id}" ${employeeFilter===e.id?'selected':''}>${safe(fullName(e))}</option>`).join('')}</select></div><label class="search-box">⌕<input id="schedule-search" placeholder="Mitarbeiter suchen…" value="${safe(search)}"></label></div><div class="matrix-wrap"><table class="matrix template-matrix"><thead><tr><th class="employee-col">Mitarbeiter / Position</th>${heads}<th class="hours-col">Soll-Std.</th><th class="hours-col">Ist-Std.</th></tr></thead><tbody>${rows||`<tr><td colspan="${days+3}"><div class="empty-state">Für dieses Objekt sind keine Mitarbeiter zugeordnet.</div></td></tr>`}${coverageRows}</tbody></table></div><div class="matrix-summary ${totalOpen?'understaffed':''}"><span><b>${safe(objectName)}</b></span><span><b>${visible.length}</b> Schichten</span><span><b>${totalFilled}</b> besetzt</span><span><b>${totalOpen}</b> offen</span><span><b>${totalIst.toFixed(1)} h</b> Ist gesamt</span><span><b>${filtered.length}</b> Mitarbeiter</span></div></section><div class="schedule-legend-copy" id="matrix-legend">${legendModels.map(m=>`<span><b>${safe(shiftCodeOf(m))}</b> ${safe(m.label)} ${safe(m.start)}–${safe(m.end)}</span>`).join('')}<span><b>U</b> Urlaub</span><span><b>K</b> Krank</span><span><b>-</b> Frei</span><span><b>✎</b> geändert</span></div>${changeTable}${archivePanel}<section class="panel table-panel"><div class="panel-head"><div><h2>Einzelschichten · ${safe(objectName)}</h2><p>${safe(monthLabel)} · Änderbare Einsatzdetails und Besetzungsstatus</p></div><div class="table-tools"><select class="select" id="shift-list-filter"><option value="all">Alle Mitarbeiter</option>${people.map(e=>`<option value="${e.id}" ${shiftListFilter===e.id?'selected':''}>${safe(fullName(e))}</option>`).join('')}</select><select class="select" id="shift-status-filter"><option value="all" ${shiftStatusFilter==='all'?'selected':''}>Alle</option><option value="open" ${shiftStatusFilter==='open'?'selected':''}>Nur offen</option><option value="filled" ${shiftStatusFilter==='filled'?'selected':''}>Nur besetzt</option></select><button class="text-link" data-action="export-shifts">CSV herunterladen ↓</button></div></div><div class="data-table-wrap"><table><thead><tr><th>DATUM</th><th>ZEIT</th><th>OBJEKT</th><th>MITARBEITER</th><th>STATUS</th><th></th></tr></thead><tbody>${visible.filter(s=>shiftListFilter==='all'||s.employeeId===shiftListFilter).filter(s=>shiftStatusFilter==='all'||(shiftStatusFilter==='open'?!s.employeeId:Boolean(s.employeeId))).slice().sort((a,b)=>a.date.localeCompare(b.date)||a.start.localeCompare(b.start)).map(s=>`<tr><td>${fmtDate(dateObj(s.date),{day:'2-digit',month:'short',year:'numeric'})}</td><td>${safe(s.start)}–${safe(s.end)}</td><td>${safe(siteLabel(s.siteId))}</td><td>${safe(s.employeeId?fullName(employeeBy(s.employeeId)||{first:'?',last:''}):'—')}</td><td>${s.employeeId?pill('Besetzt','green'):pill('Offen','orange')}</td><td><button class="table-actions" data-action="edit-shift" data-id="${s.id}" aria-label="Schicht bearbeiten">···</button></td></tr>`).join('')||'<tr><td colspan="6"><div class="empty-state">Keine Schichten in diesem Monat.</div></td></tr>'}</tbody></table></div></section>`;
  }
  const shiftCodeOf=s=>{const custom=String(s.code||'').trim().toUpperCase();if(custom)return custom.slice(0,3);const label=(s.label||'').toLocaleLowerCase('de-DE'),start=s.start||'';if(label.includes('früh')||start==='06:00')return'F';if(label.includes('spät')||start==='14:00')return'S';if(label.includes('nacht')||start==='22:00'||timeToMin(s.end)<=timeToMin(start))return'N';return'T';};
  const DEFAULT_QUALIFICATIONS=['§34a Sachkunde','§34a Unterrichtung','Erste Hilfe','Brandschutz','Waffensachkunde','Führerschein B','Deutschkenntnisse C1'];
  // Der Katalog ist pflegbar und wird in den Einstellungen der Firma gespeichert.
  const QUALIFICATIONS=()=>{const list=state.company?.qualifications;return Array.isArray(list)&&list.length?list:DEFAULT_QUALIFICATIONS;};
  const qualListOf=o=>Array.isArray(o?.qualList)&&o.qualList.length?o.qualList:(o?.qual?String(o.qual).split(/\s*,\s*/).filter(Boolean):[]);
  const qualPicker=(selected=[],name='qualList')=>{const set=new Set(selected);return `<div class="qual-picker" data-qual-picker="${name}">${QUALIFICATIONS().map(q=>`<label class="qual-option"><input type="checkbox" value="${safe(q)}" ${set.has(q)?'checked':''}><span>${safe(q)}</span></label>`).join('')}</div>`;};
  const selectedQuals=form=>[...form.querySelectorAll('.qual-picker input[type="checkbox"]:checked')].map(i=>i.value);

  const datesBetween=(from,to)=>{const out=[];let d=dateObj(from),end=dateObj(to);while(d<=end){out.push(ymd(d));d=new Date(d.getFullYear(),d.getMonth(),d.getDate()+1);}return out;};
  const absenceGroupOf=a=>{if(!a)return[];const same=x=>x.employeeId===a.employeeId&&x.type===a.type&&(x.note||'')===(a.note||'');const all=(state.absences||[]).filter(same);const byDate=new Map(all.map(x=>[x.date,x]));let start=dateObj(a.date),end=dateObj(a.date);const step=(d,n)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n);while(byDate.has(ymd(step(start,-1))))start=step(start,-1);while(byDate.has(ymd(step(end,1))))end=step(end,1);return datesBetween(ymd(start),ymd(end)).map(d=>byDate.get(d)).filter(Boolean);};
  const groupAbsenceRanges=list=>{const sorted=[...list].sort((a,b)=>`${a.employeeId}|${a.type}|${a.note||''}`.localeCompare(`${b.employeeId}|${b.type}|${b.note||''}`)||a.date.localeCompare(b.date));const out=[];sorted.forEach(a=>{const last=out[out.length-1];const contiguous=last&&last.employeeId===a.employeeId&&last.type===a.type&&(last.note||'')===(a.note||'')&&datesBetween(last.to,a.date).length===2;if(contiguous){last.to=a.date;last.days++;last.ids.push(a.id);}else out.push({employeeId:a.employeeId,type:a.type,note:a.note||'',from:a.date,to:a.date,days:1,ids:[a.id],id:a.id});});return out;};
  const absenceRangeLabel=g=>g.days>1?`${fmtDate(dateObj(g.from),{day:'2-digit',month:'short'})} – ${fmtDate(dateObj(g.to),{day:'2-digit',month:'short',year:'numeric'})}`:fmtDate(dateObj(g.from),{weekday:'short',day:'2-digit',month:'short'});

  const siteAbbrev=site=>{const words=(site?.name||'').split(/\s+/).filter(w=>w.length>2&&!['am','der','die','das','zum','zur'].includes(w.toLowerCase()));const abbr=words.slice(0,2).map(w=>w[0]).join('').toUpperCase();return abbr||(site?.name||'?').slice(0,2).toUpperCase();};
  function personalMatrixHTML(emp,opts={}){
    const monthName=new Intl.DateTimeFormat('de-DE',{month:'long',year:'numeric'}).format(month);
    const monthKey=`${month.getFullYear()}-${String(month.getMonth()+1).padStart(2,'0')}`;
    const days=new Date(month.getFullYear(),month.getMonth()+1,0).getDate();
    const myShifts=state.shifts.filter(s=>s.employeeId===emp.id&&s.date.startsWith(monthKey)&&(currentRole()!=='site_lead'||scopedSiteIds().includes(s.siteId)));
    const myAbs=state.absences.filter(a=>a.employeeId===emp.id&&a.date.startsWith(monthKey));
    const changedDates=new Set(unseenChangesFor(emp.id).map(c=>c.date));
    const heads=Array.from({length:days},(_,i)=>{const d=new Date(month.getFullYear(),month.getMonth(),i+1),wk=d.getDay();return `<th class="date-col ${wk===0||wk===6?'weekend':''} ${ymd(d)===ymd(today)?'today-col':''}"><span class="matrix-day-number">${String(i+1).padStart(2,'0')}</span><span class="week-day">${['So','Mo','Di','Mi','Do','Fr','Sa'][wk]}</span></th>`;}).join('');
    const cells=Array.from({length:days},(_,i)=>{const d=new Date(month.getFullYear(),month.getMonth(),i+1),date=ymd(d),wk=d.getDay();const assigned=myShifts.filter(s=>s.date===date);const abs=myAbs.find(a=>a.date===date);const chips=assigned.map(x=>{const c=shiftCodeOf(x),site=siteBy(x.siteId);return `<span class="shift-chip code-${c.toLowerCase()}" title="${safe(x.label||c)} ${safe(x.start)}–${safe(x.end)} · ${safe(siteLabel(x.siteId))}"><b>${c}</b><small>${safe(siteAbbrev(site))}</small></span>`;}).join('');
      const absChip=abs?`<span class="shift-code absence" title="${safe(abs.type)}">${/krank/i.test(abs.type)?'K':/frei/i.test(abs.type)?'F':/wunsch/i.test(abs.type)?'W':'U'}</span>`:'';
      const content=chips+absChip||'<span class="shift-free">-</span>';return `<td class="date-cell ${wk===0||wk===6?'weekend':''} ${date===ymd(today)?'today-col':''} ${changedDates.has(date)?'changed-day':''}" title="${changedDates.has(date)?'Dieser Tag wurde geändert':''}">${content}</td>`;}).join('');
    const personalPlanned=myShifts.reduce((sum,s)=>sum+shiftDuration(s)/60,0);
    const legendSites=[...new Map(myShifts.map(x=>[x.siteId,siteBy(x.siteId)])).values()].filter(Boolean);
    return `<div class="personal-matrix-head"><div><b>${safe(fullName(emp))}</b><span>${safe(emp.number)} · ${safe(emp.role)}</span></div><div>${safe(monthName)} · Soll ${safe(emp.hours)} h</div></div><div class="matrix-wrap personal-matrix-wrap"><table class="matrix template-matrix personal-matrix"><thead><tr><th class="employee-col">Mitarbeiter</th>${heads}<th class="hours-col">Soll</th><th class="hours-col">Ist</th></tr></thead><tbody><tr class="person-row"><td><div class="matrix-person"><span class="person-dot">${initials(emp)}</span><div><b>${safe(fullName(emp))}</b><small>${safe(emp.role)}</small></div></div></td>${cells}<td class="hours-col planned-hours" title="Vertragliche Monatsstunden">${safe(emp.hours||0)}</td><td class="hours-col actual-hours" title="Ist-Stunden aus den geplanten Schichten dieses Monats">${personalPlanned.toFixed(1)}</td></tr></tbody></table></div><div class="personal-object-legend"><span class="pol-title">Dienstzeiten je Einsatzort</span>${legendSites.map(site=>`<div class="pol-site"><span class="pol-name"><b>${safe(siteAbbrev(site))}</b> ${safe(site.name)}</span><span class="pol-shifts">${(site.shiftModels||[]).map(m=>{const c=shiftCodeOf(m);return `<span class="pol-shift code-${c.toLowerCase()}"><b>${c}</b> ${safe(m.label)} ${safe(m.start)}–${safe(m.end)}</span>`;}).join('')||'<span class="pol-shift">keine Stammdienste hinterlegt</span>'}</span></div>`).join('')||'<div class="pol-empty">Keine Einsätze im Monat</div>'}</div><div class="schedule-legend-copy personal-matrix-legend"><span><b>U</b> Urlaub</span><span><b>K</b> Krank</span><span><b>W</b> Wunschfrei</span><span><b>-</b> Frei</span><span><b>T</b> sonstiger Tagdienst – Zeiten siehe Einsatzort</span><span class="changed-legend"><i></i> Gelb = geändert</span></div>`;
  }
  function employees(){
    const list=scopedEmployees().filter(e=>(`${fullName(e)} ${e.number} ${e.role} ${e.email}`).toLowerCase().includes(search.toLowerCase()));
    const rows=list.map(e=>{const hours=state.shifts.filter(s=>s.employeeId===e.id&&dateObj(s.date).getMonth()===month.getMonth()&&dateObj(s.date).getFullYear()===month.getFullYear()).reduce((a,s)=>a+shiftDuration(s)/60,0);const badge=(state.timeTracking?.tags||[]).find(t=>t.employee_id===e.id);return `<tr><td><div class="person-cell"><span class="person-dot">${initials(e)}</span><div><b>${safe(fullName(e))}</b><small>${safe(e.number)}</small></div></div></td><td>${safe(e.role)}</td><td>${safe(e.phone||'—')}<small class="block-muted-mt3">${safe(e.email||'')}</small></td><td>${badge?`<strong>${safe(badge.id)}</strong><small class="cell-sub">${safe(badge.status)}</small>`:'<span class="subheading">Kein Ausweis</span>'}</td><td>${(e.sites||[]).filter(x=>scopedSiteIds().includes(x)).length} Objekte${(e.tempAssignments||[]).filter(t=>scopedSiteIds().includes(t.siteId)&&t.to>=ymd(today)).length?` <small class="cell-sub">+ ${(e.tempAssignments||[]).filter(t=>scopedSiteIds().includes(t.siteId)&&t.to>=ymd(today)).length} temporär</small>`:''}</td><td>${safe(e.hours)} h / Monat</td><td>${e.status==='Aktiv'?pill(e.status,'green'):pill(e.status,'orange')}</td><td class="row-actions"><button class="text-link" data-action="employee-evaluation" data-id="${e.id}">Zeiten</button><button class="text-link" data-action="employee-matrix" data-id="${e.id}">Matrix</button>${canEditMaster()?`<button class="table-actions" data-action="edit-employee" data-id="${e.id}" aria-label="Mitarbeiter bearbeiten">···</button>`:''}</td></tr>`;}).join('');
    return `${pageTitle('PERSONAL','Mitarbeiter','Stammdaten, Qualifikationen und Objektzuweisungen im Überblick.',(canEditMaster()?'<button class="btn btn-primary" data-action="new-employee">＋ Mitarbeiter anlegen</button>':''))}<div class="notice-strip"><b>Datenschutz:</b> Personaldaten werden serverseitig gespeichert und sind nur für berechtigte Rollen sichtbar. Gesundheitsdaten werden nicht erfasst.</div>${scopeHint()}<section class="panel table-panel" class="mt-0"><div class="panel-head"><div><h2>Personalübersicht</h2><p>${list.length} Mitarbeiter · ${list.filter(e=>e.status==='Aktiv').length} aktiv${currentRole()==='site_lead'?' · nur zugewiesene Objekte':''}</p></div><div class="table-tools"><label class="search-box">⌕<input id="employee-search" placeholder="Name, Nummer suchen…" value="${safe(search)}"></label><button class="btn btn-sm" data-action="export-employees">⇩ CSV</button></div></div><div class="data-table-wrap"><table><thead><tr><th>MITARBEITER</th><th>FUNKTION</th><th>KONTAKT</th><th>NFC-AUSWEIS</th><th>OBJEKTZUWEISUNGEN</th><th>VERTRAG</th><th>STATUS</th><th></th></tr></thead><tbody>${rows||'<tr><td colspan="7"><div class="empty-state"><b>Keine Treffer</b>Bitte ändere den Suchbegriff.</div></td></tr>'}</tbody></table></div></section><div class="grid cards-grid" class="mt-15">${list.slice(0,3).map(e=>`<article class="card object-card"><div class="object-top"><span class="person-dot" class="size-37">${initials(e)}</span>${pill(e.status,e.status==='Aktiv'?'green':'orange')}</div><h3>${safe(fullName(e))}</h3><div class="object-client">${safe(e.role)} · ${safe(e.number)}</div><div class="object-address">Qualifikationen: ${safe(e.qual||'Keine hinterlegt')}<br><br>Objekte: ${(e.sites||[]).filter(x=>scopedSiteIds().includes(x)).map(siteLabel).map(safe).join(', ')||'Noch keine Zuweisung'}${(e.tempAssignments||[]).filter(t=>scopedSiteIds().includes(t.siteId)&&t.to>=ymd(today)).length?`<br><span class="text-muted-2">Temporär:</span> ${(e.tempAssignments||[]).filter(t=>scopedSiteIds().includes(t.siteId)&&t.to>=ymd(today)).map(tempAssignmentLabel).map(safe).join(' · ')}`:''}</div><div class="object-meta"><span>Monats-Soll <b>${safe(e.hours)} h</b></span><div class="button-row"><button class="text-link" data-action="employee-matrix" data-id="${e.id}">Matrix</button>${canEditMaster()?`<button class="text-link" data-action="edit-employee" data-id="${e.id}">Profil →</button>`:''}</div></div></article>`).join('')}</div>`;
  }
  function users(){
    const roleLabel={management:'Geschäftsführung',admin:'Administrator',dispatcher:'Disposition / Verwaltung',site_lead:'Objektleitung',employee:'Mitarbeiter'};
    const q=search.toLocaleLowerCase('de-DE');
    const list=(state.users||[]).filter(u=>`${u.name} ${u.email} ${roleLabel[u.role]||u.role}`.toLocaleLowerCase('de-DE').includes(q));
    const rows=list.map(u=>{
      const linked=u.employeeId?employeeBy(u.employeeId):null;
      const scope=u.role==='admin'||u.role==='management'||u.role==='dispatcher'?'Alle Objekte':u.role==='employee'?(linked?.sites||[]).map(siteLabel).join(', ')||'Persönliche Einsätze':(u.siteIds||[]).map(siteLabel).join(', ')||'Kein Objektbereich';
      const initials=(u.name||'?').split(/\s+/).slice(0,2).map(x=>x[0]||'').join('').toUpperCase();
      return `<tr><td><div class="person-cell"><span class="person-dot">${safe(initials)}</span><div><b>${safe(u.name)}</b><small>${u.employeeId?`Personalnr. ${safe(linked?.number||'nicht gefunden')}`:'Benutzerkonto'}</small></div></div></td><td>${safe(u.email)}</td><td>${pill(roleLabel[u.role]||u.role,u.role==='admin'?'red':u.role==='management'?'blue':u.role==='dispatcher'?'green':u.role==='site_lead'?'orange':'gray')}</td><td>${safe(scope)}</td><td>${u.status==='Aktiv'?pill('Aktiv','green'):pill('Deaktiviert','gray')}</td><td><button class="table-actions" data-action="edit-user" data-id="${u.id}" aria-label="Benutzer bearbeiten">···</button></td></tr>`;
    }).join('');
    const active=(state.users||[]).filter(u=>u.status==='Aktiv').length;
    const roles=[['management','Geschäftsführung','Unternehmensweite Fachaufsicht, Freigaben und Berichte. Benutzer- und Systemverwaltung sind getrennt.'],['admin','Administrator','Konten, Rollen, Objektbereiche und technische Systemkonfiguration.'],['dispatcher','Disposition / Verwaltung','Mitarbeiter, Einsatzplanung und Besetzungen.'],['site_lead','Objektleitung','Planung und Besetzung nur der zugewiesenen Objekte.'],['employee','Mitarbeiter','Eigenes Profil und persönliche Einsätze.']];
    const coverageRows=(state.coverages||[]).slice().sort((a,b)=>a.from.localeCompare(b.from)).map(c=>{const u=(state.users||[]).find(x=>x.id===c.userId),site=siteBy(c.siteId),t=ymd(today);const st=c.to<t?'Beendet':c.from>t?'Geplant':'Aktiv';return `<tr><td>${u?safe(u.name):'Konto entfernt'}</td><td>${safe(site?.name||'Objekt entfernt')}</td><td>${fmtDate(dateObj(c.from),{day:'2-digit',month:'2-digit',year:'numeric'})} – ${fmtDate(dateObj(c.to),{day:'2-digit',month:'2-digit',year:'numeric'})}</td><td>${safe(c.note||'—')}</td><td>${st==='Aktiv'?pill('Aktiv','green'):st==='Geplant'?pill('Geplant','blue'):pill('Beendet','gray')}</td><td><button class="table-actions" data-action="delete-coverage" data-id="${c.id}" aria-label="Vertretung löschen">···</button></td></tr>`;}).join('');
    const coveragePanel=`<section class="panel table-panel"><div class="panel-head"><div><h2>Krankheitsvertretung</h2><p>Temporärer Objektzugriff für Objektleitungen – z. B. bei Krankheit einer Kollegin oder eines Kollegen.</p></div><button class="btn btn-sm" data-action="new-coverage">＋ Vertretung eintragen</button></div><div class="data-table-wrap"><table><thead><tr><th>VERTRETUNG FÜR</th><th>OBJEKT</th><th>ZEITRAUM</th><th>GRUND / NOTIZ</th><th>STATUS</th><th></th></tr></thead><tbody>${coverageRows||'<tr><td colspan="6"><div class="empty-state">Keine Vertretungen eingetragen. Objektleitungen sehen ausschließlich ihren eigenen Objektbereich.</div></td></tr>'}</tbody></table></div></section>`;
    return `${pageTitle('ZUGRIFFSVERWALTUNG','Benutzer & Rechte','Konten, Rollen und Objektbereiche verwalten.','<button class="btn btn-primary" data-action="new-user">＋ Benutzer anlegen</button>')}<div class="notice-strip"><b>Rechteverwaltung:</b> Konten, Rollen und Objektbereiche werden serverseitig gespeichert und bei jeder Anmeldung geprüft. Passwörter werden gehasht, TOTP ist Pflicht. Einladungen werden nicht automatisch versendet.</div><div class="grid stats-grid">${stat('Benutzerkonten',(state.users||[]).length,`${active} aktiv · ${(state.users||[]).length-active} deaktiviert`,'♙')}${stat('Rollenprofile',5,'Geschäftsführung und Administrator getrennt','⚿','green')}${stat('Objektleitungen',(state.users||[]).filter(u=>u.role==='site_lead'&&u.status==='Aktiv').length,'mit zugewiesenem Objektbereich','⌂','orange')}${stat('Verknüpfte Personalprofile',(state.users||[]).filter(u=>u.employeeId).length,'Konto mit Mitarbeiterdatensatz','↔','blue')}</div><section class="panel table-panel" class="mt-0"><div class="panel-head"><div><h2>Benutzerkonten</h2><p>${list.length} von ${(state.users||[]).length} Konten</p></div><div class="table-tools"><label class="search-box">⌕<input id="user-search" placeholder="Name, E-Mail oder Rolle…" value="${safe(search)}"></label></div></div><div class="data-table-wrap"><table><thead><tr><th>BENUTZER</th><th>LOGIN-E-MAIL</th><th>ROLLE</th><th>VORGESEHENER OBJEKTBEREICH</th><th>STATUS</th><th></th></tr></thead><tbody>${rows||'<tr><td colspan="6"><div class="empty-state"><b>Keine Benutzer gefunden</b>Suchbegriff anpassen oder ein Konto anlegen.</div></td></tr>'}</tbody></table></div></section>${coveragePanel}<div class="section-bar" class="mt-20"><div><h2>Rollenübersicht</h2><p>Rechteprofile – serverseitig geprüft und technisch erzwungen.</p></div></div><div class="grid cards-grid role-cards">${roles.map(([role,title,desc])=>`<article class="card role-card"><div class="object-top"><span class="object-icon">${role==='admin'?'⚙':role==='management'?'◆':role==='dispatcher'?'▤':role==='site_lead'?'⌂':'♙'}</span>${pill(`${(state.users||[]).filter(u=>u.role===role).length} Konten`,role==='admin'?'red':role==='management'?'blue':role==='dispatcher'?'green':role==='site_lead'?'orange':'gray')}</div><h3>${safe(title)}</h3><div class="object-address">${safe(desc)}</div></article>`).join('')}</div>`;
  }
  function me(){
    const emp=linkedEmployee();
    const monthName=new Intl.DateTimeFormat('de-DE',{month:'long',year:'numeric'}).format(month);
    const monthKey=`${month.getFullYear()}-${String(month.getMonth()+1).padStart(2,'0')}`;
    if(!emp){
      return `${pageTitle('MEIN BEREICH','Mein Dienstplan','Persönlicher Bereich', '')}<div class="notice-strip"><b>Kein Personalprofil verknüpft.</b> Dieses Benutzerkonto ist keinem Mitarbeiterdatensatz zugeordnet. In der Benutzerverwaltung ein Mitarbeiterprofil verknüpfen.</div>`;
    }
    const myShifts=state.shifts.filter(s=>s.employeeId===emp.id&&s.date.startsWith(monthKey)).sort((a,b)=>a.date.localeCompare(b.date)||a.start.localeCompare(b.start));
    const myAbsences=state.absences.filter(a=>a.employeeId===emp.id&&a.date.startsWith(monthKey)).sort((a,b)=>a.date.localeCompare(b.date));
    const myRequests=(state.requests||[]).filter(r=>r.employeeId===emp.id).sort((a,b)=>(b.createdAt||'').localeCompare(a.createdAt||''));
    const planned=myShifts.reduce((sum,s)=>sum+shiftDuration(s)/60,0);
    const todayShifts=state.shifts.filter(s=>s.employeeId===emp.id&&s.date===ymd(today));
    const rows=myShifts.map(s=>{const site=siteBy(s.siteId);return `<tr><td>${fmtDate(dateObj(s.date),{weekday:'short',day:'2-digit',month:'short',year:'numeric'})}</td><td>${safe(s.start)}–${safe(s.end)}</td><td>${safe(site?.name||'Objekt entfernt')}<small class="cell-sub">${safe(customerBy(site?.customerId)?.name||'')}</small></td><td>${safe(s.label||'Dienst')}</td><td>${pill('Eingeplant','blue')}</td></tr>`;}).join('');
    const absRows=groupAbsenceRanges(myAbsences).map(g=>`<tr><td>${absenceRangeLabel(g)}${g.days>1?`<small class="cell-sub">${g.days} Tage</small>`:''}</td><td>${/krank/i.test(g.type)?pill('Krank','red'):/wunsch/i.test(g.type)?pill('Wunschfrei','blue'):/urlaub/i.test(g.type)?pill('Urlaub','orange'):pill(g.type,'gray')}</td><td>${safe(g.note||'—')}</td></tr>`).join('');
    const statusPill=st=>st==='genehmigt'?pill('Genehmigt','green'):st==='abgelehnt'?pill('Abgelehnt','red'):pill('Offen','orange');
    const reqRows=myRequests.map(r=>`<tr><td>${fmtDate(dateObj(r.from),{day:'2-digit',month:'short'})}${r.to&&r.to!==r.from?' – '+fmtDate(dateObj(r.to),{day:'2-digit',month:'short'}):''}</td><td>${/wunsch/i.test(r.type)?pill('Wunschfrei','blue'):pill('Urlaub','orange')}</td><td>${statusPill(r.status)}${r.decidedBy?`<small class="cell-sub">${safe(r.decidedBy)}</small>`:''}</td><td>${safe(r.note||'—')}</td><td>${r.status==='offen'?`<button class="btn btn-sm" data-action="request-withdraw" data-id="${r.id}">Zurückziehen</button>`:'—'}</td></tr>`).join('');
    return `${pageTitle('MEIN BEREICH','Mein Dienstplan','Nur Ihre eigenen Einsätze, Abwesenheiten und Anträge – keine Daten anderer Mitarbeiter.','<button class="btn btn-primary" data-action="new-request">＋ Urlaub / Wunschfrei beantragen</button>')}
    <div class="notice-strip"><b>Datenschutz:</b> Diese Ansicht filtert ausschließlich auf das verknüpfte Personalprofil. Die Zugriffskontrolle erfolgt serverseitig über Rolle und Objektbereich.</div>
    <div class="me-header card">
      <div class="person-cell"><span class="person-dot me-avatar">${initials(emp)}</span><div><b>${safe(fullName(emp))}</b><small>${safe(emp.number)} · ${safe(emp.role)}</small></div></div>
      <div class="me-meta"><span>Status ${emp.status==='Aktiv'?pill('Aktiv','green'):pill(emp.status,'orange')}</span><span>Monats-Soll <b>${safe(emp.hours)} h</b></span><span>Geplant <b>${planned.toFixed(1)} h</b></span></div>
    </div>
    <div class="grid cards-grid me-stats">
      <div class="card"><div class="eyebrow">HEUTE</div><div class="me-big">${todayShifts.length?`${safe(todayShifts[0].start)}–${safe(todayShifts[0].end)}`:'Frei'}</div><p>${todayShifts.length?safe(siteLabel(todayShifts[0].siteId)):'Kein Dienst heute'}</p></div>
      <div class="card"><div class="eyebrow">DIESER MONAT</div><div class="me-big">${myShifts.length}</div><p>Dienste · ${planned.toFixed(1)} geplante Stunden</p></div>
      <div class="card"><div class="eyebrow">ABWESENHEITEN</div><div class="me-big">${myAbsences.length}</div><p>Urlaub/Krank/Wunschfrei im Monat</p></div>
    </div>
    <div class="toolbar me-toolbar"><div class="month-switch"><button class="square-btn" data-action="prev-month" aria-label="Vorheriger Monat">‹</button><strong>${safe(monthName)}</strong><button class="square-btn" data-action="next-month" aria-label="Nächster Monat">›</button><button class="btn btn-sm" data-action="this-month">Heute</button></div></div>
    <section class="panel"><div class="panel-head"><div><h2>Meine Zeiterfassung · ${safe(monthName)}</h2><p>Eigene Kommen-/Gehen-Zeiten, Pausen und geleistete Stunden</p></div></div>${timeReportHTML(state.timeTracking?.myReport,emp.id)}</section>
    ${unseenChangesFor(emp.id).length?`<div class="notice-strip change-notice"><b>${unseenChangesFor(emp.id).length} geänderte Tage:</b> Gelb markierte Tage in deiner Matrix wurden angepasst. <button class="btn btn-sm" data-action="ack-changes">Als gesehen markieren</button></div>`:''}<section class="panel"><div class="panel-head"><div><h2>Meine Monatsmatrix · ${safe(monthName)}</h2><p>Eigene Dienste und Abwesenheiten als Raster</p></div></div><div class="personal-matrix-body">${personalMatrixHTML(emp)}</div></section>
    <section class="panel"><div class="panel-head"><div><h2>Urlaub & Wunschfrei</h2><p>Anträge werden von Objektleitung, Dispo oder Geschäftsführung geprüft.</p></div><button class="btn btn-sm" data-action="new-request">＋ Antrag stellen</button></div>
    <div class="data-table-wrap"><table><thead><tr><th>ZEITRAUM</th><th>ART</th><th>STATUS</th><th>NOTIZ</th><th></th></tr></thead><tbody>${reqRows||'<tr><td colspan="5"><div class="empty-state">Noch keine Anträge.</div></td></tr>'}</tbody></table></div></section>
    <section class="panel"><div class="panel-head"><div><h2>Meine Dienste · ${safe(monthName)}</h2><p>Nur eigene Einsätze</p></div></div>
    <div class="data-table-wrap"><table><thead><tr><th>DATUM</th><th>ZEIT</th><th>OBJEKT</th><th>ART</th><th>STATUS</th></tr></thead><tbody>${rows||'<tr><td colspan="5"><div class="empty-state">Keine Dienste in diesem Monat.</div></td></tr>'}</tbody></table></div></section>
    <section class="panel"><div class="panel-head"><div><h2>Meine Abwesenheiten · ${safe(monthName)}</h2><p>Urlaub, Krankmeldungen und genehmigtes Wunschfrei</p></div></div>
    <div class="data-table-wrap"><table><thead><tr><th>DATUM</th><th>ART</th><th>NOTIZ</th></tr></thead><tbody>${absRows||'<tr><td colspan="3"><div class="empty-state">Keine Abwesenheiten in diesem Monat.</div></td></tr>'}</tbody></table></div></section>`;
  }
  function absences(){
    const monthName=new Intl.DateTimeFormat('de-DE',{month:'long',year:'numeric'}).format(month);
    const monthKey=`${month.getFullYear()}-${String(month.getMonth()+1).padStart(2,'0')}`;
    const days=new Date(month.getFullYear(),month.getMonth()+1,0).getDate();
    const first=new Date(month.getFullYear(),month.getMonth(),1);
    const lead=(first.getDay()+6)%7;
    const monthAbs=scopedAbsences().filter(a=>a.date.startsWith(monthKey)).sort((a,b)=>a.date.localeCompare(b.date));
    const canDecide=['management','admin','dispatcher'].includes(currentRole())||currentRole()==='site_lead';
    const visibleRequests=(state.requests||[]).filter(r=>{
      if(r.status!=='offen')return false;
      if(!canDecide)return false;
      if(currentRole()==='site_lead'){const e=employeeBy(r.employeeId);const my=scopedSiteIds();return !!e&&(e.sites||[]).some(x=>my.includes(x));}
      return true;
    });
    const reqPanel=canDecide?`<section class="panel request-panel"><div class="panel-head"><div><h2>Offene Anträge</h2><p>Urlaub und Wunschfrei – Freigabe durch Objektleitung, Dispo oder Geschäftsführung</p></div>${visibleRequests.length?pill(`${visibleRequests.length} offen`,'orange'):pill('Keine offenen Anträge','green')}</div>
      ${visibleRequests.length?visibleRequests.map(r=>{const e=employeeBy(r.employeeId);return `<div class="request-row"><div class="request-person"><b>${safe(e?fullName(e):'Unbekannt')}</b><small>${safe(e?.number||'')}</small></div><div class="request-meta"><span>${fmtDate(dateObj(r.from),{day:'2-digit',month:'short'})}${r.to&&r.to!==r.from?' – '+fmtDate(dateObj(r.to),{day:'2-digit',month:'short'}):''}</span>${/wunsch/i.test(r.type)?pill('Wunschfrei','blue'):pill('Urlaub','orange')}</div><div class="request-note">${safe(r.note||'—')}</div><div class="request-actions"><button class="btn btn-sm btn-primary" data-action="request-approve" data-id="${r.id}">Genehmigen</button><button class="btn btn-sm" data-action="request-reject" data-id="${r.id}">Ablehnen</button></div></div>`;}).join(''):'<div class="empty-state">Aktuell keine offenen Anträge.</div>'}
    </section>`:'';
    const cells=[];
    for(let i=0;i<lead;i++)cells.push('<div class="cal-cell cal-empty"></div>');
    for(let d=1;d<=days;d++){
      const date=ymd(new Date(month.getFullYear(),month.getMonth(),d));
      const items=monthAbs.filter(a=>a.date===date);
      const isToday=date===ymd(today);
      cells.push(`<div class="cal-cell ${isToday?'cal-today':''}"><div class="cal-day">${d}<button class="cal-add" data-action="new-absence" data-date="${date}" title="Abwesenheit eintragen">＋</button></div>${items.map(a=>{const e=employeeBy(a.employeeId);const short=e?`${e.first[0]}. ${e.last}`:'Unbekannt';const kind=/krank/i.test(a.type)?'is-krank':/wunsch/i.test(a.type)?'is-wunsch':'is-urlaub';const code=/krank/i.test(a.type)?'K':/wunsch/i.test(a.type)?'W':'U';return `<button class="cal-entry ${kind}" data-action="edit-absence" data-id="${a.id}" title="${safe(a.type)}${a.note?' · '+safe(a.note):''}">${safe(short)} · ${code}</button>`;}).join('')}</div>`);
    }
    const totalUrlaub=monthAbs.filter(a=>/urlaub/i.test(a.type)).length,totalKrank=monthAbs.filter(a=>/krank/i.test(a.type)).length,totalWunsch=monthAbs.filter(a=>/wunsch/i.test(a.type)).length;
    return `${pageTitle('VERWALTUNG','Abwesenheiten','Urlaub, Krankmeldungen, Wunschfrei und offene Anträge im Monatskalender verwalten.','<button class="btn btn-primary" data-action="new-absence">＋ Abwesenheit eintragen</button>')}
    <div class="notice-strip"><b>Datenschutz:</b> Krankmeldungen werden nur als Abwesenheitsart und Zeitraum gespeichert – keine Diagnosen oder Gesundheitsdetails. Die Daten werden serverseitig gespeichert.</div>${scopeHint()}
    <div class="grid stats-grid">
      ${stat('Abwesenheitstage',monthAbs.length,safe(monthName),'▦')}
      ${stat('Urlaub',totalUrlaub,'genehmigt im Monat','⌂','green')}
      ${stat('Krank',totalKrank,'ohne Diagnosedaten','!','orange')}
      ${stat('Wunschfrei',totalWunsch,'genehmigt im Monat','♡','blue')}
    </div>
    ${reqPanel}
    <section class="panel"><div class="schedule-toolbar"><div class="month-switch"><button class="square-btn" data-action="prev-month" aria-label="Vorheriger Monat">‹</button><strong>${safe(monthName)}</strong><button class="square-btn" data-action="next-month" aria-label="Nächster Monat">›</button><button class="btn btn-sm" data-action="this-month">Heute</button></div><div class="schedule-legend"><span><i class="legend-dot" class="bg-orange"></i>Urlaub (U)</span><span><i class="legend-dot" class="bg-red"></i>Krank (K)</span><span><i class="legend-dot" class="bg-blue"></i>Wunschfrei (W)</span></div></div>
      <div class="cal-head">${['Mo','Di','Mi','Do','Fr','Sa','So'].map(d=>`<span class="${d==='Sa'||d==='So'?'cal-weekend':''}">${d}</span>`).join('')}</div>
      <div class="cal-grid">${cells.join('')}</div>
    </section>
    <section class="panel table-panel"><div class="panel-head"><div><h2>Abwesenheitsliste · ${safe(monthName)}</h2><p>${groupAbsenceRanges(monthAbs).length} Zeiträume · ${monthAbs.length} Tage (nur genehmigte Abwesenheiten)</p></div></div>
    <div class="data-table-wrap"><table><thead><tr><th>MITARBEITER</th><th>DATUM</th><th>ART</th><th>NOTIZ</th><th></th></tr></thead><tbody>${groupAbsenceRanges(monthAbs).map(g=>{const a=g,e=employeeBy(a.employeeId);return `<tr><td>${e?`<div class="person-cell"><span class="person-dot">${initials(e)}</span><div><b>${safe(fullName(e))}</b><small>${safe(e.number)}</small></div></div>`:'—'}</td><td>${absenceRangeLabel(g)}${g.days>1?`<small class="cell-sub">${g.days} Tage</small>`:''}</td><td>${/krank/i.test(a.type)?pill('Krank','red'):/wunsch/i.test(a.type)?pill('Wunschfrei','blue'):/urlaub/i.test(a.type)?pill('Urlaub','orange'):pill(a.type,'gray')}</td><td>${safe(a.note||'—')}</td><td><button class="table-actions" data-action="edit-absence" data-id="${g.ids[0]}" aria-label="Abwesenheit bearbeiten">···</button></td></tr>`;}).join('')||'<tr><td colspan="5"><div class="empty-state">Keine Abwesenheiten in diesem Monat.</div></td></tr>'}</tbody></table></div></section>`;
  }
  function sites(){
    const q=search.toLowerCase(), mySites=scopedSites(), myCustomers=isFullScope()?state.customers:state.customers.filter(c=>mySites.some(s=>s.customerId===c.id)), customerRows=myCustomers.filter(c=>`${c.name} ${c.contact}`.toLowerCase().includes(q)).map(c=>`<tr><td><div class="person-cell"><span class="person-dot" class="radius-8">${safe(c.name.slice(0,1))}</span><div><b>${safe(c.name)}</b><small>${safe(c.contact||'Kein Ansprechpartner')}</small></div></div></td><td>${safe(c.phone||'—')}</td><td>${safe(c.email||'—')}</td><td>${mySites.filter(s=>s.customerId===c.id).length} Objekte</td><td>${safe(c.contract||'—')}</td><td>${pill(c.status,'green')}</td><td>${canEditMaster()?`<button class="table-actions" data-action="edit-customer" data-id="${c.id}" aria-label="Kunde bearbeiten">···</button>`:''}</td></tr>`).join('');
    const siteCards=mySites.filter(s=>`${s.name} ${s.address} ${customerBy(s.customerId)?.name||''}`.toLowerCase().includes(q)).map(s=>`<article class="card object-card"><div class="object-top"><span class="object-icon">⌂</span>${pill(s.status,'green')}</div><h3>${safe(s.name)}</h3><div class="object-client">${safe(customerBy(s.customerId)?.name||'Kein Kunde')}</div><div class="object-address">${safe(s.address)}<br><br><span class="text-muted-2">Einsatzzeiten:</span> ${safe(s.hours)}<br><span class="text-muted-2">Objektleitung:</span> ${safe(s.lead||'Nicht zugewiesen')}<br><span class="text-muted-2">Anforderung:</span> ${safe(s.qual||'—')}</div><div class="object-meta"><span>Stammdienste <b>${(s.shiftModels||[]).length}</b> · Soll <b>${s.need}</b></span>${canEditMaster()?`<button class="text-link" data-action="edit-site" data-id="${s.id}">Bearbeiten →</button>`:''}</div></article>`).join('');
    return `${pageTitle('STAMMDATEN','Kunden & Objekte','Kundenverträge, Einsatzorte und Besetzungsanforderungen verwalten.',(canEditMaster()?'<button class="btn" data-action="new-customer">＋ Kunde</button><button class="btn btn-primary" data-action="new-site">＋ Objekt</button>':'<span class="scope-pill">Nur zugewiesene Objekte</span>'))}${scopeHint()}<div class="filters-row" class="mt-0"><div class="filters-left"><button class="tab-pill active" data-action="show-sites-tab" data-tab="sites">Objekte (${mySites.length})</button><button class="tab-pill" data-action="show-sites-tab" data-tab="customers">Kunden (${myCustomers.length})</button></div><label class="search-box">⌕<input id="site-search" placeholder="Kunde oder Objekt suchen…" value="${safe(search)}"></label></div><div id="sites-tab-content">${siteTab==='customers'?`<section class="panel table-panel" class="mt-0"><div class="panel-head"><div><h2>Kunden</h2><p>${myCustomers.length} Kunden angelegt</p></div></div><div class="data-table-wrap"><table><thead><tr><th>KUNDE / ANSPRECHPARTNER</th><th>TELEFON</th><th>E-MAIL</th><th>OBJEKTE</th><th>VERTRAGSBEGINN</th><th>STATUS</th><th></th></tr></thead><tbody>${customerRows||'<tr><td colspan="7"><div class="empty-state">Keine Kunden gefunden.</div></td></tr>'}</tbody></table></div></section>`:`<div class="grid cards-grid">${siteCards||'<div class="empty-state">Keine Objekte gefunden.</div>'}</div><section class="panel table-panel"><div class="panel-head"><div><h2>Kundenübersicht</h2><p>${myCustomers.length} Kunden · ${mySites.length} zugeordnete Objekte</p></div><button class="text-link" data-action="show-sites-tab" data-tab="customers">Alle Kunden →</button></div><div class="data-table-wrap"><table><thead><tr><th>KUNDE / ANSPRECHPARTNER</th><th>TELEFON</th><th>E-MAIL</th><th>OBJEKTE</th><th>VERTRAGSBEGINN</th><th>STATUS</th><th></th></tr></thead><tbody>${customerRows||'<tr><td colspan="7"><div class="empty-state">Keine Kunden gefunden.</div></td></tr>'}</tbody></table></div></section>`}</div>`;
  }
  let siteTab='sites';
  // Krankheitstage je Mitarbeiter und Jahr (aus den Abwesenheiten).
  // Zaehlt jeden eingetragenen Krankheitstag einmal - ein Tag kann nicht doppelt
  // zaehlen, weil ein Mitarbeiter am selben Tag nur eine Abwesenheit hat.
  function sicknessByEmployeeAndYear() {
    const byEmployee = new Map();
    for (const a of state.absences || []) {
      if (!/krank/i.test(a.type || '')) continue;
      const year = String(a.date || '').slice(0, 4);
      if (!/^\d{4}$/.test(year)) continue;
      if (!byEmployee.has(a.employeeId)) byEmployee.set(a.employeeId, new Map());
      const years = byEmployee.get(a.employeeId);
      years.set(year, (years.get(year) || 0) + 1);
    }
    return byEmployee;
  }

  // Krankheitstage eines Mitarbeiters je Jahr (fuer die Mitarbeiterkartei).
  function employeeSicknessSummary(employeeId) {
    const years = sicknessByEmployeeAndYear().get(employeeId);
    if (!years) return '<div class="form-help">Krankheitstage: keine eingetragen.</div>';
    const lines = [...years.entries()]
      .sort((a, b) => b[0].localeCompare(a[0]))
      .map(([year, count]) => `<b>${year} = ${count} Tag${count === 1 ? '' : 'e'}</b>`)
      .join('<br>');
    return `<div class="form-help"><u>Krankheitstage</u><br>${lines}</div>`;
  }

  function reports(){
    const monthName=new Intl.DateTimeFormat('de-DE',{month:'long',year:'numeric'}).format(month), rows=scopedEmployees().map(e=>{const hrs=state.shifts.filter(s=>s.employeeId===e.id&&dateObj(s.date).getMonth()===month.getMonth()&&dateObj(s.date).getFullYear()===month.getFullYear()&&(currentRole()!=='site_lead'||scopedSiteIds().includes(s.siteId))).reduce((a,s)=>a+shiftDuration(s)/60,0);return {e,hrs};});
    const total=rows.reduce((a,x)=>a+x.hrs,0),siteCounts=scopedSites().map(s=>({s,n:state.shifts.filter(x=>x.siteId===s.id&&dateObj(x.date).getMonth()===month.getMonth()&&dateObj(x.date).getFullYear()===month.getFullYear()).length}));
    const max=Math.max(1,...siteCounts.map(x=>x.n));
    return `${pageTitle('AUSWERTUNG','Berichte','Planstunden, Besetzung und Personal im gewählten Zeitraum.','<button class="btn btn-primary" data-action="export-report">⇩ Bericht als CSV</button>')}<div class="notice-strip"><b>Hinweis:</b> Auswertungen basieren auf den serverseitig gespeicherten Plan-Schichten und zeigen Soll-Planstunden, nicht erfasste Ist-Arbeitszeit oder Lohnabrechnungswerte.</div><div class="grid stats-grid">${stat('Geplante Stunden',`${total.toFixed(0)} h`,safe(monthName),'◷')}${stat('Schichten',state.shifts.filter(s=>scopedSiteIds().includes(s.siteId)&&dateObj(s.date).getMonth()===month.getMonth()&&dateObj(s.date).getFullYear()===month.getFullYear()).length,`im ${safe(monthName)}`,'▤','green')}${stat('Offene Dienste',state.shifts.filter(s=>!s.employeeId&&scopedSiteIds().includes(s.siteId)&&dateObj(s.date).getMonth()===month.getMonth()&&dateObj(s.date).getFullYear()===month.getFullYear()).length,'Besetzung ausstehend','!','orange')}${stat('Objekte',scopedSites().length,`${new Set(scopedSites().map(x=>x.customerId)).size} Kunden`,'⌂')}</div><div class="grid report-grid"><section class="panel report-card"><h3>Schichten je Objekt</h3><p>Geplante Dienste im ${safe(monthName)}</p><div class="report-placeholder">${siteCounts.map(x=>`<div class="bar" data-h="${Math.max(14,Math.round(95*x.n/max))}" title="${safe(x.s.name)}: ${x.n} Schichten"></div>`).join('')}</div><div class="report-labels">${siteCounts.map(x=>`<span>${safe(x.s.name.split(' ')[0])}</span>`).join('')}</div></section><section class="panel report-card"><h3>Monatsstunden je Mitarbeiter</h3><p>Geplante Planstunden, Stand ${safe(monthName)}</p><div class="data-table-wrap"><table><thead><tr><th>MITARBEITER</th><th>GEPLANT</th><th>SOLL</th><th>ABWEICHUNG</th></tr></thead><tbody>${rows.map(({e,hrs})=>`<tr><td>${safe(fullName(e))}</td><td>${hrs.toFixed(1)} h</td><td>${safe(e.hours)} h</td><td>${hrs-e.hours>=0?'+':''}${(hrs-e.hours).toFixed(1)} h</td></tr>`).join('')}</tbody></table></div></section></div><section class="panel table-panel"><div class="panel-head"><div><h2>Soll-Ist-Besetzungsübersicht</h2><p>Geplante Schichten nach Objekt im ${safe(monthName)}</p></div></div><div class="data-table-wrap"><table><thead><tr><th>OBJEKT</th><th>KUNDE</th><th>GEPLANTE SCHICHTEN</th><th>BESETZUNG</th></tr></thead><tbody>${siteCounts.map(x=>{const fills=state.shifts.filter(s=>s.siteId===x.s.id&&!!s.employeeId&&dateObj(s.date).getMonth()===month.getMonth()).length,open=state.shifts.filter(s=>s.siteId===x.s.id&&!s.employeeId&&dateObj(s.date).getMonth()===month.getMonth()).length;return `<tr><td>${safe(x.s.name)}</td><td>${safe(customerBy(x.s.customerId)?.name||'—')}</td><td>${x.n}</td><td>${fills} besetzt · ${open} offen</td></tr>`;}).join('')}</tbody></table></div></section>`;
  }
  function settings(){
    const c=state.company||{}, missing=companyMissing();
    const inp=(label,key,type='text',extra='')=>formField(label,key,c[key]||'',type,extra);
    return `${pageTitle('VERWALTUNG','Einstellungen','Unternehmensdaten für Impressum, Datenschutz, Seitenkopf und PDF-Kopf pflegen.','<button class="btn" data-action="open-legal" data-doc="impressum-unternehmen">Impressum ansehen →</button>')}
    <div class="notice-strip ${missing.length?'warn':''}"><b>${missing.length?'Unternehmensdaten unvollständig':'Unternehmensdaten vollständig'}:</b> ${missing.length?`${missing.length} Pflichtangaben fehlen noch. Sie erscheinen im Impressum und in der Datenschutzerklärung als Platzhalter, bis sie hier eingetragen sind.`:'Alle Pflichtangaben sind hinterlegt und erscheinen im Impressum und in der Datenschutzerklärung.'}</div>
    <section class=\"panel settings-panel\"><div class=\"panel-head\"><div><h2>Qualifikationen</h2><p>Katalog für Mitarbeiterkartei und Objektakte. Änderungen gelten für alle Geräte.</p></div><button class=\"btn btn-primary\" data-action=\"new-qualification\">＋ Qualifikation</button></div>${QUALIFICATIONS().map(q=>`<div class=\"validation-box\" class=\"row-between-gap10-mb6\"><span>${safe(q)}</span><button class=\"btn btn-sm\" data-action=\"remove-qualification\" data-id=\"${safe(q)}\">Entfernen</button></div>`).join('')}<div class=\"form-help\">Wird eine Qualifikation entfernt, bleiben bereits gesetzte Häkchen bei Mitarbeitern erhalten, erscheinen aber nicht mehr zur Auswahl.</div></section><form id="company-form">
      <section class="panel settings-panel"><div class="panel-head"><div><h2>Unternehmen</h2><p>Firmierung und Anschrift des Sicherheitsdienstunternehmens</p></div></div><div class="form-grid">${inp('Firmenname *','name')}${inp('Rechtsform','legalForm')}${inp('Straße und Hausnummer *','street')}${inp('PLZ *','zip')}${inp('Ort *','city')}${inp('Land','country')}</div></section>
      <section class="panel settings-panel"><div class="panel-head"><div><h2>Kontakt</h2><p>Erreichbarkeit für Kunden und Behörden</p></div></div><div class="form-grid">${inp('Telefon *','phone','tel')}${inp('E-Mail *','email','email')}${inp('Website','website')}</div></section>
      <section class="panel settings-panel"><div class="panel-head"><div><h2>Vertretung und Register</h2><p>Angaben gemäß § 5 DDG</p></div></div><div class="form-grid">${inp('Geschäftsführung / Inhaber:in *','managingDirector')}${inp('Registergericht *','registerCourt')}${inp('Registernummer *','registerNumber')}${inp('USt-IdNr. *','vatId')}</div></section>
      <section class="panel settings-panel"><div class="panel-head"><div><h2>Sicherheitsgewerbe</h2><p>Erlaubnis nach § 34a GewO und Versicherung</p></div></div><div class="form-grid">${inp('Erlaubnisbehörde *','permitAuthority')}${inp('Aktenzeichen','permitNumber')}${inp('Zuständige IHK *','chamber')}${inp('Versicherer *','insurer')}${inp('Anschrift Versicherer','insurerAddress')}${inp('Räumlicher Geltungsbereich','insuranceScope')}</div></section>
      <section class="panel settings-panel"><div class="panel-head"><div><h2>Firmenlogo</h2><p>Erscheint oben rechts auf Dienstplänen und im PDF-Druck</p></div></div><div class="logo-editor"><div class="logo-preview-box">${c.logoDataUrl?`<img id="logo-preview" src="${safe(c.logoDataUrl)}" alt="Firmenlogo">`:'<img id="logo-preview" alt="Firmenlogo" class="hidden-attr">'}<span class="logo-placeholder" ${c.logoDataUrl?'class="hidden-attr"':''}>Kein Logo hinterlegt</span></div><div class="logo-controls"><label class="btn btn-sm logo-upload">Logo auswählen<input id="logo-file" type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml"></label><button type="button" class="btn btn-sm" data-action="remove-logo">Entfernen</button><input type="hidden" name="logoDataUrl" value="${safe(c.logoDataUrl||'')}"><div class="form-help">PNG, JPG, WebP oder SVG. Das Bild wird auf max. 360 × 140 px verkleinert und im Firmenprofil gespeichert. Empfohlen: querformatiges Logo mit transparentem oder weißem Hintergrund.</div></div></div></section>
    <section class="panel settings-panel"><div class="panel-head"><div><h2>Datenschutz</h2><p>Kontakt für Betroffene und Aufsichtsbehörde</p></div></div><div class="form-grid">${inp('Datenschutz-E-Mail *','privacyEmail','email')}${inp('Datenschutzbeauftragte:r','dpoName')}${inp('E-Mail Datenschutzbeauftragte:r','dpoEmail','email')}<div class="form-field wide"><label for="f-supervisoryAuthority">Zuständige Datenschutzaufsichtsbehörde</label><textarea id="f-supervisoryAuthority" name="supervisoryAuthority">${safe(c.supervisoryAuthority||'')}</textarea></div><div class="form-field wide"><label for="f-vsbg">Erklärung zur Verbraucherstreitbeilegung</label><textarea id="f-vsbg" name="vsbg">${safe(c.vsbg||'')}</textarea></div></div></section>
      <div class="settings-actions"><button type="submit" class="btn btn-primary">Änderungen speichern</button><span class="form-help">Pflichtfelder sind mit * markiert. Die Daten werden serverseitig gespeichert.</span></div>
    </form>${serverSettingsPanel()}${backupPanel()}`;
  }

  let serverSettings=null;
  function serverSettingsPanel(){
    return `<section class="panel settings-panel" class="mt-22"><div class="panel-head"><div><h2>Domain & E-Mail-Versand</h2><p>Diese Angaben werden hier eingetragen und verschlüsselt auf dem Server gespeichert – nicht im Browser.</p></div></div>
    <form id="server-form">
      <div class="form-grid">
        <div class="form-field wide"><label for="srv-publicUrl">Öffentliche Adresse (Domain)</label><input id="srv-publicUrl" name="publicUrl" type="url" placeholder="https://dienstplan.firma.de" autocomplete="off"><div class="form-help">Vollständige Adresse mit https://. Wird für Origin-Schutz und Links verwendet. Leer lassen, solange noch keine Domain steht.</div></div>
        <div class="form-field"><label for="srv-smtpHost">SMTP-Server</label><input id="srv-smtpHost" name="smtpHost" type="text" placeholder="smtp.provider.de" autocomplete="off"></div>
        <div class="form-field"><label for="srv-smtpPort">SMTP-Port</label><input id="srv-smtpPort" name="smtpPort" type="number" min="1" max="65535" placeholder="587"></div>
        <div class="form-field"><label for="srv-smtpUser">SMTP-Benutzer</label><input id="srv-smtpUser" name="smtpUser" type="text" placeholder="postfach@firma.de" autocomplete="off"></div>
        <div class="form-field"><label for="srv-smtpPass">SMTP-Passwort</label><input id="srv-smtpPass" name="smtpPass" type="password" placeholder="Unverändert lassen = gespeichert" autocomplete="new-password"><input type="hidden" name="hasStoredPass" value="0"><input type="hidden" name="clearSmtpPass" value=""></div>
        <div class="form-field"><label for="srv-mailFrom">Absenderadresse</label><input id="srv-mailFrom" name="mailFrom" type="email" placeholder="dienstplan@firma.de" autocomplete="off"></div>
        <div class="form-field"><label for="srv-mailFromName">Absendername</label><input id="srv-mailFromName" name="mailFromName" type="text" placeholder="Wachtwerk"></div>
        <div class="form-field wide"><label class="check-line"><input id="srv-smtpSecure" name="smtpSecure" type="checkbox"> Implizites TLS (Port 465)</label><div class="form-help">Für Port 587 in der Regel ausgeschaltet lassen (STARTTLS wird automatisch genutzt).</div></div>
      </div>
      <div class="validation-box" id="smtp-state">SMTP-Status wird geladen …</div>
      <div class="settings-actions"><button type="submit" class="btn btn-primary">Server-Einstellungen speichern</button><button type="button" class="btn" data-action="test-server-mail">Testmail senden</button><button type="button" class="btn btn-sm" data-action="clear-smtp-pass">Gespeichertes Passwort löschen</button></div>
      <p class="form-help">Das SMTP-Passwort wird mit AES-256-GCM verschlüsselt gespeichert und nie an den Browser zurückgegeben. E-Mail-Versand erscheint in der App erst, wenn ein SMTP-Server eingetragen ist.</p>
    </form></section>`;
  }

  // Vollstaendiges Datenbank-Backup: erstellen, herunterladen, einspielen.
  // Nur Administrator/Geschaeftsfuehrung - der Server prueft das zusaetzlich.
  function backupPanel(){
    if(!['admin','management'].includes(currentRole()))return '';
    return `<section class="panel settings-panel mt-22"><div class="panel-head"><div><h2>Datenbank-Backup</h2><p>Vollständige Sicherung aller Daten – auch zum Einspielen auf einer neuen Installation.</p></div><button class="btn btn-primary" data-action="create-backup">Backup erstellen</button></div>
    <div class="validation-box warn"><b>Wichtig:</b> Ein Backup enthält personenbezogene Daten und Passwort-Hashes. Es wird nur für angemeldete Administratoren ausgeliefert, nach ${BACKUP_RETENTION_DAYS} Tagen automatisch gelöscht und darf niemals in Git oder in Chats landen.</div>
    <div class="row-gap8-center mb-6"><input type="file" id="backup-file" accept=".gz,application/gzip" class="mt-0"><button class="btn" data-action="upload-backup">Backup hochladen</button></div>
    <p class="form-help">Zum Einspielen auf einer neuen Installation: die heruntergeladene <code>.json.gz</code>-Datei auswählen und hochladen. Sie erscheint danach in der Liste und kann dort eingespielt werden.</p>
    <div id="backup-list"><p class="form-help">Backup-Liste wird geladen …</p></div>
    <div class="mt-22"><h3>Externe Sicherung (Offsite)</h3><div id="offsite-status"><p class="form-help">Status wird geladen …</p></div><div class="button-row mt-10"><button class="btn" data-action="offsite-backup-run">Backup jetzt extern sichern</button></div></div>
    <p class="form-help">Einspielen überschreibt ALLE Daten. Vorher wird automatisch ein Sicherheitsbackup des aktuellen Stands angelegt; scheitert das Einspielen, bleibt alles unverändert.</p></section>`;
  }
  async function loadServerSettings(){
    if(!canManageCompany())return;
    try{
      const res=await fetch('/api/admin/settings');
      if(!res.ok)return;
      const data=(await readJson(res));
      serverSettings=data.settings||null;
      fillServerForm();
    }catch(_){}
  }

  // Backup-Liste laden und anzeigen.
  async function loadOffsiteStatus(){
    const box=document.querySelector('#offsite-status');if(!box)return;
    try{
      const res=await fetch('/api/admin/backup/offsite/status');
      const data=await res.json().catch(()=>({}));
      if(!res.ok)throw new Error(data.error||'Offsite-Status konnte nicht geladen werden');
      const cfg=data.configuration||{};
      const runs=data.runs||[];
      const cfgText=cfg.configured?'<b>Externe Sicherung ist konfiguriert.</b>':`<b>Externe Sicherung ist nicht konfiguriert.</b> Fehlende/kaputte Einstellungen (Umgebungsvariablen): ${safe((cfg.missing||[]).join(', ')||'siehe Dokumentation')}`;
      const rows=runs.slice(0,5).map(r=>`<div class="row-between-gap10-mb6"><span><b>${safe(r.status)}</b> · ${fmtChangeTime(r.started_at)}${r.object_key?` · ${safe(r.object_key)}`:''}${r.error?`<br><span class="subheading">${safe(r.error)}</span>`:''}</span><span class="subheading">${r.size_bytes?Math.round(Number(r.size_bytes)/1024)+' KB':''}</span></div>`).join('');
      box.innerHTML=`<p class="form-help">${cfgText}</p>${rows||'<p class="form-help">Noch keine Offsite-Läufe protokolliert.</p>'}`;
    }catch(err){box.innerHTML=`<p class="form-help">${safe(err.message)}</p>`;}
  }
  async function loadBackupList(){
    loadOffsiteStatus();
    const box=document.querySelector('#backup-list');if(!box)return;
    try{
      const res=await fetch('/api/admin/backup');const data=await res.json().catch(()=>({}));
      if(!res.ok)throw new Error(data.error||'Backup-Liste konnte nicht geladen werden');
      const items=(data.backups||[]).map(b=>`<div class="row-between-gap10-mb6"><span><b>${safe(b.name)}</b><br><span class="subheading">${fmtChangeTime(b.createdAt)} · ${Math.round(b.sizeBytes/1024)} KB</span></span><span class="row-gap8-center"><button class="btn btn-sm" data-action="download-backup" data-id="${safe(b.name)}">Herunterladen</button><button class="btn btn-sm" data-action="restore-backup" data-id="${safe(b.name)}">Einspielen</button><button class="btn btn-sm" data-action="delete-backup" data-id="${safe(b.name)}">Löschen</button></span></div>`).join('');
      box.innerHTML=items||'<p class="form-help">Noch kein Backup vorhanden.</p>';
    }catch(err){box.innerHTML=`<p class="form-help">${safe(err.message)}</p>`;}
  }
  function fillServerForm(){
    const f=document.querySelector('#server-form');if(!f||!serverSettings)return;
    const s=serverSettings;
    f.publicUrl.value=s.publicUrl||'';
    f.smtpHost.value=s.smtpHost||'';
    f.smtpPort.value=s.smtpPort||587;
    f.smtpUser.value=s.smtpUser||'';
    f.smtpPass.value='';
    f.mailFrom.value=s.mailFrom||'';
    f.mailFromName.value=s.mailFromName||'';
    f.smtpSecure.checked=!!s.smtpSecure;
    f.hasStoredPass.value=s.hasSmtpPass?'1':'0';
    f.clearSmtpPass.value='';
    const st=document.querySelector('#smtp-state');
    if(st)st.innerHTML=s.smtpConfigured?'<b>SMTP ist konfiguriert.</b> Der E-Mail-Versand ist in der App sichtbar.':'<b>SMTP ist noch nicht konfiguriert.</b> E-Mail-Schaltflächen bleiben ausgeblendet, bis Server und Absender gespeichert sind.';
  }
  async function saveServerSettingsForm(form){
    const v=Object.fromEntries(new FormData(form).entries());
    v.smtpSecure=!!form.elements.smtpSecure?.checked;
    v.hasStoredPass=form.elements.hasStoredPass?.value==='1';
    const res=await fetch('/api/admin/settings',{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify(v)});
    const data=await res.json().catch(()=>({}));
    if(!res.ok){toast(data.error||'Server-Einstellungen konnten nicht gespeichert werden.',true);return false;}
    serverSettings=data.settings||null;
    if(data.settings)state.company={...(state.company||{}),emailEnabled:!!data.settings.smtpConfigured,publicUrl:data.settings.effectivePublicUrl||''};
    fillServerForm();
    toast('Server-Einstellungen gespeichert.');
    return true;
  }
  async function testServerMail(){
    const form=document.querySelector('#server-form');
    if(!form)return;
    if(!(await saveServerSettingsForm(form)))return;
    const res=await fetch('/api/admin/settings/test-mail',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:'{}'});
    const data=await res.json().catch(()=>({}));
    if(res.ok)toast('Testmail an '+(data.to||'dein Postfach')+' versendet.');
    else toast(data.error||'Testmail fehlgeschlagen.',true);
  }
  const LEGAL_DOCS=window.WACHTWERK_LEGAL||{};
  const legalTabs=()=>{const n=state.company?.name||'Unternehmen';return [['impressum-hersteller','Impressum · Hersteller'],['datenschutz-hersteller','Datenschutz · Hersteller'],['impressum-unternehmen','Impressum · '+n],['datenschutz-unternehmen','Datenschutz · '+n]];};
  function legal(){
    const compName=state.company?.name||'Unternehmen';
    const titleMap={'impressum-hersteller':'Impressum – Hersteller der Software','datenschutz-hersteller':'Datenschutz – Hersteller der Software','impressum-unternehmen':'Impressum – '+compName,'datenschutz-unternehmen':'Datenschutz – '+compName};
    const subMap={'impressum-hersteller':'Anbieterkennzeichnung gemäß § 5 DDG für die Herstellung der Software Wachtwerk.','datenschutz-hersteller':'Informationen zur Verarbeitung personenbezogener Daten durch den Hersteller.','impressum-unternehmen':'Anbieterkennzeichnung des einsetzenden Sicherheitsdienstunternehmens.','datenschutz-unternehmen':'Informationen zur Verarbeitung personenbezogener Daten im Sicherheitsdienstunternehmen.'};
    let doc=LEGAL_DOCS[legalDoc]||'<p>Dokument nicht gefunden.</p>';
    if(legalDoc==='impressum-unternehmen'||legalDoc==='datenschutz-unternehmen')doc=fillCompanyTokens(doc);
    const cMissing=companyMissing();
    return `${pageTitle('RECHTLICHES',titleMap[legalDoc]||'Rechtliches',subMap[legalDoc]||'','<button class="btn" data-action="legal-back">← Zurück</button><button class="btn" data-action="print-legal">▣ Drucken / PDF</button>')}
    <div class="legal-tabs">${legalTabs().map(([key,label])=>`<button class="legal-tab ${legalDoc===key?'active':''}" data-action="legal-doc" data-doc="${key}">${safe(label)}</button>`).join('')}</div>
    <div class="notice-strip"><b>Hinweis:</b> Die Herstellerangaben stammen von ALFA Security Soft. Die Angaben zum Sicherheitsdienstunternehmen werden aus den Einstellungen übernommen.${cMissing.length?` ${cMissing.length} Pflichtangaben fehlen noch und erscheinen als Platzhalter.${canManageCompany()?' <button class="text-link" data-action="open-settings">In Einstellungen ergänzen →</button>':''}`:''} Diese Texte sind keine Rechtsberatung.</div>
    <article class="panel legal-doc">${doc}</article>
    <p class="legal-footnote">Wachtwerk · Stand 1. Dezember 2026</p>`;
  }
  async function refreshTimeTracking(){
    try{
      const res=await fetch('/api/time-tracking/bootstrap');
      if(!res.ok)return;
      const data=(await readJson(res));
      state.timeTracking=data;
      const dashboardRes=await fetch('/api/time-tracking/reports/dashboard');
      if(dashboardRes.ok)state.timeTracking.dashboard=await dashboardRes.json();
      const accountRes=await fetch('/api/time-tracking/time-accounts');
      if(accountRes.ok)state.timeTracking.accounts=(await accountRes.json()).accounts||[];
      if(['management','admin'].includes(currentRole())){
        const discoveryRes=await fetch('/api/time-tracking/tag-discoveries');
        if(discoveryRes.ok)state.timeTracking.tagDiscoveries=(await discoveryRes.json()).discoveries||[];
      }
      await refreshMyTimeReport();
    }catch(_){}
  }
  function monthRange(target=month){
    const from=ymd(new Date(target.getFullYear(),target.getMonth(),1));
    const to=ymd(new Date(target.getFullYear(),target.getMonth()+1,0));
    return {from,to};
  }
  function minutesLabel(total){
    const value=Number(total)||0;
    const sign=value<0?'−':'';
    const abs=Math.abs(value);
    return `${sign}${Math.floor(abs/60)}:${String(abs%60).padStart(2,'0')} h`;
  }
  function fmtEventTime(iso){
    if(!iso)return 'offen';
    const d=new Date(iso);
    return Number.isNaN(d.getTime())?'—':d.toLocaleTimeString('de-DE',{hour:'2-digit',minute:'2-digit'});
  }
  async function refreshMyTimeReport(employeeId=null){
    const {from,to}=monthRange();
    const query=employeeId?`?from=${from}&to=${to}&employeeId=${encodeURIComponent(employeeId)}`:`?from=${from}&to=${to}`;
    try{
      const res=await fetch(`/api/time-tracking/reports/monthly${query}`);
      if(!res.ok)return null;
      const data=(await readJson(res));
      const employeeFilter=employeeId||(isEmployee()?currentUser().employeeId:null);
      if(employeeFilter)data.summary=(data.summary||[]).filter(s=>s.employeeId===employeeFilter);
      if(employeeId)state.timeTracking.employeeReport={employeeId,data};
      else state.timeTracking.myReport=data;
      return data;
    }catch(_){return null;}
  }
  function timeReportHTML(report,employeeId=null){
    if(!report)return '<div class="empty-state">Zeiterfassung wird geladen…</div>';
    const summary=report.summary||[];
    const events=(report.events||[]).filter(e=>!employeeId||e.employee_id===employeeId);
    const worked=summary.reduce((n,s)=>n+(s.workedMinutes||0),0);
    const planned=summary.reduce((n,s)=>n+(s.plannedMinutes||0),0);
    const balance=summary.reduce((n,s)=>n+(s.balanceMinutes||0),0);
    const summaryRows=summary.map(s=>`<tr><td>${fmtDate(dateObj(s.date),{weekday:'short',day:'2-digit',month:'short'})}</td><td>${(s.siteIds||[]).map(sid=>safe(siteLabel(sid))).join('<br>')||'—'}</td><td>${fmtEventTime(s.checkIn)}</td><td>${fmtEventTime(s.checkOut)}</td><td>${minutesLabel(s.breakMinutes)}</td><td>${minutesLabel(s.workedMinutes)}</td><td>${minutesLabel(s.plannedMinutes)}</td><td>${minutesLabel(s.balanceMinutes)}</td><td>${s.status==='closed'?pill('Abgeschlossen','green'):s.status==='open'?pill('Läuft','orange'):pill('Unvollständig','gray')}</td></tr>`).join('');
    const eventRows=events.slice().reverse().map(ev=>`<tr><td>${fmtEventChangeTime(ev)}</td><td>${safe(ev.event_type)}</td><td>${safe(ev.state_after)}</td><td>${safe(ev.site_id||'—')}</td><td>${safe(ev.device_id||'—')}</td></tr>`).join('');
    return `<div class="grid cards-grid me-stats">
      <div class="card"><div class="eyebrow">GELEISTET (MONAT)</div><div class="me-big">${minutesLabel(worked)}</div><p>${summary.length} Tage mit Buchungen</p></div>
      <div class="card"><div class="eyebrow">GEPLANT</div><div class="me-big">${minutesLabel(planned)}</div><p>aus dem Dienstplan</p></div>
      <div class="card"><div class="eyebrow">SALDO</div><div class="me-big">${minutesLabel(balance)}</div><p>geleistet minus geplant</p></div>
    </div>
    <section class="panel table-panel"><div class="panel-head"><div><h2>Anwesenheiten</h2><p>Kommen, Gehen, Pausen und Stunden pro Tag – ${safe(report.from)} bis ${safe(report.to)}</p></div></div>
    <div class="data-table-wrap"><table><thead><tr><th>TAG</th><th>OBJEKT</th><th>GEKOMMEN</th><th>GEGANGEN</th><th>PAUSE</th><th>GELEISTET</th><th>GEPLANT</th><th>SALDO</th><th>STATUS</th></tr></thead><tbody>${summaryRows||'<tr><td colspan="9"><div class="empty-state">Keine Buchungen in diesem Monat.</div></td></tr>'}</tbody></table></div></section>
    <section class="panel table-panel"><div class="panel-head"><div><h2>Buchungen im Detail</h2><p>Jedes serverbestätigte Ereignis</p></div></div>
    <div class="data-table-wrap"><table><thead><tr><th>ZEIT</th><th>EREIGNIS</th><th>ZUSTAND</th><th>OBJEKT</th><th>GERÄT</th></tr></thead><tbody>${eventRows||'<tr><td colspan="5"><div class="empty-state">Keine Einzelbuchungen.</div></td></tr>'}</tbody></table></div></section>`;
  }
  async function refreshBusinessState(){
    const res=await fetch('/api/bootstrap');
    if(!res.ok)return;
    const data=(await readJson(res));
    state=data.state;appVersion=data.version;csrfToken=data.csrfToken;
    state.activeUserId=data.user.id;
    selectedSiteIds=selectedSiteIds.filter(id=>state.sites.some(s=>s.id===id));
    if(!selectedSiteIds.length&&state.sites[0]?.id)selectedSiteIds=[state.sites[0].id];
  }
  let liveRefreshTimer=null;
  async function refreshLiveData(){
    // Never overwrite an open form: the user may be typing.
    if(modalMode||saveTimer||document.visibilityState!=='visible')return;
    const previousVersion=appVersion;
    try{
      const res=await fetch('/api/bootstrap');
      if(!res.ok)return;
      const data=(await readJson(res));
      if(Number(data.version)===Number(previousVersion))return;
      state=data.state;appVersion=data.version;csrfToken=data.csrfToken;
      state.activeUserId=data.user.id;
      selectedSiteIds=selectedSiteIds.filter(id=>state.sites.some(s=>s.id===id));
      if(!selectedSiteIds.length&&state.sites[0]?.id)selectedSiteIds=[state.sites[0].id];
      await refreshTimeTracking();
      render();
    }catch(_){}
  }
  function startLiveRefresh(intervalMs=20000){
    if(liveRefreshTimer)clearInterval(liveRefreshTimer);
    liveRefreshTimer=setInterval(refreshLiveData,intervalMs);
    document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')refreshLiveData();});
  }
  function timeTracking(){
    const tt=state.timeTracking||{devices:[],tags:[],events:[],corrections:[]};
    const staff=!isEmployee();
    const eventRows=(tt.events||[]).map(e=>{
      const emp=employeeBy(e.employee_id);
      const site=siteBy(e.site_id);
      return `<tr><td>${fmtEventChangeTime(e)}</td><td>${emp?safe(fullName(emp)):safe(e.employee_id)}</td><td>${safe(site?.name||e.site_id)}</td><td>${safe(e.event_type)}</td><td>${pill(e.state_after,e.status==='accepted'?'green':'gray')}</td><td>${safe(e.device_id)}</td></tr>`;
    }).join('');
    const correctionRows=(tt.corrections||[]).map(c=>{
      const empEvent=(tt.events||[]).find(e=>e.id===c.event_id);
      const emp=empEvent?employeeBy(empEvent.employee_id):null;
      return `<tr><td>${fmtChangeTime(c.created_at)}</td><td>${emp?safe(fullName(emp)):safe(c.requested_by)}</td><td>${safe(c.reason)}</td><td>${fmtChangeTime(c.requested_time)}</td><td>${pill(c.status,c.status==='approved'?'green':c.status==='rejected'?'red':'orange')}</td><td>${c.status==='pending'&&staff&&['management','admin','dispatcher','site_lead'].includes(currentRole())?`<button class="btn btn-sm" data-action="approve-time-correction" data-id="${c.id}">Freigeben</button><button class="btn btn-sm" data-action="reject-time-correction" data-id="${c.id}">Ablehnen</button>`:'—'}</td></tr>`;
    }).join('');
    const deviceRows=(tt.devices||[]).map(d=>{
      const security=d.security_status||d.activation_status||'pending';
      const canManage=staff&&['management','admin','site_lead'].includes(currentRole());
      let workflow='';
      if(canManage&&['management','admin'].includes(currentRole())&&security==='pending')workflow=`<button class="btn btn-sm" data-action="approve-time-device" data-id="${d.id}">Freigeben & Objekt</button>`;
      else if(canManage&&['approved','blocked'].includes(security))workflow=`<button class="btn btn-sm" data-action="activate-time-device" data-id="${d.id}">Aktivieren</button>`;
      else if(canManage&&security==='active')workflow=`<button class="btn btn-sm" data-action="suspend-time-device" data-id="${d.id}">Sperren</button><button class="btn btn-sm" data-action="disable-time-device" data-id="${d.id}">Widerrufen</button>`;
      const reassign=canManage&&security!=='revoked'?`<button class="btn btn-sm" data-action="reassign-time-device" data-id="${d.id}">Objekt ändern</button>`:'';
      const rename=canManage?`<button class="btn btn-sm" data-action="rename-time-device" data-id="${d.id}">Umbenennen</button>`:'';
      const actions=`${workflow}${reassign}${rename}`;
      return `<tr><td><strong>${safe(d.name||d.id)}</strong><br><span class="subheading">${safe(d.id)}</span></td><td>${safe(d.site_id?siteLabel(d.site_id):'Noch nicht zugewiesen')}</td><td>${pill(d.connection_status||'offline',d.connection_status==='online'?'green':'gray')}</td><td>${d.last_sync_at?fmtChangeTime(d.last_sync_at):'—'}</td><td>${pill(security,security==='active'?'green':security==='revoked'?'red':security==='blocked'?'orange':'orange')}<br>${pill(d.status,d.status==='active'?'green':d.status==='suspended'?'orange':'gray')}</td><td>${safe(d.app_version||'—')}</td><td>${d.last_activity_at?fmtChangeTime(d.last_activity_at):d.last_seen_at?fmtChangeTime(d.last_seen_at):'—'}</td><td><button class="btn btn-sm" data-action="details-time-device" data-id="${d.id}">Details</button><button class="btn btn-sm" data-action="history-time-device" data-id="${d.id}">Verlauf</button>${actions}</td></tr>`;
    }).join('');
    const canManageTags=staff&&['management','admin'].includes(currentRole());
    const tagRows=(tt.tags||[]).map(t=>{
      const assignmentAction=canManageTags?`<button class="btn btn-sm" data-action="assign-time-tag" data-id="${safe(t.id)}">Mitarbeiter zuweisen</button>`:'—';
      const tagStatusAction=canManageTags?`<button class="btn btn-sm" data-action="toggle-time-tag" data-id="${safe(t.id)}" data-status="${t.status==='active'?'suspended':'active'}">${t.status==='active'?'Sperren':'Entsperren'}</button>`:'';
      const tagDeleteAction=canManageTags?`<button class="btn btn-sm" data-action="delete-time-tag" data-id="${safe(t.id)}">Löschen</button>`:'';
      return `<tr><td>${safe(t.id)}</td><td>${t.tag_type==='secure'?pill('Sicherer Tag','blue'):pill('Standard-NFC','orange')}</td><td>${safe(t.label||'—')}</td><td>${safe(t.site_id?siteLabel(t.site_id):'Alle zugeordneten Objekte')}</td><td>${t.employee_id?safe(employeeBy(t.employee_id)?fullName(employeeBy(t.employee_id)):t.employee_id):'Nicht persönlich gebunden'}</td><td>${pill(t.status,t.status==='active'?'green':'gray')}</td><td>${assignmentAction}${tagStatusAction}${tagDeleteAction}</td></tr>`;
    }).join('');
    const tagDiscoveryRows=(tt.tagDiscoveries||[]).map(d=>{
      const storedTag=(tt.tags||[]).find(t=>String(t.id).toUpperCase()===String(d.tag_id).toUpperCase());
      const registeredTagId=storedTag?.id||d.tag_id;
      const employee=d.employee_id?employeeBy(d.employee_id):null;
      const status=!d.registered?'Noch nicht registriert':employee?`Zugeordnet: ${safe(fullName(employee))}`:'Registriert, noch unzugeordnet';
      const decided=Boolean(d.employee_id);
      const action=!d.registered
        ?`<button class="btn btn-sm" data-action="register-discovered-tag" data-id="${safe(d.tag_id)}">Tag registrieren</button>`
        :`<button class="btn btn-sm" data-action="assign-time-tag" data-id="${safe(registeredTagId)}">${decided?'Zuordnung ändern':'Mitarbeiter zuweisen'}</button>`;
      return `<tr><td><strong class="uid-value">${safe(d.tag_id)}</strong></td><td>${fmtChangeTime(d.first_seen_at)}</td><td>${fmtChangeTime(d.last_seen_at)}</td><td>${safe(d.device_name||d.last_device_id||'—')}</td><td>${safe(d.scan_count||1)}</td><td>${decided?pill('Erledigt','green'):pill('Offen','orange')}<br>${safe(status)}</td><td>${action}</td></tr>`;
    }).join('');
    const dashboard=tt.dashboard||{};
    const accountRows=(tt.accounts||[]).map(account=>{
      const emp=employeeBy(account.employee_id);
      return `<tr><td>${emp?safe(fullName(emp)):safe(account.employee_id)}</td><td>${safe(account.contract_monthly_minutes||0)} Min.</td><td>${safe(account.overtime_balance_minutes||0)} Min.</td><td>${safe(account.leave_balance_days||0)} Tage</td><td>${account.as_of_date?safe(account.as_of_date):'—'}</td></tr>`;
    }).join('');
    const exportActions=`<button class="btn" data-action="print-time-report">▣ Drucken</button><button class="btn" data-action="export-time-csv">⇩ CSV</button><button class="btn" data-action="export-time-pdf">▣ PDF</button>`;
    const ownActions=isEmployee()?`<button class="btn btn-primary" data-action="request-time-correction">＋ Zeitkorrektur beantragen</button>${exportActions}`:exportActions;
    const manualBookingAction=staff&&['management','admin','dispatcher','site_lead'].includes(currentRole())?'<button class="btn" data-action="manual-time-event">＋ Nachbuchung</button>':'';
    const managementActions=staff&&['management','admin'].includes(currentRole())?'<button class="btn" data-action="new-time-tag">＋ NFC-Tag</button><button class="btn" data-action="new-time-account">＋ Zeitkonto</button><button class="btn" data-action="time-settings">⚙ Zeiterfassungs-Einstellungen</button>':'';
    return `${pageTitle('ZEITERFASSUNG','Zeiterfassung','Serverbestätigte Kommen-/Gehen-/Pausenbuchungen, Geräte und Korrekturen.',`${managementActions}${manualBookingAction}${ownActions}`)}
      ${scopeHint()}
      ${staff?`<div class="grid stats-grid">
        ${stat('Geräte',(tt.devices||[]).length,(tt.devices||[]).filter(d=>d.status==='active').length+' aktiv','▣','blue')}
        ${stat('NFC-Tags',(tt.tags||[]).length,(tt.tags||[]).filter(t=>t.status==='active').length+' aktiv','◷','green')}
        ${stat('Buchungen',(tt.events||[]).length,'Serverbestätigte Ereignisse','◷','orange')}
        ${stat('Korrekturen',(tt.corrections||[]).filter(c=>c.status==='pending').length,'Offene Anträge','!','red')}
      </div>`:''}
      ${staff?`<div class="grid stats-grid">
        ${stat('Im Dienst',dashboard.checkedIn||0,'Aktiver Komm-/Dienstzustand','◷','green')}
        ${stat('In Pause',dashboard.onBreak||0,'Serverbestätigte Pause','Ⅱ','orange')}
        ${stat('Dienst beendet',dashboard.checkedOut||0,'Abgemeldete Mitarbeiter','✓','blue')}
        ${stat('Live-Korrekturen',dashboard.openCorrections||0,'Noch nicht freigegeben','!','red')}
      </div>`:''}
      ${staff&&dashboard.summary?.length?`<section class="panel table-panel"><div class="panel-head"><div><h2>Live Soll-/Ist-Vergleich</h2><p>Serverseitig aggregierte Heute-Buchungen</p></div></div><div class="data-table-wrap"><table><thead><tr><th>MITARBEITER</th><th>DATUM</th><th>SOLL</th><th>IST</th><th>PAUSE</th><th>SALDO</th><th>STATUS</th></tr></thead><tbody>${dashboard.summary.map(s=>`<tr><td>${safe(employeeBy(s.employeeId)?fullName(employeeBy(s.employeeId)):s.employeeId)}</td><td>${safe(s.date)}</td><td>${s.plannedMinutes} Min.</td><td>${s.workedMinutes} Min.</td><td>${s.breakMinutes} Min.</td><td>${s.balanceMinutes} Min.</td><td>${pill(s.status,s.status==='closed'?'green':s.status==='open'?'orange':'gray')}</td></tr>`).join('')}</tbody></table></div></section>`:''}
      ${staff?`<section class="panel table-panel" class="mt-0">
        <div class="panel-head"><div><h2>Geräte</h2><p>Registrierte NFC-Geräte und Objektzuordnung</p></div></div>
        <div class="data-table-wrap"><table><thead><tr><th>TERMINAL / GERÄT</th><th>FESTES OBJEKT</th><th>VERBINDUNG</th><th>LETZTE SYNCHRONISATION</th><th>FREIGABE / SPERRSTATUS</th><th>APP-VERSION</th><th>LETZTE AKTIVITÄT</th><th>AKTIONEN</th></tr></thead><tbody>${deviceRows||'<tr><td colspan="8"><div class="empty-state">Keine Geräte registriert.</div></td></tr>'}</tbody></table></div>
      </section>
      <section class="panel table-panel">
        <div class="panel-head"><div><h2>NFC-Tags</h2><p>Standard-Tags sind nicht kryptografisch sicher; sichere Tags verwenden Challenges.</p></div></div>
        <div class="data-table-wrap"><table><thead><tr><th>TAG-ID</th><th>TYP</th><th>BEZEICHNUNG</th><th>OBJEKT</th><th>MITARBEITER</th><th>STATUS</th><th>AKTIONEN</th></tr></thead><tbody>${tagRows||'<tr><td colspan="7"><div class="empty-state">Keine NFC-Tags registriert.</div></td></tr>'}</tbody></table></div>
      </section>
      ${canManageTags?`<section class="panel table-panel">
        <div class="panel-head"><div><h2>NFC-Ausweis-Scan-Log</h2><p>Unbekannte oder noch nicht zugewiesene NFC-UIDs, erkannt an einem freigeschalteten Terminal.</p></div></div>
        <div class="data-table-wrap"><table><thead><tr><th>UID / UUID</th><th>ERSTER SCAN</th><th>LETZTER SCAN</th><th>TERMINAL</th><th>ANZAHL</th><th>STATUS</th><th>AKTIONEN</th></tr></thead><tbody>${tagDiscoveryRows||'<tr><td colspan="7"><div class="empty-state">Noch keine unbekannten NFC-Ausweise gescannt.</div></td></tr>'}</tbody></table></div>
      </section>`:''}
      <section class="panel table-panel">
        <div class="panel-head"><div><h2>Mitarbeiter-Zeitkonten</h2><p>Vertragliche Sollstunden, Überstundensaldo und Urlaubstage</p></div></div>
        <div class="data-table-wrap"><table><thead><tr><th>MITARBEITER</th><th>MONATSSOLL</th><th>ÜBERSTUNDENSALDO</th><th>URLAUBSTAGE</th><th>STICHTAG</th></tr></thead><tbody>${accountRows||'<tr><td colspan="5"><div class="empty-state">Noch keine Zeitkonten gepflegt.</div></td></tr>'}</tbody></table></div>
      </section>`:''}
      <section class="panel table-panel">
        <div class="panel-head"><div><h2>Buchungsereignisse</h2><p>Serverzeit, Zustandsfolge und Herkunft</p></div><button class="btn btn-sm" data-action="refresh-time-tracking">Aktualisieren</button></div>
        <div class="data-table-wrap"><table><thead><tr><th>ZEIT</th><th>MITARBEITER</th><th>OBJEKT</th><th>EREIGNIS</th><th>ZUSTAND</th><th>GERÄT</th></tr></thead><tbody>${eventRows||'<tr><td colspan="6"><div class="empty-state">Keine Zeiterfassungsbuchungen vorhanden.</div></td></tr>'}</tbody></table></div>
      </section>
      <section class="panel table-panel">
        <div class="panel-head"><div><h2>Zeitkorrekturen</h2><p>Anträge, Entscheidungen und unveränderte Originalevents</p></div></div>
        <div class="data-table-wrap"><table><thead><tr><th>ANGELEGT</th><th>MITARBEITER</th><th>GRUND</th><th>ANGEFORDERTE ZEIT</th><th>STATUS</th><th></th></tr></thead><tbody>${correctionRows||'<tr><td colspan="6"><div class="empty-state">Keine Korrekturanträge.</div></td></tr>'}</tbody></table></div>
      </section>`;
  }
  // --- Dokumentenmanagement (DMS) --------------------------------------
  // Die Ansicht laedt ihre Daten selbst vom DMS-Endpunkt. Alle Rechte prueft
  // der Server - hier wird nur ausgeblendet, was ohnehin nicht erlaubt ist.
  let dmsData = { documents: [], categories: [], overview: null };
  let dmsFilters = { q: '', status: '', category: '', archived: '' };
  let dmsTab = 'documents';
  let dmsCustomers = [];
  let dmsPersonal = { employees: [] };
  let dmsSiteFiles = { sites: [] };
  let dmsDeadlines = [];
  let dmsApprovals = [];
  let dmsFolders = [];
  let dmsPermissions = [];
  async function loadDms(){
    try{
      const [list, overview] = await Promise.all([
        fetch(`/api/dms/documents?${new URLSearchParams(dmsFilters)}`).then(r=>r.ok?r.json():Promise.reject(new Error('Liste konnte nicht geladen werden'))),
        fetch('/api/dms/overview').then(r=>r.ok?r.json():Promise.reject(new Error('Übersicht konnte nicht geladen werden')))
      ]);
      dmsData = { documents: list.documents || [], categories: overview.categories || [], overview };
      // Kunden nur fuer Rollen mit Zugriff laden (sonst 403 - einfach leer lassen).
      if(['management','admin','dispatcher'].includes(overview.role)){
        const c = await fetch('/api/dms/customers');
        dmsCustomers = c.ok ? (await c.json()).customers || [] : [];
      }
      if(dmsTab==='personal'){const r=await fetch('/api/dms/personal-files');dmsPersonal=r.ok?await r.json():{employees:[]};}
      if(dmsTab==='sites'){const r=await fetch('/api/dms/site-files');dmsSiteFiles=r.ok?await r.json():{sites:[]};}
      const dl=await fetch('/api/dms/deadlines?days=60');dmsDeadlines=dl.ok?(await dl.json()).deadlines||[]:[];
      const ap=await fetch('/api/dms/approvals');dmsApprovals=ap.ok?(await ap.json()).approvals||[]:[];
      const fo=await fetch('/api/dms/folders');dmsFolders=fo.ok?(await fo.json()).folders||[]:[];
      if(overview.canAdminister){const pm=await fetch('/api/dms/permissions');dmsPermissions=pm.ok?(await pm.json()).permissions||[]:[];}
    }catch(err){ toast(err.message || 'DMS konnte nicht geladen werden', true); }
  }
  function dmsBadge(status){
    const map = { entwurf: ['Entwurf','orange'], pruefung: ['In Prüfung','orange'], freigegeben: ['Freigegeben','green'], abgelehnt: ['Abgelehnt','red'], archiviert: ['Archiviert','gray'] };
    const [label, color] = map[status] || [status, 'gray'];
    return pill(label, color);
  }
  function dmsFoldersPanel(){
    return `<section class="panel mt-22"><div class="panel-head"><div><h2>Ordner</h2><p>Optionale Struktur für Ihre Dokumente. Ein Ordner kann nur gelöscht werden, wenn er leer ist.</p></div>
      <button class="btn btn-primary" data-action="dms-new-folder">＋ Ordner</button></div>
      <div class="data-table-wrap"><table><thead><tr><th>ORDNER</th><th>DOKUMENTE</th><th>UNTERORDNER</th><th></th></tr></thead><tbody>
      ${dmsFolders.map(f=>`<tr><td><b>${safe(f.name)}</b></td><td>${f.documents}</td><td>${f.children}</td>
        <td><button class="btn btn-sm" data-action="dms-rename-folder" data-id="${safe(f.id)}" data-name="${safe(f.name)}">Umbenennen</button>
        <button class="btn btn-sm" data-action="dms-delete-folder" data-id="${safe(f.id)}">Löschen</button></td></tr>`).join('') || '<tr><td colspan="4">Noch keine Ordner.</td></tr>'}
      </tbody></table></div></section>`;
  }
  function dmsPermissionsPanel(){
    const users=(state.users||[]).filter(u=>u.status!=='Gesperrt');
    const empName=id=>{const e=(state.employees||[]).find(x=>x.id===id);return e?`${e.first||''} ${e.last||''}`.trim()||id:id;};
    const siteName=id=>siteLabel(id);
    const rows=dmsPermissions.map(pm=>{
      const scopeLabel=pm.employee_id?`Personalakte: ${empName(pm.employee_id)}`:(pm.site_id?`Objekt: ${siteName(pm.site_id)}`:'Alle Bereiche');
      const toggle=(flag,label,on)=>`<button class="btn btn-sm ${on?'btn-primary':''}" data-action="dms-permission-toggle" data-id="${safe(pm.id)}" data-flag="${flag}" data-value="${on?'0':'1'}">${label}</button>`;
      return `<tr><td><b>${safe(pm.user_email||pm.user_id)}</b></td><td>${safe(scopeLabel)}</td><td>${toggle('canView','Ansehen',pm.can_view)} ${toggle('canEdit','Bearbeiten',pm.can_edit)} ${toggle('canApprove','Freigeben',pm.can_approve)}</td>
        <td><button class="btn btn-sm btn-danger" data-action="dms-permission-revoke" data-id="${safe(pm.id)}">Widerrufen</button></td></tr>`;
    }).join('') || '<tr><td colspan="4">Keine ausdrücklichen Freigaben.</td></tr>';
    return `<section class="panel mt-22"><div class="panel-head"><div><h2>Berechtigungen</h2><p>Ausdrückliche Freigaben für Personalakten, Objekte und vertrauliche Dokumente. Nur die Geschäftsführung kann sie vergeben oder widerrufen; jede Änderung wird protokolliert.</p></div></div>
      <div class="data-table-wrap"><table><thead><tr><th>BENUTZER</th><th>BEREICH</th><th>RECHTE</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>
      <div class="row-gap8-center mt-15">
        <select id="perm-user" class="mt-0">${users.map(u=>`<option value="${safe(u.id)}">${safe(u.email||u.name)} (${safe(u.role)})</option>`).join('')}</select>
        <select id="perm-scope-type" class="mt-0"><option value="all">Alle Bereiche</option><option value="site">Objekt</option><option value="employee">Personalakte</option></select>
        <select id="perm-site" class="mt-0">${(state.sites||[]).map(st=>`<option value="${safe(st.id)}">${safe(st.name)}</option>`).join('')}</select>
        <select id="perm-employee" class="mt-0">${(state.employees||[]).map(e=>`<option value="${safe(e.id)}">${safe(`${e.first||''} ${e.last||''}`.trim()||e.id)}</option>`).join('')}</select>
        <label><input type="checkbox" id="perm-can-view" checked> Ansehen</label>
        <label><input type="checkbox" id="perm-can-edit"> Bearbeiten</label>
        <label><input type="checkbox" id="perm-can-approve"> Freigeben</label>
        <button class="btn btn-primary" data-action="dms-permission-save">Freigabe erteilen</button>
      </div></section>`;
  }
  function dmsApprovalsPanel(){
    return `<section class="panel mt-22"><div class="panel-head"><div><h2>Freigaben</h2><p>Eingereichte Dokumente warten auf eine unabhängige Entscheidung. Der Einreicher kann nicht selbst entscheiden – Ausnahme: Die Geschäftsführung darf eigene Dokumente selbst freigeben (Eigenfreigabe wird protokolliert).</p></div></div>
      <div class="data-table-wrap"><table><thead><tr><th>DOKUMENT</th><th>VERSION</th><th>EINGEREICHT</th><th>VON</th><th>STATUS</th><th></th></tr></thead><tbody>
      ${dmsApprovals.map(a=>`<tr><td><b>${safe(a.titel)}</b></td><td>v${a.version_no}</td><td>${fmtChangeTime(a.submitted_at)}</td><td>${safe(a.submitted_email||'')}</td>
        <td>${a.status==='offen'?'<span class="pill orange">offen</span>':a.status==='genehmigt'?'<span class="pill green">genehmigt</span>':'<span class="pill red">abgelehnt</span>'}</td>
        <td>${a.isSelf?pill('Eigenfreigabe','orange'):''} ${a.canDecide?`<button class="btn btn-sm" data-action="dms-approve" data-id="${safe(a.id)}">Genehmigen</button><button class="btn btn-sm" data-action="dms-reject" data-id="${safe(a.id)}">Ablehnen</button>`:''}</td></tr>`).join('') || '<tr><td colspan="6">Keine Freigabevorgänge.</td></tr>'}
      </tbody></table></div></section>`;
  }
  function dmsPersonalPanel(){
    return `<section class="panel mt-22"><div class="panel-head"><div><h2>Personalakten</h2><p>Jeder Mitarbeiter hat eine Akte. Sichtbar sind nur Dokumente, für die Sie berechtigt sind – Zugriffe werden protokolliert.</p></div></div>
      <div class="data-table-wrap"><table><thead><tr><th>MITARBEITER</th><th>DOKUMENTE</th><th>AKTE</th></tr></thead><tbody>
      ${dmsPersonal.employees.map(e=>`<tr><td><b>${safe(e.name)}</b><br><span class="subheading">${safe(e.number||e.id)}</span></td>
        <td>${e.documents.length} Dokument(e)${e.documents.length?': '+e.documents.map(d=>safe(d.titel)).join(', '):''}</td>
        <td>${e.canSee?'<span class="pill green">berechtigt</span>':'<span class="pill gray">keine Einsicht</span>'}</td></tr>`).join('') || '<tr><td colspan="3">Keine Mitarbeiter.</td></tr>'}
      </tbody></table></div></section>`;
  }
  function dmsSiteFilesPanel(){
    return `<section class="panel mt-22"><div class="panel-head"><div><h2>Objektakten</h2><p>Nur Objekte in Ihrem Bereich. Die Objektleitung sieht ausschließlich ihre zugewiesenen Objekte.</p></div></div>
      <div class="data-table-wrap"><table><thead><tr><th>OBJEKT</th><th>DOKUMENTE</th></tr></thead><tbody>
      ${dmsSiteFiles.sites.map(s=>`<tr><td>${safe(s.name)}</td><td>${s.documents.length ? s.documents.map(d=>safe(d.titel)).join(', ') : '–'}</td></tr>`).join('') || '<tr><td colspan="2">Keine Objekte in Ihrem Bereich.</td></tr>'}
      </tbody></table></div></section>`;
  }
  function dmsDeadlinesPanel(){
    return `<section class="panel mt-22"><div class="panel-head"><div><h2>Fristen</h2><p>Dokumente und Verträge, die in den nächsten 60 Tagen ablaufen oder abgelaufen sind.</p></div></div>
      <div class="data-table-wrap"><table><thead><tr><th>DOKUMENT</th><th>ABLAUFDATUM</th><th>STATUS</th></tr></thead><tbody>
      ${dmsDeadlines.map(d=>`<tr><td>${safe(d.titel)}</td><td>${safe(d.laeuft_ab || d.vertrag_bis)}</td>
        <td>${d.abgelaufen ? '<span class="pill red">abgelaufen</span>' : d.tage <= 14 ? '<span class="pill orange">bald abgelaufen</span>' : '<span class="pill gray">läuft ab</span>'}</td></tr>`).join('') || '<tr><td colspan="3">Keine Fristen in den nächsten 60 Tagen.</td></tr>'}
      </tbody></table></div></section>`;
  }
  function dmsCustomersPanel(){
    return `<section class="panel mt-22"><div class="panel-head"><div><h2>Kunden & Verträge</h2><p>Kundenunterlagen und Vertragslaufzeiten. Bald ablaufende Verträge werden hervorgehoben.</p></div></div>
      <div class="data-table-wrap"><table><thead><tr><th>KUNDE</th><th>DOKUMENTE</th></tr></thead><tbody>
      ${dmsCustomers.map(c=>`<tr><td>${safe(c.name)}</td><td>${c.documents}</td></tr>`).join('') || '<tr><td colspan="2">Keine Kunden sichtbar.</td></tr>'}
      </tbody></table></div></section>`;
  }
  function dms(){
    const o = dmsData.overview || {};
    const rows = dmsData.documents.map(d=>`<tr data-doc-id="${safe(d.id)}">
      <td><b>${safe(d.titel)}</b><br><span class="subheading">${safe(d.file_name || '')}</span></td>
      <td>${safe(d.category_name || '–')}</td>
      <td>${dmsBadge(d.status)}</td>
      <td>${d.employee_id ? safe(employeeBy(d.employee_id) ? fullName(employeeBy(d.employee_id)) : d.employee_id) : d.site_id ? safe(siteLabel(d.site_id)) : '–'}</td>
      <td data-folder-id="${safe(d.folder_id || '')}" data-folder-name="${safe(d.folder_name || '')}">${d.folder_name ? safe(d.folder_name) : '<span class="pill gray">ohne Ordner</span>'} <button class="btn btn-sm" data-action="dms-folder" data-id="${safe(d.id)}">Ordner</button></td>
      <td>${d.size_bytes ? Math.round(d.size_bytes/1024) + ' KB' : '–'}</td>
      <td>${fmtChangeTime(d.updated_at)}</td>
      <td><button class="btn btn-sm" data-action="dms-details" data-id="${safe(d.id)}">Details</button>
          <button class="btn btn-sm" data-action="dms-download" data-id="${safe(d.id)}">Herunterladen</button></td>
    </tr>`).join('');
    return `${pageTitle('VERWALTUNG','Dokumente','Dokumente, Personal- und Objektakten – zentral, versioniert und mit Rechten.', o.canManage ? '<button class="btn btn-primary" data-action="dms-new">＋ Dokument hochladen</button>' : '')}
    <div class="role-cards">
      <div class="role-card"><h3>${o.counts?.freigegeben || 0}</h3><p>freigegeben</p></div>
      <div class="role-card"><h3>${o.counts?.pruefung || 0}</h3><p>in Prüfung</p></div>
      <div class="role-card"><h3>${o.pendingApprovals || 0}</h3><p>offene Freigaben</p></div>
      <div class="role-card"><h3>${o.expiring || 0}</h3><p>laufen bald ab</p></div>
    </div>
    <div class="button-row my-10-14">
      ${[...[['documents','Dokumente'],['folders','Ordner'],['personal','Personalakten'],['sites','Objektakten'],['customers','Kunden & Verträge'],['approvals','Freigaben'],['archive','Archiv']],...(o.canAdminister?[['permissions','Berechtigungen']]:[])].map(([key,label])=>`<button class="btn ${dmsTab===key?'btn-primary':''}" data-action="dms-tab" data-tab="${key}">${label}</button>`).join('')}
    </div>
    ${dmsTab==='customers' ? dmsCustomersPanel() : ''}
    ${dmsTab==='personal' ? dmsPersonalPanel() : ''}
    ${dmsTab==='approvals' ? dmsApprovalsPanel() : ''}
    ${dmsTab==='folders' ? dmsFoldersPanel() : ''}
    ${dmsTab==='permissions' ? dmsPermissionsPanel() : ''}
    ${dmsTab==='sites' ? dmsSiteFilesPanel() : ''}
    ${dmsDeadlinesPanel()}
    <section class="panel table-panel mt-22"><div class="panel-head"><div><h2>${dmsTab==='archive' ? 'Archiv' : 'Dokumente'}</h2><p>Nur Dokumente, für die Sie Berechtigung haben.</p></div></div>
      <div class="row-gap8-center mb-6">
        <input id="dms-search" placeholder="Dokument suchen …" value="${safe(dmsFilters.q)}" class="mt-0">
        <select id="dms-status" class="mt-0"><option value="">Alle Status</option>${['entwurf','pruefung','freigegeben','abgelehnt','archiviert'].map(s=>`<option value="${s}" ${dmsFilters.status===s?'selected':''}>${s}</option>`).join('')}</select>
        <select id="dms-category" class="mt-0"><option value="">Alle Kategorien</option>${dmsData.categories.map(c=>`<option value="${safe(c.id)}" ${dmsFilters.category===c.id?'selected':''}>${safe(c.name)}</option>`).join('')}</select>
        <button class="btn" data-action="dms-filter">Anwenden</button>
      </div>
      <div class="data-table-wrap"><table><thead><tr><th>DOKUMENT</th><th>KATEGORIE</th><th>STATUS</th><th>MITARBEITER/OBJEKT</th><th>ORDNER</th><th>GRÖSSE</th><th> GEÄNDERT</th><th></th></tr></thead><tbody>${rows || '<tr><td colspan="8">Keine Dokumente vorhanden.</td></tr>'}</tbody></table></div>
    </section>`;
  }

  // ---------- Quarantäne-Verwaltung (P1.1) ----------
  // Der Server ist die einzige Quelle von Berechtigungen, Zuständen und
  // Übergängen. Diese Ansicht ruft ausschließlich die Quarantäne-Endpunkte
  // auf und erzeugt niemals selbst eine normale Buchung. "Freigeben" heisst
  // nur "fuer manuelle Weiterbearbeitung freigegeben".
  const QUARANTINE_STATUS_LABELS = {
    received: ['gray', 'Empfangen'],
    validated: ['blue', 'Validiert'],
    in_review: ['orange', 'In Prüfung'],
    approved_for_manual_processing: ['green', 'Freigegeben zur manuellen Weiterbearbeitung'],
    rejected: ['red', 'Abgelehnt'],
    integrity_conflict: ['red', 'Integritätskonflikt'],
    completed: ['green', 'Verarbeitung abgeschlossen'],
    failed: ['orange', 'Verarbeitung fehlgeschlagen']
  };
  const QUARANTINE_ACTIONS = {
    received: ['start_review'],
    validated: ['start_review'],
    in_review: ['approve', 'reject'],
    integrity_conflict: ['reject'],
    approved_for_manual_processing: ['complete', 'fail'],
    rejected: [],
    completed: [],
    failed: []
  };
  const QUARANTINE_ACTION_LABELS = { start_review: 'Prüfung starten', approve: 'Freigeben', reject: 'Ablehnen', complete: 'Abschließen', fail: 'Fehlgeschlagen markieren' };
  const QUARANTINE_CONFIRM = {
    reject: 'Möchten Sie diesen Datensatz ablehnen? Die Begründung wird mit Audit-Eintrag gespeichert.',
    fail: 'Möchten Sie die Verarbeitung als fehlgeschlagen markieren? Dieser Schritt ist nicht rückgängig zu machen.'
  };
  const quarantineState = { data: null, loading: false, error: null };

  function quarantineStatusPill(status) {
    const [color, label] = QUARANTINE_STATUS_LABELS[status] || ['gray', safe(status || 'Unbekannt')];
    return pill(label, color);
  }
  function quarantineRoleCanDecide() { return ['management', 'admin', 'dispatcher', 'site_lead'].includes(currentRole()); }
  function quarantineActionsFor(record) { return quarantineRoleCanDecide() ? (QUARANTINE_ACTIONS[record.quarantineStatus] || []) : []; }
  function quarantineDecisionModal(record, decision) {
    const actions = quarantineActionsFor(record);
    if (!actions.includes(decision)) { toast('Diese Aktion ist im aktuellen Zustand nicht erlaubt.', true); return; }
    const conflict = (record.integrityConflicts || []).length;
    const conflictNote = conflict
      ? `<div class="validation-box critical"><b>Integritätskonflikt (${conflict}):</b> Der eingehende Payload weicht vom bereits gespeicherten Inhalt ab. Freigabe ist hier nicht möglich – nur Ablehnung.</div>`
      : '';
    const payload = JSON.stringify(record.originalPayload || {}, null, 2);
    showInfoModal(`Quarantäne prüfen · ${safe(record.operationId)}`,
      `<div class="form-grid">
        <div class="form-field wide"><div class="validation-box"><b>Datensatz:</b> ${safe(record.operationId)} · ${safe(record.deviceName || record.deviceId)} · ${safe(siteLabel(record.siteId))} · Seq. ${safe(record.sequenceNo)}<br><b>Originalstatus:</b> ${safe(record.originalStatus)} · <b>Gerätestatus:</b> ${safe(record.deviceSecurityStatus)} · <b>Vertrauensstatus:</b> ${safe(record.trustStatus)}<br><b>Empfangen:</b> ${fmtChangeTime(record.receivedAt)} · <b>Payload-SHA-256:</b> ${safe(record.payloadSha256)}</div></div>
        ${conflictNote}
        <div class="form-field wide"><label>Originaldaten (Payload)</label><pre class="quarantine-payload">${safe(payload)}</pre></div>
        <div class="form-field wide"><label for="quarantine-reason">Begründung * <small>(mindestens 10 Zeichen, Pflicht)</small></label><textarea id="quarantine-reason" name="reason" required minlength="10" maxlength="2000" placeholder="z. B. Inhalt, Zeitstempel und Gerätekorrelation geprüft – freigegeben fuer manuelle Weiterbearbeitung"></textarea></div>
        <div class="form-field wide"><div class="form-help">Die Entscheidung wird serverseitig geprüft (Rolle, Objektbereich, zulässiger Zustand) und mit Benutzer, Rolle, Zeitpunkt, Datensatz, Ergebnis und Begründung im Audit gespeichert. Die Freigabe erzeugt keine normale Zeitbuchung und keinen normalen Sync-Receipt.</div></div>
      </div>`,
      'Schließen',
      `<button type="button" class="btn" data-action="close-modal">Abbrechen</button>${actions.map((a) => `<button type="button" class="btn ${a === 'reject' || a === 'fail' ? 'btn-danger-outline' : 'btn-primary'}" data-action="quarantine-submit-decision" data-decision="${a}" data-id="${safe(record.id)}">${safe(QUARANTINE_ACTION_LABELS[a] || a)}</button>`).join('')}`);
  }
  async function openQuarantineDetail(id) {
    try {
      const res = await fetch(`/api/time-tracking/quarantine/${encodeURIComponent(id)}`);
      const data = await readJson(res);
      if (!res.ok) throw new Error(data.error || 'Datensatz nicht gefunden oder nicht berechtigt');
      const actions = quarantineActionsFor(data.record);
      if (!actions.length) {
        const payload = JSON.stringify(data.record.originalPayload || {}, null, 2);
        showInfoModal(`Quarantäne-Datensatz · ${safe(data.record.operationId)}`,
          `<div class="form-grid"><div class="form-field wide"><div class="validation-box"><b>Zustand:</b> ${safe(data.record.quarantineStatus)} · <b>Originalstatus:</b> ${safe(data.record.originalStatus)}<br><b>Gerät:</b> ${safe(data.record.deviceName || data.record.deviceId)} · <b>Objekt:</b> ${safe(siteLabel(data.record.siteId))} · Seq. ${safe(data.record.sequenceNo)}<br><b>Empfangen:</b> ${fmtChangeTime(data.record.receivedAt)}</div></div>
          <div class="form-field wide"><label>Originaldaten (Payload)</label><pre class="quarantine-payload" style="white-space:pre-wrap;max-height:240px;overflow:auto;font-size:10px;margin:0">${safe(payload)}</pre></div>
          <div class="form-field wide"><div class="form-help">Dieser Datensatz ist in einem Zustand ohne weitere Entscheidung. Ein erneuter Entscheidungsweg ist serverseitig nicht zulässig; es wird keine normale Buchung automatisch erzeugt.</div></div>
        </div>`, 'Schließen', '<button type="button" class="btn btn-primary" data-action="close-modal">Schließen</button>');
        return;
      }
      quarantineDecisionModal(data.record, actions[0]);
    } catch (err) {
      toast(err.message || 'Datensatz konnte nicht geladen werden', true);
    }
  }
  function quarantine() {
    if (quarantineState.loading && !quarantineState.data) return '<div class="panel"><div class="empty-state">Quarantäne wird geladen …</div></div>';
    if (quarantineState.error) return `<div class="notice-strip critical"><b>Quarantäne nicht verfügbar.</b> ${safe(quarantineState.error)}</div>`;
    const data = quarantineState.data || { records: [], scope: { full: true } };
    const records = data.records || [];
    const open = records.filter((r) => ['received', 'validated', 'in_review'].includes(r.quarantineStatus)).length;
    const approved = records.filter((r) => r.quarantineStatus === 'approved_for_manual_processing').length;
    const rejected = records.filter((r) => r.quarantineStatus === 'rejected').length;
    const conflicts = records.filter((r) => r.quarantineStatus === 'integrity_conflict' || (r.integrityConflicts || []).length > 0).length;
    const scopeNote = data.scope && !data.scope.full
      ? `<div class="notice-strip"><b>Objektbereich:</b> Sichtbar und bearbeitbar sind nur die Objekte ${safe((data.scope.siteIds || []).map(siteLabel).join(', ') || 'keines')}. Fremde Datensätze werden nicht angezeigt.</div>`
      : '';
    const rows = records.map((r) => {
      const actions = quarantineActionsFor(r);
      return `<tr data-quarantine-id="${safe(r.id)}" data-operation-id="${safe(r.operationId)}">
        <td><b>${safe(r.operationId)}</b><br><span class="subheading">Seq. ${safe(r.sequenceNo)} · empfangen ${fmtChangeTime(r.receivedAt)}</span></td>
        <td>${safe(r.deviceName || r.deviceId)}<br><span class="subheading">${safe(r.deviceId)}</span></td>
        <td>${safe(siteLabel(r.siteId))}</td>
        <td>${safe(r.originalStatus)}<br><span class="subheading">${safe(r.trustStatus)}</span></td>
        <td>${quarantineStatusPill(r.quarantineStatus)}${conflicts && (r.integrityConflicts || []).length ? `<br><span class="pill pill-red">Konflikt</span>` : ''}</td>
        <td>${r.reviewedBy ? `${safe(r.reviewedBy)}<br><span class="subheading">${safe(r.decisionAction || '–')} · ${fmtChangeTime(r.decidedAt || r.reviewedAt)}</span>` : '<span class="subheading">–</span>'}</td>
        <td>${actions.length ? actions.map((a) => `<button type="button" class="btn btn-sm ${a === 'reject' || a === 'fail' ? 'btn-danger-outline' : ''}" data-action="quarantine-open-decision" data-decision="${a}" data-id="${safe(r.id)}">${safe(QUARANTINE_ACTION_LABELS[a] || a)}</button>`).join(' ') : '<span class="subheading">–</span>'} <button type="button" class="btn btn-sm" data-action="quarantine-detail" data-id="${safe(r.id)}">Details</button></td>
      </tr>`;
    }).join('');
    return pageTitle('Quarantäne', 'Quarantäne prüfen und freigeben', 'Offline-Buchungen aus gesperrten oder offline gesicherten Geräten. Eine Freigabe bedeutet nur „für manuelle Weiterbearbeitung freigegeben“ – es wird keine normale Buchung automatisch erzeugt.',
      `<button type="button" class="btn btn-primary" data-action="quarantine-export">🔒 Verschlüsselten Export</button>`)
      + scopeNote
      + `<div class="stats-grid">${stat('Offen / in Prüfung', open, 'Warten auf Prüfung oder Entscheidung', '⏳', 'orange')}${stat('Freigegeben', approved, 'Für manuelle Weiterbearbeitung', '✅', 'green')}${stat('Abgelehnt', rejected, 'Ohne automatische Buchung', '✕', 'red')}${stat('Konflikte', conflicts, 'Integritätsabweichungen', '⚠', 'orange')}</div>`
      + `<div class="panel"><div class="panel-head"><h2>Quarantäne-Datensätze</h2><p>Zustände: Empfangen, Validiert, In Prüfung, Freigegeben, Abgelehnt, Integritätskonflikt, abgeschlossen/fehlgeschlagen.</p><button type="button" class="btn btn-sm" data-action="quarantine-refresh">Aktualisieren</button></div><div class="table-panel"><div class="data-table-wrap"><table class="mini-table"><thead><tr><th>Operation / Zeit</th><th>Gerät</th><th>Objekt</th><th>Original</th><th>Zustand</th><th>Entscheidung</th><th>Aktion</th></tr></thead><tbody>${rows || '<tr><td colspan="7"><div class="empty-state">Keine Quarantänedatensätze im Objektbereich.</div></td></tr>'}</tbody></table></div></div></div>`;
  }
  async function loadQuarantine() {
    if (quarantineState.loading) return quarantineState.data;
    quarantineState.loading = true;
    try {
      const res = await fetch('/api/time-tracking/quarantine');
      const data = await readJson(res);
      if (!res.ok) throw new Error(data.error || 'Quarantäne konnte nicht geladen werden');
      quarantineState.data = data;
      quarantineState.error = null;
    } catch (err) {
      quarantineState.error = err.message || 'Quarantäne konnte nicht geladen werden';
      if (!quarantineState.data) quarantineState.data = { records: [], scope: { full: true } };
    } finally {
      quarantineState.loading = false;
    }
    return quarantineState.data;
  }
  function ensureQuarantineNav() {
    const nav = document.querySelector('nav.nav');
    if (!nav || nav.querySelector('.nav-item[data-view="quarantine"]')) return;
    const caption = document.createElement('div');
    caption.className = 'nav-caption nav-staff-only';
    caption.textContent = 'SICHERHEIT';
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'nav-item nav-staff-only';
    item.dataset.view = 'quarantine';
    item.innerHTML = '<span>🔒</span> Quarantäne';
    nav.append(caption, item);
  }
  async function exportQuarantineEncrypted(password, confirmPassword) {
    const res = await fetch('/api/time-tracking/quarantine/export', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken },
      body: JSON.stringify({ password, confirmPassword })
    });
    const data = await readJson(res);
    if (!res.ok) throw new Error(data.error || 'Export fehlgeschlagen');
    const cacheControl = (res.headers.get('cache-control') || '').toLowerCase();
    if (!cacheControl.includes('no-store')) throw new Error('Die Exportantwort ist nicht no-store ausgelegt – der Download wurde abgebrochen.');
    const envelope = data.envelope;
    if (!envelope || envelope.format !== 'wwp-quarantine-export-encrypted-v2') throw new Error('Exportformat ist nicht unterstützt');
    // Clientseitige Integritätsprüfung mit demselben Passwort
    // (PBKDF2-SHA256 310000, AES-256-GCM, AAD = kanonische Metadaten).
    const records = await decryptQuarantineExportBrowser(envelope, password);
    // Wird ausschließlich die verschlüsselte Datei heruntergeladen. Die
    // entschlüsselten Datensätze bleiben im Arbeitsspeicher und werden
    // nicht als Datei erzeugt.
    const blob = new Blob([JSON.stringify(envelope)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `quarantine-export-${data.exportId}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return { recordCount: records.length, exportId: data.exportId };
  }
  const b64ToBytes = (value) => Uint8Array.from(atob(String(value)), (c) => c.charCodeAt(0));
  const canonicalJson = (value) => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  };
  async function decryptQuarantineExportBrowser(envelope, password) {
    if (!window.crypto || !window.crypto.subtle) throw new Error('Dieser Browser unterstützt keine kryptografische Verarbeitung.');
    if (envelope.version !== 2 || envelope.kdf !== 'PBKDF2-SHA256' || envelope.iterations !== 310000 || envelope.cipher !== 'AES-256-GCM') {
      throw new Error('Exportparameter sind nicht unterstützt');
    }
    if (typeof password !== 'string' || password.length < 12) throw new Error('Passwort fehlt oder ist zu kurz');
    try {
      const baseKey = await window.crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(password),
        'PBKDF2',
        false,
        ['deriveKey']
      );
      const key = await window.crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt: b64ToBytes(envelope.salt), iterations: 310000, hash: 'SHA-256' },
        baseKey,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt']
      );
      const plaintext = await window.crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: b64ToBytes(envelope.iv), additionalData: new TextEncoder().encode(canonicalJson(envelope.aad)) },
        key,
        concatBytes(b64ToBytes(envelope.ciphertext), b64ToBytes(envelope.tag))
      );
      const records = JSON.parse(new TextDecoder().decode(plaintext));
      if (!Array.isArray(records) || records.length !== envelope.aad.recordCount) throw new Error('Export ist manipuliert');
      return records;
    } catch (error) {
      if (error && error.status) throw error;
      throw new Error('Export ist manipuliert oder das Passwort ist falsch');
    }
  }
  const concatBytes = (a, b) => {
    const out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  };
    const titles={dashboard:'Überblick',schedule:'Dienstplanung',employees:'Mitarbeiter',users:'Benutzer & Rechte',absences:'Abwesenheiten',me:'Mein Dienstplan',sites:'Kunden & Objekte',reports:'Berichte',legal:'Rechtliches',settings:'Einstellungen','time-tracking':'Zeiterfassung',dms:'Dokumente',wachbuch:'Online-Wachbuch',quarantine:'Quarantäne'};
  const views={dashboard,schedule,employees,users,absences,me,sites,reports,legal,settings,dms,wachbuch:window.wachbuchView||dashboard,'time-tracking':timeTracking,quarantine};
  function render(){
    if(isEmployee()&&view!=='me'&&view!=='legal'&&view!=='wachbuch')view='me';
    if(!isEmployee()&&view==='me')view='dashboard';
    if(!canManageUsers()&&view==='users')view='dashboard';
    if(!canManageCompany()&&view==='settings')view='dashboard';
    if(currentRole()==='site_lead'){const allowed=scopedSiteIds();selectedSiteIds=selectedSiteIds.filter(idv=>allowed.includes(idv));if(!selectedSiteIds.length)selectedSiteIds=allowed.slice(0,1);}
    document.body.classList.toggle('role-employee',isEmployee());
    ensureQuarantineNav();
    if(view==='quarantine'&&!quarantineState.data&&!quarantineState.loading){
      loadQuarantine().then(()=>{if(view==='quarantine')render();});
    }
    const user=currentUser();
    document.querySelectorAll('.nav-item').forEach(x=>x.classList.toggle('active',x.dataset.view===view));
    document.querySelectorAll('.nav-staff-only').forEach(x=>x.style.display=isEmployee()?'none':'');
    document.querySelectorAll('.nav-employee-only').forEach(x=>x.style.display=isEmployee()?'':'none');
    document.querySelectorAll('.nav-item[data-view="users"]').forEach(x=>x.style.display=canManageUsers()?'':'none');
    document.querySelectorAll('.nav-item[data-view="settings"]').forEach(x=>x.style.display=canManageCompany()?'':'none');
    document.documentElement.classList.toggle('is-site-lead',currentRole()==='site_lead');
    document.querySelector('#open-count').textContent=state.shifts.filter(s=>!s.employeeId&&s.date>=ymd(today)&&scopedSiteIds().includes(s.siteId)).length;
    page.innerHTML=((views[view]||dashboard)());
    if(view==='settings'){loadServerSettings();loadBackupList();}
    // DMS-Daten nur beim Wechsel der Ansicht laden - NICHT bei jedem render(),
    // sonst entsteht eine Endlosschleife (render -> load -> render).
    if(view==='dms'&&dmsFilters.__loadedFor!==view){dmsFilters.__loadedFor=view;loadDms().then(()=>render());}
    // Balkenhoehen aus data-h setzen (CSS kann Attributwerte nicht rechnen; .style per JS ist CSP-konform).
    document.querySelectorAll('.bar[data-h]').forEach(b=>{b.style.height=b.dataset.h+'%';});
    document.querySelector('#crumb').textContent=titles[view]||'Überblick';
    const comp=state.company||{};
    const compName=comp.name||'Unternehmen';
    document.querySelectorAll('.company b').forEach(x=>x.textContent=compName);
    document.querySelectorAll('.company small').forEach(x=>x.textContent='Disposition · '+(comp.city||'Berlin'));
    document.querySelectorAll('.legal-links button[data-doc="impressum-unternehmen"]').forEach(x=>x.textContent='Impressum '+compName);
    document.querySelectorAll('.legal-links button[data-doc="datenschutz-unternehmen"]').forEach(x=>x.textContent='Datenschutz '+compName);
    document.title='Wachtwerk · '+compName;
    const crumbCompany=document.querySelector('.breadcrumbs span');if(crumbCompany)crumbCompany.textContent=compName;
    const nameEl=document.querySelector('.user-card b'),roleEl=document.querySelector('.user-card small');
    if(nameEl)nameEl.textContent=user.name;
    if(roleEl)roleEl.textContent=roleNames[user.role]||user.role;
    const av=document.querySelector('.user-card .avatar');if(av)av.textContent=(user.name||'?').split(/\s+/).slice(0,2).map(x=>x[0]||'').join('').toUpperCase();
    const small=document.querySelector('.avatar-small');if(small)small.textContent=av?av.textContent:'AK';
    document.querySelector('#today-label').textContent=new Intl.DateTimeFormat('de-DE',{weekday:'short',day:'2-digit',month:'short'}).format(today);
    page.focus({preventScroll:true});
  }
  function navigate(v){
    if(view!=='dms')dmsFilters.__loadedFor=null;if(!views[v])return;if(isEmployee()&&v!=='me'&&v!=='legal'&&v!=='wachbuch')v='me';if(!canManageUsers()&&v==='users')v='dashboard';if(!canManageCompany()&&v==='settings')v='dashboard';view=v;search='';document.querySelector('#sidebar').classList.remove('open');render();}
  const formField=(label,name,val='',type='text',extra='')=>`<div class="form-field"><label for="f-${name}">${label}</label><input id="f-${name}" name="${name}" type="${type}" value="${safe(val)}" ${extra}></div>`;
  function showModal(title,body,submitLabel='Speichern',data={},extraClass=''){modalMode=data;modalRoot.innerHTML=`<div class="modal-backdrop" data-action="backdrop-close"><div class="modal ${extraClass}" role="dialog" aria-modal="true"><div class="modal-head"><h2>${title}</h2><button class="modal-close" data-action="close-modal" aria-label="Schließen">×</button></div><form id="entity-form"><div class="modal-body">${body}</div><div class="modal-footer"><button type="button" class="btn" data-action="close-modal">Abbrechen</button><button type="submit" class="btn btn-primary">${submitLabel}</button></div></form></div></div>`;const first=modalRoot.querySelector('input,select');if(first)first.focus();}
  function closeModal(){modalRoot.innerHTML='';modalMode=null;}
  function openTimeTagRegistration(initialId=''){
    showModal('NFC-Tag registrieren',`<div class="form-grid">${formField('Tag-ID / UID *','id',initialId,'text','required autocapitalize="characters"')}<div class="form-field"><label for="f-tagType">Tag-Typ *</label><select id="f-tagType" name="tagType" required><option value="standard">Standard-NFC-Tag</option><option value="secure">Sicherer NFC-Tag</option></select></div>${formField('Bezeichnung','label','','text','')}<div class="form-field"><label for="f-siteId">Objekt</label><select id="f-siteId" name="siteId"><option value="">Nicht objektgebunden</option>${state.sites.map(s=>`<option value="${s.id}">${safe(s.name)}</option>`).join('')}</select></div><div class="form-field"><label for="f-employeeId">Mitarbeiterbindung</label><select id="f-employeeId" name="employeeId"><option value="">Nicht persönlich gebunden</option>${scopedEmployees().map(e=>`<option value="${e.id}">${safe(fullName(e))}</option>`).join('')}</select></div><div class="form-field"><label for="f-status">Status</label><select id="f-status" name="status"><option value="active">Aktiv</option><option value="suspended">Gesperrt</option><option value="disabled">Deaktiviert</option></select></div></div><div class="validation-box"><b>Sicherheitsgrenze:</b> Standard-NFC-Tags bieten keine kryptografische Authentisierung. Sichere Tags benötigen Challenge-/Geräteunterstützung und reale Hardwareabnahme.</div>`,`Tag registrieren`,{type:'time-tag'});
  }
  function showInfoModal(title,body,wide=false,footer=''){modalMode=null;modalRoot.innerHTML=`<div class="modal-backdrop" data-action="backdrop-close"><section class="modal ${wide?'modal-wide':''}" role="dialog" aria-modal="true" aria-label="${safe(title)}"><div class="modal-head"><h2>${safe(title)}</h2><button class="modal-close" data-action="close-modal" aria-label="Schließen">×</button></div><div class="modal-body">${body}</div><div class="modal-footer">${footer||'<button class="btn btn-primary" data-action="close-modal">Schließen</button>'}</div></section></div>`;}
  function tempAssignmentRow(t={}){
    return `<div class="temp-assignment-row" data-temp-assignment data-id="${safe(t.id||'')}">
      <select class="ta-site" aria-label="Objekt">${state.sites.map(s=>`<option value="${s.id}" ${t.siteId===s.id?'selected':''}>${safe(s.name)}</option>`).join('')}</select>
      <input class="ta-from" type="date" value="${safe(t.from||'')}" aria-label="Von">
      <span class="ta-dash">–</span>
      <input class="ta-to" type="date" value="${safe(t.to||'')}" aria-label="Bis">
      <button type="button" class="ta-del" data-action="remove-temp-assignment" aria-label="Zeitliche Zuweisung entfernen">×</button>
    </div>`;
  }
  function employeeForm(emp={}){const empTags=(state.timeTracking?.tags||[]).filter(t=>t.employee_id===emp.id);showModal(emp.id?'Mitarbeiter bearbeiten':'Mitarbeiter anlegen',`<div class="form-grid">${formField('Vorname *','first',emp.first||'','text','required')}${formField('Nachname *','last',emp.last||'','text','required')}${formField('Personalnummer','number',emp.number||`NW-${String(state.employees.length+1).padStart(3,'0')}`)}${formField('Funktion','role',emp.role||'Objektschutz')}${formField('Telefon','phone',emp.phone||'','tel')}${formField('E-Mail','email',emp.email||'','email')}${formField('Vertragliche Stunden / Monat','hours',emp.hours||160,'number','min="0" max="300"') }<div class="form-field"><label for="f-status">Beschäftigungsstatus</label><select id="f-status" name="status"><option ${emp.status==='Aktiv'?'selected':''}>Aktiv</option><option ${emp.status==='Urlaub'?'selected':''}>Urlaub</option><option ${emp.status==='Krank'?'selected':''}>Krank</option><option ${emp.status==='Archiviert'?'selected':''}>Archiviert</option><option ${emp.status==='Ausgeschieden'?'selected':''}>Ausgeschieden</option></select></div>${formField('Austrittsdatum (bei Ausscheiden)','exitDate',emp.exitDate||'','date','')}<div class=\"form-field wide\"><div class=\"form-help\">Austrittsdatum gesetzt? Der Mitarbeiter wird ab dem Folgemonat nicht mehr eingeplant – auch wenn der Status noch „Aktiv“ ist. Für die Personalakte bitte zusätzlich den Status auf „Ausgeschieden“ setzen.</div></div><div class="form-field wide nfc-employee-field"><label for="f-nfcTagId">NFC-Ausweis-UID</label><input id="f-nfcTagId" name="nfcTagId" value="${safe(empTags[0]?.id||'')}" placeholder="z. B. 041C705AC71F91" autocapitalize="characters" autocomplete="off"><div class="form-help">${empTags.length?`Aktuell: ${empTags.map(t=>safe(t.id)).join(', ')}. `:''}UID hier eintragen und speichern – die Zuordnung wird direkt am Ausweis gespeichert. Leeres Feld entfernt die Zuordnung.</div><div id="nfcAssignmentStatus" class="form-help" role="status" aria-live="polite"></div></div><div class="form-field wide"><label>Qualifikationen</label><div class=\"button-row\" class=\"mb-6\"><button type=\"button\" class=\"btn btn-sm\" data-action=\"new-qualification\">＋ Qualifikation</button></div>${qualPicker(qualListOf(emp),'employeeQual')}<div class="form-help">Mehrfachauswahl möglich. Eine automatische Gültigkeits- und Nachweisprüfung ist derzeit nicht enthalten.</div></div><div class=\"form-field wide\"><label>Zeiterfassung</label><div class=\"form-help\">Buchungen direkt korrigieren (wirkt in Auswertung und Stundenzettel). Jede Änderung braucht einen Grund und wird im Audit-Log gespeichert.</div>${emp.id?employeeEventRows(emp.id):''}${emp.id?employeeSicknessSummary(emp.id):''}</div><div class="form-field wide"><label for="f-sites">Objektzuweisungen</label><select id="f-sites" name="sites" multiple size="${Math.min(4,Math.max(2,state.sites.length))}">${state.sites.map(s=>`<option value="${s.id}" ${(emp.sites||[]).includes(s.id)?'selected':''}>${safe(s.name)}</option>`).join('')}</select><div class="form-help">Mehrfachauswahl mit Strg/Cmd. Das ist keine echte Berechtigungsprüfung.</div></div><div class="form-field wide"><label>Zeitliche Objektzuweisungen</label><div class="temp-assignments" id="temp-assignments">${(emp.tempAssignments||[]).map(tempAssignmentRow).join('')}</div><button type="button" class="btn btn-sm" data-action="add-temp-assignment">＋ Zeitliche Zuweisung</button><div class="form-help">Für Vertretungen und befristete Einsätze: Der Mitarbeiter ist nur im Zeitraum für das gewählte Objekt planbar. Danach erscheint er dort nicht mehr zur Auswahl.</div></div></div>`,emp.id?'Änderungen speichern':'Mitarbeiter speichern',{type:'employee',id:emp.id,nfcTagId:empTags[0]?.id||''},'modal-employee');}
  // Buchungen eines Mitarbeiters direkt in der Kartei korrigieren.
  // Speichert ueber den Korrekturweg des Servers: Zeit, Grund und Akteur
  // landen im Audit-Log; die Auswertung und der Stundenzettel uebernehmen die Zeit.
  function employeeEventRows(employeeId){
    const events=(state.timeTracking?.events||[]).filter(e=>e.employee_id===employeeId).slice(0,8);
    if(!events.length)return `<div class=\"form-help\">Keine Buchungen vorhanden.</div>`;
    const label={check_in:'Kommen',break_start:'Pause beginn',break_end:'Pause Ende',check_out:'Gehen'};
    return `<div class=\"table-wrap\"><table class=\"mini-table\"><thead><tr><th>Zeit</th><th>Buchung</th><th>Grund</th><th></th></tr></thead><tbody>` + events.map(e=>`<tr><td><input type=\"datetime-local\" data-correction-time="${e.id}" value="${correctionTimeValue(e)}"></td><td>${label[e.event_type]||e.event_type}</td><td><input type=\"text\" data-correction-reason="${e.id}" placeholder=\"Pflicht: Grund\"></td><td><button type=\"button\" class=\"btn btn-sm\" data-action=\"save-event-correction\" data-id="${e.id}">Speichern</button> <button type=\"button\" class=\"btn btn-sm btn-danger\" data-action=\"delete-event\" data-id=\"${e.id}\">Löschen</button></td></tr>`).join('')+`</tbody></table></div>`;
  }
  // Zeitwert fuer das Eingabefeld (lokale Firmenzeit, Format datetime-local).
  function correctionTimeValue(event){
    const iso=event.effective_time||event.server_time;
    if(!iso)return '';
    const parts=new Intl.DateTimeFormat('sv-SE',{timeZone:DISPLAY_TIME_ZONE,dateStyle:'short',timeStyle:'short'}).format(new Date(iso));
    return parts.replace(' ','T');
  }
  // Admin-Ausweis pflegen: markiert einen Ausweis fuer die Verwaltung am
  // Terminal (PIN-Abfrage). Die PIN wird nur als Hash gespeichert.
  function adminTagFields(tag){
    // Nur ein Administrator darf Admin-Ausweise vergeben (der Server prueft es zusaetzlich).
    if(currentRole()!=='admin')return '';
    const accounts=(state.users||[]).filter(u=>['admin','management','dispatcher','site_lead'].includes(u.role));
    return `<div class="form-field wide"><label class="row-gap8-center"><input type="checkbox" id="f-isAdmin" name="isAdmin" ${tag.is_admin?'checked':''}> Admin-Ausweis (Verwaltung am Terminal)</label><div class="form-help">Nur Admin-Ausweise lösen am Terminal die PIN-Abfrage aus. Die PIN wird als Hash gespeichert und nie angezeigt.</div></div><div class="form-field"><label for="f-adminPin">Admin-PIN (leer = unverändert)</label><input id="f-adminPin" name="adminPin" type="password" inputmode="numeric" minlength="4" maxlength="12" autocomplete="new-password"></div><div class="form-field"><label for="f-adminUserId">Admin-Konto</label><select id="f-adminUserId" name="adminUserId"><option value="">– kein Konto –</option>${accounts.map(u=>`<option value="${safe(u.id)}" ${tag.admin_user_id===u.id?'selected':''}>${safe(u.name)} (${safe(u.role)})</option>`).join('')}</select></div>`;
  }

  function userForm(user={}){
    const roleNames={management:'Geschäftsführung',admin:'Administrator',dispatcher:'Disposition / Verwaltung',site_lead:'Objektleitung',employee:'Mitarbeiter'};
    showModal(user.id?'Benutzer bearbeiten':'Benutzer anlegen',`<div class="form-grid">${formField('Anzeigename *','name',user.name||'','text','required')}${formField('Login-E-Mail *','email',user.email||'','email','required')}${formField(user.id?'Neues Passwort (leer = unverändert)':'Initialpasswort *','password','','password',user.id?'':'minlength="12"')}<div class="form-field"><label for="f-user-role">Rolle *</label><select id="f-user-role" name="role" required>${Object.entries(roleNames).map(([v,label])=>`<option value="${v}" ${user.role===v?'selected':''}>${safe(label)}</option>`).join('')}</select></div><div class="form-field"><label for="f-user-status">Kontostatus</label><select id="f-user-status" name="status"><option value="Aktiv" ${!user.status||user.status==='Aktiv'?'selected':''}>Aktiv</option><option value="Deaktiviert" ${user.status==='Deaktiviert'?'selected':''}>Deaktiviert</option></select></div><div class="form-field wide"><label for="f-user-employee">Verknüpftes Mitarbeiterprofil</label><select id="f-user-employee" name="employeeId"><option value="">Kein Personalprofil verknüpft</option>${state.employees.map(e=>`<option value="${e.id}" ${user.employeeId===e.id?'selected':''}>${safe(fullName(e))} · ${safe(e.number)}</option>`).join('')}</select><div class="form-help">Für Mitarbeiterkonten erforderlich; verbindet das Konto mit den eigenen Personaldaten.</div></div><div class="form-field wide"><label for="f-user-sites">Objektbereich</label><select id="f-user-sites" name="siteIds" multiple size="${Math.min(4,Math.max(2,state.sites.length))}">${state.sites.map(s=>`<option value="${s.id}" ${(user.siteIds||[]).includes(s.id)?'selected':''}>${safe(s.name)}</option>`).join('')}</select><div class="form-help">Mehrfachauswahl mit Strg/Cmd. Für Geschäftsführung, Administrator und Disposition gilt der unternehmensweite Umfang; Objektleitungen bekommen den gewählten Bereich.</div></div><div class="form-field wide"><div class="validation-box">Passwörter werden serverseitig mit scrypt gehasht und nie im Klartext gespeichert. Für neue Konten ist ein Initialpasswort mit mindestens 12 Zeichen erforderlich.</div></div></div>`,user.id?'Änderungen speichern':'Benutzer speichern',{type:'user',id:user.id});
  }
  function coverageForm(){
    const leads=(state.users||[]).filter(u=>u.status==='Aktiv'&&u.role==='site_lead');
    if(!leads.length){toast('Zuerst eine aktive Objektleitung anlegen.',true);return;}
    const from=ymd(today),to=ymd(new Date(today.getFullYear(),today.getMonth(),today.getDate()+6));
    showModal('Krankheitsvertretung eintragen',`<div class="form-grid"><div class="form-field"><label for="f-cov-user">Objektleitung *</label><select id="f-cov-user" name="userId" required>${leads.map(u=>`<option value="${u.id}">${safe(u.name)} · ${safe((u.siteIds||[]).map(siteLabel).join(', ')||'kein Objekt')}</option>`).join('')}</select></div><div class="form-field"><label for="f-cov-site">Objekt *</label><select id="f-cov-site" name="siteId" required>${state.sites.map(s=>`<option value="${s.id}">${safe(s.name)}</option>`).join('')}</select></div>${formField('Von *','from',from,'date','required')}${formField('Bis *','to',to,'date','required')}<div class="form-field wide"><label for="f-cov-note">Grund / Vertretung für</label><input id="f-cov-note" name="note" placeholder="z. B. Vertretung für Lena Hoffmann (Krankheit)"></div><div class="form-field wide"><div class="form-help">Während des Zeitraums erhält die Objektleitung Zugriff auf das gewählte Objekt (lesen und planen). Danach gilt automatisch wieder der eigene Objektbereich.</div></div></div>`,'Vertretung speichern',{type:'coverage'});
  }
  function requestForm(r={}){
    const emp=linkedEmployee();
    if(!emp){toast('Kein Personalprofil verknüpft.',true);return;}
    const type=r.type||'Urlaub';
    showModal('Urlaub / Wunschfrei beantragen',`<div class="form-grid"><div class="form-field wide"><div class="validation-box"><b>Antrag für ${safe(fullName(emp))}</b> · wird erst nach Freigabe durch Objektleitung, Dispo oder Geschäftsführung als Abwesenheit im Kalender sichtbar.</div></div><div class="form-field"><label for="f-req-type">Art *</label><select id="f-req-type" name="type"><option ${type==='Urlaub'?'selected':''}>Urlaub</option><option ${type==='Wunschfrei'?'selected':''}>Wunschfrei</option></select></div>${formField('Von *','from',r.from||ymd(today),'date','required')}${formField('Bis *','to',r.to||ymd(today),'date','required')}<div class="form-field wide"><label for="f-req-note">Begründung / Notiz (optional)</label><textarea id="f-req-note" name="note">${safe(r.note||'')}</textarea></div></div>`,r.id?'Änderungen speichern':'Antrag senden',{type:'request',id:r.id});
  }
  function absenceForm(a={}){
    const group=a.id?absenceGroupOf(a):[];
    const from=group.length?group[0].date:(a.date||ymd(today));
    const to=group.length?group[group.length-1].date:(a.date||ymd(today));
    const type=a.type||'Urlaub';
    showModal(a.id?'Abwesenheit bearbeiten':'Abwesenheit eintragen',`<div class="form-grid"><div class="form-field wide"><label for="f-abs-emp">Mitarbeiter *</label><select id="f-abs-emp" name="employeeId" required>${scopedEmployees().map(e=>`<option value="${e.id}" ${a.employeeId===e.id?'selected':''}>${safe(fullName(e))} · ${safe(e.number)}</option>`).join('')}</select></div><div class="form-field"><label for="f-abs-type">Art *</label><select id="f-abs-type" name="type"><option ${type==='Urlaub'?'selected':''}>Urlaub</option><option ${type==='Krank'?'selected':''}>Krank</option><option ${type==='Wunschfrei'?'selected':''}>Wunschfrei</option><option ${type==='Sonstiges'?'selected':''}>Sonstiges</option></select></div>${formField('Von *','from',from,'date','required')}${formField('Bis *','to',to,'date','required')}<div class="form-field wide"><label for="f-abs-note">Notiz (optional)</label><textarea id="f-abs-note" name="note" placeholder="Keine Diagnosen oder Gesundheitsdaten eintragen.">${safe(a.note||'')}</textarea></div><div class="form-field wide"><div class="form-help">Zeitraum inklusive „Bis“-Datum. Wochenenden und Feiertage werden mitgezählt; pro Kalendertag wird ein Eintrag erzeugt. Krankmeldungen werden nur als Zeitraum und Art gespeichert – keine medizinischen Details erfassen.</div></div></div>${a.id?`<button type="button" class="btn btn-sm" class="danger-mt12" data-action="delete-absence" data-id="${a.id}">Zeitraum löschen</button>`:''}`,a.id?'Änderungen speichern':'Abwesenheit speichern',{type:'absence',id:a.id});
  }
  function customerForm(c={}){showModal(c.id?'Kunde bearbeiten':'Kunden anlegen',`<div class="form-grid">${formField('Firmenname *','name',c.name||'','text','required')}${formField('Vertragsbeginn','contract',c.contract||ymd(today),'date')}${formField('Ansprechpartner','contact',c.contact||'')}${formField('Telefon','phone',c.phone||'','tel')}${formField('E-Mail','email',c.email||'','email')}${formField('Status','status',c.status||'Aktiv')}<div class="form-field wide"><label for="f-notes">Kundenanforderungen / Vertragsnotiz</label><textarea id="f-notes" name="notes">${safe(c.notes||'')}</textarea></div></div>${c.id?`<button type="button" class="btn btn-sm btn-danger-outline" class="mt-12" data-action="delete-customer" data-id="${c.id}">Kunde löschen</button>`:''}`,c.id?'Änderungen speichern':'Kunde speichern',{type:'customer',id:c.id});}
  function shiftModelRow(m={}){
    return `<div class="shift-model-row" data-shift-model data-id="${safe(m.id||'')}">
      <input class="sm-code" name="sm-code" maxlength="3" placeholder="Kürzel" value="${safe(m.code||shiftCodeOf(m))}" aria-label="Dienstkürzel" title="Dienstkürzel (1–3 Zeichen)">
      <input class="sm-label" name="sm-label" placeholder="Bezeichnung" value="${safe(m.label||'')}" aria-label="Bezeichnung">
      <input class="sm-start" name="sm-start" type="time" value="${safe(m.start||'06:00')}" aria-label="Beginn">
      <span class="sm-dash">–</span>
      <input class="sm-end" name="sm-end" type="time" value="${safe(m.end||'14:00')}" aria-label="Ende">
      <input class="sm-need" name="sm-need" type="number" min="0" max="99" value="${m.need??1}" aria-label="Sollbesetzung" title="Sollbesetzung">
      <button type="button" class="sm-del" data-action="remove-shift-model" aria-label="Schichtmodell entfernen">×</button>
    </div>`;
  }
  function siteForm(s={}){
    const models=(Array.isArray(s.shiftModels)&&s.shiftModels.length)?s.shiftModels:[{label:'Frühdienst',start:'06:00',end:'14:00',need:1}];
    showModal(s.id?'Objekt bearbeiten':'Objekt anlegen',`<div class="form-grid">${formField('Objektname *','name',s.name||'','text','required')}<div class="form-field"><label for="f-customerId">Zugehöriger Kunde *</label><select id="f-customerId" name="customerId" required>${state.customers.map(c=>`<option value="${c.id}" ${s.customerId===c.id?'selected':''}>${safe(c.name)}</option>`).join('')}</select></div><div class="form-field wide">${formField('Objektadresse *','address',s.address||'','text','required').replace('<div class="form-field">','').replace(/<\/div>$/,'')}</div>${formField('Objektleitung','lead',s.lead||'')}${formField('Breitengrad (für Standortprüfung)','latitude',s.latitude??'','number','step="any" min="-90" max="90"')}${formField('Längengrad (für Standortprüfung)','longitude',s.longitude??'','number','step="any" min="-180" max="180"')}<div class="form-field wide"><label>Erforderliche Qualifikationen</label>${qualPicker(qualListOf(s),'siteQual')}<div class="form-help">Mehrfachauswahl möglich. Diese Anforderungen gelten als Soll-Profil für die Objektbesetzung; eine automatische Prüfung gegen Mitarbeiterqualifikationen ist derzeit nicht enthalten.</div></div>${formField('Status','status',s.status||'Aktiv')}<div class="form-field wide"><label>Stammdienste / Schichtmodelle *</label><div class="shift-models" id="shift-models">${models.map(shiftModelRow).join('')}</div><button type="button" class="btn btn-sm" data-action="add-shift-model">＋ Schichtmodell hinzufügen</button><div class="form-help">Diese Dienste werden im Dienstplan als Stammdienste angeboten, als Besetzungszeilen geführt und können mit „Stammdienste übernehmen“ für den Monat erzeugt werden. Sonder-/Eventdienste weiterhin über „Dienst anlegen“.</div></div></div>${s.id?`<button type="button" class="btn btn-sm btn-danger-outline" class="mt-12" data-action="delete-site" data-id="${s.id}">Objekt löschen</button>`:''}`,s.id?'Änderungen speichern':'Objekt speichern',{type:'site',id:s.id});
  }
  const shiftEmployeeOptions=(sid,date,selected='')=>`<option value="">— unbesetzt —</option>${scopedEmployees().filter(e=>(eligibleForSite(e,sid,date)||e.id===selected)&&(isPlanable(e)||e.id===selected)).map(e=>`<option value="${e.id}" ${selected===e.id?'selected':''}>${safe(fullName(e))} · ${safe(e.status)}</option>`).join('')}`;
  const refreshShiftEmployees=()=>{const sel=document.querySelector('#f-employeeId');if(!sel)return;const sid=document.querySelector('#f-siteId')?.value,date=document.querySelector('#f-date')?.value,cur=sel.value;sel.innerHTML=shiftEmployeeOptions(sid,date,cur);if([...sel.options].some(o=>o.value===cur))sel.value=cur;};
  function shiftForm(shift={},preset={}){
    const d=shift.date||preset.date||ymd(today);
    const sid=shift.siteId||selectedSiteIds[0]||scopedSites()[0]?.id;
    const requestedEid=shift.employeeId||preset.employeeId||'';
    const eid=shift.employeeId||(requestedEid&&eligibleForSite(employeeBy(requestedEid),sid,d)?requestedEid:'');
    const models=siteBy(sid)?.shiftModels||[];
    showModal(shift.id?'Schicht bearbeiten':'Dienst anlegen',`<div class="form-grid"><div class="form-field"><label for="f-siteId">Objekt *</label><select id="f-siteId" name="siteId" required>${scopedSites().map(s=>`<option value="${s.id}" ${sid===s.id?'selected':''}>${safe(s.name)}</option>`).join('')}</select></div><div class="form-field"><label for="f-model">Stammdienst (Objektakte)</label><select id="f-model"><option value="">— freier / Sonderdienst —</option>${models.map((m,i)=>`<option value="${i}">${safe(m.label)} · ${safe(m.start)}–${safe(m.end)}</option>`).join('')}</select></div><div class="form-field"><label for="f-employeeId">Mitarbeiter</label><select id="f-employeeId" name="employeeId"><option value="">— unbesetzt —</option>${shiftEmployeeOptions(sid,d,eid)}</select></div>${formField('Datum *','date',d,'date','required')}${formField('Bezeichnung','label',shift.label||'Dienst')}${formField('Kürzel','code',shift.code||shiftCodeOf({label:shift.label||'Dienst',start:shift.start||'06:00',end:shift.end||'14:00'}),'text','maxlength="3"')}${formField('Beginn *','start',shift.start||'06:00','time','required')}${formField('Ende *','end',shift.end||'14:00','time','required')}<div class="form-field wide">${formField('Grund der Änderung'+(shift.id?' *':''),'reason','','text')}<div class="form-help">Der Grund erscheint in der Änderungsübersicht der Dienstplanung – nicht im Mitarbeiterportal.</div></div><div class="form-field wide"><label for="f-note">Notiz</label><textarea id="f-note" name="note">${safe(shift.note||'')}</textarea></div><div class="form-field wide"><div class="form-help">Stammdienste stammen aus der Objektakte. „Freier / Sonderdienst“ für Eventualdienste. Beim Speichern wird auf Doppelbelegung und Abwesenheit geprüft.</div></div></div>${shift.id?`<button type="button" class="btn btn-sm" class="danger-2-mt12" data-action="delete-shift" data-id="${shift.id}">Schicht löschen</button>`:''}`,shift.id?'Änderungen speichern':'Schicht speichern',{type:'shift',id:shift.id});
  }
  function conflictCheck(s,ignoreId){const warnings=[];const e=employeeBy(s.employeeId);if(!e&&s.employeeId)warnings.push({level:'critical',msg:'Ausgewählter Mitarbeiter existiert nicht mehr.'});if(e&&e.status!=='Aktiv')warnings.push({level:'warning',msg:`${fullName(e)} ist als „${e.status}“ markiert.`});if(e){if(s.siteId&&s.date&&!eligibleForSite(e,s.siteId,s.date))warnings.push({level:'critical',msg:`${fullName(e)} ist für ${siteLabel(s.siteId)} am ${fmtDate(dateObj(s.date))} nicht zugewiesen.`});const abs=state.absences.find(a=>a.employeeId===e.id&&a.date===s.date);if(abs)warnings.push({level:'critical',msg:`${fullName(e)} ist am ${fmtDate(dateObj(s.date))} als ${abs.type} eingetragen.`});for(const other of state.shifts.filter(x=>x.id!==ignoreId&&x.employeeId===e.id&&x.date===s.date)){const a0=timeToMin(s.start),a1=a0+shiftDuration(s),b0=timeToMin(other.start),b1=b0+shiftDuration(other);if(a0<b1&&b0<a1)warnings.push({level:'critical',msg:`Zeitüberschneidung mit ${siteLabel(other.siteId)} (${other.start}–${other.end}).`});}const dup=state.shifts.find(x=>x.id!==ignoreId&&x.employeeId===e.id&&x.date===s.date&&x.siteId===s.siteId&&x.start===s.start&&x.end===s.end);if(dup)warnings.push({level:'critical',msg:`Doppelte Dienstzuweisung: ${fullName(e)} ist am ${fmtDate(dateObj(s.date))} bereits für ${siteLabel(s.siteId)} ${s.start}–${s.end} eingeplant.`});const site=siteBy(s.siteId);if(site?.qual&&e.qual&&!e.qual.toLowerCase().includes(site.qual.toLowerCase()))warnings.push({level:'warning',msg:`Qualifikation „${site.qual}“ ist bei ${fullName(e)} nicht als gültig nachgewiesen.`});}return warnings;}
  async function submitForm(form){
    const data=new FormData(form),v=Object.fromEntries(data.entries());
    if(modalMode?.type==='time-device-approve'||modalMode?.type==='time-device-reassign'){
      const approval=modalMode.type==='time-device-approve';
      (async()=>{
        try{
          const res=await fetch(`/api/time-tracking/devices/${encodeURIComponent(modalMode.deviceId)}/action`,{
            method:'POST',
            headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
            body:JSON.stringify({action:approval?'approve':'reassign',siteId:v.siteId})
          });
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Geräteaktion fehlgeschlagen');
          closeModal();await refreshTimeTracking();render();toast(approval?'Gerät freigegeben und Objekt zugewiesen.':'Terminal wurde dem Objekt neu zugeordnet.');
        }catch(err){toast(err.message||'Geräteaktion fehlgeschlagen',true);}
      })();
    }else if(modalMode?.type==='time-device-rename'){
      (async()=>{
        try{
          const res=await fetch(`/api/time-tracking/devices/${encodeURIComponent(modalMode.deviceId)}`,{
            method:'PATCH',
            headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
            body:JSON.stringify({name:v.name})
          });
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Umbenennen fehlgeschlagen');
          closeModal();await refreshTimeTracking();render();toast('Terminal umbenannt.');
        }catch(err){toast(err.message||'Umbenennen fehlgeschlagen',true);}
      })();
    }else if(modalMode?.type==='dms-folder-save'){
      (async()=>{
        try{
          const folderId=v.folderId ? String(v.folderId) : null;
          const res=await fetch(`/api/dms/documents/${encodeURIComponent(modalMode.documentId)}/folder`,{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({folderId})});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Ordnerzuordnung fehlgeschlagen');
          closeModal();toast(folderId?'Dokument dem Ordner zugewiesen.':'Ordnerzuordnung entfernt.');await loadDms();render();
        }catch(err){toast(err.message,true);}
      })();
    }else if(modalMode?.type==='manual-time-event'){
      (async()=>{
        try{
          const res=await fetch('/api/time-tracking/events/manual',{
            method:'POST',
            headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
            body:JSON.stringify({employeeId:v.employeeId,siteId:v.siteId,eventType:v.eventType,eventTime:v.eventTime,manualReason:v.manualReason})
          });
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Nachbuchung fehlgeschlagen');
          closeModal();await refreshTimeTracking();render();
          toast('Nachbuchung gespeichert.');
        }catch(err){toast(err.message||'Nachbuchung fehlgeschlagen',true);}
      })();
    }else if(modalMode?.type==='time-tag-assign'){
      (async()=>{
        try{
          const res=await fetch(`/api/time-tracking/tags/${encodeURIComponent(modalMode.tagId)}`,{
            method:'PATCH',
            headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
            body:JSON.stringify({employeeId:v.employeeId||null,label:v.label??'',isAdmin:Boolean(document.querySelector('#f-isAdmin')?.checked),adminPin:document.querySelector('#f-adminPin')?.value||'',adminUserId:document.querySelector('#f-adminUserId')?.value||''})
          });
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'NFC-Ausweis konnte nicht zugewiesen werden');
          closeModal();await refreshBusinessState();await refreshTimeTracking();render();
          toast(v.employeeId?'NFC-Ausweis dem Mitarbeiter zugewiesen.':'Mitarbeiterzuordnung entfernt.');
        }catch(err){toast(err.message||'NFC-Ausweis konnte nicht zugewiesen werden',true);}
      })();
    }else if(modalMode?.type==='time-tag'){
      (async()=>{
        try{
          const res=await fetch('/api/time-tracking/tags',{
            method:'POST',
            headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
            body:JSON.stringify({id:String(v.id||'').trim().toUpperCase(),tagType:v.tagType,siteId:v.siteId||null,employeeId:v.employeeId||null,label:v.label,status:v.status||'active'})
          });
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Tag konnte nicht registriert werden');
          closeModal();
          await refreshBusinessState();
          await refreshTimeTracking();
          render();
          toast('NFC-Tag registriert.');
        }catch(err){toast(err.message||'Tag konnte nicht registriert werden',true);}
      })();
    }else if(modalMode?.type==='time-correction'){
      (async()=>{
        try{
          const res=await fetch('/api/time-tracking/corrections',{
            method:'POST',
            headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
            body:JSON.stringify({eventId:v.eventId,requestedTime:v.requestedTime,reason:v.reason})
          });
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Korrektur konnte nicht angelegt werden');
          closeModal();
          await refreshTimeTracking();
          render();
          toast('Zeitkorrektur beantragt.');
        }catch(err){toast(err.message||'Korrektur konnte nicht angelegt werden',true);}
      })();
    }else if(modalMode?.type==='time-account'){
      (async()=>{
        try{
          const employeeId=v.employeeId;
          const res=await fetch(`/api/time-tracking/time-accounts/${encodeURIComponent(employeeId)}`,{
            method:'PATCH',
            headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
            body:JSON.stringify({
              contractMonthlyMinutes:Number(v.contractMonthlyMinutes),
              overtimeBalanceMinutes:Number(v.overtimeBalanceMinutes||0),
              leaveBalanceDays:Number(v.leaveBalanceDays||0),
              asOfDate:v.asOfDate||null
            })
          });
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Zeitkonto konnte nicht gespeichert werden');
          closeModal();
          await refreshTimeTracking();
          render();
          toast('Zeitkonto gespeichert.');
        }catch(err){toast(err.message||'Zeitkonto konnte nicht gespeichert werden',true);}
      })();
    }else if(modalMode?.type==='employee'){
      const existing=state.employees.find(x=>x.id===modalMode.id);if(state.employees.some(x=>x.number===v.number&&x.id!==modalMode.id)){toast('Diese Personalnummer ist bereits vergeben.',true);return;}
      const selected=[...form.querySelector('[name="sites"]').selectedOptions].map(o=>o.value);const quals=selectedQuals(form);const temps=[...form.querySelectorAll('[data-temp-assignment]')].map(r=>({id:r.dataset.id||id('tmp'),siteId:r.querySelector('.ta-site').value,from:r.querySelector('.ta-from').value,to:r.querySelector('.ta-to').value})).filter(t=>t.siteId&&t.from&&t.to);if(temps.some(t=>t.from>t.to)){toast('Bei einer zeitlichen Zuweisung darf „Bis“ nicht vor „Von“ liegen.',true);return;}const {nfcTagId,...employeeFields}=v;const obj={...existing,...employeeFields,id:existing?.id||id('e'),hours:Number(v.hours)||0,sites:selected,tempAssignments:temps,qualList:quals,qual:quals.join(', ')};
      const requestedTagId=String(nfcTagId||'').trim().toUpperCase();
      const previousTagId=String(modalMode.nfcTagId||'').toUpperCase();
      const statusEl=document.querySelector('#nfcAssignmentStatus');
      const showNfcStatus=(message,isError=false)=>{if(statusEl){statusEl.textContent=message;statusEl.style.color=isError?'#B00020':'#1a7f37';}};
      if(requestedTagId!==previousTagId){
        try{
          if(previousTagId){
            const clearRes=await fetch(`/api/time-tracking/tags/${encodeURIComponent(previousTagId)}`,{method:'PATCH',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({employeeId:null})});
            if(!clearRes.ok){const d=await clearRes.json().catch(()=>({}));throw new Error(d.error||'Bisherige Ausweiszuordnung konnte nicht entfernt werden');}
          }
          if(requestedTagId){
            let tagKnown=(state.timeTracking?.tags||[]).some(t=>String(t.id).toUpperCase()===requestedTagId);
            if(!tagKnown){
              const createRes=await fetch('/api/time-tracking/tags',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({id:requestedTagId,tagType:'standard',siteId:null,employeeId:null,label:'',status:'active'})});
              if(!createRes.ok){const d=await createRes.json().catch(()=>({}));throw new Error(d.error||'NFC-Ausweis konnte nicht angelegt werden');}
            }
            const assignRes=await fetch(`/api/time-tracking/tags/${encodeURIComponent(requestedTagId)}`,{method:'PATCH',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({employeeId:obj.id})});
            if(!assignRes.ok){const d=await assignRes.json().catch(()=>({}));throw new Error(d.error||'NFC-Ausweis konnte nicht zugewiesen werden');}
          }
        }catch(err){
          showNfcStatus(err.message||'NFC-Ausweis konnte nicht gespeichert werden.',true);
          toast(err.message||'NFC-Ausweis konnte nicht gespeichert werden.',true);
          return;
        }
      }
      if(existing)state.employees=state.employees.map(x=>x.id===existing.id?obj:x);else state.employees.push(obj);save();closeModal();render();toast(existing?'Mitarbeiterprofil aktualisiert.':'Mitarbeiter angelegt.');
    }else if(modalMode?.type==='time-settings'){
      // Nur die Pausen-Einstellung aendern; die uebrigen Serverwerte bleiben.
      (async()=>{
        try{
          const currentRes=await fetch('/api/admin/settings');
          const current=(await currentRes.json().catch(()=>({}))).settings||{};
          const res=await fetch('/api/admin/settings',{method:'PUT',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({...current,breakAutoCheckoutMinutes:Number(v.breakAutoCheckoutMinutes)})});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Einstellung konnte nicht gespeichert werden');
          closeModal();render();toast('Zeiterfassungs-Einstellung gespeichert.');
        }catch(err){toast(err.message||'Einstellung konnte nicht gespeichert werden',true);}
      })();
    }else if(modalMode?.type==='user'){
      const existing=(state.users||[]).find(x=>x.id===modalMode.id);
      if((state.users||[]).some(x=>x.email.toLocaleLowerCase('de-DE')===v.email.trim().toLocaleLowerCase('de-DE')&&x.id!==modalMode.id)){toast('Diese Login-E-Mail ist bereits vergeben.',true);return;}
      const siteIds=[...form.querySelector('[name="siteIds"]').selectedOptions].map(o=>o.value),employeeId=v.employeeId||null;if(!existing&&(!v.password||String(v.password).length<12)){toast('Für ein neues Konto ist ein Passwort mit mindestens 12 Zeichen erforderlich.',true);return;}
      if(v.role==='employee'&&!employeeId){toast('Bitte ein Mitarbeiterprofil mit dem Mitarbeiterkonto verknüpfen.',true);return;}
      if(v.role==='site_lead'&&!siteIds.length){toast('Für eine Objektleitung muss mindestens ein Objekt ausgewählt sein.',true);return;}
      const obj={...existing,...v,id:existing?.id||id('u'),email:v.email.trim(),employeeId,siteIds,status:v.status||'Aktiv'};
      if(existing)state.users=state.users.map(x=>x.id===existing.id?obj:x);else state.users.push(obj);
      save();closeModal();render();toast(existing?'Benutzerkonto aktualisiert.':'Benutzerkonto angelegt.');
    }else if(modalMode?.type==='coverage'){
      if(!v.from||!v.to){toast('Bitte Von- und Bis-Datum angeben.',true);return;}
      if(v.from>v.to){toast('„Bis“ darf nicht vor „Von“ liegen.',true);return;}
      const clash=(state.coverages||[]).some(c=>c.userId===v.userId&&c.siteId===v.siteId&&!(v.to<c.from||v.from>c.to));
      if(clash){toast('Für diese Objektleitung besteht im Zeitraum bereits eine Vertretung für dieses Objekt.',true);return;}
      state.coverages=[...(state.coverages||[]),{id:id('cov'),userId:v.userId,siteId:v.siteId,from:v.from,to:v.to,note:v.note||''}];
      save();closeModal();render();toast('Krankheitsvertretung eingetragen.');
    }else if(modalMode?.type==='request'){
      const emp=linkedEmployee();
      if(!emp){toast('Kein Personalprofil verknüpft.',true);return;}
      if(v.from>v.to){toast('„Bis“ darf nicht vor „Von“ liegen.',true);return;}
      const obj={...{id:id('r'),employeeId:emp.id,type:v.type||'Urlaub',from:v.from,to:v.to,note:v.note||'',status:'offen',createdAt:new Date().toISOString(),decidedBy:null,decidedAt:null}};
      state.requests.push(obj);save();closeModal();render();toast('Antrag gesendet – wartet auf Freigabe.');
    }else if(modalMode?.type==='absence'){
      const from=v.from,to=v.to;
      if(!from||!to){toast('Bitte Von- und Bis-Datum angeben.',true);return;}
      if(from>to){toast('„Bis“ darf nicht vor „Von“ liegen.',true);return;}
      const range=datesBetween(from,to);
      const existing=state.absences.find(x=>x.id===modalMode.id);
      const group=existing?absenceGroupOf(existing):[];
      const groupIds=new Set(group.map(x=>x.id));
      const overlap=state.absences.filter(x=>x.employeeId===v.employeeId&&range.includes(x.date)&&!groupIds.has(x.id));
      if(overlap.length){
        const kinds=[...new Set(overlap.map(x=>x.type))].join(', ');
        if(!confirm(`Für diesen Mitarbeiter sind im Zeitraum bereits ${overlap.length} Abwesenheitstag(e) eingetragen (${kinds}).\n\nDiese Einträge überschreiben?`))return;
      }
      const dropIds=new Set([...groupIds,...overlap.map(x=>x.id)]);
      state.absences=state.absences.filter(x=>!dropIds.has(x.id));
      range.forEach(d=>state.absences.push({id:id('a'),employeeId:v.employeeId,date:d,type:v.type||'Urlaub',note:v.note||''}));
      save();closeModal();render();toast(range.length>1?`Abwesenheit für ${range.length} Tage gespeichert.`:'Abwesenheit gespeichert.');
    }else if(modalMode?.type==='customer'){
      const existing=state.customers.find(x=>x.id===modalMode.id),obj={...existing,...v,id:existing?.id||id('c'),status:v.status||'Aktiv'};if(existing)state.customers=state.customers.map(x=>x.id===existing.id?obj:x);else state.customers.push(obj);save();closeModal();render();toast(existing?'Kundendaten aktualisiert.':'Kunde angelegt.');
    }else if(modalMode?.type==='site'){
      const existing=state.sites.find(x=>x.id===modalMode.id);
      const modelRows=[...form.querySelectorAll('[data-shift-model]')].map(r=>({id:r.dataset.id||id('sm'),code:(r.querySelector('.sm-code').value||'').trim().toUpperCase().slice(0,3),label:r.querySelector('.sm-label').value.trim(),start:r.querySelector('.sm-start').value,end:r.querySelector('.sm-end').value,need:Number(r.querySelector('.sm-need').value)||0})).filter(m=>m.label&&m.start&&m.end);
      if(!modelRows.length){toast('Bitte mindestens einen Stammdienst mit Bezeichnung und Zeiten hinterlegen.',true);return;}modelRows.forEach(m=>{if(!m.code)m.code=shiftCodeOf(m);});if(new Set(modelRows.map(m=>m.code)).size!==modelRows.length){toast('Die Dienstkürzel müssen innerhalb eines Objekts eindeutig sein.',true);return;}
      const totalNeed=modelRows.reduce((sum,m)=>sum+(Number(m.need)||0),0)||1;
      const quals=selectedQuals(form);const obj={...existing,...v,id:existing?.id||id('s'),need:totalNeed,status:v.status||'Aktiv',shiftModels:modelRows,qualList:quals,qual:quals.join(', '),hours:modelRows.map(m=>`${m.start}–${m.end}`).join(', ')};state.shifts=state.shifts.map(sh=>{if(sh.siteId!==obj.id)return sh;const m=modelRows.find(x=>x.label===sh.label&&x.start===sh.start&&x.end===sh.end);return m?{...sh,code:m.code}:sh;});if(existing)state.sites=state.sites.map(x=>x.id===existing.id?obj:x);else state.sites.push(obj);save();closeModal();render();toast(existing?'Objekt aktualisiert.':'Objekt angelegt.');
    }else if(modalMode?.type==='shift'){
      const existing=state.shifts.find(x=>x.id===modalMode.id);
      const reason=(v.reason||'').trim();
      if(existing&&!reason){
        modalRoot.querySelector('.validation-box')?.remove();
        const box=document.createElement('div');box.className='validation-box critical';
        box.innerHTML='<b>Grund der Änderung fehlt:</b><br>Bitte tragen Sie ein, warum dieser Dienst geändert wird. Der Grund erscheint in der Änderungsübersicht.';
        modalRoot.querySelector('.modal-body').prepend(box);return;
      }
      const obj={...existing,...v,id:existing?.id||id('sh'),employeeId:v.employeeId||null,code:(v.code||'').trim().toUpperCase().slice(0,3)||shiftCodeOf(v),reason:undefined};
      const issues=conflictCheck(obj,existing?.id);
      if(issues.some(i=>i.level==='critical')){
        modalRoot.querySelector('.validation-box')?.remove();
        const box=document.createElement('div');box.className='validation-box critical';
        box.innerHTML=`<b>Konfliktprüfung – bitte Besetzung korrigieren:</b><br>${issues.map(i=>safe(i.msg)).join('<br>')}`;
        modalRoot.querySelector('.modal-body').prepend(box);return;
      }
      if(issues.length){const ok=confirm(`Hinweis zur Schicht:\n${issues.map(i=>i.msg).join('\n')}\n\nTrotz Hinweis speichern?`);if(!ok)return;}
      const diffs=[];
      if(existing){
        const beforeEmp=existing.employeeId?fullName(employeeBy(existing.employeeId)):'unbesetzt';
        const afterEmp=obj.employeeId?fullName(employeeBy(obj.employeeId)):'unbesetzt';
        if((existing.employeeId||'')!==(obj.employeeId||''))diffs.push(`Mitarbeiter: ${beforeEmp} → ${afterEmp}`);
        if(existing.siteId!==obj.siteId)diffs.push(`Objekt: ${siteLabel(existing.siteId)} → ${siteLabel(obj.siteId)}`);
        if(existing.date!==obj.date)diffs.push(`Datum: ${fmtDate(dateObj(existing.date))} → ${fmtDate(dateObj(obj.date))}`);
        if(existing.start!==obj.start||existing.end!==obj.end)diffs.push(`Zeit: ${existing.start}–${existing.end} → ${obj.start}–${obj.end}`);
        if((existing.label||'')!==(obj.label||''))diffs.push(`Bezeichnung: ${existing.label||'—'} → ${obj.label||'—'}`);
      }else{
        diffs.push(`${obj.label||'Dienst'} ${obj.start}–${obj.end} angelegt`);
      }
      if(existing)state.shifts=state.shifts.map(x=>x.id===existing.id?obj:x);else state.shifts.push(obj);
      logChange({employeeId:obj.employeeId||existing?.employeeId||null,siteId:obj.siteId,date:obj.date,shiftId:obj.id,action:existing?'geändert':'angelegt',detail:diffs.join(' · ')||'Dienst bearbeitet',reason:reason||'Neuer Dienst'});
      if(existing&&existing.employeeId&&existing.employeeId!==obj.employeeId){
        logChange({employeeId:existing.employeeId,siteId:existing.siteId,date:existing.date,shiftId:existing.id,action:'ausgetragen',detail:`Dienst an ${siteLabel(existing.siteId)} wurde neu besetzt`,reason:reason});
      }
      save();closeModal();render();toast(existing?'Schicht aktualisiert.':'Schicht gespeichert.');
    }
  }
  const pdfText=s=>String(s).replace(/[äÄ]/g,'ae').replace(/[öÖ]/g,'oe').replace(/[üÜ]/g,'ue').replace(/ß/g,'ss').replace(/[\\()]/g,m=>'\\'+m).replace(/[^\x20-\x7E]/g,'?');
  function buildMatrixPdf(emp){
    const y=month.getFullYear(),m=month.getMonth(),days=new Date(y,m+1,0).getDate();
    const monthLabel=new Intl.DateTimeFormat('de-DE',{month:'long',year:'numeric'}).format(month);
    const monthKey=`${y}-${String(m+1).padStart(2,'0')}`;
    const shifts=state.shifts.filter(s=>s.employeeId===emp.id&&s.date.startsWith(monthKey));
    const abs=state.absences.filter(a=>a.employeeId===emp.id&&a.date.startsWith(monthKey));
    const planned=shifts.reduce((sum,s)=>sum+shiftDuration(s)/60,0);
    const codes=Array.from({length:days},(_,i)=>{const date=`${monthKey}-${String(i+1).padStart(2,'0')}`;const ss=shifts.filter(s=>s.date===date);if(ss.length)return ss.map(s=>shiftCodeOf(s)).join('/');const a=abs.find(x=>x.date===date);return a?(/krank/i.test(a.type)?'K':/wunsch/i.test(a.type)?'W':'U'):'-';});
    const W=842,H=595,x0=30,yTop=500,colW=(W-2*x0)/days,rowH=22;
    const ops=[];
    const text=(x,yy,size,str,bold=false)=>ops.push(`BT /${bold?'F2':'F1'} ${size} Tf ${x} ${yy} Td (${pdfText(str)}) Tj ET`);
    text(x0,H-35,14,`${state.company?.name||'Unternehmen'} - Monatsmatrix`,true);
    text(x0,H-52,10,`${fullName(emp)} - ${emp.number} - ${emp.role}`);
    text(x0,H-66,9,`${monthLabel} - Soll ${emp.hours||0} h - Ist ${planned.toFixed(1)} h`);
    ops.push(`${x0} ${yTop} ${W-x0} ${yTop} re S`);
    for(let i=0;i<=days;i++){const x=x0+i*colW;ops.push(`${x} ${yTop} m ${x} ${yTop-2*rowH} l S`);}
    ops.push(`${x0} ${yTop-rowH} m ${W-x0} ${yTop-rowH} l S`);
    ops.push(`${x0} ${yTop-2*rowH} m ${W-x0} ${yTop-2*rowH} l S`);
    for(let i=0;i<days;i++){
      const x=x0+i*colW,d=new Date(y,m,i+1),wd=['So','Mo','Di','Mi','Do','Fr','Sa'][d.getDay()];
      text(x+3,yTop-9,6,String(i+1).padStart(2,'0'),true);
      text(x+3,yTop-17,5,wd);
      text(x+colW/2-3,yTop-rowH-14,8,codes[i],true);
    }
    const pdfModels=[...new Map(shifts.map(s=>[shiftCodeOf(s),{code:shiftCodeOf(s),label:s.label||'Dienst'}])).values()];
    text(x0,yTop-2*rowH-18,7,(pdfModels.map(m=>`${m.code}=${m.label}`).join(' | ')||'Keine Dienste')+' || U=Urlaub K=Krank W=Wunschfrei -=Frei');
    text(x0,yTop-2*rowH-34,7,'Geplant: '+planned.toFixed(1)+' h   Vertraglich: '+(emp.hours||0)+' h');
    const content=ops.join('\n');
    const objs=[
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`
    ];
    let pdf='%PDF-1.4\n';const offsets=[];
    objs.forEach((o,i)=>{offsets.push(pdf.length);pdf+=`${i+1} 0 obj\n${o}\nendobj\n`;});
    const xref=pdf.length;
    pdf+=`xref\n0 ${objs.length+1}\n0000000000 65535 f \n`;
    offsets.forEach(o=>{pdf+=String(o).padStart(10,'0')+' 00000 n \n';});
    pdf+=`trailer\n<< /Size ${objs.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return btoa(pdf);
  }
  const employeesForSites=siteIds=>{const mk=`${month.getFullYear()}-${String(month.getMonth()+1).padStart(2,'0')}`;return state.employees.filter(e=>siteIds.some(id=>(e.sites||[]).includes(id)||tempOverlapsMonth(e,id))||state.shifts.some(s=>s.employeeId===e.id&&siteIds.includes(s.siteId)&&s.date.startsWith(mk)));};
  const buildArchiveSnapshot=siteId=>{
    const site=siteBy(siteId);const mk=`${month.getFullYear()}-${String(month.getMonth()+1).padStart(2,'0')}`;
    const monthLabel=new Intl.DateTimeFormat('de-DE',{month:'long',year:'numeric'}).format(month);
    const shifts=state.shifts.filter(s=>s.siteId===siteId&&s.date.startsWith(mk)).map(s=>({...s}));
    const emps=employeesForSites([siteId]).filter(e=>e.status!=='Archiviert').map(e=>({id:e.id,name:fullName(e),number:e.number,email:e.email||''}));
    const filled=shifts.filter(s=>s.employeeId).length;
    const hours=shifts.reduce((sum,s)=>sum+shiftDuration(s)/60,0);
    return {site:{id:site.id,name:site.name,address:site.address,customer:customerBy(site.customerId)?.name||'',shiftModels:site.shiftModels||[]},month:mk,monthLabel,shifts,employees:emps,totals:{shifts:shifts.length,filled,open:shifts.length-filled,hours:Number(hours.toFixed(1))}};
  };
  async function archiveSentSchedules(siteIds,recipients){
    const c=state.company||{};const now=new Date().toISOString();let count=0;
    for(const sid of siteIds){
      const site=siteBy(sid);if(!site)continue;
      const snapshot=buildArchiveSnapshot(sid);if(!snapshot.shifts.length)continue;
      const existing=(state.scheduleArchives||[]).filter(a=>a.siteId===sid&&a.month===snapshot.month);
      const version=Math.max(0,...existing.map(a=>Number(a.version)||0))+1;
      const entry={id:id('ver'),version,siteId:sid,siteName:site.name,month:snapshot.month,monthLabel:snapshot.monthLabel,createdAt:now,createdBy:currentUser().name,recipients:snapshot.employees.filter(e=>e.email).length,shiftCount:snapshot.totals.shifts,storage:'local',snapshot};
      state.scheduleArchives.push(entry);
      if(c.archiveEndpoint){
        try{
          const res=await fetch(c.archiveEndpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({siteId:sid,siteName:site.name,month:snapshot.month,monthLabel:snapshot.monthLabel,createdBy:currentUser().name,recipients:entry.recipients,shiftCount:entry.shiftCount,snapshot})});
          if(res.ok){const data=(await readJson(res));entry.version=data.version||version;entry.storage='server';entry.serverPath=data.path||'';}
        }catch(_){/* lokal gespeichert */}
      }
      count++;
    }
    state.scheduleArchives=(state.scheduleArchives||[]).slice(-200);save();return count;
  }
  async function loadServerArchives(){
    const c=state.company||{};if(!c.archiveEndpoint){toast('Kein Archiv-Endpunkt konfiguriert.',true);return;}
    const mk=`${month.getFullYear()}-${String(month.getMonth()+1).padStart(2,'0')}`;let added=0;
    for(const sid of selectedSiteIds){
      try{
        const u=new URL(c.archiveEndpoint,location.href);u.searchParams.set('siteId',sid);u.searchParams.set('month',mk);
        const res=await fetch(u);if(!res.ok)continue;const data=(await readJson(res));
        for(const m of (data.versions||[])){
          if(!state.scheduleArchives.some(a=>a.siteId===m.siteId&&a.month===m.month&&a.version===m.version)){state.scheduleArchives.push({...m,storage:'server'});added++;}
        }
      }catch(_){}
    }
    save();render();toast(added?`${added} Server-Version(en) geladen.`:'Keine neuen Server-Versionen gefunden.');
  }
  function openSendMatrices(scope='all'){
    const siteIds=scope==='selected'?selectedSiteIds.slice():state.sites.map(s=>s.id);
    const emps=(scope==='selected'?employeesForSites(siteIds):scopedEmployees()).filter(isPlanable);
    const withMail=emps.filter(e=>e.email),missing=emps.filter(e=>!e.email);
    const c=state.company||{};
    const title=scope==='selected'?'Matrizen der ausgewählten Objekte':'Persönliche Matrizen versenden';
    const intro=scope==='selected'?`<p class="subheading" class="mt-0">Alle Mitarbeiter, die auf den ausgewählten Objekten eingesetzt sind, erhalten ihre persönliche Monatsmatrix für ${safe(new Intl.DateTimeFormat('de-DE',{month:'long',year:'numeric'}).format(month))} als PDF-Anhang.</p><p><b>Ausgewählte Objekte:</b> ${siteIds.map(id=>safe(siteLabel(id))).join(' · ')}</p>`:`<p class="subheading" class="mt-0">Alle Mitarbeiter erhalten ihre persönliche Monatsmatrix für ${safe(new Intl.DateTimeFormat('de-DE',{month:'long',year:'numeric'}).format(month))} als PDF-Anhang.</p>`;
    const body=`${intro}<div class="validation-box">${c.emailEnabled?'Server-SMTP ist konfiguriert. Der Versand und die PDF-Erzeugung erfolgen serverseitig.':'<b>SMTP ist nicht konfiguriert.</b> Bitte SMTP_HOST/SMTP_PORT in der Server-Umgebung setzen.'}</div><p><b>${withMail.length}</b> Empfänger mit E-Mail-Adresse${missing.length?`, <b>${missing.length}</b> ohne Adresse (werden übersprungen)`:''}.</p><div class="account-list">${withMail.map(e=>`<div class="account-option"><span class="person-dot">${initials(e)}</span><span class="account-main"><b>${safe(fullName(e))}</b><small>${safe(e.email)}</small></span></div>`).join('')||'<div class="empty-state">Keine Empfänger vorhanden.</div>'}</div>`;
    showInfoModal(title,body,false,`<button class="btn" data-action="close-modal">Abbrechen</button><button class="btn btn-primary" data-action="confirm-send-matrices" data-scope="${scope}" ${(!c.emailEnabled||!withMail.length)?'disabled':''}>Jetzt versenden</button>`);
  }
  async function sendMatrices(btn){
    const scope=btn.dataset.scope||'all';
    const siteIds=scope==='selected'?selectedSiteIds.slice():state.sites.map(s=>s.id);
    if(!siteIds.length){toast('Keine Objekte ausgewählt.',true);return;}
    btn.disabled=true;btn.textContent='Versende …';
    const monthKey=`${month.getFullYear()}-${String(month.getMonth()+1).padStart(2,'0')}`;
    try{
      const res=await fetch('/api/mail/matrices',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({month:monthKey,siteIds})});
      const data=await res.json().catch(()=>({}));
      if(!res.ok)throw new Error(data.error||'Versand fehlgeschlagen');
      const boot=await fetch('/api/bootstrap');
      if(boot.ok){const b=(await readJson(boot));state=b.state;appVersion=b.version;render();}
      showInfoModal('Versand abgeschlossen',`<p><b>${data.sent||0}</b> E-Mail${data.sent===1?'':'s'} versendet, <b>${data.failed||0}</b> fehlgeschlagen.</p>${data.versions?.length?`<p>${data.versions.length} Objekt-Monat-Version(en) gespeichert.</p>`:''}${data.lastError?`<div class="validation-box critical">Letzter Fehler: ${safe(data.lastError)}</div>`:''}<p class="form-help">SMTP-Zugangsdaten liegen ausschließlich in der Server-Umgebung.</p>`);
    }catch(err){toast(err.message||'Versand fehlgeschlagen.',true);btn.disabled=false;btn.textContent='Jetzt versenden';}
  }
  function csvExport(rows,filename){const csv=rows.map(r=>r.map(v=>{const raw=String(v??''),guarded=/^[=+@\-\t\r]/.test(raw)?`\t${raw}`:raw;return `"${guarded.replace(/"/g,'""')}"`;}).join(';')).join('\r\n'),blob=new Blob(['\ufeff'+csv],{type:'text/csv;charset=utf-8'}),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=filename;a.click();URL.revokeObjectURL(url);toast('CSV-Datei wurde heruntergeladen.');}
  function exportShifts(){const monthShifts=state.shifts.filter(s=>selectedSiteIds.includes(s.siteId)&&dateObj(s.date).getMonth()===month.getMonth()&&dateObj(s.date).getFullYear()===month.getFullYear());csvExport([['Datum','Von','Bis','Kunde','Objekt','Mitarbeiter','Status'],...monthShifts.map(s=>[s.date,s.start,s.end,customerBy(siteBy(s.siteId)?.customerId)?.name||'',siteLabel(s.siteId),s.employeeId?fullName(employeeBy(s.employeeId)||{first:'?',last:''}):'',s.employeeId?'Besetzt':'Offen'])],`dienstplan-${month.getFullYear()}-${String(month.getMonth()+1).padStart(2,'0')}-${selectedSiteIds.length}objekte.csv`);}
  function approveRequest(rid){
    decideRequest(rid,'genehmigt');
  }
  function rejectRequest(rid){
    decideRequest(rid,'abgelehnt');
  }
  async function decideRequest(rid,decision){
    const r=(state.requests||[]).find(x=>x.id===rid);
    if(!r||r.status!=='offen')return;
    if(currentRole()==='site_lead'){const e=employeeBy(r.employeeId);if(!e||!(e.sites||[]).some(x=>scopedSiteIds().includes(x))){toast('Dieser Antrag liegt außerhalb deines Objektbereichs.',true);return;}}
    const res=await fetch(`/api/requests/${encodeURIComponent(rid)}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({decision,version:appVersion})});
    const data=await res.json().catch(()=>({}));
    if(!res.ok){toast(data.error||'Antrag konnte nicht bearbeitet werden.',true);return;}
    appVersion=data.version;
    const boot=await fetch('/api/bootstrap');
    if(boot.ok){const b=(await readJson(boot));state=b.state;appVersion=b.version;render();}
    toast(decision==='genehmigt'?'Antrag genehmigt und serverseitig als Abwesenheit eingetragen.':'Antrag abgelehnt.');
  }
  function action(el){const a=el.dataset.action,idv=el.dataset.id;
    if(a==='profile-menu'){const u=currentUser();showInfoModal('Konto',`<p class="subheading" class="mt-0"><b>${safe(u.name)}</b><br>${safe(u.email)} · ${safe(roleNames[u.role]||u.role)}</p>`,false,`<button class="btn" data-action="close-modal">Schließen</button><button class="btn btn-primary" data-action="logout">Abmelden</button>`);return;}
    if(a==='logout'){fetch('/api/auth/logout',{method:'POST',headers:{'X-CSRF-Token':csrfToken,'Content-Type':'application/json'},body:'{}'}).finally(()=>{location.href='/';});return;}
    const masterActions=['new-employee','edit-employee','new-customer','edit-customer','new-site','edit-site'];
    if(masterActions.includes(a)&&!canEditMaster()){toast('Stammdaten darf nur die Verwaltung bearbeiten.',true);return;}
    if(['new-user','edit-user','new-coverage','delete-coverage'].includes(a)&&!canManageUsers()){toast('Die Benutzerverwaltung ist Geschäftsführung und Administrator vorbehalten.',true);return;}
    if(['assign-time-tag','register-discovered-tag'].includes(a)&&!canManageUsers()){toast('NFC-Ausweise darf nur die Geschäftsführung oder ein Administrator verwalten.',true);return;}
    if(a==='edit-absence'){const ab=state.absences.find(x=>x.id===idv);if(ab&&currentRole()==='site_lead'&&!scopedEmployees().some(e=>e.id===ab.employeeId)){toast('Dieser Mitarbeiter liegt außerhalb deines Objektbereichs.',true);return;}}
    if(a==='employee-matrix'){const em=employeeBy(idv);if(em&&currentRole()==='site_lead'&&!scopedEmployees().some(e=>e.id===em.id)){toast('Dieser Mitarbeiter liegt außerhalb deines Objektbereichs.',true);return;}}
    if(a==='edit-shift'){const sh=state.shifts.find(x=>x.id===idv);if(sh&&currentRole()==='site_lead'&&!scopedSiteIds().includes(sh.siteId)){toast('Diese Schicht liegt außerhalb deines Objektbereichs.',true);return;}}
    switch(a){
    case'manual-time-event':{
      const todayLocal=new Date();
      const defaultTime=`${ymd(todayLocal)}T${String(todayLocal.getHours()).padStart(2,'0')}:${String(todayLocal.getMinutes()).padStart(2,'0')}`;
      showModal('Nachbuchung erfassen',`<div class="form-grid">
        <div class="form-field wide"><label for="f-manual-employee">Mitarbeiter *</label><select id="f-manual-employee" name="employeeId" required>${scopedEmployees().map(e=>`<option value="${e.id}">${safe(fullName(e))} · ${safe(e.number)}</option>`).join('')}</select></div>
        <div class="form-field"><label for="f-manual-event">Buchungsart *</label><select id="f-manual-event" name="eventType" required><option value="check_in">Kommen</option><option value="break_start">Pause beginnen</option><option value="break_end">Pause beenden</option><option value="check_out">Gehen</option></select></div>
        <div class="form-field"><label for="f-manual-site">Objekt *</label><select id="f-manual-site" name="siteId" required><option value="">Bitte wählen</option>${scopedSites().map(s=>`<option value="${s.id}">${safe(s.name)}</option>`).join('')}</select></div>
        <div class="form-field"><label for="f-manual-time">Zeitpunkt *</label><input id="f-manual-time" name="eventTime" type="datetime-local" value="${defaultTime}" required></div>
        <div class="form-field wide"><label for="f-manual-reason">Grund * <small>(nur im System, nicht auf dem Stundenzettel)</small></label><textarea id="f-manual-reason" name="manualReason" required maxlength="1000" placeholder="z. B. Ausweis vergessen, Terminal defekt, Schichtbeginn nachträglich bestätigt"></textarea></div>
        <div class="form-field wide"><div class="form-help">Die Nachbuchung wird mit deinem Benutzerkonto und dem Grund im Audit-Log gespeichert. Auf gedruckten Stundenzetteln erscheint nur die Buchung selbst.</div></div>
      </div>`,`Nachbuchen`,{type:'manual-time-event'});
      break;
    }
    case'new-time-account':{
      showModal('Mitarbeiter-Zeitkonto pflegen',`<div class="form-grid"><div class="form-field wide"><label for="f-employeeId">Mitarbeiter *</label><select id="f-employeeId" name="employeeId" required>${scopedEmployees().map(e=>`<option value="${e.id}">${safe(fullName(e))}</option>`).join('')}</select></div>${formField('Vertragliches Monatssoll in Minuten *','contractMonthlyMinutes','','number','required min="0"')}${formField('Überstundensaldo in Minuten','overtimeBalanceMinutes','0','number','')}${formField('Urlaubssaldo in Tagen','leaveBalanceDays','0','number','min="0" step="0.01"')}${formField('Stichtag','asOfDate','','date','')}</div>`,`Zeitkonto speichern`,{type:'time-account'});
      break;
    }
    case'print-employee-timesheet':{
      const {from,to}=monthRange();
      const url=`/api/time-tracking/reports/export.pdf?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}&employeeId=${encodeURIComponent(idv)}`;
      const opened=window.open(url,'_blank');
      if(!opened)toast('Der Browser hat das neue Fenster blockiert. Bitte Pop-ups für diese Seite erlauben.',true);
      else toast('Stundenzettel wird geöffnet – dort drucken oder speichern.');
      break;
    }
    case'print-time-report':{
      document.body.classList.add('print-time-report');
      window.addEventListener('afterprint',()=>document.body.classList.remove('print-time-report'),{once:true});
      window.print();
      break;
    }
    case'export-time-csv':
    case'export-time-pdf':{
      const [from,to]=monthBounds();
      const format=a==='export-time-csv'?'csv':'pdf';
      location.href=`/api/time-tracking/reports/export.${format}?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
      break;
    }
    case'refresh-time-tracking':refreshTimeTracking().then(()=>render());break;
    case'approve-time-device':{
      const availableSites=currentRole()==='site_lead'?scopedSites():state.sites;
      if(!availableSites.length){toast('Kein freigegebenes Objekt für diese Rolle verfügbar.',true);break;}
      showModal('Gerät freigeben & Objekt zuweisen',`<div class="form-grid"><div class="form-field"><label for="f-siteId">Festes Objekt *</label><select id="f-siteId" name="siteId" required>${availableSites.map(s=>`<option value="${s.id}">${safe(s.name)}</option>`).join('')}</select><div class="form-help">Das Terminal bleibt bis zur separaten Aktivierung gesperrt.</div></div></div>`,`Freigeben`,{type:'time-device-approve',deviceId:idv});
      break;
    }
    case'activate-time-device':
    case'suspend-time-device':
    case'disable-time-device':{
      const action=a==='activate-time-device'?'activate':a==='suspend-time-device'?'suspend':'revoke';
      if(action==='revoke'&&!confirm('Gerät dauerhaft widerrufen? Dieser Schritt kann nicht rückgängig gemacht werden.'))break;
      (async()=>{
        try{
          const res=await fetch(`/api/time-tracking/devices/${encodeURIComponent(idv)}/action`,{
            method:'POST',
            headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},
            body:JSON.stringify({action})
          });
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Geräteaktion fehlgeschlagen');
          await refreshTimeTracking();render();
          toast(action==='activate'?'Gerät aktiviert.':action==='suspend'?'Gerät gesperrt.':'Gerät dauerhaft widerrufen.');
        }catch(err){toast(err.message||'Geräteaktion fehlgeschlagen',true);}
      })();
      break;
    }
    case'upload-backup':{
      (async()=>{
        try{
          const input=document.querySelector('#backup-file');
          const file=input?.files?.[0];
          if(!file)throw new Error('Bitte zuerst eine Backup-Datei auswählen.');
          const res=await fetch('/api/admin/backup/upload',{method:'POST',headers:{'Content-Type':'application/gzip','X-CSRF-Token':csrfToken},body:file});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Hochladen fehlgeschlagen');
          if(input)input.value='';
          toast(`Backup hochgeladen: ${data.rows} Datensätze aus ${data.tables} Tabellen.`);
          await loadBackupList();
        }catch(err){toast(err.message||'Hochladen fehlgeschlagen',true);}
      })();
      break;
    }
    case'dms-permission-save':{
      (async()=>{
        try{
          const scopeType=document.querySelector('#perm-scope-type')?.value||'all';
          const body={userId:document.querySelector('#perm-user')?.value||'',canView:!!document.querySelector('#perm-can-view')?.checked,canEdit:!!document.querySelector('#perm-can-edit')?.checked,canApprove:!!document.querySelector('#perm-can-approve')?.checked};
          if(scopeType==='site')body.siteId=document.querySelector('#perm-site')?.value||'';
          if(scopeType==='employee')body.employeeId=document.querySelector('#perm-employee')?.value||'';
          const res=await fetch('/api/dms/permissions',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify(body)});
          const data=await readJson(res);
          if(!res.ok)throw new Error(data.error||'Freigabe fehlgeschlagen');
          toast('Freigabe erteilt.');await loadDms();render();
        }catch(err){toast(err.message,true);}
      })();
      break;
    }
    case'dms-permission-toggle':{
      (async()=>{
        try{
          const flag=el.dataset.flag,value=el.dataset.value==='1';
          const res=await fetch(`/api/dms/permissions/${encodeURIComponent(idv)}`,{method:'PATCH',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({[flag]:value})});
          const data=await readJson(res);
          if(!res.ok)throw new Error(data.error||'Änderung fehlgeschlagen');
          toast('Freigabe geändert.');await loadDms();render();
        }catch(err){toast(err.message,true);}
      })();
      break;
    }
    case'dms-permission-revoke':{
      if(!confirm('Diese Freigabe wirklich widerrufen?'))break;
      (async()=>{
        try{
          const res=await fetch(`/api/dms/permissions/${encodeURIComponent(idv)}`,{method:'DELETE',headers:{'X-CSRF-Token':csrfToken}});
          const data=await readJson(res);
          if(!res.ok)throw new Error(data.error||'Widerruf fehlgeschlagen');
          toast('Freigabe widerrufen.');await loadDms();render();
        }catch(err){toast(err.message,true);}
      })();
      break;
    }
    case'offsite-backup-run':{
      (async()=>{
        try{
          toast('Externe Sicherung läuft …');
          const res=await fetch('/api/admin/backup/offsite/run',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:'{}'});
          const data=await res.json().catch(()=>({}));
          if(!res.ok||data.status!=='ok')throw new Error(data.error||(data.status==='not_configured'?'Externe Sicherung ist nicht konfiguriert.':'Externe Sicherung fehlgeschlagen.'));
          toast('Externe Sicherung erfolgreich und verifiziert.');
          await loadOffsiteStatus();
        }catch(err){toast(err.message,true);await loadOffsiteStatus();}
      })();
      break;
    }
    case'dms-new-folder':{
      const name=prompt('Name des Ordners:');
      if(!name||!name.trim())break;
      (async()=>{
        try{
          const res=await fetch('/api/dms/folders',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({name})});
          const data=(await readJson(res));
          if(!res.ok)throw new Error(data.error||'Ordner konnte nicht angelegt werden');
          toast('Ordner angelegt.');await loadDms();render();
        }catch(err){toast(err.message,true);}
      })();
      break;
    }
    case'dms-rename-folder':{
      const name=prompt('Neuer Name:', el.dataset.name||'');
      if(!name||!name.trim())break;
      (async()=>{
        try{
          const res=await fetch(`/api/dms/folders/${encodeURIComponent(idv)}`,{method:'PATCH',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({name})});
          const data=(await readJson(res));
          if(!res.ok)throw new Error(data.error||'Umbenennen fehlgeschlagen');
          toast('Ordner umbenannt.');await loadDms();render();
        }catch(err){toast(err.message,true);}
      })();
      break;
    }
    case'dms-delete-folder':{
      if(!confirm('Ordner wirklich löschen?'))break;
      (async()=>{
        try{
          const res=await fetch(`/api/dms/folders/${encodeURIComponent(idv)}`,{method:'DELETE',headers:{'X-CSRF-Token':csrfToken}});
          const data=(await readJson(res));
          if(!res.ok)throw new Error(data.error||'Löschen fehlgeschlagen');
          toast('Ordner gelöscht.');await loadDms();render();
        }catch(err){toast(err.message,true);}
      })();
      break;
    }
    case'dms-submit':{
      (async()=>{
        try{
          const res=await fetch(`/api/dms/documents/${encodeURIComponent(idv)}/submit`,{method:'POST',headers:{'X-CSRF-Token':csrfToken}});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Einreichen fehlgeschlagen');
          toast('Zur Prüfung eingereicht.');await loadDms();render();
        }catch(err){toast(err.message,true);}
      })();
      break;
    }
    case'dms-approve':{
      (async()=>{
        try{
          const res=await fetch(`/api/dms/approvals/${encodeURIComponent(idv)}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({decision:'genehmigt'})});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Genehmigen fehlgeschlagen');
          toast('Dokument genehmigt.');await loadDms();render();
        }catch(err){toast(err.message,true);}
      })();
      break;
    }
    case'dms-reject':{
      const reason=prompt('Begründung für die Ablehnung (Pflicht):');
      if(reason===null)break;
      (async()=>{
        try{
          const res=await fetch(`/api/dms/approvals/${encodeURIComponent(idv)}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({decision:'abgelehnt',reason})});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Ablehnen fehlgeschlagen');
          toast('Dokument abgelehnt.');await loadDms();render();
        }catch(err){toast(err.message,true);}
      })();
      break;
    }
    case'dms-tab':{
      dmsTab = el.dataset.tab || 'documents';
      dmsFilters.archived = dmsTab === 'archive' ? '1' : '';
      loadDms().then(()=>render());
      break;
    }
    case'dms-filter':{
      dmsFilters = { q: document.querySelector('#dms-search')?.value || '', status: document.querySelector('#dms-status')?.value || '', category: document.querySelector('#dms-category')?.value || '', archived: dmsTab === 'archive' ? '1' : '' };
      loadDms().then(()=>render());
      break;
    }
    case'dms-download':{
      const a=document.createElement('a');a.href=`/api/dms/documents/${encodeURIComponent(idv)}/download`;a.download='';document.body.appendChild(a);a.click();a.remove();
      break;
    }
    case'dms-folder':{
      (async()=>{
        try{
          const r=await fetch(`/api/dms/documents/${encodeURIComponent(idv)}`);
          const data=await readJson(r);
          if(!r.ok) throw new Error(data.error||'Dokument konnte nicht geladen werden');
          const d=data.document;
          const current=d.folder_id||'';
          const options=['<option value="">ohne Ordner</option>']
            .concat(dmsFolders.map(f=>`<option value="${safe(f.id)}" ${f.id===current?'selected':''}>${safe(f.name)}</option>`)).join('');
          showModal('Ordner zuordnen',`<div class="form-field"><label for="f-folder">Ordner *</label><select id="f-folder" name="folderId">${options}</select><div class="form-help">Aktuell: ${safe(current ? (dmsFolders.find(f=>f.id===current)?.name || 'Ordner') : 'kein Ordner')}. Die Zuordnung wird serverseitig geprüft.</div></div>`,'Ordner zuweisen',{type:'dms-folder-save',documentId:d.id});
        }catch(err){toast(err.message,true);}
      })();
      break;
    }
    case'dms-details':{
      (async()=>{
        try{
          const r = await fetch(`/api/dms/documents/${encodeURIComponent(idv)}`);
          const data = (await readJson(r));
          if(!r.ok) throw new Error(data.error || 'Details konnten nicht geladen werden');
          const d = data.document;
          const versions = data.versions.map(v => `<li>v${v.version_no} · ${safe(v.original_name)} · ${Math.round(v.size_bytes/1024)} KB · ${fmtChangeTime(v.created_at)} · ${safe(v.sha256.slice(0, 12))}… <button class="btn btn-sm" data-action="dms-version-download" data-id="${safe(d.id)}" data-version="${v.version_no}">Herunterladen</button></li>`).join('');
          showInfoModal(`Dokument · ${safe(d.titel)}`,
            `<div class="validation-box"><b>Status:</b> ${safe(d.status)}<br><b>Vertraulichkeit:</b> ${safe(d.vertraulichkeit)}<br><b>Kategorie:</b> ${safe(data.document.category_id || '–')}<br><b>Ordner:</b> ${safe(dmsFolders.find(f=>f.id===d.folder_id)?.name || 'kein Ordner')} <button class="btn btn-sm" data-action="dms-folder" data-id="${safe(d.id)}">Ordner ändern</button><br><b>Aktuelle Version:</b> ${safe(String(d.current_version))}<br><b>Gültig ab:</b> ${safe(d.gueltig_ab || '–')}<br><b>Läuft ab:</b> ${safe(d.laeuft_ab || '–')}</div>
             <h3>Versionen</h3><ul>${versions}</ul>
             <h3>Freigaben</h3>${data.approvals.length ? data.approvals.map(a=>`<p>${safe(a.status)} ${a.reason ? '– ' + safe(a.reason) : ''}</p>`).join('') : '<p>Keine Freigabevorgänge.</p>'}
             ${d.status==='entwurf'||d.status==='abgelehnt' ? `<button class="btn btn-primary mt-12" data-action="dms-submit" data-id="${safe(d.id)}">Zur Prüfung einreichen</button>` : ''}`,
            true);
        }catch(err){ toast(err.message, true); }
      })();
      break;
    }
    case'dms-version-download':{
      const a=document.createElement('a');a.href=`/api/dms/documents/${encodeURIComponent(idv)}/versions/${encodeURIComponent(el.dataset.version)}/download`;a.download='';document.body.appendChild(a);a.click();a.remove();
      break;
    }
    case'dms-new':{
      (async()=>{
        try{
          const input = document.createElement('input');
          input.type = 'file'; input.accept = '.pdf,.jpg,.jpeg,.png,.txt,.csv,.docx,.xlsx,.odt';
          input.onchange = async () => {
            const file = input.files?.[0]; if(!file) return;
            try{
              toast('Datei wird hochgeladen …');
              const res = await fetch(`/api/dms/documents?name=${encodeURIComponent(file.name)}&titel=${encodeURIComponent(file.name.replace(/\.[^.]+$/, ''))}`,
                { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'X-CSRF-Token': csrfToken }, body: file });
              const data = await res.json().catch(()=>({}));
              if(!res.ok) throw new Error(data.error || 'Hochladen fehlgeschlagen');
              toast('Dokument hochgeladen.');
              loadDms().then(()=>render());
            }catch(err){ toast(err.message, true); }
          };
          input.click();
        }catch(err){ toast(err.message, true); }
      })();
      break;
    }
    case'create-backup':{
      (async()=>{
        try{
          const res=await fetch('/api/admin/backup',{method:'POST',headers:{'X-CSRF-Token':csrfToken}});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Backup fehlgeschlagen');
          toast(`Backup erstellt: ${data.rows} Datensätze aus ${data.tables} Tabellen.`);
          await loadBackupList();
        }catch(err){toast(err.message||'Backup fehlgeschlagen',true);}
      })();
      break;
    }
    case'restore-backup':{
      const sure=prompt(`ACHTUNG: Alle aktuellen Daten werden durch das Backup ersetzt.\nVorher wird automatisch ein Sicherheitsbackup angelegt.\n\nZum Bestätigen WIEDERHERSTELLEN eingeben:`);
      if(sure!=='WIEDERHERSTELLEN'){toast('Einspielen abgebrochen.',true);break;}
      (async()=>{
        try{
          const res=await fetch(`/api/admin/backup/${encodeURIComponent(idv)}/restore`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({confirm:'WIEDERHERSTELLEN'})});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Einspielen fehlgeschlagen');
          // Ein volles Einspielen ersetzt auch die Benutzer - bestehende Sitzungen
          // werden dabei ungültig. Deshalb ehrlich melden und zur Anmeldung führen.
          alert(`Backup eingespielt (${data.restored} Datensätze).\nSicherheitsbackup des vorherigen Stands: ${data.safetyBackup}\n\nBitte melden Sie sich neu an.`);
          location.href='/';
        }catch(err){toast(err.message||'Einspielen fehlgeschlagen',true);}
      })();
      break;
    }
    case'download-backup':{
      // Ueber einen Link, damit der Server die Datei als Download ausliefert.
      const a=document.createElement('a');a.href=`/api/admin/backup/${encodeURIComponent(idv)}`;a.download='';document.body.appendChild(a);a.click();a.remove();
      break;
    }
    case'delete-backup':{
      if(!confirm(`Backup ${idv} wirklich löschen?`))break;
      (async()=>{
        try{
          const res=await fetch(`/api/admin/backup/${encodeURIComponent(idv)}`,{method:'DELETE',headers:{'X-CSRF-Token':csrfToken}});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Löschen fehlgeschlagen');
          toast('Backup gelöscht.');await loadBackupList();
        }catch(err){toast(err.message||'Löschen fehlgeschlagen',true);}
      })();
      break;
    }
    case'rename-time-device':{
      const device=((state.timeTracking||{}).devices||[]).find(d=>d.id===idv);
      showModal('Terminal umbenennen',`<div class="form-field"><label for="f-name">Name des Terminals *</label><input id="f-name" name="name" required maxlength="200" value="${safe(device?.name||'')}"><div class="form-help">Der Name erscheint in der Verwaltung. Die Geräte-ID bleibt unverändert.</div></div>`,'Umbenennen',{type:'time-device-rename',deviceId:idv});
      break;
    }
    case'reassign-time-device':{
      showModal('Terminal neu zuordnen',`<div class="form-grid"><div class="form-field"><label for="f-siteId">Festes Objekt *</label><select id="f-siteId" name="siteId" required>${state.sites.map(s=>`<option value="${s.id}">${safe(s.name)}</option>`).join('')}</select></div></div>`,`Objekt zuordnen`,{type:'time-device-reassign',deviceId:idv});
      break;
    }
    case'details-time-device':{
      (async()=>{
        try{
          const res=await fetch(`/api/time-tracking/devices/${encodeURIComponent(idv)}/details`);
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Gerätedetails konnten nicht geladen werden');
          const d=data.device||{};
          const site=data.site?.data?.name||siteLabel(d.site_id);
          const activity=(data.activity||[]).slice(0,10).map(e=>`<li>${fmtEventChangeTime(e)} · ${safe(e.event_type)} · ${safe(e.status)}</li>`).join('');
          const sync=(data.sync||[]).slice(0,10).map(r=>`<li>${fmtChangeTime(r.received_at)} · ${safe(r.status||r.server_status)} · ${safe(r.operation_id)}</li>`).join('');
          showInfoModal(`Gerätedetails · ${safe(d.name||d.id)}`,`<div class="validation-box"><b>Geräte-ID:</b> ${safe(d.id)}<br><b>Objekt:</b> ${safe(site)}<br><b>Hersteller/Modell:</b> ${safe([d.manufacturer,d.model].filter(Boolean).join(' ')||'—')}<br><b>Android-ID (Zusatzkennung):</b> ${safe(d.android_id||'—')}<br><b>Android:</b> ${safe(d.android_version||'—')}<br><b>App-Version:</b> ${safe(d.app_version||'—')}<br><b>Sicherheits-Patch:</b> ${safe(d.security_patch||'—')}<br><b>Schlüssel-Sicherheitsstufe:</b> ${safe(d.key_security_level||'unknown')} (vom Gerät gemeldet, nicht attestiert)<br><b>Key Attestation:</b> ${safe(d.attestation_status||'not_provided')}<br><b>Registriert:</b> ${d.registered_at?fmtChangeTime(d.registered_at):fmtChangeTime(d.created_at)}<br><b>Freigabe:</b> ${safe(d.security_status||d.activation_status||'pending')}<br><b>Authentifizierung:</b> ${safe(d.authentication_mode||'unusable')}${d.authentication_mode==='legacy_hmac'?' (Altgerät – HMAC, keine Gerätesignatur)':''}<br><b>Sperrstatus:</b> ${safe(d.status)}<br><b>Letzter authentifizierter Kontakt:</b> ${d.last_authenticated_at?fmtChangeTime(d.last_authenticated_at):'—'}<br><b>Letzte Synchronisation:</b> ${d.last_sync_at?fmtChangeTime(d.last_sync_at):'—'}<br><b>Letzte Buchungs-/Geräteaktivität:</b> ${d.last_activity_at?fmtChangeTime(d.last_activity_at):d.last_seen_at?fmtChangeTime(d.last_seen_at):'—'}</div><h3>Letzte Buchungen</h3>${activity?`<ul>${activity}</ul>`:'<p>Keine Buchungsaktivität.</p>'}<h3>Letzte Sync-Receipts</h3>${sync?`<ul>${sync}</ul>`:'<p>Keine Sync-Receipts.</p>'}`,true);
        }catch(err){toast(err.message||'Gerätedetails konnten nicht geladen werden',true);}
      })();
      break;
    }
    case'history-time-device':{
      (async()=>{
        try{
          const res=await fetch(`/api/time-tracking/devices/${encodeURIComponent(idv)}/history`);
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Verlauf konnte nicht geladen werden');
          const history=(data.history||[]).map(h=>`<li>${fmtChangeTime(h.created_at)} · ${safe(h.action)} · ${safe(JSON.stringify(h.detail||{}))}</li>`).join('');
          showInfoModal('Geräteverlauf',history?`<ul>${history}</ul>`:'<p>Noch keine Geräteaktionen protokolliert.</p>',true);
        }catch(err){toast(err.message||'Verlauf konnte nicht geladen werden',true);}
      })();
      break;
    }
    case'toggle-time-tag':{
      (async()=>{
        try{
          const res=await fetch(`/api/time-tracking/tags/${encodeURIComponent(idv)}`,{method:'PATCH',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({status:el.dataset.status})});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Status konnte nicht geändert werden');
          await refreshTimeTracking();render();
          toast(el.dataset.status==='suspended'?'NFC-Ausweis gesperrt.':'NFC-Ausweis wieder aktiv.');
        }catch(err){toast(err.message||'Status konnte nicht geändert werden',true);}
      })();
      break;
    }
    case'delete-time-tag':{
      if(!confirm(`NFC-Ausweis ${idv} wirklich löschen?`))break;
      (async()=>{
        try{
          const res=await fetch(`/api/time-tracking/tags/${encodeURIComponent(idv)}`,{method:'DELETE',headers:{'X-CSRF-Token':csrfToken}});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'NFC-Ausweis konnte nicht gelöscht werden');
          await refreshTimeTracking();render();
          toast('NFC-Ausweis gelöscht.');
        }catch(err){toast(err.message||'NFC-Ausweis konnte nicht gelöscht werden',true);}
      })();
      break;
    }
    case'assign-time-tag':{
      const tag=(state.timeTracking?.tags||[]).find(t=>String(t.id).toUpperCase()===String(idv).toUpperCase());
      if(!tag){toast('NFC-Ausweis nicht gefunden.',true);break;}
      const options=scopedEmployees().map(e=>`<option value="${safe(e.id)}" ${tag.employee_id===e.id?'selected':''}>${safe(fullName(e))}</option>`).join('');
      showModal('NFC-Ausweis zuweisen',`<div class="form-grid"><div class="form-field wide"><div class="validation-box"><b>Tag-UID:</b> ${safe(tag.id)}<br><b>Tag-Typ:</b> ${safe(tag.tag_type==='secure'?'Sicherer NFC-Tag':'Standard-NFC-Tag')}<br><b>Objekt:</b> ${safe(tag.site_id?siteLabel(tag.site_id):'Nicht objektgebunden')}</div></div><div class="form-field wide"><label for="f-employeeId">Mitarbeiter *</label><select id="f-employeeId" name="employeeId"><option value="">Nicht persönlich gebunden</option>${options}</select><div class="form-help">Die Zuordnung kann später geändert oder entfernt werden.</div></div><div class="form-field wide"><label for="f-tagLabel">Bezeichnung</label><input id="f-tagLabel" name="label" type="text" maxlength="200" value="${safe(tag.label||'')}" placeholder="z. B. Ausweis Elstermann"><div class="form-help">Freitext zur Kennzeichnung des Ausweises – hilft bei der Zuordnung in Listen.</div></div>${adminTagFields(tag)}</div>`,`Zuordnung speichern`,{type:'time-tag-assign',tagId:tag.id});
      break;
    }
    case'register-discovered-tag':{
      const discovery=(state.timeTracking?.tagDiscoveries||[]).find(d=>String(d.tag_id)===idv);
      if(!discovery||discovery.registered){toast('Dieser NFC-Ausweis ist nicht mehr neu oder nicht im Scan-Log.',true);break;}
      openTimeTagRegistration(discovery.tag_id);
      break;
    }
    case'save-event-correction':{
      // Korrektur aus der Mitarbeiterkartei: neue Zeit + Pflicht-Grund.
      // Die Korrektur wird angelegt und sofort freigegeben (berechtigte Rolle).
      const eventId=idv;
      const timeInput=document.querySelector(`[data-correction-time="${eventId}"]`);
      const reasonInput=document.querySelector(`[data-correction-reason="${eventId}"]`);
      const requestedTime=timeInput?.value;
      const reason=(reasonInput?.value||'').trim();
      if(!requestedTime){toast('Bitte die korrigierte Zeit angeben.',true);break;}
      if(!reason){toast('Bitte einen Grund fuer die Korrektur angeben.',true);break;}
      (async()=>{
        try{
          const created=await fetch('/api/time-tracking/corrections',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({eventId,requestedTime,reason})});
          const createdData=await created.json().catch(()=>({}));
          if(!created.ok)throw new Error(createdData.error||'Korrektur konnte nicht angelegt werden');
          const decided=await fetch(`/api/time-tracking/corrections/${createdData.correctionId}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({decision:'approved'})});
          const decidedData=await decided.json().catch(()=>({}));
          if(!decided.ok)throw new Error(decidedData.error||'Korrektur konnte nicht freigegeben werden');
          await refreshTimeTracking();
          const emp=employeeBy(modalMode?.id);
          if(emp)employeeForm(emp);else render();
          toast('Buchung korrigiert.');
        }catch(err){toast(err.message||'Korrektur fehlgeschlagen',true);}
      })();
      break;
    }
    case'delete-event':{
      // Loeschen einer fehlerhaften Buchung (z. B. Doppelbuchung). Grund ist Pflicht;
      // der Server prueft Berechtigung, Objektbereich und den Mitarbeiterzustand.
      const eventId=idv;
      const reasonInput=document.querySelector(`[data-correction-reason="${eventId}"]`);
      const reason=(reasonInput?.value||'').trim();
      if(!reason){toast('Bitte zuerst einen Grund im Feld der Buchung eintragen.',true);break;}
      if(!confirm('Diese Buchung endgueltig loeschen? Die Loeschung wird im Audit-Log mit Grund festgehalten.'))break;
      (async()=>{
        try{
          const res=await fetch(`/api/time-tracking/events/${encodeURIComponent(eventId)}`,{method:'DELETE',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({reason})});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Buchung konnte nicht geloescht werden');
          await refreshTimeTracking();
          const emp=employeeBy(modalMode?.id);
          if(emp)employeeForm(emp);else render();
          toast('Buchung geloescht.');
        }catch(err){toast(err.message||'Buchung konnte nicht geloescht werden',true);}
      })();
      break;
    }
    case'time-settings':{
      // Einstellungen der Zeiterfassung (Verwaltung): automatisches Ausbuchen.
      (async()=>{
        try{
          const res=await fetch('/api/admin/settings');
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Einstellungen konnten nicht geladen werden');
          const minutes=data.settings?.breakAutoCheckoutMinutes ?? 30;
          showModal('Zeiterfassungs-Einstellungen',`<div class="form-grid"><div class="form-field wide"><label for="f-breakAuto">Automatisch ausbuchen nach Pause (Minuten)</label><input id="f-breakAuto" name="breakAutoCheckoutMinutes" type="number" min="0" max="480" value="${minutes}"><div class="form-help">Ist eine Pause länger als diese Zeit, wird der Mitarbeiter automatisch ausgebucht (0 = aus). Der Server entscheidet anhand seiner eigenen Buchungszeiten – die Uhr des Terminals zählt nicht mit.</div></div></div>`,'Speichern',{type:'time-settings'});
        }catch(err){toast(err.message||'Einstellungen konnten nicht geladen werden',true);}
      })();
      break;
    }
    case'remove-qualification':{
      // Qualifikation aus dem Katalog entfernen (bereits gesetzte Haken bleiben).
      const name=idv;
      if(!name)break;
      if(!confirm(`Qualifikation "${name}" aus dem Katalog entfernen?`))break;
      const rest=QUALIFICATIONS().filter(q=>q!==name);
      state.company={...(state.company||{}),qualifications:rest};
      save();render();toast('Qualifikation entfernt: '+name);
      break;
    }
    case'new-qualification':{
      // Neue Qualifikation in den Katalog aufnehmen (gilt fuer alle Geraete).
      const name=(prompt('Neue Qualifikation (Bezeichnung):')||'').trim();
      if(!name)break;
      const current=QUALIFICATIONS();
      if(current.some(q=>q.toLowerCase()===name.toLowerCase())){toast('Diese Qualifikation gibt es bereits.',true);break;}
      state.company={...(state.company||{}),qualifications:[...current,name]};
      save();render();
      // Offene Kartei neu aufbauen, damit die neue Qualifikation sofort
      // zur Auswahl steht (render() baut nur die Seite im Hintergrund neu auf).
      const openEmp=employeeBy(modalMode?.id);
      if(openEmp)employeeForm(openEmp);
      toast('Qualifikation angelegt: '+name);
      break;
    }
    case'new-time-tag':openTimeTagRegistration();break;
    case'request-time-correction':{
      const own=(state.timeTracking?.events||[]).filter(e=>!isEmployee()||e.employee_id===currentUser().employeeId);
      if(!own.length){toast('Es gibt kein eigenes Buchungsereignis für eine Korrektur.',true);break;}
      showModal('Zeitkorrektur beantragen',`<div class="form-grid"><div class="form-field wide"><label for="f-eventId">Originalbuchung *</label><select id="f-eventId" name="eventId" required>${own.map(e=>`<option value="${e.id}">${fmtEventChangeTime(e)} · ${safe(e.event_type)} · ${safe(e.state_after)}</option>`).join('')}</select></div>${formField('Korrekte Zeit *','requestedTime','','datetime-local','required')}<div class="form-field wide"><label for="f-reason">Grund *</label><textarea id="f-reason" name="reason" required></textarea></div></div>`,`Korrektur beantragen`,{type:'time-correction'});
      break;
    }
    case'approve-time-correction':
    case'reject-time-correction':{
      const decision=a==='approve-time-correction'?'approved':'rejected';
      (async()=>{
        try{
          const res=await fetch(`/api/time-tracking/corrections/${idv}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({decision})});
          const data=await res.json().catch(()=>({}));
          if(!res.ok)throw new Error(data.error||'Entscheidung fehlgeschlagen');
          await refreshTimeTracking();render();toast(decision==='approved'?'Korrektur freigegeben.':'Korrektur abgelehnt.');
        }catch(err){toast(err.message||'Entscheidung fehlgeschlagen',true);}
      })();
      break;
    }
    case'quarantine-detail':openQuarantineDetail(idv);break;
    case'quarantine-refresh':loadQuarantine().then(()=>render());break;
    case'quarantine-open-decision':{
      const record=(quarantineState.data?.records||[]).find((r)=>r.id===idv);
      if(!record){toast('Datensatz nicht gefunden.',true);break;}
      quarantineDecisionModal(record, el.dataset.decision);
      break;
    }
    case'quarantine-submit-decision':{
      const decision=el.dataset.decision;
      const reasonEl=document.querySelector('#quarantine-reason');
      const reason=(reasonEl?.value||'').trim();
      if(!reason){toast('Bitte eine Begründung angeben.',true);break;}
      if(reason.length<10){toast('Die Begründung muss mindestens 10 Zeichen lang sein.',true);break;}
      if(QUARANTINE_CONFIRM[decision]&&!confirm(QUARANTINE_CONFIRM[decision]))break;
      (async()=>{
        try{
          const res=await fetch(`/api/time-tracking/quarantine/${encodeURIComponent(idv)}/decision`,{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':csrfToken},body:JSON.stringify({action:decision,reason})});
          const data=await readJson(res);
          if(!res.ok){
            if(res.status===403)throw new Error(data.code==='out_of_scope'?'Datensatz liegt außerhalb Ihres Objektbereichs.':'Keine Berechtigung für diese Entscheidung.');
            if(res.status===409)throw new Error(`Zustandsübergang nicht erlaubt (aktuell: ${data.currentStatus||'unbekannt'}).`);
            throw new Error(data.error||'Entscheidung fehlgeschlagen');
          }
          closeModal();
          quarantineState.data=null;
          await loadQuarantine();render();
          toast(data.quarantineStatus==='approved_for_manual_processing'?'Freigegeben für manuelle Weiterbearbeitung. Es wurde keine normale Buchung erzeugt.':data.quarantineStatus==='rejected'?'Abgelehnt. Es wurde keine normale Buchung erzeugt.':'Entscheidung gespeichert. Es wurde keine normale Buchung erzeugt.');
        }catch(err){toast(err.message||'Entscheidung fehlgeschlagen',true);}
      })();
      break;
    }
    case'quarantine-export':{
      showInfoModal('Verschlüsselten Export erstellen',
        `<div class="validation-box"><b>Verschlüsselter Export (AES-256-GCM / PBKDF2-SHA256, 310000 Iterationen).</b> Es wird ausschließlich die verschlüsselte Datei heruntergeladen – keine unverschlüsselte Datei, kein Klartextdownload. Das Passwort wird weder gespeichert noch im Export, in Logs oder im Audit enthalten.</div>
        <div class="form-grid">
          <div class="form-field wide"><label for="quarantine-export-password">Export-Passwort * <small>(mindestens 12 Zeichen)</small></label><input id="quarantine-export-password" type="password" autocomplete="new-password" minlength="12" required></div>
          <div class="form-field wide"><label for="quarantine-export-confirm">Passwort bestätigen *</label><input id="quarantine-export-confirm" type="password" autocomplete="new-password" minlength="12" required></div>
          <div class="form-field wide"><div class="form-help">Bei falschem Passwort wird der Export abgelehnt; bei manipulierten Metadaten oder Ciphertext wird keine Datei heruntergeladen. Der Export ist ausschließlich über HTTPS zulässig. Antworten werden mit no-store ausgeliefert.</div></div>
        </div>`,
        'Schließen',
        `<button type="button" class="btn" data-action="close-modal">Abbrechen</button><button type="button" class="btn btn-primary" data-action="quarantine-export-run">Verschlüsselten Export starten</button>`);
      break;
    }
    case'quarantine-export-run':{
      const password=document.querySelector('#quarantine-export-password')?.value||'';
      const confirmPassword=document.querySelector('#quarantine-export-confirm')?.value||'';
      if(password.length<12){toast('Das Export-Passwort muss mindestens 12 Zeichen lang sein.',true);break;}
      if(password!==confirmPassword){toast('Passwort und Bestätigung stimmen nicht überein.',true);break;}
      const btn=el;
      btn.disabled=true;btn.textContent='Wird erzeugt …';
      (async()=>{
        try{
          const result=await exportQuarantineEncrypted(password,confirmPassword);
          closeModal();
          toast(`Verschlüsselter Export heruntergeladen: ${result.recordCount} Datensätze. Es wurde keine unverschlüsselte Datei erstellt.`);
          await loadQuarantine();render();
        }catch(err){
          toast(err.message||'Export fehlgeschlagen',true);
          btn.disabled=false;btn.textContent='Verschlüsselten Export starten';
        }
      })();
      break;
    }
    case'new-shift':shiftForm();break;case'new-shift-cell':shiftForm({}, {date:el.dataset.date,employeeId:el.dataset.employee});break;case'edit-shift':{const s=state.shifts.find(x=>x.id===idv);if(s)shiftForm(s);break;}case'generate-standard-shifts':{
      const monthKey=`${month.getFullYear()}-${String(month.getMonth()+1).padStart(2,'0')}`;
      const days=new Date(month.getFullYear(),month.getMonth()+1,0).getDate();
      const planned=[];
      const chosenSites=state.sites.filter(x=>selectedSiteIds.includes(x.id));
      for(const site of chosenSites){
        for(let d=1;d<=days;d++){
          const date=`${monthKey}-${String(d).padStart(2,'0')}`;
          for(const m of (site.shiftModels||[])){
            const exists=state.shifts.some(x=>x.siteId===site.id&&x.date===date&&x.start===m.start&&x.end===m.end&&x.label===m.label);
            if(!exists)planned.push({siteId:site.id,date,start:m.start,end:m.end,label:m.label,code:shiftCodeOf(m)});
          }
        }
      }
      if(!planned.length){toast('Alle Stammdienste sind für diesen Monat bereits angelegt.');break;}
      if(!confirm(`Für ${chosenSites.map(s=>s.name).join(', ')} sollen ${planned.length} Stammdienste im Monat angelegt werden?\n\nMitarbeiter bleiben unbesetzt und müssen anschließend zugeordnet werden.`))break;
      const newShiftIds=new Set();
      planned.forEach(p=>{const s={id:id('sh'),...p,employeeId:null,note:'',source:'standard'};state.shifts.push(s);newShiftIds.add(s.id);});
      (async()=>{
        const saved=await saveNow();
        if(!saved){
          state.shifts=state.shifts.filter(x=>!newShiftIds.has(x.id));
          render();
          return;
        }
        render();toast(`${planned.length} Stammdienste aus den Objektakten übernommen.`);
      })();
      break;
    }
    case'employee-matrix':{const e=employeeBy(idv);if(e)showInfoModal(`Monatsmatrix · ${fullName(e)}`,personalMatrixHTML(e),true);break;}case'employee-evaluation':{const e=employeeBy(idv);if(!e)break;(async()=>{const report=await refreshMyTimeReport(e.id);showInfoModal(`Zeiterfassung · ${fullName(e)}`,`<p class="subheading" class="mt-0">Persönliche Auswertung für den aktuellen Monat.</p><div class="button-row" class="my-10-14"><button class="btn btn-sm" data-action="print-employee-timesheet" data-id="${e.id}">▣ Stundenzettel drucken (PDF)</button></div>${timeReportHTML(report,e.id)}`,true);})();break;}case'add-shift-model':{const box=document.querySelector('#shift-models');if(box){box.insertAdjacentHTML('beforeend',shiftModelRow({label:'Weiterer Dienst',start:'14:00',end:'22:00',need:1}));}break;}case'remove-logo':{const inp=document.querySelector('#company-form [name="logoDataUrl"]');if(inp)inp.value='';const prev=document.querySelector('#logo-preview');if(prev){prev.src='';prev.style.display='none';}const ph=document.querySelector('.logo-placeholder');if(ph)ph.style.display='';toast('Logo wird beim Speichern entfernt.');break;}case'add-temp-assignment':{const box=document.querySelector('#temp-assignments');if(box){box.insertAdjacentHTML('beforeend',tempAssignmentRow({siteId:state.sites[0]?.id,from:ymd(today),to:ymd(new Date(today.getFullYear(),today.getMonth(),today.getDate()+13))}));}break;}case'remove-temp-assignment':{const row=el.closest('[data-temp-assignment]');if(row)row.remove();break;}case'remove-shift-model':{const row=el.closest('[data-shift-model]');if(row)row.remove();break;}case'new-request':requestForm();break;case'request-approve':approveRequest(idv);break;case'request-reject':rejectRequest(idv);break;case'request-withdraw':{const r=(state.requests||[]).find(x=>x.id===idv);if(r&&r.status==='offen'){state.requests=state.requests.filter(x=>x.id!==idv);save();render();toast('Antrag zurückgezogen.');}break;}case'new-absence':absenceForm({date:el.dataset.date||ymd(today)});break;case'edit-absence':{const a=state.absences.find(x=>x.id===idv);if(a)absenceForm(a);break;}case'delete-absence':{const a=state.absences.find(x=>x.id===idv);if(!a)break;const g=absenceGroupOf(a);const label=absenceRangeLabel({from:g[0].date,to:g[g.length-1].date,days:g.length});if(confirm(`Abwesenheit ${label} (${g.length} Tag${g.length>1?'e':''}) löschen?`)){const ids=new Set(g.map(x=>x.id));state.absences=state.absences.filter(x=>!ids.has(x.id));save();closeModal();render();toast('Abwesenheit gelöscht.');}break;}case'new-user':userForm();break;case'new-coverage':coverageForm();break;case'delete-coverage':{const c=(state.coverages||[]).find(x=>x.id===idv);if(c&&confirm(`Vertretung für ${siteLabel(c.siteId)} löschen?`)){state.coverages=state.coverages.filter(x=>x.id!==idv);save();render();toast('Vertretung gelöscht.');}break;}case'edit-user':{const u=(state.users||[]).find(x=>x.id===idv);if(u)userForm(u);break;}case'new-employee':employeeForm();break;case'edit-employee':{const e=state.employees.find(x=>x.id===idv);if(e)employeeForm(e);break;}case'new-customer':customerForm();break;case'edit-customer':{const c=state.customers.find(x=>x.id===idv);if(c)customerForm(c);break;}case'new-site':if(!state.customers.length){toast('Lege zuerst einen Kunden an.',true);navigate('sites');siteTab='customers';render();break;}siteForm();break;case'edit-site':{const s=state.sites.find(x=>x.id===idv);if(s)siteForm(s);break;}case'prev-month':month=new Date(month.getFullYear(),month.getMonth()-1,1);refreshMyTimeReport();render();break;case'next-month':month=new Date(month.getFullYear(),month.getMonth()+1,1);refreshMyTimeReport();render();break;case'this-month':month=new Date(today.getFullYear(),today.getMonth(),1);refreshMyTimeReport();render();break;case'export-shifts':exportShifts();break;case'print-matrix':document.body.classList.add('print-matrix');window.addEventListener('afterprint',()=>document.body.classList.remove('print-matrix'),{once:true});window.print();break;case'export-employees':csvExport([['Personalnummer','Vorname','Nachname','Funktion','Telefon','E-Mail','Status','Monatsstunden','Qualifikationen','Objekte'],...scopedEmployees().map(e=>[e.number,e.first,e.last,e.role,e.phone,e.email,e.status,e.hours,e.qual,(e.sites||[]).map(siteLabel).join(', ')])],'mitarbeiter.csv');break;case'export-report':csvExport([['Mitarbeiter','Planstunden','Vertragliche Stunden','Abweichung'],...scopedEmployees().map(e=>{const h=state.shifts.filter(s=>s.employeeId===e.id&&dateObj(s.date).getMonth()===month.getMonth()&&dateObj(s.date).getFullYear()===month.getFullYear()&&(currentRole()!=='site_lead'||scopedSiteIds().includes(s.siteId))).reduce((a,s)=>a+shiftDuration(s)/60,0);return [fullName(e),h,e.hours,h-e.hours]})],`stundenbericht-${month.getFullYear()}-${String(month.getMonth()+1).padStart(2,'0')}.csv`);break;case'close-modal':closeModal();break;case'send-all-matrices':openSendMatrices('all');break;case'send-selected-matrices':openSendMatrices('selected');break;case'confirm-send-matrices':sendMatrices(el);break;case'test-server-mail':testServerMail();break;case'clear-smtp-pass':{const f=document.querySelector('#server-form');if(!f)break;if(!confirm('Gespeichertes SMTP-Passwort wirklich löschen?'))break;f.clearSmtpPass.value='1';f.smtpPass.value='';saveServerSettingsForm(f);break;}case'clear-highlights':{if(confirm('Alle gelben Markierungen im Dienstplan entfernen? Das Änderungsprotokoll bleibt erhalten.')){state.highlightsClearedAt=new Date().toISOString();save();render();toast('Markierungen entfernt.');}break;}case'toggle-change-highlight':{const c=(state.changeLog||[]).find(x=>x.id===idv);if(!c)break;c.dismissed=!c.dismissed;save();render();toast(c.dismissed?'Markierung entfernt.':'Markierung wieder angezeigt.');break;}case'ack-changes':{const emp=linkedEmployee();if(!emp)break;(state.changeSeen=state.changeSeen||{})[emp.id]=new Date().toISOString();save();render();toast('Änderungen als gesehen markiert.');break;}case'load-archives':loadServerArchives();break;case'open-settings':if(!canManageCompany()){toast('Einstellungen sind Geschäftsführung und Administrator vorbehalten.',true);break;}view='settings';search='';render();window.scrollTo({top:0,behavior:'instant'});break;case'open-legal':legalReturn=view==='legal'?(legalReturn||'dashboard'):view;legalDoc=el.dataset.doc||'impressum-hersteller';view='legal';search='';render();window.scrollTo({top:0,behavior:'instant'});break;case'legal-doc':legalDoc=el.dataset.doc||legalDoc;render();window.scrollTo({top:0,behavior:'instant'});break;case'legal-back':view=legalReturn||'dashboard';render();window.scrollTo({top:0,behavior:'instant'});break;case'print-legal':document.body.classList.add('print-legal');window.addEventListener('afterprint',()=>document.body.classList.remove('print-legal'),{once:true});window.print();break;case'delete-shift':{const sh=state.shifts.find(x=>x.id===idv);if(!sh)break;const reason=prompt('Grund für die Löschung:');if(reason===null)break;if(confirm('Diese Schicht wirklich löschen?')){state.shifts=state.shifts.filter(x=>x.id!==idv);logChange({employeeId:sh.employeeId||null,siteId:sh.siteId,date:sh.date,shiftId:sh.id,action:'gelöscht',detail:`${sh.label||'Dienst'} ${sh.start}–${sh.end} gelöscht`,reason:(reason||'').trim()||'Ohne Angabe'});save();closeModal();render();toast('Schicht gelöscht.');}break;}case'delete-site':{const s=state.sites.find(x=>x.id===idv);if(!s)break;const siteShifts=state.shifts.filter(sh=>sh.siteId===idv), siteAbsences=state.absences.filter(a=>a.siteId===idv);if(!confirm(`Objekt „${s.name}“ wirklich löschen?\n\nDabei werden ${siteShifts.length} Schicht(en) dieses Objekts entfernt.`))break;const reason=(prompt('Grund für die Löschung (optional):')||'').trim();state.sites=state.sites.filter(x=>x.id!==idv);state.shifts=state.shifts.filter(sh=>sh.siteId!==idv);state.absences=state.absences.filter(a=>a.siteId!==idv);state.coverages=(state.coverages||[]).filter(c=>c.siteId!==idv);logChange({siteId:idv,action:'gelöscht',detail:`Objekt ${s.name} gelöscht`,reason:reason||'Ohne Angabe'});save();closeModal();render();toast('Objekt gelöscht.');break;}case'delete-customer':{const c=state.customers.find(x=>x.id===idv);if(!c)break;const customerSites=state.sites.filter(s=>s.customerId===idv);if(customerSites.length){toast(`Kunde hat noch ${customerSites.length} Objekt(e). Bitte zuerst die Objekte löschen.`,true);break;}if(!confirm(`Kunde „${c.name}“ wirklich löschen?`))break;const reason=(prompt('Grund für die Löschung (optional):')||'').trim();state.customers=state.customers.filter(x=>x.id!==idv);logChange({action:'gelöscht',detail:`Kunde ${c.name} gelöscht`,reason:reason||'Ohne Angabe'});save();closeModal();render();toast('Kunde gelöscht.');break;}case'show-sites-tab':siteTab=el.dataset.tab;render();break;case'guide-btn':showInfoModal('Disposition – Kurzleitfaden','<div class="alert-text"><b>1. Stammdaten:</b> Kunden und Objekte mit ihren Stammdiensten (Schichtmodellen) anlegen – daraus ergibt sich die Sollbesetzung.<br><br><b>2. Personal:</b> Mitarbeiter erfassen und den passenden Objekten zuordnen. Qualifikationen werden als Angaben geführt und derzeit nicht automatisch gegen Nachweise geprüft.<br><br><b>3. Dienstplanung:</b> Im Monatsplan eine Zelle oder „Dienst anlegen“ wählen. Beim Speichern werden Überschneidungen und eingetragene Abwesenheiten serverseitig geprüft.<br><br><b>4. Berichte:</b> CSV-Exporte enthalten die freigegebenen Planungsdaten des aktuellen Objektbereichs.</div>');break;case'notification-btn':{const a=alerts();showInfoModal('Disposition-Hinweise',a.length?a.map(x=>`<div class="alert-row"><span class="alert-mark ${x.type}">${x.icon}</span><div class="alert-text">${x.text}</div><span class="alert-age">${safe(x.age)}</span></div>`).join(''):'<p class="subheading">Keine offenen Hinweise.</p>');break;}}}
  document.addEventListener('click',e=>{const nav=e.target.closest('[data-nav],.nav-item');if(nav){navigate(nav.dataset.nav||nav.dataset.view);return;}const target=e.target.closest('[data-action]');if(!target)return;if(target.dataset.action==='backdrop-close'&&e.target!==target)return;action(target);});
  document.addEventListener('submit',async e=>{
    // Use the attribute: a form containing an input named "id" (the tag UID)
    // makes form.id resolve to that input instead of the form id.
    const formId=e.target.getAttribute?.('id');
    if(formId==='entity-form'){e.preventDefault();try{await submitForm(e.target);}catch(err){console.error('Formular-Fehler:',err);toast(err?.message||'Speichern fehlgeschlagen.',true);}}
    else if(formId==='server-form'){e.preventDefault();saveServerSettingsForm(e.target);}
    else if(formId==='company-form'){e.preventDefault();const v=Object.fromEntries(new FormData(e.target).entries());v.emailEnabled=e.target.elements.emailEnabled?.checked?'1':'';state.company={...(state.company||{}),...v,emailEnabled:!!v.emailEnabled};save();render();toast('Unternehmensdaten gespeichert.');}
  });
  document.addEventListener('input',e=>{if(e.target.id==='employee-search'||e.target.id==='schedule-search'||e.target.id==='site-search'||e.target.id==='user-search'){search=e.target.value;const pos=e.target.selectionStart;render();const next=document.querySelector(`#${e.target.id}`);next?.focus();next?.setSelectionRange(pos,pos);}});
  document.addEventListener('change',e=>{
    if(e.target.id==='logo-file'){
      const file=e.target.files&&e.target.files[0];if(!file)return;
      if(!/^image\//.test(file.type)){toast('Bitte eine Bilddatei auswählen.',true);e.target.value='';return;}
      if(file.size>2*1024*1024){toast('Das Logo darf höchstens 2 MB groß sein.',true);e.target.value='';return;}
      const reader=new FileReader();reader.onload=()=>{const img=new Image();img.onload=()=>{const maxW=360,maxH=140,scale=Math.min(1,maxW/img.width,maxH/img.height);const w=Math.max(1,Math.round(img.width*scale)),h=Math.max(1,Math.round(img.height*scale));const cv=document.createElement('canvas');cv.width=w;cv.height=h;const ctx=cv.getContext('2d');ctx.fillStyle='#ffffff';ctx.fillRect(0,0,w,h);ctx.drawImage(img,0,0,w,h);const data=cv.toDataURL('image/png');const inp=document.querySelector('#company-form [name="logoDataUrl"]');if(inp)inp.value=data;const prev=document.querySelector('#logo-preview');if(prev){prev.src=data;prev.style.display='block';}const ph=document.querySelector('.logo-placeholder');if(ph)ph.style.display='none';toast('Logo ausgewählt – mit „Änderungen speichern“ übernehmen.');};img.onerror=()=>toast('Bild konnte nicht gelesen werden.',true);img.src=reader.result;};reader.readAsDataURL(file);return;
    }
    if(e.target.id==='f-siteId'){const site=siteBy(e.target.value),sel=document.querySelector('#f-model');if(sel){const models=site?.shiftModels||[];sel.innerHTML='<option value="">— freier / Sonderdienst —</option>'+models.map((m,i)=>`<option value="${i}">${safe(m.label)} · ${safe(m.start)}–${safe(m.end)}</option>`).join('');}refreshShiftEmployees();return;}if(e.target.id==='f-date'){refreshShiftEmployees();return;}
    if(e.target.id==='f-model'){const site=siteBy(document.querySelector('#f-siteId')?.value),m=(site?.shiftModels||[])[Number(e.target.value)];if(m){const f=document.querySelector('#entity-form');if(f){f.elements.label.value=m.label;f.elements.start.value=m.start;f.elements.end.value=m.end;if(f.elements.code)f.elements.code.value=m.code||shiftCodeOf(m);}}return;}
    if(e.target.matches('[data-site-choice]')){const id=e.target.value,selected=e.target.checked;if(selected&&selectedSiteIds.length>=3){e.target.checked=false;toast('Du kannst höchstens drei Objekte gleichzeitig auswählen.',true);return;}if(!selected&&selectedSiteIds.length<=1){e.target.checked=true;toast('Mindestens ein Objekt muss ausgewählt bleiben.',true);return;}selectedSiteIds=selected?[...selectedSiteIds,id]:selectedSiteIds.filter(x=>x!==id);employeeFilter='all';render();}if(e.target.id==='employee-filter'){employeeFilter=e.target.value;render();}if(e.target.id==='shift-list-filter'){shiftListFilter=e.target.value;render();}if(e.target.id==='shift-status-filter'){shiftStatusFilter=e.target.value;render();}});
  document.querySelectorAll('.nav-item').forEach(el=>el.addEventListener('click',()=>navigate(el.dataset.view)));
  document.querySelector('#mobile-menu').addEventListener('click',()=>document.querySelector('#sidebar').classList.toggle('open'));
    document.addEventListener('keydown',e=>{if(e.key==='Escape')closeModal();if(e.key==='n'&&(e.ctrlKey||e.metaKey)){e.preventDefault();shiftForm();}});
  async function boot(){
    try{
      const res=await fetch('/api/bootstrap');
      if(res.status===401||res.status===403){location.href='/';return;}
      if(!res.ok)throw new Error('Bootstrap fehlgeschlagen');
      const data=(await readJson(res));
      state=data.state;appVersion=data.version;csrfToken=data.csrfToken;
      try{const hr=await fetch('/api/health');if(hr.ok){const hd=await hr.json();appReleaseVersion=hd.version||'';}}catch(e){}
      state.activeUserId=data.user.id;
      selectedSiteIds=state.sites[0]?.id?[state.sites[0].id]:[];
      await refreshTimeTracking();
      render();
      startLiveRefresh();
    }catch(err){
      page.innerHTML='<div class="notice-strip"><b>Server nicht erreichbar.</b> Bitte neu anmelden.</div>';
    }
  }
  boot();
})();
