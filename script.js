window.__GVG_SCRIPT_VERSION='53.1';
/*
  7TH UNIVERSE GVG — FINAL FRONTEND
  Uses two isolated Supabase Auth clients so the Admin browser session
  does not replace the Leader browser session.
*/

const SUPABASE_URL = window.APP_CONFIG.SUPABASE_URL;
const SUPABASE_PUBLISHABLE_KEY = window.APP_CONFIG.SUPABASE_PUBLISHABLE_KEY;
const TIME_ZONE = 'Asia/Karachi';
const IMAGE_BUCKET = 'result-images';
const MAX_IMAGE_SIZE = 5 * 1024 * 1024;

const ALLOWED_WEAPONS = ['Desert', 'M1887', 'M1887X', 'M1014', 'Woodpecker'];
const ALLOWED_SKILLS = ['DJ Alok', 'Tatsuya', 'Koda'];

/* ===== v40.2: connection fallback for networks that block *.supabase.co ("Failed to fetch") =====
   Normal networks: nothing changes (direct to Supabase). If the direct connection fails, the SAME request is sent through
   the free Cloudflare Worker proxy (supabase-proxy-worker.js, name: ovo-supabase-proxy) and that choice is remembered
   for 30 minutes. Players on blocked networks no longer need a VPN / 1.1.1.1 WARP. */
const OVO_NET_KEY='7th-universe-net-mode-v1';
const OVO_NET_TTL=30*60*1000;
const OVO_PROXY_URL=(()=>{
  const cfg=String(window.APP_CONFIG.SUPABASE_PROXY_URL||'').trim().replace(/\/+$/,'');
  if(cfg)return cfg;
  try{const h=location.hostname,p=h.split('.');if(/\.workers\.dev$/i.test(h)&&p.length>=3)return 'https://ovo-supabase-proxy.'+p.slice(1).join('.');}catch{}
  return '';
})();
const ovoNet={mode:'direct',at:0,probe:null};
try{const o=JSON.parse(localStorage.getItem(OVO_NET_KEY)||'null');if(o&&Date.now()-Number(o.at||0)<OVO_NET_TTL){ovoNet.mode=(o.mode==='proxy'&&OVO_PROXY_URL)?'proxy':'direct';ovoNet.at=Number(o.at)||0;}}catch{}
function ovoSetNet(mode){ovoNet.mode=mode;ovoNet.at=Date.now();try{localStorage.setItem(OVO_NET_KEY,JSON.stringify({mode,at:ovoNet.at}));}catch{}}
const ovoViaProxy=url=>OVO_PROXY_URL+String(url).slice(SUPABASE_URL.length);
const ovoRetarget=(input,url)=>typeof input==='string'?url:new Request(url,input);
async function ovoProbeOnce(base,ms){
  const ctl=typeof AbortController==='function'?new AbortController():null;
  const timer=setTimeout(()=>{if(ctl)ctl.abort();},ms);
  try{await fetch(base+'/auth/v1/health',{headers:{apikey:SUPABASE_PUBLISHABLE_KEY},cache:'no-store',signal:ctl?ctl.signal:undefined});return true;}
  catch{return false;}
  finally{clearTimeout(timer);}
}
async function ovoProbe(){
  if(await ovoProbeOnce(SUPABASE_URL,4500)){ovoSetNet('direct');return;}
  if(await ovoProbeOnce(OVO_PROXY_URL,6000)){ovoSetNet('proxy');console.info('Supabase is blocked on this network: using the proxy.');}
}
async function ovoFetch(input,init){
  const raw=typeof input==='string'?input:((input&&input.url)||'');
  if(!OVO_PROXY_URL||!raw.startsWith(SUPABASE_URL))return fetch(input,init); // not a Supabase call, or no proxy known
  if(ovoNet.probe)await ovoNet.probe;
  const order=ovoNet.mode==='proxy'?['proxy','direct']:['direct','proxy'];
  const target=m=>m==='proxy'?ovoViaProxy(raw):raw;
  try{return await fetch(ovoRetarget(input,target(order[0])),init);}
  catch(first){
    if(first&&first.name==='AbortError')throw first; // the app cancelled it on purpose
    try{const res=await fetch(ovoRetarget(input,target(order[1])),init);ovoSetNet(order[1]);return res;}
    catch{throw first;} // both routes failed: report the first error as before
  }
}
if(OVO_PROXY_URL&&Date.now()-ovoNet.at>=OVO_NET_TTL){ovoNet.probe=ovoProbe().catch(()=>{}).finally(()=>{ovoNet.probe=null;});}
/* logos and result pictures live on Supabase too: if one cannot load, load it through the proxy */
function ovoImgToProxy(img){
  const src=img.getAttribute('src')||'';
  if(OVO_PROXY_URL&&src.startsWith(SUPABASE_URL+'/storage/'))img.setAttribute('src',ovoViaProxy(src));
}
document.addEventListener('error',e=>{
  const t=e.target;
  if(!OVO_PROXY_URL||!t||t.tagName!=='IMG'||(t.dataset&&t.dataset.ovoRetry))return;
  if(String(t.getAttribute('src')||'').startsWith(SUPABASE_URL+'/storage/')){t.dataset.ovoRetry='1';ovoImgToProxy(t);}
},true);
if(OVO_PROXY_URL&&typeof MutationObserver==='function'){
  new MutationObserver(list=>{
    if(ovoNet.mode!=='proxy')return;
    for(const m of list){
      if(m.type==='attributes'){if(m.target.tagName==='IMG')ovoImgToProxy(m.target);}
      else m.addedNodes.forEach(n=>{if(n.nodeType!==1)return;if(n.tagName==='IMG')ovoImgToProxy(n);else if(n.querySelectorAll)n.querySelectorAll('img').forEach(ovoImgToProxy);});
    }
  }).observe(document.documentElement,{childList:true,subtree:true,attributes:true,attributeFilter:['src']});
}

const { createClient } = window.supabase;
const db = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { storageKey: '7th-universe-guild-session-v2', autoRefreshToken: true, persistSession: true, detectSessionInUrl: true },
  global: { fetch: ovoFetch }
});
const adminDb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { storageKey: '7th-universe-admin-session-v2', autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
  global: { fetch: ovoFetch }
});
const moderatorDb = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: { storageKey: '7th-universe-moderator-session-v1', autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
  global: { fetch: ovoFetch }
});

/* ---------------------------------------------------------------------------
   v26 — Cloudflare Turnstile (CAPTCHA) for register / login / password reset.
   - The widget is invisible unless Cloudflare needs the visitor to tick a box;
     then a small box appears at the bottom of the screen.
   - A token can be used only once, so every auth call asks for a fresh token.
   - If the CAPTCHA script cannot load (ad-blocker / bad network) we continue
     without a token. Supabase then decides: if CAPTCHA is enforced it rejects
     the request and the visitor sees a clear message.
--------------------------------------------------------------------------- */
/* v27 — simple guild names only: English letters, numbers and single spaces (3-30 characters).
   The database enforces the same rule, so this check only gives an instant, friendly message. */
const SIMPLE_GUILD_NAME_MESSAGE = 'Player name must use only English letters (A-Z, a-z), numbers and single spaces, 3 to 30 characters. No symbols or stylish fonts.';
function isSimpleGuildName(name) {
  const value = String(name || '');
  return value.length >= 3 && value.length <= 30 && /^[A-Za-z0-9]+( [A-Za-z0-9]+)*$/.test(value);
}

const TURNSTILE_SITE_KEY = window.APP_CONFIG.TURNSTILE_SITE_KEY;
const captchaWidgets = {};
const captchaPending = {};

function waitForTurnstile(timeoutMs = 7000) {
  return new Promise(resolve => {
    const started = Date.now();
    (function check() {
      if (window.turnstile) return resolve(window.turnstile);
      if (Date.now() - started > timeoutMs) return resolve(null);
      setTimeout(check, 150);
    })();
  });
}

function ensureCaptchaBox(key) {
  const id = `captcha-box-${key}`;
  let box = document.getElementById(id);
  if (!box) {
    box = document.createElement('div');
    box.id = id;
    box.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:16px;z-index:2147483000;max-width:96vw;';
    document.body.appendChild(box);
  }
  return box;
}

async function getCaptchaToken(key) {
  try {
    const ts = await waitForTurnstile();
    if (!ts) return undefined;
    const box = ensureCaptchaBox(key);
    return await new Promise(resolve => {
      let done = false;
      const finish = value => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        delete captchaPending[key];
        resolve(value);
      };
      const timer = setTimeout(() => finish(undefined), 45000);
      captchaPending[key] = finish;
      if (captchaWidgets[key] === undefined) {
        captchaWidgets[key] = ts.render(box, {
          sitekey: TURNSTILE_SITE_KEY,
          execution: 'execute',
          appearance: 'interaction-only',
          theme: 'dark',
          callback: token => captchaPending[key] && captchaPending[key](token),
          'error-callback': () => { captchaPending[key] && captchaPending[key](undefined); },
          'timeout-callback': () => { captchaPending[key] && captchaPending[key](undefined); }
        });
      } else {
        ts.reset(captchaWidgets[key]);
      }
      ts.execute(captchaWidgets[key]);
    });
  } catch (error) {
    console.warn('CAPTCHA could not run:', error);
    return undefined;
  }
}


const state = {
  user: null,
  guild: null,
  adminUser: null,
  adminOk: false,
  moderatorUser: null,
  moderatorOk: false,
  adminReturnToModerator: false,
  moderatorGuilds: [],
  moderatorResults: [],
  rankingMode: 'current-week',
  rankingCache: {},
  challenges: [],
  challengeView: 'live',
  resultView: 'live',
  resultDay: -1,
  weekResults: [],
  guildOptions: [],
  results: [],
  guilds: [],
  bans: [],
  registeredGuilds: [],
  registeredGuildsLoaded: false,
  guildProfiles: [],
  hofMode: 'weekly',
  hofYear: null,
  hofPeriod: null,
  hofAwards: [],
  hofYears: [],
  hofSettings: { season_year: new Date().getFullYear(), current_week: 11 },
  adminHofAwards: [],
  guildNameChangeStatus: null,
  guildNameChangeRequests: []
};

const $ = (id) => document.getElementById(id);

// Short in-memory cache: prevents repeated tab taps from re-fetching the same data.
// It never persists private/server data across browser sessions.
const sectionLoadCache = new Map();
const sectionLoadInflight = new Map();
const DEFAULT_SECTION_CACHE_MS = 20000;
async function loadSectionCached(key, loader, ttlMs=DEFAULT_SECTION_CACHE_MS){
  const lastLoaded = sectionLoadCache.get(key) || 0;
  if(Date.now() - lastLoaded < ttlMs) return;
  if(sectionLoadInflight.has(key)) return sectionLoadInflight.get(key);
  const task = (async()=>{
    try{ await loader(); sectionLoadCache.set(key, Date.now()); }
    finally{ sectionLoadInflight.delete(key); }
  })();
  sectionLoadInflight.set(key, task);
  return task;
}
function markSectionLoaded(key){ sectionLoadCache.set(key, Date.now()); }
function clearSectionCache(prefix=''){
  for(const key of sectionLoadCache.keys()) if(!prefix || key.startsWith(prefix)) sectionLoadCache.delete(key);
}

/* Approved/rejected results can change rankings immediately. Clear all related
   short-lived caches so returning from Admin/Moderator never shows old points. */
function invalidateResultViewCaches(){
  clearSectionCache('member:ranking');
  clearSectionCache('member:approved-results');
  clearSectionCache('member:my-results');
  clearSectionCache('member:challenges');
  state.rankingCache={};
}
async function refreshVisibleMemberResultView(){
  const dashboard=$('member-dashboard');
  if(!dashboard || dashboard.style.display==='none') return;
  const active=document.querySelector('#member-dashboard .member-view.active');
  if(!active) return;
  if(active.id==='member-section-ranking'){
    await loadRanking(state.rankingMode||'current-week');
  }else if(active.id==='member-section-results'){
    await Promise.all([loadLiveChallenges(),loadApprovedResults(),loadMyResultSubmissions()]);
  }else if(active.id==='member-section-challenges'){
    await loadLiveChallenges();
  }else if(active.id==='member-section-name-change'){
    await loadMyGuildNameChangeStatus();
  }
}
async function refreshMemberAfterPrivilegedView(){
  if(!state.user) return;
  await loadMyGuild();
  syncRegisterNav();
  setMemberAccessGate();
  invalidateResultViewCaches();
  clearSectionCache('member:name-change-status');
  await refreshVisibleMemberResultView();
}
function invalidateGuildDirectoryCaches(){
  clearSectionCache('member:guild-options');
  clearSectionCache('member:registered-guilds');
  clearSectionCache('member:guild-profiles');
  clearSectionCache('member:name-change-status');
  state.guildOptions=[];
  state.registeredGuilds=[];
  state.registeredGuildsLoaded=false;
  state.guildProfiles=[];
}


function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#039;');
}

function normalizeGuild(value) { return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase(); }
function normalizeContact(value) { let n = String(value || '').replace(/\D/g, ''); if (n.startsWith('00')) n = n.slice(2); if (n.startsWith('0')) n = `92${n.slice(1)}`; return n; }
function formatContact(value) { const n = normalizeContact(value); if (!n) return ''; return n.startsWith('92') && n.length === 12 ? `+92 ${n.slice(2,5)} ${n.slice(5,8)} ${n.slice(8)}` : `+${n}`; }
function formatTime(value) { if (!value) return '--:--'; const [hRaw,mRaw='00'] = String(value).split(':'); const h = Number(hRaw); if (!Number.isFinite(h)) return '--:--'; return `${h % 12 || 12}:${String(mRaw).padStart(2,'0')} ${h >= 12 ? 'PM' : 'AM'}`; }

/* ===== v38: WhatsApp links + Pakistan-time (PKT) week helpers ===== */
const WA_ICON='<svg class="wa-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path fill="currentColor" d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/></svg>';
const DAY_NAMES=['SUNDAY','MONDAY','TUESDAY','WEDNESDAY','THURSDAY','FRIDAY','SATURDAY'];
function waLink(contact,text){
  let n=normalizeContact(contact);
  if(/^3\d{9}$/.test(n)) n=`92${n}`; // 3001234567 -> 923001234567
  if(!/^\d{10,15}$/.test(n)) return '';
  return `https://wa.me/${n}${text?`?text=${encodeURIComponent(text)}`:''}`;
}
/* A GVG day runs 10:00 AM -> 10:00 AM Pakistan time and the week starts Sunday 10:00 AM (same rule as the database). 0 = Sunday ... 6 = Saturday. */
function gvgDayIndex(value){
  const t=typeof value==='number'?value:Date.parse(value);
  if(!Number.isFinite(t)) return -1;
  return new Date(t+5*3600e3-10*3600e3).getUTCDay();
}
function gvgWeekStartMs(now=Date.now()){
  const d=new Date(now+5*3600e3-10*3600e3);
  return Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()-d.getUTCDay(),5,0,0,0);
}
function formatClock(value){
  try{return new Intl.DateTimeFormat('en-PK',{timeZone:TIME_ZONE,hour:'numeric',minute:'2-digit'}).format(new Date(value)).toUpperCase();}catch{return '';}
}
function formatDateTime(value) { try { return new Intl.DateTimeFormat('en-PK',{dateStyle:'medium',timeStyle:'short',timeZone:TIME_ZONE}).format(new Date(value)); } catch { return String(value || ''); } }
function formatWeekRange(startValue){
  try{
    const start=new Date(startValue);
    const end=new Date(start.getTime()+7*24*60*60*1000);
    const df=new Intl.DateTimeFormat('en-PK',{day:'numeric',month:'short',year:'numeric',timeZone:TIME_ZONE});
    return `${df.format(start)} 10:00 AM → ${df.format(end)} 10:00 AM PKT`;
  }catch{return String(startValue||'');}
}
function showStatus(id,type,message){ const el=$(id); if(!el) return; el.className=`status show ${type}`; el.textContent=message; }
function clearStatus(id){ const el=$(id); if(!el) return; el.className='status'; el.textContent=''; }
function setBusy(buttonId,busy,label){ let btn=$(buttonId); if(btn?.tagName==='FORM') btn=btn.querySelector('button[type=submit]'); if(!btn) return; btn.disabled=busy; if(busy) btn.dataset.oldText=btn.textContent; btn.textContent=busy?'PLEASE WAIT…':(label||btn.dataset.oldText||'SUBMIT'); }
function humanizeError(error){
  let msg=String(error?.message || error?.error_description || error || 'Unknown error').trim().replace(/^(Error:\s*)/i,'');
  msg=msg.replace(/^[A-Z][A-Z0-9_]{2,}:\s*/,'');
  if(/captcha/i.test(msg)) return 'Security check failed. Wait a few seconds and try again. If it keeps failing, refresh the page and turn off any ad-blocker for this site.';
  if(/email not confirmed/i.test(msg)) return 'Your email is not verified yet. Enter the code we emailed you.';
  if(/EMAIL_NOT_VERIFIED/i.test(String(error?.message||error||''))) return 'Verify your email with the code first, then register your player.';
  if(/rate limit|too many requests|only request this after|over_.*rate_limit/i.test(msg)) return 'Too many attempts. Please wait a minute and try again.';
  return msg;
}

/* Branded confirmation / prompt dialogs; replaces browser-native OK/Cancel popups. */
function showAppDialog({kind='confirm',title='Please confirm',message='',confirmText='CONFIRM',cancelText='CANCEL',defaultValue='',placeholder='',required=false,danger=false}={}){
  const backdrop=$('app-dialog-backdrop');
  const panel=$('app-dialog');
  if(!backdrop||!panel){
    console.error('Branded dialog markup is missing. Update index.html and script.js together.');
    return Promise.resolve(kind==='prompt'?null:false);
  }
  return new Promise(resolve=>{
    let settled=false;
    const finish=value=>{
      if(settled)return;
      settled=true;
      backdrop.classList.remove('open');
      backdrop.setAttribute('aria-hidden','true');
      panel.innerHTML='';
      document.removeEventListener('keydown',onKeyDown);
      backdrop.onclick=null;
      resolve(value);
    };
    const onKeyDown=event=>{
      if(event.key==='Escape'){
        event.preventDefault();
        finish(kind==='prompt'?null:false);
      }
    };
    const promptMarkup=kind==='prompt'?`<label class="app-dialog-field"><span>YOUR RESPONSE${required?' • REQUIRED':''}</span><textarea id="app-dialog-input" rows="3" maxlength="500" placeholder="${escapeHtml(placeholder)}">${escapeHtml(defaultValue)}</textarea></label><div id="app-dialog-validation" class="app-dialog-validation" aria-live="polite"></div>`:'';
    const cancelMarkup=kind==='alert'?'':`<button type="button" class="app-dialog-btn secondary" data-dialog-cancel>${escapeHtml(cancelText)}</button>`;
    panel.innerHTML=`<div class="app-dialog-top"><span class="app-dialog-mark">${kind==='prompt'?'✎':danger?'!':'7U'}</span><button type="button" class="app-dialog-close" data-dialog-cancel aria-label="Close dialog">×</button></div><div class="app-dialog-kicker">7TH UNIVERSE • 1V1</div><h3 id="app-dialog-title" class="app-dialog-title">${escapeHtml(title)}</h3><p class="app-dialog-message">${escapeHtml(message)}</p>${promptMarkup}<div class="app-dialog-actions">${cancelMarkup}<button id="app-dialog-confirm" type="button" class="app-dialog-btn ${danger?'danger':'primary'}" data-dialog-confirm>${escapeHtml(confirmText)}</button></div>`;
    const doConfirm=()=>{
      if(kind==='prompt'){
        const input=$('app-dialog-input');
        const value=String(input?.value||'');
        if(required&&!value.trim()){
          const validation=$('app-dialog-validation');
          if(validation)validation.textContent='Please enter a reason before continuing.';
          input?.focus();
          return;
        }
        finish(value);
      }else finish(true);
    };
    panel.querySelector('[data-dialog-confirm]')?.addEventListener('click',doConfirm);
    panel.querySelectorAll('[data-dialog-cancel]').forEach(button=>button.addEventListener('click',()=>finish(kind==='prompt'?null:false)));
    backdrop.onclick=event=>{if(event.target===backdrop)finish(kind==='prompt'?null:false);};
    document.addEventListener('keydown',onKeyDown);
    backdrop.setAttribute('aria-hidden','false');
    backdrop.classList.add('open');
    requestAnimationFrame(()=>$(kind==='prompt'?'app-dialog-input':'app-dialog-confirm')?.focus());
  });
}
function appConfirm(message,options={}){return showAppDialog({kind:'confirm',message,...options});}
function appPrompt(message,defaultValue='',options={}){return showAppDialog({kind:'prompt',message,defaultValue,...options});}
function appAlert(message,options={}){return showAppDialog({kind:'alert',message,...options});}

function currentPakistanParts(){ const parts=new Intl.DateTimeFormat('en-CA',{timeZone:TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(new Date()); const o={}; for(const p of parts) o[p.type]=p.value; return {year:Number(o.year),month:Number(o.month),day:Number(o.day),hour:Number(o.hour)%24,minute:Number(o.minute)}; }


/* Storage bandwidth optimization: compress new uploads in the browser.
   Images use unique object paths, so a long browser cache lifetime is safe. */
function loadImageForCompression(file){
  return new Promise((resolve,reject)=>{
    const objectUrl=URL.createObjectURL(file);
    const img=new Image();
    img.onload=()=>{URL.revokeObjectURL(objectUrl);resolve(img);};
    img.onerror=()=>{URL.revokeObjectURL(objectUrl);reject(new Error('This image could not be opened. Try saving it as JPG, PNG or WEBP.'));};
    img.src=objectUrl;
  });
}
function canvasToBlob(canvas,type,quality){
  return new Promise(resolve=>canvas.toBlob(resolve,type,quality));
}
async function compressImageForStorage(file,{maxDimension=1800,targetBytes=1200*1024,qualities=[0.86,0.80,0.74]}={}){
  let image;
  try{image=await loadImageForCompression(file);}catch{return file;}
  const sourceWidth=image.naturalWidth||image.width;
  const sourceHeight=image.naturalHeight||image.height;
  if(!sourceWidth||!sourceHeight)return file;
  let scale=Math.min(1,maxDimension/Math.max(sourceWidth,sourceHeight));
  let best=null;
  const canvas=document.createElement('canvas');
  const context=canvas.getContext('2d');
  if(!context)return file;
  for(let pass=0;pass<4;pass++){
    canvas.width=Math.max(1,Math.round(sourceWidth*scale));
    canvas.height=Math.max(1,Math.round(sourceHeight*scale));
    context.clearRect(0,0,canvas.width,canvas.height);
    context.drawImage(image,0,0,canvas.width,canvas.height);
    for(const quality of qualities){
      const blob=await canvasToBlob(canvas,'image/webp',quality);
      if(!blob||blob.type!=='image/webp')continue;
      if(!best||blob.size<best.size)best=blob;
      if(blob.size<=targetBytes)return blob;
    }
    scale*=0.82;
  }
  return best&&best.size<file.size?best:file;
}
function getUploadImageExtension(file){
  const type=String(file?.type||'').toLowerCase();
  if(type==='image/webp')return 'webp';
  if(type==='image/png')return 'png';
  return 'jpg';
}
function cycleStartDateKey(){ const p=currentPakistanParts(); const d=new Date(Date.UTC(p.year,p.month-1,p.day)); if(p.hour<10) d.setUTCDate(d.getUTCDate()-1); return d.toISOString().slice(0,10); }
function challengePostingOpen(){ const p=currentPakistanParts(); const mins=p.hour*60+p.minute; return mins>=600 && mins<1440; }
function cycleStartForChallenge(challengeCreatedAt){ const d=new Date(new Intl.DateTimeFormat('en-US',{timeZone:TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(challengeCreatedAt))); if(Number.isNaN(d.getTime())) return null; const p=new Intl.DateTimeFormat('en-US',{timeZone:TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(new Date(challengeCreatedAt)); const o={}; for(const x of p)o[x.type]=x.value; const local=new Date(Date.UTC(Number(o.year),Number(o.month)-1,Number(o.day),Number(o.hour)%24,Number(o.minute))); if(Number(o.hour)<10)local.setUTCDate(local.getUTCDate()-1); return local.toISOString().slice(0,10); }

function openView(name){
  state.view=name;
  $('public-landing').style.display = name==='public' || name==='register' ? 'grid' : 'none';
  $('public-view').classList.toggle('hidden',name!=='public');
  $('register-view').classList.toggle('hidden',name!=='register');
  $('member-dashboard').style.display = name==='member' ? 'block' : 'none';
  $('admin-page').style.display = name==='admin' ? 'block' : 'none';
  $('moderator-page').style.display = name==='moderator' ? 'block' : 'none';
  closeDrawer({silent:true});
  syncMenuButton();
  window.scrollTo({top:0,behavior:'smooth'});
}

function memberDashboardAllowed(){
  return Boolean(state.guest) || Boolean(state.user && state.guild && state.guild.approval_status==='approved');
}

function setMemberAccessGate(){
  const gate=$('member-access-gate');
  const allowed=memberDashboardAllowed();

  if(gate){
    gate.classList.toggle('hidden',allowed);
    const status=$('member-access-gate-status');
    if(status){
      if(!state.user) status.textContent='LOGIN REQUIRED';
      else if(!state.guild) status.textContent='NO PLAYER REGISTRATION FOUND';
      else if(state.guild.approval_status!=='approved') status.textContent='WAITING FOR ADMIN APPROVAL';
      else if(state.guild.is_banned || (state.guild.ban_until && new Date(state.guild.ban_until)>new Date())) status.textContent='PLAYER CURRENTLY BANNED';
      else status.textContent='MEMBER ACCESS';
    }
  }

  syncMenuButton();
  renderBanNotices();
  document.querySelectorAll('[data-member-section]').forEach(btn=>btn.classList.toggle('hidden',Boolean(state.guest)&&!GUEST_SECTIONS.includes(btn.dataset.memberSection)));

  document.querySelectorAll('.member-view').forEach(el=>{
    if(!allowed) el.classList.remove('active');
  });
}

function scrollActiveTabIntoView(selector){
  try{document.querySelector(selector)?.scrollIntoView({inline:'center',block:'nearest',behavior:'smooth'});}catch{}
}
function openMemberSection(name){
  closeModal();
  const allowed=Object.keys(MEMBER_SECTIONS);
  const section=state.guest?(GUEST_SECTIONS.includes(name)?name:'guild-profiles'):(allowed.includes(name)?name:'dashboard');

  if(!memberDashboardAllowed()){
    setMemberAccessGate();
    return;
  }

  document.querySelectorAll('.member-view').forEach(el=>el.classList.toggle('active',el.id===`member-section-${section}`));
  document.querySelectorAll('[data-member-section]').forEach(btn=>btn.classList.toggle('active',btn.dataset.memberSection===section));
  state.memberSection=section;
  document.body.dataset.section=section;
  window.gvgNotifySeen?.(section);
  const sectionTitle=$('member-section-title'); if(sectionTitle) sectionTitle.textContent=MEMBER_SECTIONS[section]||'';
  closeDrawer({silent:true});
  if(section==='challenges'){setChallengeView('live');loadSectionCached('member:challenges',loadLiveChallenges,15000);}
  if(section==='results') setResultView('live');
  if(section==='results') Promise.all([
    loadSectionCached('member:challenges',loadLiveChallenges,15000),
    loadSectionCached('member:guild-options',loadGuildOptions,30000),
    loadSectionCached('member:approved-results',loadApprovedResults,15000),
    loadSectionCached('member:my-results',loadMyResultSubmissions,15000)
  ]);
  if(section==='guess') guessOpen();
  if(section==='ranking') setRankingMode(state.rankingMode || 'current-week');
  if(section==='registered-guilds') loadSectionCached('member:registered-guilds',loadRegisteredGuilds,30000);
  if(section==='rules') loadRules();
  if((section==='challenges'||section==='results')&&state.user&&Date.now()-(state.guildFetchedAt||0)>60000) refreshBanState();
  if(section==='guild-profiles'){
    setGuildView('all');
    loadSectionCached('member:guild-profiles',loadPublicGuildProfiles,30000);
  }
  if(section==='name-change') loadSectionCached('member:name-change-status',loadMyGuildNameChangeStatus,15000);
  if(section==='hall-of-fame') loadSectionCached('member:hall-of-fame',loadHallOfFame,30000);
  if(section==='report') openReportSection();
  if(section==='dashboard') loadDashboard();
  if(section==='settings') loadSettings();
  window.scrollTo({top:0,behavior:'smooth'});
}


/* ===== persistent read cache (keeps repeat visits from downloading the same data again) ===== */
const GVG_CACHE_PREFIX='gvg-cache-v1:';
function cacheGet(key,maxAgeMs){try{const raw=localStorage.getItem(GVG_CACHE_PREFIX+key);if(!raw)return null;const o=JSON.parse(raw);if(!o||Date.now()-o.t>maxAgeMs)return null;return o.v;}catch{return null;}}
function cacheSet(key,value){try{localStorage.setItem(GVG_CACHE_PREFIX+key,JSON.stringify({t:Date.now(),v:value}));}catch{/* storage full or blocked: just skip caching */}}
function cacheClear(prefix=''){try{Object.keys(localStorage).filter(k=>k.startsWith(GVG_CACHE_PREFIX+prefix)).forEach(k=>localStorage.removeItem(k));}catch{}}

/* ===== Rules (three buttons, editable by the Admin) ===== */
const RULES_DEFAULT=[
 {key:'community',title:'COMMUNITY RULES',body:'- A player can post a maximum of 15 challenges per day, but can play (and submit results for) a maximum of 7 matches per day.\n- Right after you win a match, submit your result screenshot from the Results section.\n- A win earns +3 points and a loss costs -1 point.\n- Submitting old results (from a previous day) against new challenges is strictly not allowed.\n- One challenge can be played against one player only.'},
 {key:'match',title:'IN-GAME RULES',body:'- Roofing is not allowed.\n- Reviving is not allowed.\n- Two-tap is not allowed.\n- Zone packing is not allowed.\n- More than one match per day against the same player is not allowed.\n- IDs below level 30 are not allowed.\n- BO3 matches are not allowed.\n- An outsider player (not from the player) is not allowed.\n- PC is not allowed unless both players agree.\n- Abusive language is not allowed.\n- One player cannot play for two players.\n- Panel users are not allowed.\n- Both players must follow the information given in the challenge.\n- Making accusations without proof is not allowed.\nNOTE: Raise any complaint right after the match. Complaints made one day later will not be accepted.'},
 {key:'website',title:'WEBSITE INSTRUCTIONS',body:'- REGISTER: create your player account with your player name, contact number, email and password. Enter the verification code sent to your email and wait for Admin approval.\n- UID AND LOGO: you can add your Free Fire UID and a player logo while registering (optional) or later from Settings.\n- DASHBOARD: your player logo, week points, rank, match record, champion titles, badges, team roster and main rival are shown here.\n- POST A CHALLENGE: open Challenges > MY CHALLENGE, choose the match time, allowed weapons, PC mode, active skills and your Free Fire room ID and password, then post it. The room ID and password are never sent to the WhatsApp group.\n- CHALLENGE TIME: new challenges can be posted from 10:00 AM until 11:59 PM Pakistan time. At 12:00 AM no new challenge is allowed.\n- DAILY CYCLE: the day resets at 10:00 AM. An old challenge stays result-eligible until 9:59 AM of the next cycle.\n- ACCEPT A CHALLENGE: tap the link in the WhatsApp group (or open Challenges > LIVE CHALLENGES) and tap ACCEPT CHALLENGE. Only the player who accepts sees the Free Fire room ID, password and the WhatsApp number of the challenger. If the room details are wrong, contact the challenger on WhatsApp. Everybody else only sees who accepted. The player who posted the challenge also sees the Free Fire name and WhatsApp number of the player who accepted, so a player who accepts and does not play can be contacted.\n- RESULT TIME: submit the result right after the match from Results > MY RESULTS. Choose the challenge, enter winner, loser and score, and upload one clear screenshot. Only the two players of the accepted challenge may submit.\n- RESULT REVIEW: the Admin checks every result. An approved win earns +3 points and a loss costs -1 point.\n- LIVE RESULTS: Results > LIVE RESULTS shows the approved matches of this week. Use the SUN to SAT buttons to see each day.\n- WEEKLY RESET: the week runs from Sunday 10:00 AM to the next Sunday 10:00 AM (Pakistan time). Old result screenshots are cleared automatically every week; scores and points stay.\n- RANKING: Current Week, Week Highest Points and All Weeks rankings are available in the Ranking section.\n- SETTINGS: change your player logo, player name (needs Admin approval), UID, contact number, password and team list from Settings.\nNOTE: For any problem or suggestion contact the Admin on WhatsApp: +92 309 8970483'}
];
function rulesBodyHtml(body){
  return String(body||'').split(/\r?\n/).map(l=>l.trim()).filter(Boolean).map(line=>{
    const noteMatch=/^NOTE\s*:\s*(.*)$/i.exec(line);
    const text=noteMatch?noteMatch[1]:line.replace(/^[-•*]\s+/,'');
    const linked=escapeHtml(text).replace(/(\+\d[\d ]{8,16}\d)/g,m=>`<a class="rules-phone" href="https://wa.me/${m.replace(/\D/g,'')}" target="_blank" rel="noopener">${m}</a>`);
    return noteMatch?`<div class="rules-note"><b>NOTE</b>${linked}</div>`:`<div class="rules-li"><span>${linked}</span></div>`;
  }).join('');
}
/* The old ABOUT rule moved to the new ABOUT page. Three tabs are always shown, in this order. */
const RULE_TITLE_MAP={'COMMUNITY INSTRUCTIONS':'COMMUNITY RULES','IN-MATCH RULES':'IN-GAME RULES'};
function rulesForDisplay(list){
  const base=(Array.isArray(list)&&list.length?list:RULES_DEFAULT).filter(r=>r.key!=='about');
  const out=base.map(r=>({...r,title:RULE_TITLE_MAP[String(r.title||'').trim().toUpperCase()]||r.title}));
  if(!out.some(r=>r.key==='website')) out.push({...RULES_DEFAULT.find(r=>r.key==='website')});
  const order={community:0,match:1,website:2};
  return out.sort((x,y)=>(order[x.key]??9)-(order[y.key]??9));
}
function renderRulesTabs(){
  const tabs=$('rules-tabs'),body=$('rules-body'); if(!tabs||!body) return;
  const list=rulesForDisplay(state.rules);
  if(!list.some(r=>r.key===state.rulesTab)) state.rulesTab=list[0].key;
  tabs.innerHTML=list.map(r=>`<button type="button" class="rules-tab ${r.key===state.rulesTab?'active':''}" role="tab" aria-selected="${r.key===state.rulesTab}" data-rules-tab="${escapeHtml(r.key)}">${escapeHtml(r.title)}</button>`).join('');
  const cur=list.find(r=>r.key===state.rulesTab)||list[0];
  body.innerHTML=rulesBodyHtml(cur.body);
}
async function loadRules(force=false){
  let rules=force?null:cacheGet('rules',6*60*60*1000);
  if(!rules){
    try{const {data,error}=await db.rpc('get_gvg_rules');if(error)throw error;if(Array.isArray(data)&&data.length){rules=data;cacheSet('rules',rules);}}
    catch(error){console.warn('Rules could not be loaded; showing the built-in text:',error);}
  }
  state.rules=rules||RULES_DEFAULT; renderRulesTabs();
}
function renderRules(){ renderRulesTabs(); }
document.addEventListener('click',e=>{const t=e.target.closest?.('[data-rules-tab]');if(t){state.rulesTab=t.dataset.rulesTab;renderRulesTabs();}});

/* ----- Admin: Rules editor ----- */
async function loadAdminRules(){
  const box=$('rules-editor'); if(!box) return;
  let list=null;
  try{const {data,error}=await adminDb.rpc('get_gvg_rules');if(error)throw error;list=Array.isArray(data)?data:null;}
  catch(error){showStatus('rules-editor-status','error',`Could not load the rules: ${humanizeError(error)}`);}
  list=rulesForDisplay(list);
  box.innerHTML=list.map(r=>`<div class="rules-edit" data-rule-key="${escapeHtml(r.key)}"><label>BUTTON NAME<input type="text" maxlength="60" data-rule-title value="${escapeHtml(r.title)}" /></label><label>TEXT (one line = one bullet)<textarea data-rule-body maxlength="6000">${escapeHtml(r.body)}</textarea></label><div><button class="btn btn-primary btn-small" type="button" data-action="save-rule" data-key="${escapeHtml(r.key)}">SAVE THIS SECTION</button></div></div>`).join('');
}
document.addEventListener('click',async e=>{
  const b=e.target.closest?.('[data-action="save-rule"]'); if(!b) return;
  const wrap=b.closest('[data-rule-key]'); if(!wrap) return;
  clearStatus('rules-editor-status');
  try{
    b.disabled=true;
    const {error}=await adminDb.rpc('admin_save_gvg_rule',{p_key:wrap.dataset.ruleKey,p_title:wrap.querySelector('[data-rule-title]').value,p_body:wrap.querySelector('[data-rule-body]').value});
    if(error)throw error;
    cacheClear('rules');
    showStatus('rules-editor-status','ok','Saved. Players will see the new text the next time they open the Rules section.');
  }catch(error){showStatus('rules-editor-status','error',humanizeError(error));}
  finally{b.disabled=false;}
});

/* ===== v1.12: picture tiles for weapons, PC mode and skills =====
   The drawings below are ORIGINAL vector illustrations. To show real game pictures instead, upload files named
   desert / m1887 / m1887x / m1014 / woodpecker / pc_allow / pc_not_allow / alok / tatsuya / koda  (png, webp or jpg) into assets/FF/ -
   a picture found there automatically replaces the drawing. */
const FF_KEYS={'Desert':'desert','M1887':'m1887','M1887X':'m1887x','M1014':'m1014','Woodpecker':'woodpecker','DJ Alok':'alok','Tatsuya':'tatsuya','Koda':'koda'};
const FF_DEFS='<defs><linearGradient id="ffSteel" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e9eef3"/><stop offset=".45" stop-color="#9aa6b2"/><stop offset="1" stop-color="#46505b"/></linearGradient><linearGradient id="ffDark" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#5d6772"/><stop offset=".5" stop-color="#2b3138"/><stop offset="1" stop-color="#14171b"/></linearGradient><linearGradient id="ffWood" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#c98d4e"/><stop offset=".5" stop-color="#8a5526"/><stop offset="1" stop-color="#4d2c11"/></linearGradient><linearGradient id="ffGold" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff0b0"/><stop offset=".5" stop-color="#e0b23f"/><stop offset="1" stop-color="#8a6212"/></linearGradient><radialGradient id="ffGlow" cx=".5" cy=".4" r=".7"><stop offset="0" stop-color="#5dff6b" stop-opacity=".55"/><stop offset="1" stop-color="#5dff6b" stop-opacity="0"/></radialGradient></defs>';
const FF_ART={
  desert:`<svg viewBox="0 0 160 100" aria-hidden="true"><ellipse cx="80" cy="92" rx="62" ry="5" fill="#000" opacity=".35"/><path d="M104 62 118 66 113 96 94 96 98 62Z" fill="url(#ffDark)" stroke="#0b0d10" stroke-width="1.5"/><path d="M96 62h16l1 6H97Z" fill="#7b8794" opacity=".5"/><path d="M12 34h110c6 0 10 3 10 8v14c0 4-3 7-8 7H60l-8-13H12c-3 0-5-2-5-5V39c0-3 2-5 5-5Z" fill="url(#ffSteel)" stroke="#0b0d10" stroke-width="1.6"/><path d="M14 40h108" stroke="#fff" stroke-opacity=".55" stroke-width="1.6"/><rect x="26" y="45" width="34" height="5" rx="2" fill="#2b3138" opacity=".8"/><path d="M58 63h30c5 0 7 4 4 8-3 3-6 3-10 3H66c-6 0-10-3-8-11Z" fill="none" stroke="#0b0d10" stroke-width="3"/><path d="M130 38h12v8h-12Z" fill="#2b3138"/><circle cx="21" cy="36" r="2" fill="#0b0d10"/></svg>`,
  m1887:`<svg viewBox="0 0 160 100" aria-hidden="true"><ellipse cx="80" cy="90" rx="66" ry="5" fill="#000" opacity=".35"/><path d="M6 52c0-6 3-10 9-10l34 2v22l-30 6c-8 1-13-4-13-10Z" fill="url(#ffWood)" stroke="#082a11" stroke-width="1.6"/><rect x="48" y="43" width="104" height="9" rx="4" fill="url(#ffSteel)" stroke="#0b0d10" stroke-width="1.4"/><rect x="48" y="55" width="86" height="7" rx="3" fill="url(#ffSteel)" stroke="#0b0d10" stroke-width="1.4"/><path d="M44 40h46l4 28H50l-6-6Z" fill="url(#ffDark)" stroke="#0b0d10" stroke-width="1.6"/><path d="M84 62c9 0 15 4 15 11s-6 10-14 10c-7 0-9-5-9-8" fill="none" stroke="url(#ffSteel)" stroke-width="3.4"/><path d="M92 54h30l6 4H96Z" fill="url(#ffWood)" stroke="#082a11" stroke-width="1.2"/><path d="M52 46h36" stroke="#fff" stroke-opacity=".45" stroke-width="1.4"/><circle cx="150" cy="47" r="2.4" fill="#0b0d10"/></svg>`,
  m1887x:`<svg viewBox="0 0 160 100" aria-hidden="true"><ellipse cx="80" cy="90" rx="66" ry="5" fill="#000" opacity=".35"/><path d="M6 52c0-6 3-10 9-10l34 2v22l-30 6c-8 1-13-4-13-10Z" fill="url(#ffGold)" stroke="#5a3d08" stroke-width="1.6"/><rect x="48" y="36" width="104" height="8" rx="4" fill="url(#ffSteel)" stroke="#0b0d10" stroke-width="1.4"/><rect x="48" y="46" width="104" height="8" rx="4" fill="url(#ffSteel)" stroke="#0b0d10" stroke-width="1.4"/><rect x="48" y="56" width="86" height="7" rx="3" fill="url(#ffSteel)" stroke="#0b0d10" stroke-width="1.4"/><path d="M44 34h46l4 34H50l-6-6Z" fill="url(#ffDark)" stroke="#0b0d10" stroke-width="1.6"/><path d="M84 64c9 0 15 4 15 11s-6 10-14 10c-7 0-9-5-9-8" fill="none" stroke="url(#ffGold)" stroke-width="3.4"/><path d="M92 56h30l6 4H96Z" fill="url(#ffGold)" stroke="#5a3d08" stroke-width="1.2"/><path d="M52 40h36" stroke="#fff" stroke-opacity=".5" stroke-width="1.4"/><circle cx="150" cy="40" r="2.2" fill="#0b0d10"/><circle cx="150" cy="50" r="2.2" fill="#0b0d10"/></svg>`,
  m1014:`<svg viewBox="0 0 160 100" aria-hidden="true"><ellipse cx="80" cy="90" rx="66" ry="5" fill="#000" opacity=".35"/><path d="M4 46c0-5 3-8 8-8h30v24H14c-6 0-10-4-10-9Z" fill="url(#ffDark)" stroke="#0b0d10" stroke-width="1.6"/><rect x="40" y="40" width="46" height="16" rx="4" fill="url(#ffDark)" stroke="#0b0d10" stroke-width="1.6"/><rect x="84" y="43" width="68" height="8" rx="4" fill="url(#ffSteel)" stroke="#0b0d10" stroke-width="1.4"/><rect x="84" y="53" width="56" height="6" rx="3" fill="url(#ffDark)" stroke="#0b0d10" stroke-width="1.3"/><path d="M52 56 58 82 72 82 70 56Z" fill="url(#ffDark)" stroke="#0b0d10" stroke-width="1.5"/><path d="M92 59h30l5 5H96Z" fill="url(#ffDark)" stroke="#0b0d10" stroke-width="1.2"/><path d="M44 43h38" stroke="#fff" stroke-opacity=".35" stroke-width="1.4"/><circle cx="150" cy="47" r="2.4" fill="#0b0d10"/></svg>`,
  woodpecker:`<svg viewBox="0 0 160 100" aria-hidden="true"><ellipse cx="80" cy="90" rx="68" ry="5" fill="#000" opacity=".35"/><path d="M4 50c0-5 3-8 8-8h28v22H14c-6 0-10-6-10-14Z" fill="url(#ffWood)" stroke="#082a11" stroke-width="1.6"/><rect x="38" y="42" width="52" height="14" rx="3" fill="url(#ffDark)" stroke="#0b0d10" stroke-width="1.6"/><rect x="88" y="46" width="64" height="6" rx="3" fill="url(#ffSteel)" stroke="#0b0d10" stroke-width="1.3"/><path d="M90 52h34l4 6H92Z" fill="url(#ffWood)" stroke="#082a11" stroke-width="1.2"/><rect x="52" y="26" width="42" height="12" rx="6" fill="url(#ffDark)" stroke="#0b0d10" stroke-width="1.5"/><circle cx="56" cy="32" r="5" fill="#9ccfff" opacity=".85" stroke="#0b0d10" stroke-width="1.2"/><path d="M66 38v4M82 38v4" stroke="#0b0d10" stroke-width="2"/><path d="M58 56 62 76 74 76 72 56Z" fill="url(#ffWood)" stroke="#082a11" stroke-width="1.4"/><circle cx="154" cy="49" r="2.2" fill="#0b0d10"/></svg>`,
  alok:`<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="44" fill="url(#ffGlow)"/><circle cx="50" cy="50" r="38" fill="url(#ffDark)" stroke="url(#ffGold)" stroke-width="3.5"/><circle cx="50" cy="50" r="30" fill="none" stroke="#ffcf5a" stroke-opacity=".35" stroke-width="1.4" stroke-dasharray="3 4"/><path d="M33 56v-6a17 17 0 0 1 34 0v6" fill="none" stroke="url(#ffGold)" stroke-width="4.5" stroke-linecap="round"/><rect x="28" y="54" width="9" height="15" rx="4" fill="url(#ffGold)"/><rect x="63" y="54" width="9" height="15" rx="4" fill="url(#ffGold)"/><path d="M47 66V45l14-4v21" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/><circle cx="44" cy="66" r="3.6" fill="#fff"/><circle cx="58" cy="62" r="3.6" fill="#fff"/></svg>`,
  tatsuya:`<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="44" fill="url(#ffGlow)"/><circle cx="50" cy="50" r="38" fill="url(#ffDark)" stroke="#5dff6b" stroke-width="3.5"/><path d="M50 18 56 44 82 50 56 56 50 82 44 56 18 50 44 44Z" fill="url(#ffSteel)" stroke="#0b0d10" stroke-width="1.6"/><circle cx="50" cy="50" r="7" fill="#12c420" stroke="#0b0d10" stroke-width="1.6"/><path d="M26 74 74 26" stroke="#fff" stroke-opacity=".55" stroke-width="2"/></svg>`,
  koda:`<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="44" fill="url(#ffGlow)"/><path d="M50 10 84 29v42L50 90 16 71V29Z" fill="url(#ffDark)" stroke="url(#ffGold)" stroke-width="3.5" stroke-linejoin="round"/><path d="M50 22 74 36v28L50 78 26 64V36Z" fill="none" stroke="#ffcf5a" stroke-opacity=".35" stroke-width="1.4"/><path d="M38 32v36M38 50l24-18M44 46l20 22" stroke="url(#ffGold)" stroke-width="6" stroke-linecap="round" fill="none"/></svg>`,
  limited:`<svg viewBox="0 0 100 80" aria-hidden="true"><circle cx="50" cy="40" r="34" fill="url(#ffGlow)"/><rect x="8" y="10" width="84" height="60" rx="12" fill="url(#ffDark)" stroke="#5dff6b" stroke-width="3"/><rect x="18" y="33" width="64" height="14" rx="7" fill="#0b0d10" stroke="url(#ffSteel)" stroke-width="1.6"/><rect x="20" y="35" width="36" height="10" rx="5" fill="url(#ffGold)"/><path d="M68 25v30" stroke="#5dff6b" stroke-width="3.5" stroke-linecap="round"/></svg>`,
  unlimited:`<svg viewBox="0 0 100 80" aria-hidden="true"><circle cx="50" cy="40" r="34" fill="url(#ffGlow)"/><rect x="8" y="10" width="84" height="60" rx="12" fill="url(#ffDark)" stroke="url(#ffGold)" stroke-width="3"/><path d="M50 40C44 30 34 27 28 33c-6 7-1 18 9 16 6-1 10-5 13-9 3-4 7-8 13-9 10-2 15 9 9 16-6 6-16 3-22-7Z" fill="none" stroke="url(#ffGold)" stroke-width="5" stroke-linejoin="round" stroke-linecap="round"/></svg>`,
  pc:`<svg viewBox="0 0 100 80" aria-hidden="true"><ellipse cx="50" cy="74" rx="34" ry="4" fill="#000" opacity=".35"/><rect x="12" y="6" width="76" height="46" rx="5" fill="url(#ffDark)" stroke="#0b0d10" stroke-width="2"/><rect x="17" y="11" width="66" height="36" rx="2" fill="#0e1a26"/><path d="M17 11h66v14L17 36Z" fill="#9ccfff" opacity=".16"/><path d="M40 52h20l3 10H37Z" fill="url(#ffSteel)" stroke="#0b0d10" stroke-width="1.4"/><rect x="26" y="62" width="48" height="6" rx="3" fill="url(#ffSteel)" stroke="#0b0d10" stroke-width="1.4"/></svg>`
};
function ffPic(key){
  return `<span class="ff-pic"><span class="ff-art">${FF_ART[key]||FF_ART[String(key).startsWith('pc')?'pc':'']||''}</span><img class="ff-img" src="./assets/FF/${key}.png" alt="" loading="lazy" data-ff="${key}" data-i="0" onerror="ffImgFallback(this)" onload="this.parentNode.classList.add('has-img')" /></span>`;
}
window.ffImgFallback=function(img){
  const exts=['png','webp','jpg'];const i=Number(img.dataset.i||0)+1;
  if(i<exts.length){img.dataset.i=String(i);img.src=`./assets/FF/${img.dataset.ff}.${exts[i]}`;}else img.remove();
};
function ffTileInput(type,name,value,label){
  const key=FF_KEYS[value]||'';
  return `<label class="ff-tile"><input type="checkbox" name="${name}" value="${escapeHtml(value)}" />${ffPic(key)}<span class="ff-name">${escapeHtml(label||value)}</span><span class="ff-check" aria-hidden="true">✓</span></label>`;
}
function ensureFfDefs(){if(!document.getElementById('ff-defs'))document.body.insertAdjacentHTML('beforeend',`<svg id="ff-defs" width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">${FF_DEFS}</svg>`);}
function renderWeaponSkillChoices(){
  ensureFfDefs();
  const wg=$('weapon-grid'), sg=$('skill-grid'), pg=$('pc-grid');
  if(wg) wg.innerHTML=ALLOWED_WEAPONS.map(x=>ffTileInput('checkbox','weapons',x)).join('');
  if(sg) sg.innerHTML=ALLOWED_SKILLS.map(x=>ffTileInput('checkbox','skills',x)).join('');
  if(pg) pg.innerHTML=[['false','PC NOT ALLOW'],['true','PC ALLOW']].map(([v,l])=>`<button type="button" class="ff-tile ff-pc" data-pc="${v}">${ffPic(v==='true'?'pc_allow':'pc_not_allow')}<span class="ff-name">${l}</span><span class="ff-check" aria-hidden="true">✓</span></button>`).join('');
  const lg=$('limit-grid');
  if(lg) lg.innerHTML=[['limited','LIMITED'],['unlimited','UNLIMITED']].map(([v,l])=>`<button type="button" class="ff-tile ff-pc" data-limit="${v}">${ffPic(v)}<span class="ff-name">${l}</span><span class="ff-check" aria-hidden="true">✓</span></button>`).join('');
  const hg=$('hp-grid');
  if(hg) hg.innerHTML=[200,500].map(n=>`<button type="button" class="ff-tile ff-pc" data-hp="${n}">${hpPic(n)}<span class="ff-name">${n} HP</span><span class="ff-check" aria-hidden="true">\u2713</span></button>`).join('');
  syncFfTiles();
}
function hpPic(n){ // heart with the HP number (drawn here, no image file needed)
  return `<span class="ff-pic"><span class="ff-art"><svg viewBox="0 0 64 64" width="100%" height="100%" aria-hidden="true"><defs><linearGradient id="hpg${n}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#6bff78"/><stop offset="1" stop-color="#0b8a2a"/></linearGradient></defs><path d="M32 57C11 41 4 29 4 19.5 4 11.5 10 6 17.5 6 24 6 29 9.5 32 15 35 9.5 40 6 46.5 6 54 6 60 11.5 60 19.5 60 29 53 41 32 57Z" fill="url(#hpg${n})" stroke="#c2ffc6" stroke-width="2"/><text x="32" y="36" text-anchor="middle" font-family="Arial Black,Arial,sans-serif" font-weight="900" font-size="${n>=500?17:16}" fill="#04200d">${n}</text></svg></span></span>`;
}
function syncFfTiles(){
  document.querySelectorAll('#challenge-form .ff-tile input').forEach(i=>i.closest('.ff-tile')?.classList.toggle('selected',i.checked));
  const sel=$('challenge-pc-allowed');
  document.querySelectorAll('#pc-grid .ff-tile').forEach(t=>{const on=sel&&sel.value===t.dataset.pc;t.classList.toggle('selected',on);t.setAttribute('aria-pressed',on?'true':'false');});
  const lsel=$('challenge-limit-type');
  document.querySelectorAll('#limit-grid .ff-tile').forEach(t=>{const on=lsel&&lsel.value===t.dataset.limit;t.classList.toggle('selected',on);t.setAttribute('aria-pressed',on?'true':'false');});
  const hsel=$('challenge-hp');
  document.querySelectorAll('#hp-grid .ff-tile').forEach(t=>{const on=hsel&&hsel.value===t.dataset.hp;t.classList.toggle('selected',on);t.setAttribute('aria-pressed',on?'true':'false');});
}
document.addEventListener('click',e=>{
  const t=e.target.closest?.('#hp-grid .ff-tile'); if(!t) return;
  const sel=$('challenge-hp'); if(sel){sel.value=t.dataset.hp;sel.dispatchEvent(new Event('change',{bubbles:true}));}
  syncFfTiles();
});
document.addEventListener('change',e=>{if(e.target.closest?.('#challenge-form')) syncFfTiles();});
document.addEventListener('click',e=>{
  const t=e.target.closest?.('#pc-grid .ff-tile'); if(!t) return;
  const sel=$('challenge-pc-allowed'); if(sel){sel.value=t.dataset.pc;sel.dispatchEvent(new Event('change',{bubbles:true}));}
  syncFfTiles();
});
document.addEventListener('click',e=>{
  const t=e.target.closest?.('#limit-grid .ff-tile'); if(!t) return;
  const sel=$('challenge-limit-type'); if(sel){sel.value=t.dataset.limit;sel.dispatchEvent(new Event('change',{bubbles:true}));}
  syncFfTiles();
});
$('challenge-form')?.addEventListener('reset',()=>setTimeout(syncFfTiles,0));

function isPendingRegistrationSaved(){ try{return Boolean(localStorage.getItem('7th-universe-pending-registration-v2'));}catch{return false;} }
function savePendingRegistration(data){ try{ localStorage.setItem('7th-universe-pending-registration-v2',JSON.stringify(data)); }catch{} }
function readPendingRegistration(){ try{return JSON.parse(localStorage.getItem('7th-universe-pending-registration-v2')||'null');}catch{return null;} }
function clearPendingRegistration(){ try{localStorage.removeItem('7th-universe-pending-registration-v2');}catch{} }

function formatWeekLabel(value){
  try{return new Intl.DateTimeFormat('en-PK',{dateStyle:'medium',timeZone:TIME_ZONE}).format(new Date(value));}
  catch{return String(value||'');}
}


async function loadMyGuild(){
  if(!state.user){state.guild=null;return;}
  const {data,error}=await db.rpc('get_my_gvg_guild');
  if(error){ console.error(error); state.guild=null; return; }
  state.guild=Array.isArray(data)?(data[0]||null):data;
  state.guildFetchedAt=Date.now();
}

/* ===== Ban notice shown inside Challenges and Results (reason + live countdown, or APPEAL for a permanent ban) ===== */
function guildBanInfo(){
  const g=state.guild; if(!g) return null;
  const until=g.ban_until?new Date(g.ban_until):null;
  const active=Boolean(g.is_banned&&(!until||until>new Date()));
  if(!active) return null;
  return {permanent:!until,until,reason:String(g.ban_reason||'').trim()||'Rule violation'};
}
function banCardMarkup(info){
  const clock=info.permanent
    ? `<div class="ban-perm"><div class="ban-perm-label">PERMANENT BAN</div><button type="button" class="ban-appeal" data-action="ban-appeal">APPEAL</button></div>`
    : `<div class="ban-watch" aria-label="Time left until the ban ends"><div class="ban-watch-face"><small>UNBANNED IN</small><b class="ban-clock" data-until="${info.until.toISOString()}">--:--:--</b><em class="ban-days"></em></div></div>`;
  const when=info.permanent?'':`<div class="ban-when">Ban ends on ${escapeHtml(formatDateTime(info.until.toISOString()))} Pakistan time</div>`;
  return `<div class="ban-card"><div class="ban-icon" aria-hidden="true">⛔</div><div class="ban-text"><div class="ban-title">YOUR PLAYER IS BANNED</div><div class="ban-reason"><span>REASON</span>${escapeHtml(info.reason)}</div>${when}</div>${clock}</div>`;
}
let banClockTimer=null;
function tickBanClocks(){
  const clocks=document.querySelectorAll('.ban-clock');
  if(!clocks.length){clearInterval(banClockTimer);banClockTimer=null;return;}
  let expired=false;
  clocks.forEach(el=>{
    const ms=new Date(el.dataset.until).getTime()-Date.now();
    if(!(ms>0)){expired=true;return;}
    const t=Math.floor(ms/1000),d=Math.floor(t/86400),hh=Math.floor(t%86400/3600),mm=Math.floor(t%3600/60),ss=t%60;
    el.textContent=`${String(hh).padStart(2,'0')}:${String(mm).padStart(2,'0')}:${String(ss).padStart(2,'0')}`;
    const dd=el.parentNode.querySelector('.ban-days'); if(dd)dd.textContent=d>0?`${d} DAY${d>1?'S':''}`:'';
  });
  if(expired){clearInterval(banClockTimer);banClockTimer=null;refreshBanState();}
}
function renderBanNotices(){
  const info=guildBanInfo();
  ['challenges','results'].forEach(k=>{
    const slot=$('ban-slot-'+k),panel=$('member-section-'+k); if(!slot||!panel) return;
    panel.classList.toggle('is-banned',Boolean(info));
    slot.innerHTML=info?banCardMarkup(info):'';
  });
  if(info&&!info.permanent){tickBanClocks();clearInterval(banClockTimer);banClockTimer=setInterval(tickBanClocks,1000);}
}
async function refreshBanState(){
  try{await loadMyGuild();}catch{}
  await renderMemberIdentity();setMemberAccessGate();renderBanNotices();
}
document.addEventListener('click',e=>{
  const b=e.target.closest?.('[data-action="ban-appeal"]'); if(!b) return;
  /* The APPEAL button is clickable but intentionally does nothing yet. */
  b.classList.add('pressed');setTimeout(()=>b.classList.remove('pressed'),450);
});

function guildApproved(){ return Boolean(state.guild && state.guild.approval_status==='approved' && !state.guild.is_banned && (!state.guild.ban_until || new Date(state.guild.ban_until)<=new Date())); }

async function completePendingRegistration(){
  const pending=readPendingRegistration();
  if(!pending || !state.user) return;
  if(String(pending.email||'').trim().toLowerCase()!==String(state.user.email||'').trim().toLowerCase()) return;

  try{
    const {data,error}=await db.rpc('register_gvg_guild',{
      p_guild_name:pending.guild,
      p_contact:pending.contact
    });
    if(error) throw error;

    clearPendingRegistration();
    state.guild=Array.isArray(data)?(data[0]||null):data;
    // Normalize the registry row once after registration; later view rendering must not repeat this fetch.
    await loadMyGuild();
    await applyPendingProfile().catch(()=>{});
    showStatus('login-status','ok','Account confirmed and player registration has been submitted. Admin approval is required.');
  }catch(error){
    const message=String(error?.message||error||'').trim();

    /*
      A pending browser record must never keep retrying forever.
      If the account already owns a guild, or the registration is blocked,
      remove the stale pending request and let the leader see the real state.
    */
    if(/ALREADY_REGISTERED|DUPLICATE_REGISTRATION|contact number is already registered|contact.*already registered/i.test(message)){
      clearPendingRegistration();clearPendingProfile();
      await loadMyGuild();
    }

    showStatus('login-status','error',/DUPLICATE_REGISTRATION|contact number is already registered|contact.*already registered/i.test(message)
      ? 'Supabase still marks this contact number as registered. Since the player was removed, Admin must verify whether an old player/contact link remained in the database. Creating another email will not fix this check.'
      : humanizeError(error));
  }
}

/* ===== v38: mandatory email verification code at registration ===== */
const EMAIL_CODE_REQUIRED=true; // keep true: a guild can be registered only after the emailed code is entered
let verifyCtx=null;
let resendTimer=null;

async function registerGuildForCurrentUser(guild,contact){
  const {data:reg,error:regError}=await db.rpc('register_gvg_guild',{p_guild_name:guild,p_contact:contact});
  if(regError) throw regError;
  clearPendingRegistration();
  state.guild=Array.isArray(reg)?(reg[0]||null):reg;
  await loadMyGuild();
  await applyPendingProfile().catch(()=>{});
  clearSectionCache('member:');
  openView('member');
  await refreshMember({reloadGuild:false});
  syncRegisterNav();
}
function showRegisterStep(step){
  const verify=step==='verify';
  $('register-form')?.classList.toggle('hidden',verify);
  $('verify-form')?.classList.toggle('hidden',!verify);
  document.querySelector('#register-view .login-head')?.classList.toggle('hidden',verify);
  document.querySelector('#register-view .login-brand')?.classList.toggle('hidden',verify);
}
function startResendCooldown(seconds=60){
  clearInterval(resendTimer);
  const btn=$('verify-resend');
  let left=seconds;
  const tick=()=>{
    if(!btn) return;
    if(left<=0){clearInterval(resendTimer);btn.disabled=false;btn.textContent='RESEND CODE';return;}
    btn.disabled=true;btn.textContent=`RESEND CODE (${left}s)`;left-=1;
  };
  tick();
  resendTimer=setInterval(tick,1000);
}
function startEmailVerification({email,guild='',contact=''},{resent=false}={}){
  verifyCtx={email,guild,contact};
  const label=$('verify-email'); if(label) label.textContent=email;
  const input=$('verify-code'); if(input) input.value='';
  clearStatus('verify-status');
  openView('register');
  showRegisterStep('verify');
  startResendCooldown(60);
  showStatus('verify-status','info',resent?'A new code has been sent. Enter it below.':'Code sent. Enter it below to finish your registration.');
  input?.focus();
}
function leaveEmailVerification(){
  clearInterval(resendTimer);
  verifyCtx=null;
  showRegisterStep('form');
}
async function handleVerifySubmit(e){
  e.preventDefault();
  clearStatus('verify-status');
  const ctx=verifyCtx;
  if(!ctx){showRegisterStep('form');return;}
  const token=String($('verify-code')?.value||'').replace(/\D/g,'');
  if(token.length<6){showStatus('verify-status','error','Enter the full numeric code from your email.');return;}
  let user=null;
  try{
    setBusy('verify-submit',true,'VERIFY & REGISTER');
    const {data,error}=await db.auth.verifyOtp({email:ctx.email,token,type:'signup'});
    if(error) throw error;
    user=data?.user||data?.session?.user||null;
    if(!user) throw new Error('Verification finished but no session was returned. Please login with your email and password.');
  }catch(error){
    const msg=String(error?.message||error||'');
    showStatus('verify-status','error',/expired|invalid|token|otp/i.test(msg)?'That code is wrong or has expired. Check the newest email, or tap RESEND CODE.':humanizeError(error));
    setBusy('verify-submit',false,'VERIFY & REGISTER');
    return;
  }
  // The email is verified from here on. Only now is the guild registration submitted.
  try{
    state.user=user;
    clearSectionCache('member:');
    await loadMyGuild();
    const pending=readPendingRegistration();
    const samePending=pending&&String(pending.email||'').trim().toLowerCase()===ctx.email;
    const guild=ctx.guild||(samePending?pending.guild:'');
    const contact=ctx.contact||(samePending?pending.contact:'');
    leaveEmailVerification();
    if(!state.guild&&guild&&contact){
      await registerGuildForCurrentUser(guild,contact);
      showStatus('guild-auth-status','ok','Email verified. Your player is now pending admin approval.');
    }else{
      await enterMember({skipGuildReload:true});
    }
  }catch(error){
    showRegisterStep('form');
    showStatus('register-status','error','Your email is verified, but the player could not be registered: '+humanizeError(error));
  }finally{
    setBusy('verify-submit',false,'VERIFY & REGISTER');
  }
}
async function handleVerifyResend(){
  const ctx=verifyCtx;
  if(!ctx) return;
  clearStatus('verify-status');
  try{
    const {error}=await db.auth.resend({type:'signup',email:ctx.email,options:{captchaToken:await getCaptchaToken('resend')}});
    if(error) throw error;
    startResendCooldown(60);
    showStatus('verify-status','ok','A new code has been sent. Use the newest email only.');
  }catch(error){
    showStatus('verify-status','error',humanizeError(error));
  }
}

async function handleLogin(e){
  e.preventDefault();
  clearStatus('login-status');

  const email=$('login-email').value.trim().toLowerCase();
  const password=$('login-password').value;

  if(!email||!password){
    showStatus('login-status','error','Email and password are required.');
    return;
  }

  try{
    setBusy('login-form',true,'LOGIN TO 1V1');

    const {data,error}=await db.auth.signInWithPassword({email,password,options:{captchaToken:await getCaptchaToken('login')}});
    if(error) throw error;

    state.user=data.user;
    clearSectionCache('member:');
    await loadMyGuild();
    await completePendingRegistration();
    await enterMember({skipGuildReload:true});
  }catch(error){
    if(/email not confirmed|email_not_confirmed/i.test(String(error?.message||error?.code||error||''))){
      const pending=readPendingRegistration();
      const same=pending&&String(pending.email||'').trim().toLowerCase()===email;
      try{await db.auth.resend({type:'signup',email,options:{captchaToken:await getCaptchaToken('resend')}});}catch(resendError){console.warn('Could not resend the code:',resendError);}
      startEmailVerification({email,guild:same?pending.guild:'',contact:same?pending.contact:''},{resent:true});
    }else{
      showStatus('login-status','error',humanizeError(error));
    }
  }finally{
    setBusy('login-form',false,'LOGIN TO 1V1');
  }
}

async function handleRegister(e){
  e.preventDefault();
  clearStatus('register-status');

  const guild=$('register-guild').value.trim().replace(/\s+/g,' ');
  const contact=$('register-contact').value.trim();
  const email=$('register-email').value.trim().toLowerCase();
  const password=$('register-password').value;
  const passwordConfirm=$('register-password-confirm').value;

  if(guild&&!isSimpleGuildName(guild)){
    showStatus('register-status','error',SIMPLE_GUILD_NAME_MESSAGE);
    return;
  }

  if(!guild||!contact||!email||!password||!passwordConfirm){
    showStatus('register-status','error','Player name, contact, email, password and confirm password are required.');
    return;
  }

  if(password.length<8){
    showStatus('register-status','error','Password must be at least 8 characters.');
    return;
  }

  if(password!==passwordConfirm){
    showStatus('register-status','error','Passwords do not match.');
    return;
  }

  let optProfile={uid:'',file:null};
  try{optProfile=readRegisterOptionalFields();}catch(error){showStatus('register-status','error',error.message);return;}

  const registerWithCurrentUser = () => registerGuildForCurrentUser(guild,contact);

  try{
    setBusy('register-form',true,'CREATE ACCOUNT');
    await stashPendingProfile({email,uid:optProfile.uid,file:optProfile.file});

    /*
      Case 1: the browser already has a session for this exact email.
      If its guild was removed, loadMyGuild() returns null, so the same Auth
      account can immediately create a fresh guild_registry row.
    */
    const {data:sessionData}=await db.auth.getSession();
    const currentSession=sessionData?.session;

    if(currentSession?.user){
      const sessionEmail=String(currentSession.user.email||'').trim().toLowerCase();

      if(sessionEmail!==email){
        await db.auth.signOut();
        state.user=null;
        state.guild=null;
      }else{
        state.user=currentSession.user;
        await loadMyGuild();

        if(state.guild){
          showStatus('register-status','error','This account already has an active player registration. Login with that account or use a different player account.');
          return;
        }

        await registerWithCurrentUser();
        showStatus('guild-auth-status','ok','Player registered successfully. Your player is now pending admin approval.');
        return;
      }
    }

    /*
      Case 2: no matching session.
      Try the entered credentials first. If they work, reuse the existing
      Auth account. This is the normal path for a previously removed guild.
    */
    const loginResult=await db.auth.signInWithPassword({email,password,options:{captchaToken:await getCaptchaToken('register')}});

    if(!loginResult.error){
      state.user=loginResult.data.user;
      await loadMyGuild();

      if(state.guild){
        showStatus('register-status','error','This account already has an active player registration. Login with that account or use a different player account.');
        await db.auth.signOut();
        state.user=null;
        state.guild=null;
        return;
      }

      await registerWithCurrentUser();
      showStatus('guild-auth-status','ok','Player registered successfully. Your player is now pending admin approval.');
      return;
    }

    /*
      Case 3: credentials did not authenticate.
      Only now do we attempt signUp for a genuinely new account.
      If Supabase says the email already exists, show a clear Auth-account
      message — NEVER call it an already-registered guild.
    */
    const {data,error}=await db.auth.signUp({
      email,
      password,
      options:{data:{account_type:'guild'},captchaToken:await getCaptchaToken('register')}
    });

    if(error){
      const signupMessage=String(error?.message||error||'').trim();
      if(/already registered|user already exists|already been registered/i.test(signupMessage)){
        showStatus(
          'register-status',
          'error',
          'THIS EMAIL ALREADY HAS AN ACCOUNT. Login with the correct password, or use FORGOT PASSWORD. Your player is not marked as registered by this message.'
        );
        return;
      }
      throw error;
    }

    savePendingRegistration({guild,contact,email});

    if(data.session){
      // Supabase returned a session straight away, which means "Confirm email" is switched off on the server.
      if(EMAIL_CODE_REQUIRED){
        try{await db.auth.signOut();}catch{}
        state.user=null;
        state.guild=null;
        showStatus('register-status','error','Email verification is not switched on yet. Please contact the 7TH UNIVERSE admin.');
        return;
      }
      state.user=data.user;
      await registerWithCurrentUser();
      showStatus('guild-auth-status','ok','Player registered successfully. Your player is now pending admin approval.');
    }else{
      // The verification code has been emailed. The guild is registered only after the correct code is entered.
      startEmailVerification({email,guild,contact});
    }
  }catch(error){
    const message=String(error?.message||error||'').trim();

    if(/DUPLICATE_REGISTRATION|contact number is already registered|contact.*already registered/i.test(message)){
      clearPendingRegistration();
      showStatus('register-status','error','Supabase still marks this contact number as registered. Since the player was removed, Admin must verify whether an old player/contact link remained in the database. Creating another email will not fix this check.');
    }else if(/invalid login credentials/i.test(message)){
      showStatus(
        'register-status',
        'error',
        'We could not sign in with this password. If this email is already yours, use the correct password or FORGOT PASSWORD. Otherwise, check the email and try again.'
      );
    }else{
      showStatus('register-status','error',humanizeError(error));
    }
  }finally{
    setBusy('register-form',false,'CREATE ACCOUNT');
  }
}
async function handleForgot(){
  clearStatus('login-status');

  const email=$('login-email').value.trim().toLowerCase();
  if(!email){
    showStatus('login-status','error','Enter your account email first.');
    return;
  }

  try{
    setBusy('forgot-password',true,'SENDING...');
    const redirectTo=`${window.location.origin}${window.location.pathname}`;
    const {error}=await db.auth.resetPasswordForEmail(email,{redirectTo,captchaToken:await getCaptchaToken('login')});
    if(error) throw error;

    showStatus(
      'login-status',
      'ok',
      'Password reset email requested. Check your inbox and spam folder, then open the reset link.'
    );
  }catch(error){
    showStatus('login-status','error',humanizeError(error));
  }finally{
    setBusy('forgot-password',false,'FORGOT PASSWORD?');
  }
}

async function handleUpdatePassword(event){
  event.preventDefault();
  clearStatus('recovery-status');

  const password=$('recovery-password').value;
  const confirm=$('recovery-password-confirm').value;

  if(password.length<8){
    showStatus('recovery-status','error','Password must be at least 8 characters.');
    return;
  }

  if(password!==confirm){
    showStatus('recovery-status','error','Passwords do not match.');
    return;
  }

  try{
    const {error}=await db.auth.updateUser({password});
    if(error) throw error;

    showStatus(
      'recovery-status',
      'ok',
      'Password updated successfully. You can now login with your new password.'
    );

    setTimeout(async()=>{
      try{await db.auth.signOut();}catch{}
      $('password-recovery-backdrop')?.classList.remove('open');
      $('password-recovery-form')?.reset();
      openView('public');
    },1100);
  }catch(error){
    showStatus('recovery-status','error',humanizeError(error));
  }
}

async function renderMemberIdentity(){
  const info=$('member-identity'), badge=$('member-status-badge'); if(!info||!badge)return;
  if(state.guest){info.textContent=`GUEST VIEW • ${state.guest.guild_name} • READ ONLY`;badge.className='badge badge-gold';badge.textContent='GUEST';return;}
  if(!state.user){info.textContent='Not logged in';badge.className='badge badge-red';badge.textContent='LOGOUT';return;}
  const g=state.guild;
  if(!g){info.textContent=`${state.user.email} • No player registration yet`;badge.className='badge badge-gold';badge.textContent='NOT REGISTERED';return;}
  info.textContent=`${g.guild_name} • ${formatContact(g.contact)} • ${state.user.email}`;
  if(g.is_banned || (g.ban_until && new Date(g.ban_until)>new Date())){badge.className='badge badge-red';badge.textContent='BANNED';return;}
  badge.className=g.approval_status==='approved'?'badge badge-green':'badge badge-gold'; badge.textContent=String(g.approval_status||'').toUpperCase();
}

async function loadRegisteredGuilds(){
  const target=$('registered-guild-list');
  const countBadge=$('registered-guild-count');
  if(!target) return;
  target.innerHTML='<tr><td colspan="4">Loading registered players...</td></tr>';
  try{
    const {data,error}=await db.rpc('get_gvg_registered_guilds');
    if(error) throw error;
    state.registeredGuilds=Array.isArray(data)?data:[];
    state.registeredGuildsLoaded=true;
    if(countBadge) countBadge.textContent=`${state.registeredGuilds.length} PLAYERS`;
    target.innerHTML=state.registeredGuilds.length
      ? state.registeredGuilds.map((g,i)=>{
          const banned=Boolean(g.is_banned);
          const status=banned?'BANNED':String(g.approval_status||'').toUpperCase();
          const cls=banned?'registered-status-banned':g.approval_status==='approved'?'registered-status-approved':g.approval_status==='pending'?'registered-status-pending':'registered-status-rejected';
          return `<tr><td class="pos">${escapeHtml(g.rank_no||i+1)}</td><td><div class="registered-guild-name">${escapeHtml(g.guild_name)}</div></td><td class="registered-guild-leaders">${escapeHtml(g.leader_count||0)}</td><td><span class="registered-status ${cls}">${escapeHtml(status)}</span></td></tr>`;
        }).join('')
      : '<tr><td colspan="4">No registered players yet.</td></tr>';
  }catch(error){
    console.error('Registered player load failed:',error);
    target.innerHTML='<tr><td colspan="4">Could not load registered players.</td></tr>';
    if(countBadge) countBadge.textContent='ERROR';
  }
}

async function attachChallengeHp(){ // HP lives in its own small table column, so it is added to the list here (a failure only hides the HP chip)
  try{
    if(!state.challenges.length||window.__gvgNoHpRpc) return;
    const r=await db.rpc('get_gvg_challenge_hp');
    if(r.error){if(/could not find the function|does not exist|PGRST202|42883/i.test(String(r.error.message||r.error.code||r.error)))window.__gvgNoHpRpc=true;return;}
    const m=new Map((r.data||[]).map(x=>[String(x.challenge_id),x.hp_amount]));
    state.challenges.forEach(c=>{const v=m.get(String(c.id));if(v)c.hp_amount=v;});
  }catch{}
}
async function loadLiveChallenges(){
  try{
    let res=await db.rpc('get_gvg_live_challenges_v2');
    // Older database without the v2 function: fall back so the site keeps working until the SQL file is run.
    if(res.error&&/could not find the function|does not exist|PGRST202|42883/i.test(String(res.error.message||res.error.code||res.error))){
      res=await db.rpc('get_gvg_live_challenges');
    }
    if(res.error) throw res.error;
    state.challenges=res.data||[];
    await attachChallengeHp();
    await attachChallengeAccess();
    renderChallenges();
    fillResultChallenges();
    window.gvgNotifyLoaded?.('challenges');
  }catch(error){
    console.error(error);
    const msg='<div class="empty">Could not load live challenges.</div>';
    const a=$('live-challenge-list'),b=$('my-challenge-list');
    if(a) a.innerHTML=msg;
    if(b) b.innerHTML=msg;
  }
}

function challengeStatusLabel(status){
  if(status==='result_pending') return 'RESULT PENDING';
  if(status==='completed') return 'COMPLETED';
  if(status==='cancelled') return 'CANCELLED';
  return 'OPEN';
}

function isMyGuildName(name){
  return Boolean(state.guild?.guild_name)&&normalizeGuild(name)===normalizeGuild(state.guild.guild_name);
}
function challengeWhatsAppText(c){
  const me=state.guild?.guild_name||'my player';
  const weapons=(c.weapons||[]).join(', ')||'any';
  const pc=typeof c.pc_allowed==='boolean'?(c.pc_allowed?'PC allowed':'PC not allowed'):'';
  const skills=(c.active_skills||[]).length?(c.active_skills||[]).join(', '):'no active skills';
  return `Hello! I am the player of ${me} (7TH UNIVERSE 1V1). We accept your challenge ${c.challenge_code||''} at ${formatTime(c.match_time)}.\nWeapons: ${weapons}${pc?`\n${pc}`:''}${c.hp_amount?`\nHP: ${c.hp_amount}`:''}\nActive skills: ${skills}\nPlease confirm the match.`;
}
/* ===== v50: title frames (crowns / trophy) + title messages ===== */
var TT_LABELS=['','BRONZE','SILVER','GOLD','PLATINUM','DIAMOND'];
var TT_LIMITS=[0,50,100,150,200,300];
var TT_CROWN='<svg class="tt-cr" viewBox="0 0 24 16" aria-hidden="true" focusable="false"><path d="M2 15 1 3l6 5 5-7 5 7 6-5-1 12z"/></svg>';
/* Title text -> frame kind. Bronze..Diamond = t1..t5 (1..5 crowns). Any other title = champion (w = weekly, m = monthly, trophy). */
function ttKind(text){
  const t=String(text||'').trim(); if(!t) return null;
  const n=titleTierFromText(t);
  if(n) return {k:'t'+n,n};
  return {k:/MONTHLY/i.test(t)?'m':'w',n:0};
}
function ttFor(name){const info=state.badgeByGuild&&state.badgeByGuild.get(normalizeGuild(name||''));return ttKind(info&&info.title);}
function ttAttr(kd){return kd?` data-tt="${kd.k}"`:'';}
function ttTopHtml(kd){
  if(!kd) return '';
  return kd.n?`<span class="tt-top" aria-hidden="true">${TT_CROWN.repeat(kd.n)}</span><span class="tt-fl" aria-hidden="true"><i></i><i></i><i></i></span>`:'<span class="tt-top tt-cup" aria-hidden="true">&#127942;</span><span class="tt-gl" aria-hidden="true"><i></i><i></i><i></i></span>';
}
function ttSide(label,name,cls){const kd=ttFor(name);return `<div class="${cls}${kd?' has-tt':''}"${ttAttr(kd)}>${ttTopHtml(kd)}<small>${label}</small><strong>${escapeHtml(name)}</strong></div>`;}
function ttTeam(cls,name,tag){const kd=ttFor(name);return `<div class="team ${cls}${kd?' has-tt':''}"${ttAttr(kd)}>${ttTopHtml(kd)}<strong>${escapeHtml(name)}</strong><small>${tag}</small></div>`;}
/* Challenge / result cards need the title list. Load it once if the All Players page has not done it yet. */
var ttLoading=null;
function ttEnsure(){
  if(state.badgeByGuild||ttLoading) return;
  ttLoading=Promise.resolve(readRpc('get_gvg_badges_v2')).then(r=>{
    if(r&&!r.error&&r.data!=null){applyBadgeData(r.data);try{renderChallenges();}catch{}try{renderLiveResults();}catch{}}
  }).catch(()=>{}).finally(()=>{ttLoading=null;});
}

/* Title messages: a rank-title holder writes one short message per week; every player sees it once. */
var TM_SEEN_KEY='ovo-tmsg-seen';
function tmSeen(){try{const a=JSON.parse(localStorage.getItem(TM_SEEN_KEY)||'[]');return Array.isArray(a)?a:[];}catch{return [];}}
function tmMarkSeen(id){try{const a=tmSeen().filter(x=>x!==id);a.push(id);localStorage.setItem(TM_SEEN_KEY,JSON.stringify(a.slice(-80)));}catch{}}
var tmQueue=[],tmShowing=false,tmLastCheck=0;
async function tmCheck(force){
  if(tmShowing) return;
  const now=Date.now(); if(!force&&now-tmLastCheck<5*60*1000) return; tmLastCheck=now;
  try{
    const res=await readRpc('get_title_messages');
    if(!res||res.error||!Array.isArray(res.data)) return;
    const seen=new Set(tmSeen());
    const fresh=res.data.filter(m=>m&&m.id!=null&&!seen.has(m.id)).sort((a,b)=>a.id-b.id);
    if(!fresh.length) return;
    fresh.slice(0,-4).forEach(m=>tmMarkSeen(m.id));
    tmQueue=fresh.slice(-4); tmNext();
  }catch(error){console.warn('Title messages:',error);}
}
function tmNext(){
  const m=tmQueue.shift(); if(!m){tmShowing=false;return;}
  tmShowing=true; tmMarkSeen(m.id);
  const old=document.getElementById('tmsg-pop'); if(old) old.remove();
  const tier=Math.min(5,Math.max(1,Number(m.tier)||1)), kd={k:'t'+tier,n:tier}, blen=String(m.body||'').length;
  const el=document.createElement('div'); el.id='tmsg-pop'; el.className='tmsg-pop'; el.setAttribute('role','dialog'); el.setAttribute('aria-label','Message from a title holder');
  const logo=m.logo?`<img src="${escapeHtml(m.logo)}" alt="" />`:`<span class="tmsg-ini">${escapeHtml(String(m.name||'?').trim().charAt(0).toUpperCase())}</span>`;
  el.innerHTML=`<div class="tmsg-card" data-tt="${kd.k}">${ttTopHtml(kd)}<div class="tmsg-from"><span class="tmsg-av">${logo}</span><span class="tmsg-who"><b>${escapeHtml(m.name||'PLAYER')}</b><small>${TT_LABELS[tier]} TITLE HOLDER</small></span></div><div class="tmsg-box"><p class="${blen>200?'xl':blen>100?'l':blen>50?'m':''}">${escapeHtml(m.body||'')}</p></div><div class="tmsg-bar"><i></i></div><button type="button" class="tmsg-x">CLOSE</button></div>`;
  document.body.appendChild(el);
  const dur=Math.min(24000,5000+blen*70);
  let timer=0; const close=()=>{clearTimeout(timer);el.remove();setTimeout(tmNext,350);};
  el.querySelector('.tmsg-x').addEventListener('click',close);
  el.addEventListener('click',e=>{if(e.target===el)close();});
  try{el.querySelector('.tmsg-bar i').animate([{transform:'scaleX(1)'},{transform:'scaleX(0)'}],{duration:dur,fill:'forwards',easing:'linear'});}catch{}
  try{el.querySelector('.tmsg-card').animate([{opacity:0,transform:'translateY(14px) scale(.96)'},{opacity:1,transform:'none'}],{duration:260,easing:'ease-out'});}catch{}
  timer=setTimeout(close,dur);
}
async function loadTitleMessageCard(){
  const box=$('tmsg-body'); if(!box||!state.user||!state.guild) return;
  try{
    const {data,error}=await db.rpc('get_my_title_message_info');
    if(error) throw error;
    renderTitleMessageCard((Array.isArray(data)?data[0]:data)||{});
  }catch(error){
    console.warn('Title message card:',error);
    box.innerHTML='<div class="empty">Title messages are not available yet.</div>';
  }
}
function renderTitleMessageCard(d){
  const box=$('tmsg-body'),badge=$('tmsg-badge'); if(!box) return;
  const tier=Math.min(5,Math.max(0,Number(d.tier)||0)), limit=TT_LIMITS[tier]||0;
  const ladder=`<div class="tmsg-ladder">${[1,2,3,4,5].map(n=>`<span data-tt="t${n}" class="${n<=tier?'got':''}"><b>${TT_LABELS[n]}</b><em>${TT_LIMITS[n]}</em></span>`).join('')}</div>`;
  if(badge) badge.textContent=tier?`${TT_LABELS[tier]} \u2022 ${limit} LETTERS`:'LOCKED';
  if(!tier){box.innerHTML=`<div class="hint">Earn a rank title (finish all 20 Bronze badges) to send one short message that every player sees. Higher titles allow longer messages.</div>${ladder}`;return;}
  if(d.sent){box.innerHTML=`<div class="tmsg-sent"><small>SENT THIS WEEK</small><p>${escapeHtml(d.last_body||'')}</p></div><div class="hint">Every player sees it once. Your next message opens on Sunday at 10:00 AM (Pakistan time).</div>${ladder}`;return;}
  box.innerHTML=`<form id="tmsg-form" novalidate><label class="tmsg-label">YOUR MESSAGE &bull; MAX ${limit} LETTERS<textarea id="tmsg-text" rows="3" maxlength="${limit}" placeholder="Write something short..." autocomplete="off"></textarea></label><div class="tmsg-count" id="tmsg-count">0/${limit}</div><div class="split-actions"><button id="tmsg-send" class="btn btn-primary" type="submit">SEND TO EVERYONE</button></div><div id="tmsg-status" class="status"></div></form><div class="hint">Shown once to every player with your name and logo, then it closes by itself. One message per week. No links or phone numbers.</div>${ladder}`;
}
document.addEventListener('input',e=>{if(e.target&&e.target.id==='tmsg-text'){const c=$('tmsg-count');if(c)c.textContent=`${[...e.target.value].length}/${e.target.maxLength}`;}});
document.addEventListener('submit',async e=>{
  if(!e.target||e.target.id!=='tmsg-form') return;
  e.preventDefault(); clearStatus('tmsg-status');
  const text=String($('tmsg-text')?.value||'').replace(/\s+/g,' ').trim();
  if(!text) return showStatus('tmsg-status','error','Write your message first.');
  if(!await appConfirm(`Send this message to every player?\n\n"${text}"\n\nEveryone sees it once. You can send only one message per week.`,{title:'Send message',confirmText:'SEND'})) return;
  try{
    setBusy('tmsg-send',true,'SENDING');
    const {error}=await db.rpc('submit_title_message',{p_text:text});
    if(error) throw error;
    await loadTitleMessageCard();
    showStatus('tmsg-status','ok','Message sent. Everyone will see it once.');
    setTimeout(()=>tmCheck(true),800);
  }catch(error){showStatus('tmsg-status','error',humanizeError(error));}
  finally{setBusy('tmsg-send',false,'SEND TO EVERYONE');}
});
(function(){
  const boot=()=>{setTimeout(()=>tmCheck(true),3500);document.addEventListener('visibilitychange',()=>{if(!document.hidden)tmCheck(false);});};
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',boot);else boot();
})();

/* ===== v51: GUESS NUMBER (one game a day, +1 ranking point, slot cards, Top 10 + Today) ===== */
var GN={st:null,input:'',pick:0,busy:false,tab:'',scope:'week',fetchedAt:0,tickId:0,shakeId:0,spinId:0};
var GN_RANGES={100:5,500:8,1000:10};
var GN_REWARD=1;   /* the real value comes from the database (gn_reward) with every game state */
function gnPts(){return `${GN_REWARD} ranking point${GN_REWARD===1?'':'s'}`;}
var GN_LEVEL={100:['EASY','easy'],500:['MEDIUM','med'],1000:['HARD','hard']};
var gnCtx=null;
function gnSoundOn(){try{return localStorage.getItem('gvg-sound-v1')!=='off';}catch{return true;}}
function gnAudio(){
  if(!gnCtx){const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return null;try{gnCtx=new AC();}catch{return null;}}
  if(gnCtx.state==='suspended'){try{gnCtx.resume();}catch{}}
  return gnCtx;
}
function gnSound(kind){
  if(!gnSoundOn()) return; const c=gnAudio(); if(!c) return; const t=c.currentTime;
  const tone=(f,s,d,type,v,to)=>{try{const o=c.createOscillator(),g=c.createGain();o.type=type||'sine';o.frequency.setValueAtTime(f,t+s);if(to)o.frequency.exponentialRampToValueAtTime(to,t+s+d);g.gain.setValueAtTime(0.0001,t+s);g.gain.exponentialRampToValueAtTime(v||.1,t+s+.02);g.gain.exponentialRampToValueAtTime(0.0001,t+s+d);o.connect(g);g.connect(c.destination);o.start(t+s);o.stop(t+s+d+.05);}catch{}};
  if(kind==='key') tone(660,0,.05,'square',.04);
  else if(kind==='start'){tone(440,0,.08,'square',.06);tone(660,.09,.12,'square',.06);}
  else if(kind==='spin') tone(300+Math.random()*500,0,.04,'square',.025);
  else if(kind==='wrong'){tone(190,0,.22,'sawtooth',.15,110);tone(150,.2,.3,'sawtooth',.15,80);}
  else if(kind==='win'){[523,659,784,1047].forEach((f,i)=>tone(f,i*.11,.22,'triangle',.13));tone(1319,.46,.5,'triangle',.13);}
  else if(kind==='lose'){[392,330,262,196].forEach((f,i)=>tone(f,i*.16,.3,'sawtooth',.11));}
}
function gnBuzz(p){try{if(navigator.vibrate)navigator.vibrate(p);}catch{}}
function gnReduced(){try{return matchMedia('(prefers-reduced-motion: reduce)').matches;}catch{return false;}}
function gnFmtTime(sec){sec=Math.max(0,Math.ceil(sec));const p=n=>String(n).padStart(2,'0');return `${p(Math.floor(sec/3600))}:${p(Math.floor(sec%3600/60))}:${p(sec%60)}`;}
function gnLeft(){const st=GN.st;if(!st)return 0;return Math.max(0,(Number(st.seconds_left)||0)-(Date.now()-GN.fetchedAt)/1000);}
function gnErr(error){const m=String(error&&error.message||error||'');if(/could not find the function|does not exist|schema cache|not found|404/i.test(m))return 'Guess Number is not available yet.';return humanizeError(error);}
/* what the player already knows: the secret is between lo and hi */
function gnBounds(hist,max){let lo=1,hi=max;(hist||[]).forEach(h=>{const n=Number(h.n);if(h.h==='low')lo=Math.max(lo,n+1);else if(h.h==='high')hi=Math.min(hi,n-1);});return {lo,hi};}
/* the big digit cards. mode: q = mystery, typed, hi / lo = last guess was too big / too small, win, reveal */
function gnSlots(value,len,mode){
  const s=String(value==null?'':value),pad=s.padStart(len,' ');
  return `<div class="gn-slots" id="gn-slots">${pad.split('').map(ch=>{
    if(mode==='q') return '<span class="gn-slot q">?</span>';
    return ch===' '?'<span class="gn-slot empty"></span>':`<span class="gn-slot ${mode}">${ch}</span>`;
  }).join('')}</div>`;
}
function gnHistHtml(list){return (list||[]).map((h,i)=>`<span class="gn-h ${h.h==='high'?'hi':h.h==='hit'?'hit':'lo'}">#${i+1} &middot; ${Number(h.n)} &middot; ${h.h==='high'?'&#9660; BIG':h.h==='hit'?'&#10004; RIGHT':'&#9650; SMALL'}</span>`).join('');}
function gnHintHtml(h,n){return h==='high'?`<b class="hi">&#9660; TOO BIG!</b><span>${Number(n)} is too high. Try a smaller number.</span>`:`<b class="lo">&#9650; TOO SMALL!</b><span>${Number(n)} is too low. Try a bigger number.</span>`;}
function gnBarHtml(max,used){return `<div class="gn-bar" aria-hidden="true">${Array.from({length:max},(_,i)=>`<i class="${i<used?'used':'on'}"></i>`).join('')}</div>`;}
function gnStatsHtml(stats){
  if(!stats||!Number(stats.plays)) return '';
  const plays=Number(stats.plays)||0,wins=Number(stats.wins)||0,streak=Number(stats.streak)||0;
  return `<div class="gn-stats">${streak>0?`<span class="hot"><b>&#128293; ${streak}</b><small>DAY STREAK</small></span>`:''}<span><b>${wins}</b><small>CORRECT</small></span><span><b>${plays?Math.round(wins*100/plays):0}%</b><small>WIN RATE</small></span></div>`;
}
function gnStartHtml(){
  const r=GN.pick;
  const cards=[100,500,1000].map(n=>`<button type="button" class="gn-range${r===n?' on':''}" data-gn-range="${n}"><span class="gn-rg">1 &ndash; ${n}</span><span class="gn-rc">${GN_RANGES[n]} CHANCES</span><span class="gn-lv ${GN_LEVEL[n][1]}">${GN_LEVEL[n][0]}</span></button>`).join('');
  return `<div class="gn-card"><div class="gn-lead">CHOOSE YOUR RANGE</div><div class="gn-ranges">${cards}</div><button type="button" class="gn-startbtn" data-gn-start ${r?'':'disabled'}>START GAME</button><div id="gn-status" class="status"></div>${gnStatsHtml(GN.st&&GN.st.stats)}<div class="gn-note">One game per player every day. A new day starts at 10:00 AM.<br>Correct guess = <b>+${gnPts()}</b>. Wrong = nothing. Bad luck, try next time!</div></div>`;
}
function gnPlayHtml(st){
  const max=Number(st.max_tries)||0,used=Number(st.tries)||0,range=Number(st.range_max)||0,len=String(range).length;
  const hist=st.history||[],last=hist[hist.length-1],b=gnBounds(hist,range);
  let slots,hint;
  if(GN.input){slots=gnSlots(GN.input,len,'typed');hint='<span class="gn-idle">Press GO to guess.</span>';}
  else if(last){slots=gnSlots(last.n,len,last.h==='high'?'hi':'lo');hint=gnHintHtml(last.h,last.n);}
  else{slots=gnSlots('',len,'q');hint='<span class="gn-idle">Type a number and press GO.</span>';}
  const keys=['1','2','3','4','5','6','7','8','9','del','0','go'].map(k=>k==='del'?'<button type="button" class="gn-key gn-del" data-gn-key="del" aria-label="Delete">&#9003;</button>':k==='go'?'<button type="button" class="gn-key gn-go" data-gn-go>GO</button>':`<button type="button" class="gn-key" data-gn-key="${k}">${k}</button>`).join('');
  return `<div class="gn-card"><div class="gn-meta"><span class="gn-chip">SECRET NUMBER &middot; 1 &ndash; ${range}</span></div>${slots}<div class="gn-hint" id="gn-hint">${hint}</div>${hist.length?`<div class="gn-between">IT IS BETWEEN <b>${b.lo}</b> AND <b>${b.hi}</b></div>`:''}${gnBarHtml(max,used)}<div class="gn-left">${max-used} OF ${max} CHANCES LEFT</div><div class="gn-hist">${gnHistHtml(hist)}</div><div class="gn-pad">${keys}</div><div id="gn-status" class="status"></div></div>`;
}
function gnDoneHtml(st){
  const won=st.status==='won',len=String(Number(st.range_max)||100).length;
  return `<div class="gn-card gn-done ${won?'win':'lose'}"><div class="gn-banner">${won?'&#129395; YOU GOT IT!':'&#128517; BAD LUCK'}</div>${gnSlots(st.secret,len,won?'win':'reveal')}<div class="gn-sub">${won?`Found in <b>${Number(st.tries)}/${Number(st.max_tries)}</b> tries`:`The number was <b>${Number(st.secret)}</b>. Try next time!`}</div>${won?`<div class="gn-pts">+${GN_REWARD} POINT${GN_REWARD===1?'':'S'} ADDED TO YOUR RANKING &#128293;</div>`:''}${gnStatsHtml(st.stats)}<div class="gn-next"><small>NEXT GAME IN</small><b id="gn-timer">${gnFmtTime(gnLeft())}</b><small>A new day starts every morning at 10:00 AM</small></div><div class="gn-hist">${gnHistHtml(st.history)}</div></div>`;
}
function gnRender(){
  const box=$('gn-stage'); if(!box) return;
  const st=GN.st;
  if(!st) box.innerHTML='<div class="empty">Loading your game...</div>';
  else if(st.status==='none') box.innerHTML=gnStartHtml();
  else if(st.status==='playing') box.innerHTML=gnPlayHtml(st);
  else box.innerHTML=gnDoneHtml(st);
  gnTickStart();
}
function gnSet(d){GN.st=(Array.isArray(d)?d[0]:d)||null;GN.fetchedAt=Date.now();GN.input='';if(GN.st&&Number(GN.st.reward)>0)GN_REWARD=Number(GN.st.reward);const rt=$('gn-reward-txt');if(rt)rt.textContent=`+${gnPts()}`;gnRender();gnDotSync();}
function gnFail(error){const m=gnErr(error);if($('gn-status'))showStatus('gn-status','error',m);else{const box=$('gn-stage');if(box)box.innerHTML=`<div class="empty">${escapeHtml(m)}</div>`;}}
function gnAnim(el,frames,opt){try{if(el&&!gnReduced())el.animate(frames,opt);}catch{}}
function gnShake(id){gnAnim($(id),[{transform:'translateX(0)'},{transform:'translateX(-9px)'},{transform:'translateX(9px)'},{transform:'translateX(-6px)'},{transform:'translateX(6px)'},{transform:'translateX(0)'}],{duration:400});}
function gnPop(){document.querySelectorAll('#gn-slots .gn-slot').forEach((s,i)=>gnAnim(s,[{transform:'scale(1)'},{transform:'scale(1.22)'},{transform:'scale(1)'}],{duration:420,delay:i*90,easing:'ease-out'}));}
/* slot-machine spin while the answer is on its way */
function gnSpinStart(){
  gnSpinStop(); const slots=document.querySelectorAll('#gn-slots .gn-slot'); if(!slots.length||gnReduced()) return;
  GN.spinId=setInterval(()=>{slots.forEach(s=>{s.className='gn-slot spin';s.textContent=Math.floor(Math.random()*10);});gnSound('spin');},70);
}
function gnSpinStop(){if(GN.spinId){clearInterval(GN.spinId);GN.spinId=0;}}
function gnConfetti(){
  if(gnReduced()) return;
  const wrap=document.createElement('div'); wrap.className='gn-confetti'; wrap.setAttribute('aria-hidden','true');
  const em=['\u{1F973}','\u{1F389}','\u2728','\u{1F525}','\u{1F3C6}','\u2B50'],h=window.innerHeight||700;
  for(let i=0;i<26;i++){const s=document.createElement('span');s.textContent=em[i%em.length];s.style.left=Math.random()*94+'%';s.style.fontSize=(16+Math.random()*16)+'px';wrap.appendChild(s);
    try{s.animate([{transform:'translateY(-30px) rotate(0deg)',opacity:1},{transform:`translateY(${h+40}px) rotate(${(Math.random()*720-360)|0}deg)`,opacity:.9}],{duration:1900+Math.random()*1600,delay:Math.random()*500,easing:'ease-in',fill:'forwards'});}catch{}}
  document.body.appendChild(wrap); setTimeout(()=>wrap.remove(),4200);
}
async function gnLoad(){
  try{const {data,error}=await db.rpc('guess_get_state');if(error)throw error;gnSet(data);}
  catch(error){const box=$('gn-stage');if(box)box.innerHTML=`<div class="empty">${escapeHtml(gnErr(error))}</div>`;}
}
async function gnStart(){
  if(!GN.pick||GN.busy) return; GN.busy=true;
  try{const {data,error}=await db.rpc('guess_start',{p_range:GN.pick});if(error)throw error;gnSet(data);gnSound('start');gnAnim($('gn-slots'),[{opacity:0,transform:'translateY(10px)'},{opacity:1,transform:'none'}],{duration:300});}
  catch(error){gnFail(error);}finally{GN.busy=false;}
}
function gnKey(k){
  const st=GN.st; if(!st||st.status!=='playing'||GN.busy) return;
  const len=String(st.range_max).length;
  if(k==='del') GN.input=GN.input.slice(0,-1); else if(GN.input.length<len) GN.input=(GN.input==='0'?'':GN.input)+k;
  gnSound('key'); gnRender();
}
async function gnSubmit(){
  const st=GN.st; if(!st||st.status!=='playing'||GN.busy) return;
  const n=parseInt(GN.input,10),b=gnBounds(st.history,st.range_max);
  const bad=m=>{showStatus('gn-status','error',m);gnSound('wrong');gnBuzz([40,30,40]);gnShake('gn-slots');};
  if(!Number.isFinite(n)||n<1||n>st.range_max) return bad(`Enter a number from 1 to ${st.range_max}.`);
  if((st.history||[]).some(h=>Number(h.n)===n)) return bad('You already tried that number.');
  if(n<b.lo||n>b.hi) return bad(`You already know it is between ${b.lo} and ${b.hi}. No chance used.`);
  GN.busy=true; gnSpinStart();
  try{
    const [{data,error}]=await Promise.all([db.rpc('guess_try',{p_number:n}),new Promise(r=>setTimeout(r,450))]);
    gnSpinStop();
    if(error) throw error;
    const d=(Array.isArray(data)?data[0]:data)||{};
    gnSet(d);
    if(d.status==='won'){gnSound('win');gnBuzz([80,40,80,40,160]);gnPop();gnConfetti();}
    else if(d.status==='lost'){gnSound('lose');gnBuzz([200]);gnPop();}
    else{gnSound('wrong');gnBuzz([60,40,60]);gnShake('gn-slots');}
  }catch(error){gnSpinStop();gnRender();gnFail(error);gnSound('wrong');gnShake('gn-slots');}
  finally{GN.busy=false;}
}
function gnTickStart(){
  clearInterval(GN.tickId); GN.tickId=0;
  if(!GN.st||GN.st.status==='none'||GN.st.status==='playing') return;
  GN.tickId=setInterval(()=>{
    if(document.hidden||state.memberSection!=='guess') return;
    const left=gnLeft(),el=$('gn-timer'); if(el) el.textContent=gnFmtTime(left);
    if(left<=0){clearInterval(GN.tickId);GN.tickId=0;gnLoad();}
  },1000);
}
function gnTabsPaint(){document.querySelectorAll('.gn-tab').forEach(b=>{const on=b.dataset.gnTab===GN.tab;b.classList.toggle('on',on);b.setAttribute('aria-pressed',on?'true':'false');});}
function gnAvatar(r){return r.logo?`<span class="gn-av"><img src="${escapeHtml(r.logo)}" alt="" loading="lazy" /></span>`:`<span class="gn-av"><b>${escapeHtml(String(r.name||'?').trim().charAt(0).toUpperCase())}</b></span>`;}
function gnTopHtml(rows){
  const sc=`<span class="gn-scope"><button type="button" class="${GN.scope==='week'?'on':''}" data-gn-scope="week">THIS WEEK</button><button type="button" class="${GN.scope==='all'?'on':''}" data-gn-scope="all">ALL TIME</button></span>`;
  const head=`<div class="gn-ph"><b>&#127942; TOP 10 GUESSERS</b>${sc}</div>`;
  if(!rows.length) return head+'<div class="empty">No correct guesses yet. Be the first!</div>';
  const medal=['&#129351;','&#129352;','&#129353;'];
  return head+rows.map((r,i)=>`<div class="gn-row${i<3?' top'+(i+1):''}${isMyGuildName(r.name)?' me':''}"><span class="gn-rk">${i<3?medal[i]:i+1}</span>${gnAvatar(r)}<span class="gn-nm"><b>${escapeHtml(r.name)}</b><small>${Number(r.plays)||0} played &bull; ${Number(r.rate)||0}% correct</small></span><span class="gn-sc"><b>${Number(r.wins)||0}</b><small>CORRECT</small></span></div>`).join('');
}
function gnTodayHtml(d){
  const rows=Array.isArray(d.rows)?d.rows:[];
  const head=`<div class="gn-ph"><b>&#128203; TODAY</b><span class="gn-cnt"><i class="ok">${Number(d.won)||0} RIGHT</i><i class="no">${Number(d.lost)||0} WRONG</i></span></div>`;
  if(!rows.length) return head+'<div class="empty">Nobody has finished a game yet today.</div>';
  return head+rows.map(r=>{const won=r.status==='won';return `<div class="gn-row ${won?'right':'wrong'}${isMyGuildName(r.name)?' me':''}"><span class="gn-rk">${won?'&#10004;':'&#10006;'}</span>${gnAvatar(r)}<span class="gn-nm"><b>${escapeHtml(r.name)}</b><small>1 &ndash; ${Number(r.range_max)||0}</small></span><span class="gn-sc ${won?'ok':'no'}"><b>${won?`${Number(r.tries)}/${Number(r.max_tries)}`:'MISSED'}</b><small>${won?'TRIES':'BAD LUCK'}</small></span></div>`;}).join('');
}
async function gnTab(tab,refresh){
  const panel=$('gn-panel'); if(!panel) return;
  if(!refresh&&GN.tab===tab){GN.tab='';panel.hidden=true;gnTabsPaint();return;}
  GN.tab=tab; panel.hidden=false; gnTabsPaint();
  panel.innerHTML='<div class="empty">Loading...</div>';
  try{
    if(tab==='top'){const {data,error}=await db.rpc('guess_leaderboard',{p_scope:GN.scope});if(error)throw error;panel.innerHTML=gnTopHtml(Array.isArray(data)?data:[]);}
    else{const {data,error}=await db.rpc('guess_today');if(error)throw error;panel.innerHTML=gnTodayHtml((Array.isArray(data)?data[0]:data)||{});}
  }catch(error){panel.innerHTML=`<div class="empty">${escapeHtml(gnErr(error))}</div>`;}
}
/* The two buttons on the top right shake up and down for a moment every few seconds (short bursts, not a running animation). */
function gnShakeStart(){
  clearInterval(GN.shakeId); GN.shakeId=0;
  if(gnReduced()) return;
  const go=()=>{
    if(document.hidden||state.memberSection!=='guess') return;
    document.querySelectorAll('.gn-tab').forEach((b,i)=>gnAnim(b,[{transform:'translateY(0)'},{transform:'translateY(-4px)'},{transform:'translateY(3px)'},{transform:'translateY(-3px)'},{transform:'translateY(2px)'},{transform:'translateY(0)'}],{duration:520,delay:i*140,easing:'ease-in-out'}));
  };
  setTimeout(go,600); GN.shakeId=setInterval(go,3200);
}
/* green dot on the menu while today's game has not been played (and the section has not been opened today) */
function gnDay(){return new Date(Date.now()-5*3600*1000).toISOString().slice(0,10);}
function gnDotSync(){
  const st=GN.st,seenToday=(()=>{try{return localStorage.getItem('ovo-gn-seen')===gnDay();}catch{return false;}})();
  window.gnDot=Boolean(st&&st.status==='none'&&!seenToday&&state.view==='member'&&!state.guest);
  try{window.gvgNotifyPaint&&window.gvgNotifyPaint();}catch{}
}
async function gnCheckDot(){
  if(state.view!=='member'||state.guest||!state.user||!state.guild||document.hidden){if(window.gnDot){window.gnDot=false;try{window.gvgNotifyPaint&&window.gvgNotifyPaint();}catch{}}return;}
  try{const {data,error}=await db.rpc('guess_get_state');if(error)return;GN.st=(Array.isArray(data)?data[0]:data)||null;GN.fetchedAt=Date.now();gnDotSync();}catch{}
}
function guessOpen(){
  try{localStorage.setItem('ovo-gn-seen',gnDay());}catch{}
  window.gnDot=false;try{window.gvgNotifyPaint&&window.gvgNotifyPaint();}catch{}
  GN.tab=''; const p=$('gn-panel'); if(p) p.hidden=true; gnTabsPaint();
  gnShakeStart(); gnLoad();
}
document.addEventListener('click',e=>{
  const t=e.target&&e.target.closest?e.target.closest('[data-gn-range],[data-gn-start],[data-gn-key],[data-gn-go],[data-gn-tab],[data-gn-scope]'):null;
  if(!t) return;
  const d=t.dataset;
  if(d.gnRange){GN.pick=Number(d.gnRange);gnSound('key');gnRender();}
  else if('gnStart' in d){gnStart();}
  else if(d.gnKey){gnKey(d.gnKey);}
  else if('gnGo' in d){gnSubmit();}
  else if(d.gnTab){gnTab(d.gnTab);}
  else if(d.gnScope){GN.scope=d.gnScope;gnTab('top',true);}
});
document.addEventListener('keydown',e=>{
  if(state.memberSection!=='guess'||!GN.st||GN.st.status!=='playing'||e.ctrlKey||e.metaKey||e.altKey) return;
  const tag=(e.target&&e.target.tagName)||''; if(/INPUT|TEXTAREA|SELECT/.test(tag)) return;
  if(/^[0-9]$/.test(e.key)){e.preventDefault();gnKey(e.key);}
  else if(e.key==='Backspace'){e.preventDefault();gnKey('del');}
  else if(e.key==='Enter'){e.preventDefault();gnSubmit();}
});
setTimeout(gnCheckDot,6000); setInterval(gnCheckDot,10*60*1000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)setTimeout(gnCheckDot,1500);});

function challengeCardHtml(c){
  const status=String(c.status||'open'),open=status==='open',mine=isMyGuildName(c.guild_name);
  const weapons=c.weapons||[],skills=c.active_skills||[];
  const hasPc=typeof c.pc_allowed==='boolean';
  const wa=(!mine&&open)?waLink(c.contact_number,challengeWhatsAppText(c)):'';
  const accInfo=accessEnabled()?challengeAccess(c):null;
  const oppName=c.opponent_guild_name||accInfo?.accepted_by||'';
  const opponent=oppName?escapeHtml(oppName):'OPEN SLOT';
  const badgeCls=status==='open'?'badge-blue':status==='result_pending'?'badge-gold':'badge-green';
  let actions='';
  if(accessEnabled()) actions=challengeActionsHtml(c,{status,open,mine});
  else{
  if(wa) actions+=`<a class="wa-btn" href="${wa}" target="_blank" rel="noopener noreferrer" aria-label="Chat with ${escapeHtml(c.guild_name)} on WhatsApp">${WA_ICON}<span class="wa-txt"><b>CHAT ON WHATSAPP</b><small>${escapeHtml(formatContact(c.contact_number))}</small></span></a>`;
  else if(open&&!mine&&c.contact_number) actions+=`<span class="ch-contact">${escapeHtml(formatContact(c.contact_number))}</span>`;
  if(mine) actions+=`<span class="ch-note">YOUR CHALLENGE &bull; PLAYERS CONTACT YOU ON WHATSAPP</span>`;
  if(open) actions+=`<button class="btn btn-ghost btn-small" type="button" data-action="result-from-challenge" data-id="${escapeHtml(c.id)}">SUBMIT RESULT</button>`;
  else actions+=`<span class="ch-note">${status==='result_pending'?'RESULT UNDER ADMIN REVIEW':'RESULT COMPLETED'}</span>`;
  }
  return `<article class="challenge-card" data-state="${escapeHtml(status)}"${mine?' data-mine="1"':''}>
    <header class="ch-top"><span class="ch-code">${escapeHtml(c.challenge_code||'CHALLENGE')}</span><span class="badge ${badgeCls}">${escapeHtml(challengeStatusLabel(status))}</span></header>
    <div class="ch-versus">
      ${ttSide('CHALLENGER',c.guild_name,'ch-side')}
      <div class="ch-vs">VS</div>
      ${oppName?ttSide('OPPONENT',oppName,'ch-side ch-side-b'):'<div class="ch-side ch-side-b is-open"><small>OPPONENT</small><strong>OPEN SLOT</strong></div>'}
    </div>
    <dl class="ch-rules">
      <div class="ch-rule"><dt>MATCH TIME</dt><dd class="ch-time">${escapeHtml(formatTime(c.match_time))}</dd></div>
      ${hasPc?`<div class="ch-rule"><dt>PC MODE</dt><dd><span class="pc-chip ${c.pc_allowed?'is-allowed':'is-blocked'}">${c.pc_allowed?'PC ALLOWED':'PC NOT ALLOWED'}</span></dd></div>`:''}
      ${c.limit_type?`<div class="ch-rule"><dt>TYPE</dt><dd><span class="pc-chip ${c.limit_type==='unlimited'?'is-allowed':'is-blocked'}">${c.limit_type==='unlimited'?'UNLIMITED':'LIMITED'}</span></dd></div>`:''}
      ${c.hp_amount?`<div class="ch-rule"><dt>HP</dt><dd><span class="pc-chip is-allowed">${escapeHtml(c.hp_amount)} HP</span></dd></div>`:''}
      <div class="ch-rule ch-rule-wide"><dt>WEAPONS ALLOWED</dt><dd class="pill-wrap">${weapons.length?weapons.map(x=>`<span class="pill">${escapeHtml(x)}</span>`).join(''):'<span class="pill pill-muted">ANY</span>'}</dd></div>
      <div class="ch-rule ch-rule-wide"><dt>ACTIVE SKILLS</dt><dd class="pill-wrap">${skills.length?skills.map(x=>`<span class="pill pill-skill">${escapeHtml(x)}</span>`).join(''):'<span class="pill pill-muted">NO ACTIVE SKILLS</span>'}</dd></div>
    </dl>
    ${challengeRoomSectionHtml(c,{open,mine})}
    <footer class="ch-actions">${actions}</footer>
  </article>`;
}
function renderChallenges(){
  ttEnsure();
  const live=$('live-challenge-list'),mineBox=$('my-challenge-list');
  const rank={open:0,result_pending:1,completed:2};
  const all=[...state.challenges].sort((a,b)=>(rank[a.status]??3)-(rank[b.status]??3));
  const openCount=all.filter(c=>String(c.status||'open')==='open').length;
  const badge=$('live-challenge-count'); if(badge) badge.textContent=openCount?`${openCount} OPEN`:'NO OPEN';
  if(live) live.innerHTML=all.length?all.map(challengeCardHtml).join(''):'<div class="empty">No challenges are live right now. Post one from MY CHALLENGE.</div>';
  if(mineBox){
    const mine=all.filter(c=>isMyGuildName(c.guild_name));
    mineBox.innerHTML=mine.length?mine.map(challengeCardHtml).join(''):'<div class="empty">You have not posted a challenge in the current daily cycle.</div>';
  }
}
function setChallengeView(view){
  const mine=view==='mine';
  state.challengeView=mine?'mine':'live';
  $('challenge-view-live')?.classList.toggle('hidden',mine);
  $('challenge-view-mine')?.classList.toggle('hidden',!mine);
  document.querySelectorAll('[data-challenge-view]').forEach(b=>{const on=b.dataset.challengeView===state.challengeView;b.classList.toggle('active',on);b.setAttribute('aria-selected',on?'true':'false');});
}
function setResultView(view){
  const mine=view==='mine';
  state.resultView=mine?'mine':'live';
  $('result-view-live')?.classList.toggle('hidden',mine);
  $('result-view-mine')?.classList.toggle('hidden',!mine);
  document.querySelectorAll('[data-result-view]').forEach(b=>{const on=b.dataset.resultView===state.resultView;b.classList.toggle('active',on);b.setAttribute('aria-selected',on?'true':'false');});
}

let guildSearchSerial = 0;

async function searchGuildSuggestions(query){
  const q=String(query||'').trim();
  // Start live guild lookup after the first two typed characters.
  if(q.length < 2) return [];
  const serial=++guildSearchSerial;
  const localMatches=()=>getResultGuildNames().filter(name=>normalizeGuild(name).includes(normalizeGuild(q)));
  let remoteNames=[];
  try{
    const {data,error}=await db.rpc('search_gvg_guilds',{p_query:q});
    if(error) throw error;
    remoteNames=(data||[]).map(row=>String(row.guild_name||'').trim()).filter(Boolean);
  }catch(error){
    console.error('Player autocomplete search failed; using cached player sources:',error);
  }
  if(serial!==guildSearchSerial) return [];
  const unique=new Map();
  // Prefer the backend's ordering, then add matching names from the already-loaded directory/profile/results cache.
  [...remoteNames,...localMatches()].forEach(name=>{
    const clean=String(name||'').trim();
    const key=normalizeGuild(clean);
    if(key&&!unique.has(key))unique.set(key,clean);
  });
  return [...unique.values()].sort((a,b)=>{
    const aa=normalizeGuild(a),bb=normalizeGuild(b),needle=normalizeGuild(q);
    const aStarts=aa.startsWith(needle)?0:1,bStarts=bb.startsWith(needle)?0:1;
    return aStarts-bStarts||aa.localeCompare(bb);
  }).slice(0,10);
}
async function loadGuildOptions(){
  const registryPromise=state.registeredGuildsLoaded
    ? Promise.resolve({data:state.registeredGuilds,error:null})
    : Promise.resolve(db.rpc('get_gvg_registered_guilds')).catch(error=>({data:null,error}));
  const [optionsResult,registryResult]=await Promise.all([
    Promise.resolve(db.rpc('get_gvg_guild_options')).catch(error=>({data:null,error})),
    registryPromise
  ]);
  if(optionsResult.error){
    console.error('Player options load failed:',optionsResult.error);
    state.guildOptions=[];
  }else state.guildOptions=Array.isArray(optionsResult.data)?optionsResult.data:[];
  if(!registryResult.error&&Array.isArray(registryResult.data)){state.registeredGuilds=registryResult.data;state.registeredGuildsLoaded=true;}
  fillResultGuilds();
}

function getResultGuildNames(){
  const names=[
    ...state.guildOptions.map(g=>g.guild_name),
    ...state.registeredGuilds.map(g=>g.guild_name),
    ...state.guildProfiles.map(g=>g.guild_name),
    ...state.guilds.map(g=>g.guild_name),
    ...state.moderatorGuilds.map(g=>g.guild_name),
    ...state.challenges.map(c=>c.guild_name),
    ...state.results.flatMap(r=>[r.winner_guild,r.loser_guild]),
    state.guild?.guild_name
  ];
  const seen=new Set();
  return names.map(x=>String(x||'').trim()).filter(x=>{
    const key=normalizeGuild(x);
    if(!key||seen.has(key)) return false;
    seen.add(key); return true;
  }).sort((a,b)=>a.localeCompare(b));
}

function paintGuildSuggestions(list,names){
  if(!list) return;
  const clean=[...new Set((names||[]).map(x=>String(x||'').trim()).filter(Boolean))].slice(0,10);
  if(!clean.length){
    list.classList.remove('open');
    list.innerHTML='';
    return;
  }
  list.innerHTML=clean.map(name=>`<button class="autocomplete-item" type="button" data-suggestion-value="${escapeHtml(name)}">${escapeHtml(name)}</button>`).join('');
  list.classList.add('open');
}

function renderGuildSuggestions(input,list){
  if(!input||!list) return;
  const q=input.value.trim();
  if(q.length<2){
    list.classList.remove('open');
    list.innerHTML='';
    return;
  }
  clearTimeout(input._gvgSuggestTimer);
  input._gvgSuggestTimer=setTimeout(async()=>{
    const value=input.value.trim();
    if(!value) return;
    const names=await searchGuildSuggestions(value);
    if(input.value.trim()!==value) return;
    paintGuildSuggestions(list,names);
  },80);
}

function setupGuildAutocomplete(inputId,listId){
  const input=$(inputId),list=$(listId);
  if(!input||!list||input.dataset.autocompleteReady==='1') return;
  input.dataset.autocompleteReady='1';
  input.addEventListener('input',()=>renderGuildSuggestions(input,list));
  input.addEventListener('focus',()=>renderGuildSuggestions(input,list));
  list.addEventListener('pointerdown',e=>{
    const item=e.target.closest('[data-suggestion-value]');
    if(!item) return;
    e.preventDefault();
    input.value=item.dataset.suggestionValue||'';
    list.classList.remove('open');
    list.innerHTML='';
  });
  document.addEventListener('pointerdown',e=>{
    if(!input.parentElement.contains(e.target)){
      list.classList.remove('open');
    }
  });
}

function fillResultChallenges(){
  const sel=$('result-challenge');
  if(!sel) return;

  const current=sel.value;
  const openChallenges=state.challenges.filter(c=>String(c.status||'open')==='open'&&canSubmitResultFor(c));

  sel.innerHTML=`<option value="">${openChallenges.length||!accessEnabled()?'Select an active challenge':'No accepted challenge yet - accept one first'}</option>`+
    openChallenges.map(c=>`<option value="${escapeHtml(c.id)}">${escapeHtml(c.guild_name)} • ${escapeHtml(formatTime(c.match_time))}</option>`).join('');

  if(openChallenges.some(c=>c.id===current)) sel.value=current;
}
function fillResultGuilds(){
  setupGuildAutocomplete('result-winner','result-winner-suggestions');
  setupGuildAutocomplete('result-loser','result-loser-suggestions');
}
function selectChallengeForResult(id){
  const c=state.challenges.find(x=>x.id===id);
  if(!c)return;
  if(!canSubmitResultFor(c))return;
  openMemberSection('results');
  setResultView('mine');
  const sel=$('result-challenge');
  if(sel)sel.value=id;
  const challenger=String(c.guild_name||'').trim();
  const winnerInput=$('result-winner');
  const loserInput=$('result-loser');
  if(winnerInput)winnerInput.value=challenger;
  if(loserInput)loserInput.value='';
  setTimeout(()=>$('result-form')?.scrollIntoView({behavior:'smooth',block:'center'}),120);
}

async function uploadResultImages(files){
  if(files.length!==1)throw new Error('Exactly 1 result proof image is required.');
  if(!state.user)throw new Error('LOGIN_REQUIRED: Login required.');
  const urls=[];
  for(const file of files){
    if(file.size>MAX_IMAGE_SIZE)throw new Error('Each image must be 5 MB or smaller.');
    if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('Only JPG, PNG and WEBP images are allowed.');
    const optimized=await compressImageForStorage(file,{maxDimension:1800,targetBytes:1200*1024,qualities:[0.86,0.80,0.74]});
    const ext=getUploadImageExtension(optimized);
    const path=`results/${state.user.id}/${crypto.randomUUID()}.${ext}`;
    const {error}=await db.storage.from(IMAGE_BUCKET).upload(path,optimized,{
      upsert:false,
      contentType:optimized.type||file.type,
      cacheControl:'31536000'
    });
    if(error)throw error;
    const {data}=db.storage.from(IMAGE_BUCKET).getPublicUrl(path);
    if(data?.publicUrl)urls.push(data.publicUrl);
  }
  return urls;
}

async function handleChallengeSubmit(e){
  e.preventDefault();clearStatus('challenge-status');if(!guildApproved())return showStatus('challenge-status','error','Your player is not approved or is currently banned.');if(!challengePostingOpen())return showStatus('challenge-status','error','New challenges are allowed from 10:00 AM until 11:59 PM Pakistan time. At 12:00 AM, challenges close.');
  const time=$('challenge-time').value; const weapons=[...document.querySelectorAll('input[name="weapons"]:checked')].map(x=>x.value); const skills=[...document.querySelectorAll('input[name="skills"]:checked')].map(x=>x.value); const pcAllowed=$('challenge-pc-allowed')?.value==='true'; const limitType=$('challenge-limit-type')?.value==='unlimited'?'unlimited':'limited'; const hp=$('challenge-hp')?.value==='500'?500:200; const roomId=($('challenge-room-id')?.value||'').trim(),roomPass=($('challenge-room-pass')?.value||'').trim();
  if(!time||!weapons.length){showStatus('challenge-status','error','Match time and at least one weapon are required.');return;}
  if(accessEnabled()){if(!OVO_ROOM_ID_RE.test(roomId)){showStatus('challenge-status','error','Enter your Free Fire Room ID (3 to 20 letters or numbers, no spaces).');return;}if(!OVO_ROOM_PASS_RE.test(roomPass)){showStatus('challenge-status','error','Enter your Free Fire Room password (1 to 20 characters, no spaces).');return;}}
  try{setBusy('challenge-submit',true);const base={p_challenge_time:time,p_weapons:weapons,p_active_skills:skills,p_pc_allowed:pcAllowed};let res=await db.rpc('submit_gvg_challenge',{...base,p_limit_type:limitType}),typeSaved=true;if(res.error&&/PGRST202|Could not find the function|schema cache/i.test(`${res.error.code||''} ${res.error.message||''}`)){res=await db.rpc('submit_gvg_challenge',base);typeSaved=false;}const {data,error}=res;if(error)throw error;let roomMsg='';if(accessEnabled())roomMsg=await saveRoomAfterPost(data,roomId,roomPass);let hpSaved=false;try{const hr=await db.rpc('set_my_challenge_hp',{p_challenge_code:data?.challenge_code,p_hp:hp});hpSaved=!hr.error&&hr.data===true;}catch{}window.gvgPlayTone?.('sentChallenge');showStatus('challenge-status','ok',`Challenge ${data?.challenge_code||''} posted successfully. PC: ${pcAllowed?'ALLOW':'NOT ALLOW'}. Type: ${limitType.toUpperCase()}${typeSaved?'':' (type not saved yet - database update pending)'}. HP: ${hp}${hpSaved?'':' (HP not saved yet - database update pending)'}.${roomMsg}`);$('challenge-form').reset();clearTimePicker();clearSectionCache('member:challenges');await loadLiveChallenges();markSectionLoaded('member:challenges');}catch(error){showStatus('challenge-status','error',humanizeError(error));window.gvgPlayTone?.('error');}finally{setBusy('challenge-submit',false,'POST CHALLENGE');}
}

async function handleResultSubmit(e){
  // V18.5: Results may be submitted at any time for an active challenge.
  e.preventDefault();clearStatus('result-status');if(!guildApproved())return showStatus('result-status','error','Your player is not approved or is currently banned.');
  const challengeId=$('result-challenge').value,winner=$('result-winner').value,loser=$('result-loser').value,score=$('result-score').value.trim();const files=[$('result-image-1').files[0]].filter(Boolean);
  if(!challengeId||!winner||!loser||!score)return showStatus('result-status','error','Challenge, winner, loser and score are required.');{const chosen=state.challenges.find(x=>String(x.id)===String(challengeId));if(chosen&&!canSubmitResultFor(chosen))return showStatus('result-status','error','Only the two players of an ACCEPTED challenge can submit its result.');} if(normalizeGuild(winner)===normalizeGuild(loser))return showStatus('result-status','error','Winner and loser must be different.');if(files.length!==1)return showStatus('result-status','error','Upload exactly one result proof image.');
  try{setBusy('result-submit',true);const urls=await uploadResultImages(files);
    // Upload exactly one proof file. The existing production RPC may enforce its legacy 2-slot array; repeat the same URL as a compatibility pointer, never upload a second image.
    const proofUrls=urls.length===1?[urls[0],urls[0]]:urls;
    const {error}=await db.rpc('submit_gvg_result',{p_challenge_id:challengeId,p_winner_guild:winner,p_loser_guild:loser,p_score:score,p_image_urls:proofUrls});if(error)throw error;window.gvgPlayTone?.('sentResult');showStatus('result-status','ok','Result submitted for admin approval.');$('result-form').reset();clearSectionCache('member:');await Promise.all([loadLiveChallenges(),loadApprovedResults(),loadMyResultSubmissions()]);markSectionLoaded('member:challenges');markSectionLoaded('member:approved-results');markSectionLoaded('member:my-results');}catch(error){showStatus('result-status','error',humanizeError(error));window.gvgPlayTone?.('error');}finally{setBusy('result-submit',false,'SUBMIT RESULT');}
}

async function loadMyResultSubmissions(){
  const target=$('my-result-list');
  if(!target) return;

  try{
    const {data,error}=await db.rpc('get_my_gvg_result_submissions');
    if(error) throw error;

    const rows=data||[];

    target.innerHTML=rows.length
      ? rows.map(r=>{
          const cls=r.status==='approved'?'status-approved':r.status==='pending'?'status-pending':'status-rejected';

          return `<div class="my-result-item">
            <div class="result-status-line">
              <div class="result-match">${escapeHtml(r.winner_guild)} <span class="muted">VS</span> ${escapeHtml(r.loser_guild)}</div>
              <span class="status-pill ${cls}">${escapeHtml(r.status)}</span>
            </div>
            <div class="result-meta">SCORE: ${escapeHtml(r.score)} • SUBMITTED: ${escapeHtml(formatDateTime(r.created_at))}</div>
            ${r.rejection_reason?`<div class="result-reason"><b>REJECTION:</b> ${escapeHtml(r.rejection_reason)}</div>`:''}
          </div>`;
        }).join('')
      : '<div class="empty">You have no result submissions yet.</div>';
  }catch(error){
    console.error(error);
    target.innerHTML='<div class="empty">Could not load your result submissions.</div>';
  }
}

async function loadApprovedResults(){
  const target=$('approved-result-list');
  try{
    let res=await db.rpc('get_gvg_week_results');
    let rows;
    if(res.error&&/could not find the function|does not exist|PGRST202|42883/i.test(String(res.error.message||res.error.code||res.error))){
      // Older database: use the general approved list and keep only this week on the device.
      res=await db.rpc('get_gvg_approved_results');
      if(res.error) throw res.error;
      const weekStart=gvgWeekStartMs();
      rows=(res.data||[]).filter(r=>Date.parse(r.created_at)>=weekStart).map(r=>({...r,day_idx:gvgDayIndex(r.created_at)}));
    }else{
      if(res.error) throw res.error;
      rows=(res.data||[]).map(r=>({...r,day_idx:Number.isInteger(r.day_idx)?r.day_idx:gvgDayIndex(r.created_at)}));
    }
    state.weekResults=rows;
    state.results=rows;
    if(state.resultDay<0||state.resultDay>6) state.resultDay=gvgDayIndex(Date.now());
    renderLiveResults();
    window.gvgNotifyLoaded?.('results');
  }catch(error){
    console.error(error);
    if(target) target.innerHTML='<div class="empty">Could not load live results.</div>';
  }
}
function setResultDay(index){
  state.resultDay=Math.max(0,Math.min(6,Number(index)||0));
  renderLiveResults();
}
function renderLiveResults(){
  ttEnsure();
  const target=$('approved-result-list');
  if(!target) return;
  const rows=state.weekResults||[],today=gvgDayIndex(Date.now());
  const counts=Array(7).fill(0);
  rows.forEach(r=>{if(r.day_idx>=0)counts[r.day_idx]+=1;});
  document.querySelectorAll('[data-result-day]').forEach(btn=>{
    const i=Number(btn.dataset.resultDay);
    btn.classList.toggle('active',i===state.resultDay);
    btn.classList.toggle('today',i===today);
    btn.classList.toggle('future',i>today);
    btn.setAttribute('aria-selected',i===state.resultDay?'true':'false');
    const em=btn.querySelector('em'); if(em) em.textContent=String(counts[i]);
  });
  const total=$('live-results-count'); if(total) total.textContent=`${rows.length} MATCH${rows.length===1?'':'ES'}`;
  const dayRows=rows.filter(r=>r.day_idx===state.resultDay);
  const title=$('result-day-title');
  if(title) title.innerHTML=`<b>${DAY_NAMES[state.resultDay]||''}</b><span>${dayRows.length} MATCH${dayRows.length===1?'':'ES'}${state.resultDay===today?' &bull; TODAY':''}</span>`;
  target.innerHTML=dayRows.length
    ? dayRows.map(r=>{const wk=ttFor(r.winner_guild);return `<div class="result-slot"${wk?` data-wtt="${wk.k}"`:''}><div class="result-teams">${ttTeam('win',r.winner_guild,'WIN')}<div class="vs">VS</div>${ttTeam('loss',r.loser_guild,'DEFEAT')}</div><div class="score-line">SCORE &bull; ${escapeHtml(r.score)}${r.created_at?` &bull; ${escapeHtml(formatClock(r.created_at))}`:''}</div></div>`;}).join('')
    : `<div class="empty">${state.resultDay>today?'This day has not started yet.':'No approved results for this day yet.'}</div>`;
}

async function rpcWithTimeout(name, rpcCall, timeoutMs=8000){
  return await Promise.race([
    rpcCall(),
    new Promise((_,reject)=>setTimeout(()=>reject(new Error(`${name} request timed out. Please refresh the page.`)),timeoutMs))
  ]);
}

function setRankingMode(mode){
  const allowed=['current-week','week-highest','all-weeks'];
  const selected=allowed.includes(mode)?mode:'current-week';
  state.rankingMode=selected;
  document.querySelectorAll('[data-ranking-mode]').forEach(button=>{
    const active=button.dataset.rankingMode===selected;
    button.classList.toggle('active',active);
    button.setAttribute('aria-selected',active?'true':'false');
  });
  document.querySelectorAll('.ranking-mode-panel').forEach(panel=>{
    const active=panel.id===`ranking-panel-${selected}`;
    panel.classList.toggle('active',active);
    panel.hidden=!active;
  });
  loadSectionCached(`member:ranking:${selected}`,()=>loadRanking(selected),15000);
}

function renderRankingTable(mode,rows){
  const targets={
    'current-week':{id:'ranking-current-week-table',cols:3},
    'week-highest':{id:'ranking-week-highest-table',cols:3},
    'all-weeks':{id:'ranking-all-weeks-table',cols:3}
  };
  const targetInfo=targets[mode];
  if(!targetInfo) return;
  const target=$(targetInfo.id);
  if(!target) return;
  if(!rows.length){
    const emptyText={
      'current-week':'No current-week ranking records yet.',
      'week-highest':'No historical weekly point records found yet.',
      'all-weeks':'No all-weeks point records found yet.'
    }[mode];
    target.innerHTML=`<tr><td colspan="${targetInfo.cols}">${emptyText}</td></tr>`;
    return;
  }
  const topRows=rows.slice(0,10),maxPts=Math.max(1,...topRows.map(r=>Number(r.points)||0));
  target.innerHTML=topRows.map((r,i)=>{
    const rank=Number.isFinite(Number(r.rank_no))?Number(r.rank_no):(i+1);
    const points=Number(r.points)||0;
    const pointClass=points<0?'pos-red':'pos-green';
    const w=points>0?Math.max(6,Math.round(points/maxPts*100)):0;
    return `<tr class="rk rk-${rank<=3?rank:'n'}"><td class="pos"><span class="rk-badge">${escapeHtml(rank)}</span></td><td><div class="rk-name">${rank===1?'<span class="rk-crown" aria-hidden="true">&#128081;</span>':''}<strong>${escapeHtml(r.guild_name)}</strong></div><i class="rk-bar"><b style="width:${w}%"></b></i></td><td class="pts ${pointClass}">${escapeHtml(points)}<small>PTS</small></td></tr>`;
  }).join('');
}

async function loadRanking(mode=state.rankingMode || 'current-week'){
  const configs={
    'current-week':{rpc:'get_gvg_current_week_top10',name:'Current week ranking'},
    'week-highest':{rpc:'get_gvg_week_highest_points_top10',name:'Week highest points'},
    'all-weeks':{rpc:'get_gvg_all_weeks_top10',name:'All weeks ranking'}
  };
  const selected=configs[mode]?mode:'current-week';
  const config=configs[selected];
  const targetIds={
    'current-week':'ranking-current-week-table',
    'week-highest':'ranking-week-highest-table',
    'all-weeks':'ranking-all-weeks-table'
  };
  const target=$(targetIds[selected]);
  if(target){
    const cols=3;
    target.innerHTML=`<tr><td colspan="${cols}">Loading ${escapeHtml(config.name.toLowerCase())}…</td></tr>`;
  }
  try{
    const {data,error}=await rpcWithTimeout(config.name,()=>db.rpc(config.rpc));
    if(error) throw error;
    const rows=Array.isArray(data)?data:[];
    state.rankingCache[selected]=rows;
    renderRankingTable(selected,rows);
  }catch(error){
    console.error(`${config.name} load failed:`,error);
    if(target){
      const cols=3;
      target.innerHTML=`<tr><td colspan="${cols}">${escapeHtml(humanizeError(error))}</td></tr>`;
    }
  }
}
function syncRegisterNav(){
  const registerButton=$('nav-register'),logoutButton=$('nav-logout');
  if(!registerButton||!logoutButton) return;
  logoutButton.textContent=state.guest?'EXIT GUEST':'LOGOUT';
  syncMenuButton();
  if(state.guest){
    logoutButton.classList.remove('hidden');registerButton.classList.add('hidden');
  }else if(state.user){
    logoutButton.classList.remove('hidden');
    /* A logged-in leader whose registry row was removed must still be able
       to open REGISTER and recreate the guild registration. */
    registerButton.classList.toggle('hidden',Boolean(state.guild));
  }else{
    logoutButton.classList.add('hidden');
    registerButton.classList.remove('hidden');
  }
}

async function enterMember({skipGuildReload=false}={}){
  openView('member');
  await refreshMember({reloadGuild:!skipGuildReload});
  if(memberDashboardAllowed()) openMemberSection('dashboard');
  else setMemberAccessGate();
  window.gvgBadgeKick?.();window.gvgNotifyKick?.();
  if(guildApproved())applyPendingProfile().catch(()=>{});
  openPendingChallengeLink().catch(error=>console.error('Challenge link failed:',error));
}
async function refreshMember({reloadGuild=true}={}){
  if(reloadGuild) await loadMyGuild();
  await renderMemberIdentity();
  // Do not prefetch hidden tabs on login. The selected tab loads its own data.
  setMemberAccessGate();
}
async function handleLogout(){cacheClear('rpc:');try{await db.auth.signOut();}catch{}state.guest=null;try{sessionStorage.removeItem('gvg_guest');}catch{}state.user=null;state.guild=null;openView('public');syncRegisterNav();$('login-password').value='';}

/* ------------------------- ADMIN ------------------------- */
async function isAdmin(){
  const {data,error}=await adminDb.rpc('is_gvg_admin'); if(error){console.error(error);return false;} return Boolean(data);
}
function setAdminPanel(loggedIn){
  $('admin-login-view')?.classList.toggle('hidden',!!loggedIn);
  $('admin-dashboard')?.classList.toggle('hidden',!loggedIn);
  syncMenuButton();
}
async function handleAdminLogin(e){
  e.preventDefault();
  clearStatus('admin-login-status');
  const email=$('admin-email')?.value.trim()||'';
  const password=$('admin-password')?.value||'';
  if(!email||!password){showStatus('admin-login-status','error','Admin email and password are required.');return;}
  showStatus('admin-login-status','info','Checking admin account…');
  setBusy('admin-login-submit',true,'LOGIN AS ADMIN');
  try{
    const {data,error}=await adminDb.auth.signInWithPassword({email,password,options:{captchaToken:await getCaptchaToken('admin')}});
    if(error)throw error;
    const ok=await isAdmin();
    if(!ok){
      await adminDb.auth.signOut();
      throw new Error('This account is not an active 7TH UNIVERSE admin.');
    }
    state.adminUser=data.user;
    state.adminOk=true;
    clearSectionCache('admin:');
    setAdminPanel(true);
    showStatus('admin-status','ok','Admin login successful.');
    openView('admin');
    openAdminSection('guilds');
    await refreshAdmin();
  }catch(error){
    setAdminPanel(false);
    showStatus('admin-login-status','error',humanizeError(error));
  }finally{
    setBusy('admin-login-submit',false,'LOGIN AS ADMIN');
  }
}
async function restoreAdmin(){
  const {data:{session}}=await adminDb.auth.getSession();
  if(!session){
    state.adminUser=null;
    state.adminOk=false;
    setAdminPanel(false);
    return;
  }
  state.adminUser=session.user;
  state.adminOk=await isAdmin();
  clearSectionCache('admin:');
  setAdminPanel(state.adminOk);
  if(state.adminOk){openView('admin');openAdminSection('guilds');await refreshAdmin();}
}
async function refreshAdmin(){
  if(!state.adminOk)return;
  $('admin-session-label').textContent=`${state.adminUser?.email||''} • Admin session active`;
  // Admin data is fetched only for the visible section via openAdminSection().
}
function guildStatusLabel(g){ if(g.is_banned || (g.ban_until&&new Date(g.ban_until)>new Date()))return 'BANNED'; return String(g.approval_status||'').toUpperCase(); }
function guildStatusClass(g){ if(g.is_banned || (g.ban_until&&new Date(g.ban_until)>new Date()))return 'status-banned'; if(g.approval_status==='approved')return 'status-approved'; if(g.approval_status==='pending')return 'status-pending'; return 'status-rejected'; }
function filteredGuilds(){const q=($('admin-guild-search').value||'').trim().toLowerCase();const rest=state.guilds.filter(g=>String(g.approval_status)!=='pending');   /* v46: waiting players show only in PLAYER REVIEW, never twice */
  if(!q)return rest;return rest.filter(g=>[g.guild_name,g.contact,g.approval_status,g.email_list].some(v=>String(v||'').toLowerCase().includes(q)));}
function guildMenu(g){return `<div class="menu-wrap"><button class="dots-btn" type="button" data-menu-button="${escapeHtml(g.id)}">⋮</button><div class="dots-menu" id="menu-${escapeHtml(g.id)}"><button type="button" data-action="guild-info" data-id="${escapeHtml(g.id)}">PLAYER INFO</button><button type="button" data-action="guild-edit" data-id="${escapeHtml(g.id)}">EDIT</button><button class="danger" type="button" data-action="guild-remove" data-id="${escapeHtml(g.id)}">REMOVE PLAYER</button></div></div>`;}
function pendingGuildRow(g){
  return `<tr class="pending-row"><td colspan="2"><div class="guild-row"><div class="guild-main"><strong>${escapeHtml(g.guild_name)}</strong><span>${escapeHtml(g.leader_count)} leader(s)</span></div><span class="status-pill ${guildStatusClass(g)}">${escapeHtml(guildStatusLabel(g))}</span>${guildMenu(g)}</div><div class="pending-actions"><button class="btn btn-green btn-small" type="button" data-action="player-approve" data-id="${escapeHtml(g.id)}">&#10003; APPROVE</button><button class="btn btn-red btn-small" type="button" data-action="player-reject" data-id="${escapeHtml(g.id)}">&#10005; REJECT</button></div></td></tr>`;
}
function renderGuildTable(targetId,rows,emptyText){
  const target=$(targetId);if(!target)return;
  const pending=targetId==='pending-guild-table';
  target.innerHTML=rows.length?rows.map(g=>pending?pendingGuildRow(g):`<tr><td><div class="guild-row"><div class="guild-main"><strong>${escapeHtml(g.guild_name)}</strong><span>${escapeHtml(g.leader_count)} leader(s)</span></div>${guildMenu(g)}</div></td><td><span class="status-pill ${guildStatusClass(g)}">${escapeHtml(guildStatusLabel(g))}</span></td></tr>`).join(''):`<tr><td colspan="2">${escapeHtml(emptyText||'No matching players.')}</td></tr>`;
}
/* v46: approve / reject a waiting player straight from the list, with a YES / NO question first */
async function adminQuickPlayerReview(guildId,approve){
  const g=findGuild(guildId);if(!g)return;
  const leaders=leaderArray(g);
  const target=leaders.find(l=>String(l.approval_status||'pending')==='pending')||leaders[0];
  if(!target)return showStatus('admin-status','error','This player has no linked account to review.');
  const yes=await appConfirm(approve?`Are you sure you want to approve this player?\n\n${g.guild_name}`:`Are you sure you want to reject this player?\n\n${g.guild_name}`,{title:approve?'Approve player':'Reject player',confirmText:'YES',cancelText:'NO',danger:!approve});
  if(!yes)return;
  return setLeaderApproval(target.id,approve?'approved':'rejected');
}
async function loadAdminGuilds(){
  try{const {data,error}=await adminDb.rpc('admin_get_guild_directory');if(error)throw error;state.guilds=data||[];const pending=state.guilds.filter(g=>String(g.approval_status)==='pending');renderGuildTable('pending-guild-table',pending,'No new players waiting for review.');renderGuildTable('all-guild-table',filteredGuilds());window.gvgStaffRecount?.('guilds');}catch(error){showStatus('admin-status','error',humanizeError(error));}
}
function leaderArray(g){ try{return Array.isArray(g.leaders)?g.leaders:(typeof g.leaders==='string'?JSON.parse(g.leaders):[]);}catch{return [];} }
function findGuild(id){return state.guilds.find(g=>g.id===id)||null;}
/* v41: overlays (modal, side menu) take one history entry, so the phone Back button closes them instead of leaving the page */
var overlayDepth=0,ignorePops=0;
function pushOverlay(){try{history.pushState({gvgOverlay:1},'');overlayDepth++;}catch{}}
function popOverlay(){if(overlayDepth>0){overlayDepth--;ignorePops++;try{history.back();}catch{ignorePops--;}}}
function hideModal(){$('modal-backdrop').classList.remove('open');$('modal').innerHTML='';$('modal').classList.remove('hof-detail-modal');}
function openModal(html, extraClass=''){const modal=$('modal'),was=$('modal-backdrop').classList.contains('open');modal.classList.remove('hof-detail-modal');if(extraClass)modal.classList.add(extraClass);modal.innerHTML=html;modal.scrollTop=0;$('modal-backdrop').classList.add('open');if(!was)pushOverlay();}
function closeModal(){const was=$('modal-backdrop').classList.contains('open');hideModal();if(was)popOverlay();}
window.addEventListener('popstate',()=>{
  if(ignorePops>0){ignorePops--;return;}
  if(overlayDepth<=0) return;
  overlayDepth--;
  if($('modal-backdrop').classList.contains('open')) hideModal();
  else if($('side-drawer')?.classList.contains('open')) closeDrawer({silent:true,fromPop:true});
});
try{if(history.state&&history.state.gvgOverlay) history.replaceState(null,'');}catch{}
function adminGuildInfo(g){
  const leaders=leaderArray(g);

  const leaderHtml=leaders.length
    ? leaders.map((l,i)=>{
        const status=String(l.approval_status||'pending');
        const cls=status==='approved'?'status-approved':status==='pending'?'status-pending':'status-rejected';

        return `<div class="leader-card">
          <div class="leader-title">PLAYER ${i+1}</div>
          <div class="leader-meta">${escapeHtml(l.email||'Email unavailable')}<br>${escapeHtml(formatContact(l.contact||''))}</div>
          <div style="margin-top:8px"><span class="status-pill ${cls}">${escapeHtml(status)}</span></div>
          <div class="modal-actions">
            ${status==='pending'
              ? `<button class="btn btn-green btn-small" type="button" data-action="approve-leader" data-id="${escapeHtml(l.id)}">APPROVE PLAYER</button><button class="btn btn-red btn-small" type="button" data-action="reject-leader" data-id="${escapeHtml(l.id)}">REJECT PLAYER</button>`
              : status==='rejected'
                ? `<button class="btn btn-gold btn-small" type="button" data-action="approve-leader" data-id="${escapeHtml(l.id)}">APPROVE PLAYER</button>`
                : ''
            }
            <button class="btn btn-small btn-gold" type="button" data-action="reset-password" data-email="${escapeHtml(l.email||'')}">RESET PASSWORD</button>
            <button class="btn btn-small btn-gold" type="button" data-action="set-temp-password" data-id="${escapeHtml(l.id)}" data-guild="${escapeHtml(g.guild_name)}">SET TEMP PASSWORD</button>
            <button class="btn btn-small btn-red" type="button" data-action="remove-leader" data-id="${escapeHtml(l.id)}" data-guild="${escapeHtml(g.guild_name)}">REMOVE THIS PLAYER</button>
          </div>
        </div>`;
      }).join('')
    : '<div class="empty">No linked player emails.</div>';

  openModal(`<div class="modal-head"><div><div class="kicker">Player Information</div><h3>${escapeHtml(g.guild_name)}</h3></div><button class="close-btn" type="button" data-action="close-modal" aria-label="Back">&#8592; BACK</button></div><div class="info-grid"><div class="info-box"><small>Player Status</small><strong>${escapeHtml(guildStatusLabel(g))}</strong></div><div class="info-box"><small>Current Points</small><strong>${escapeHtml(g.points)}</strong></div><div class="info-box"><small>Player Count</small><strong>${escapeHtml(g.leader_count)}</strong></div><div class="info-box"><small>Registered</small><strong>${escapeHtml(formatDateTime(g.created_at))}</strong></div></div><div class="kicker" style="margin-top:13px">PLAYERS</div><div class="leader-list">${leaderHtml}</div><div class="divider"></div><div class="modal-actions"><button class="btn btn-red" type="button" data-action="guild-remove" data-id="${escapeHtml(g.id)}">REMOVE WHOLE PLAYER</button></div>`);
}

function adminGuildEdit(g){
  const originalPoints=Number(g.points)||0;
  const leaders=leaderArray(g);
  const editableLeaders=leaders.filter(l=>l && l.id);
  const first=editableLeaders[0]||{id:g.id,contact:g.contact||'',email:''};
  const leaderOptions=editableLeaders.length?editableLeaders.map((l,i)=>`<option value="${escapeHtml(l.id)}" data-contact="${escapeHtml(l.contact||'')}" data-email="${escapeHtml(l.email||'')}">PLAYER ${i+1} • ${escapeHtml(l.email||'Email unavailable')}</option>`).join(''):`<option value="${escapeHtml(g.id)}" data-contact="${escapeHtml(g.contact||'')}">REGISTERED RECORD</option>`;
  openModal(`<div class="modal-head"><div><div class="kicker">Edit Player</div><h3>${escapeHtml(g.guild_name)}</h3></div><button class="close-btn" type="button" data-action="close-modal" aria-label="Back">&#8592; BACK</button></div><form id="edit-guild-form"><div class="field-grid"><label class="full">PLAYER RECORD<select id="edit-leader-id">${leaderOptions}</select></label><label>CONTACT NUMBER<input id="edit-contact" type="tel" value="${escapeHtml(first.contact||g.contact||'')}" required /></label><label class="full">CURRENT WEEK POINTS (MANUAL ADJUSTMENT)<input id="edit-points" type="number" step="1" value="${escapeHtml(g.points)}" required /></label><label class="full">PLAYER APPROVAL STATUS<select id="edit-status"><option value="approved" ${editableLeaders[0]?.approval_status==='approved'?'selected':''}>Approved</option><option value="pending" ${editableLeaders[0]?.approval_status==='pending'?'selected':''}>Pending</option><option value="rejected" ${editableLeaders[0]?.approval_status==='rejected'?'selected':''}>Rejected</option></select></label></div><div class="hint">Select the individual player whose contact/status you want to edit. Weekly points are shared by the player. Changing CURRENT WEEK POINTS manually changes the ranking total but does not create a match-result point event; only use it for an intentional penalty/correction. Contact/status-only edits should leave the displayed points unchanged.</div><div class="modal-actions"><button class="btn btn-primary" type="submit">SAVE CONTACT / STATUS / POINTS</button><button class="btn btn-gold" id="edit-reset-password" type="button">CHANGE PASSWORD VIA RESET EMAIL</button><button class="btn btn-ghost" type="button" data-action="guild-info" data-id="${escapeHtml(g.id)}">CANCEL</button></div><div id="edit-status-message" class="status"></div></form>`);
  const leaderSelect=$('edit-leader-id');
  const syncSelectedLeader=()=>{
    const o=leaderSelect.options[leaderSelect.selectedIndex];
    $('edit-contact').value=o?.dataset?.contact||'';
    const leader=editableLeaders.find(l=>String(l.id)===String(leaderSelect.value));
    if(leader && $('edit-status')) $('edit-status').value=leader.approval_status||'pending';
  };
  leaderSelect.addEventListener('change',syncSelectedLeader);
  syncSelectedLeader();
  $('edit-reset-password').addEventListener('click',()=>{const o=leaderSelect.options[leaderSelect.selectedIndex];resetLeaderPassword(o?.dataset?.email||'');});
  {const tempBtn=document.createElement('button');tempBtn.type='button';tempBtn.className=$('edit-reset-password').className;tempBtn.textContent='SET TEMP PASSWORD';tempBtn.addEventListener('click',()=>setLeaderTempPassword(leaderSelect.value,g.guild_name));$('edit-reset-password').after(tempBtn);}
  $('edit-guild-form').addEventListener('submit',async(event)=>{event.preventDefault();const leaderId=leaderSelect.value,contact=$('edit-contact').value.trim(),points=Number($('edit-points').value),status=$('edit-status').value;if(!Number.isInteger(points))return showStatus('edit-status-message','error','Points must be a whole number.');try{const {error}=await adminDb.rpc('admin_update_guild_controls',{p_guild_id:leaderId,p_contact:contact,p_points:points===originalPoints?null:points,p_approval_status:status});if(error)throw error;invalidateResultViewCaches();closeModal();showStatus('admin-status','ok','Player controls updated. Member ranking cache has been invalidated.');await loadAdminGuilds();}catch(error){showStatus('edit-status-message','error',humanizeError(error));}});
}

async function resetLeaderPassword(email){
  if(!email)return;
  if(!await appConfirm(`Send a password reset email to ${email}?`,{title:'Reset player password',confirmText:'SEND RESET EMAIL'}))return;
  try{
    const redirectTo=`${window.location.origin}${window.location.pathname}`;
    const {error}=await adminDb.auth.resetPasswordForEmail(email,{redirectTo,captchaToken:await getCaptchaToken('admin-reset')});
    if(error)throw error;
    await appAlert('Password reset email sent.',{title:'Email requested',confirmText:'GOT IT'});
  }catch(error){await appAlert(humanizeError(error),{title:'Could not send email',danger:true,confirmText:'CLOSE'});}
}
async function removeGuild(id){
  const g=findGuild(id);if(!g)return;
  const ok=await appConfirm(`Remove the player registration for:\n\n${g.guild_name}\n\nHistorical challenge and result records will remain.`,{title:'Remove player registration',confirmText:'REMOVE PLAYER',danger:true});
  if(!ok)return;
  try{
    const {error}=await adminDb.rpc('admin_remove_guild',{p_guild_id:id});if(error)throw error;
    clearSectionCache('member:');
    invalidateGuildDirectoryCaches();
    closeModal();showStatus('admin-status','ok','Player removed from the active registry. Historical challenge/result records remain.');
    await loadAdminGuilds();
  }catch(error){showStatus('admin-status','error',humanizeError(error));}
}
async function setLeaderApproval(leaderId,status){
  let found=null;

  for(const guild of state.guilds){
    const leader=leaderArray(guild).find(l=>String(l.id)===String(leaderId));
    if(leader){found={guild,leader};break;}
  }

  if(!found) return;

  try{
    const {error}=await adminDb.rpc('admin_update_guild_controls',{
      p_guild_id:leaderId,
      p_contact:found.leader.contact||'',
      p_points:null,
      p_approval_status:status
    });

    if(error) throw error;

    closeModal();
    invalidateGuildDirectoryCaches();
    showStatus('admin-status','ok',`Player ${status}.`);
    await loadAdminGuilds();
  }catch(error){
    showStatus('admin-status','error',humanizeError(error));
  }
}

async function removeLeader(leaderId,guildName){
  const ok=await appConfirm(`Remove this player from ${guildName||'the player'}?\n\nThe account remains available, but the database must release its active contact link when the removal is processed.`,{title:'Remove player player',confirmText:'REMOVE PLAYER',danger:true});
  if(!ok)return;

  try{
    const {error}=await adminDb.rpc('admin_remove_guild_leader',{p_guild_id:leaderId});
    if(error) throw error;

    closeModal();
    clearSectionCache('member:');
    invalidateGuildDirectoryCaches();
    showStatus('admin-status','ok','Player registration removed. The Auth account remains available for re-registration.');
    await loadAdminGuilds();
  }catch(error){
    showStatus('admin-status','error',humanizeError(error));
  }
}

function preferredResultProofUrls(imageUrls){
  let urls=imageUrls;
  if(typeof urls==='string'){try{urls=JSON.parse(urls);}catch{urls=[];}}
  if(!Array.isArray(urls)||!urls.length)return [];
  // Legacy records had [challenge screenshot, actual result proof]; newer one-upload records contain one URL or two copies of the same URL.
  return [urls.length>=2?urls[1]:urls[0]];
}

async function loadAdminResults(){
  try{const {data,error}=await adminDb.rpc('admin_get_results');if(error)throw error;const rows=data||[];state.results=rows;window.gvgStaffRecount?.('results');const target=$('admin-result-table');target.innerHTML=rows.length?rows.map(r=>{const imgs=preferredResultProofUrls(r.image_urls);const gallery=imgs.length?`<details class="proof-details"><summary>OPEN RESULT PROOF</summary><div class="proof-gallery">${imgs.map((u,i)=>`<a href="${escapeHtml(u)}" target="_blank" rel="noopener"><span class="proof-tag">RESULT PROOF</span><img data-proof-src="${escapeHtml(u)}" loading="lazy" decoding="async" alt="${escapeHtml(r.winner_guild)} vs ${escapeHtml(r.loser_guild)} result proof" /></a>`).join('')}</div></details>`:'<span class="muted">No proof</span>';return `<tr><td class="mr-match"><div class="mr-team win"><span class="mr-tag">WIN</span><strong>${escapeHtml(r.winner_guild)}</strong></div><div class="mr-team loss"><span class="mr-tag">DEFEAT</span><strong>${escapeHtml(r.loser_guild)}</strong></div></td><td>${escapeHtml(r.score)}</td><td><strong class="cell-time">${escapeHtml(formatDateTime(r.created_at))}</strong><div class="muted cell-note">PAKISTAN TIME</div></td><td class="mr-statuscell"><div class="mr-proof">${gallery}</div><div class="mr-status"><span class="status-pill ${r.status==='approved'?'status-approved':r.status==='pending'?'status-pending':'status-rejected'}">${escapeHtml(r.status)}</span></div></td><td>${r.status==='pending'?`<div class="moderator-actions"><button class="btn btn-green btn-small" type="button" data-action="approve-result" data-id="${escapeHtml(r.id)}">&#10003; APPROVE</button><button class="btn btn-red btn-small" type="button" data-action="reject-result" data-id="${escapeHtml(r.id)}">&#10005; REJECT</button></div>`:'—'}</td></tr>`;}).join(''):'<tr><td colspan="5">No result submissions.</td></tr>';}catch(error){showStatus('admin-status','error',humanizeError(error));}
}
async function approveResult(id){try{const {error}=await adminDb.rpc('admin_approve_result',{p_result_id:id});if(error)throw error;invalidateResultViewCaches();showStatus('admin-status','ok','Result approved. The database point-award function completed; rankings will reload on the next member view. WhatsApp delivery is handled by the webhook bridge.');clearSectionCache('admin:');await Promise.all([loadAdminResults(),loadAdminGuilds()]);markSectionLoaded('admin:results');markSectionLoaded('admin:guilds');}catch(error){showStatus('admin-status','error',humanizeError(error));}}
async function rejectResult(id){
  const reason=await appPrompt('Add a short reason for rejecting this result.','Proof or result issue',{title:'Reject result',confirmText:'REJECT RESULT',placeholder:'Describe the issue...',required:true,danger:true});
  if(reason===null)return;
  try{const {error}=await adminDb.rpc('admin_reject_result',{p_result_id:id,p_reason:reason.trim()||'Rejected by admin'});if(error)throw error;invalidateResultViewCaches();showStatus('admin-status','ok','Result rejected. The challenge is open again while it is still inside its cycle.');clearSectionCache('admin:results');await loadAdminResults();markSectionLoaded('admin:results');}catch(error){showStatus('admin-status','error',humanizeError(error));}
}

async function handleBan(e){e.preventDefault();clearStatus('ban-status');const guild=$('ban-guild').value.trim(),duration=$('ban-duration').value,reason=$('ban-reason').value.trim()||'Rule violation';if(!guild)return showStatus('ban-status','error','Enter the player name to ban.');let until=null;const now=new Date();if(duration==='1h')until=new Date(now.getTime()+60*60*1000);if(duration==='6h')until=new Date(now.getTime()+6*60*60*1000);if(duration==='1d')until=new Date(now.getTime()+24*60*60*1000);if(duration==='3d')until=new Date(now.getTime()+3*24*60*60*1000);if(duration==='7d')until=new Date(now.getTime()+7*24*60*60*1000);try{const {error}=await adminDb.rpc('admin_ban_guild_identity',{p_guild_name:guild,p_contact:null,p_ban_until:until?until.toISOString():null,p_reason:reason});if(error)throw error;showStatus('ban-status','ok',until?`Player banned until ${formatDateTime(until)}.`:'Player permanently banned.');e.target.reset();$('ban-reason').value='Rule violation';await Promise.all([loadAdminGuilds(),loadBans()]);}catch(error){showStatus('ban-status','error',humanizeError(error));}}
async function loadBans(){
  try{const {data,error}=await adminDb.rpc('admin_get_active_bans');if(error)throw error;state.bans=data||[];const target=$('ban-list');target.innerHTML=state.bans.length?state.bans.map(b=>`<div class="challenge-card"><div class="meta-row"><div><div class="name">${escapeHtml(b.guild_name||'Identity ban')}</div><div class="subtle">${escapeHtml(formatContact(b.contact||''))}</div></div><span class="badge badge-red">${b.ban_until?escapeHtml(formatDateTime(b.ban_until)):'PERMANENT'}</span></div><div class="contact-line"><span class="muted cell-note">${escapeHtml(b.reason||'Rule violation')}</span><button class="btn btn-green btn-small" type="button" data-action="unban-identity" data-guild="${escapeHtml(b.guild_name||'')}" data-contact="${escapeHtml(b.contact||'')}">UNBAN</button></div></div>`).join(''):'<div class="empty">No active bans.</div>';}catch(error){console.error(error);}
}
async function unbanIdentity(guild,contact){try{const {error}=await adminDb.rpc('admin_unban_guild_identity',{p_guild_name:guild||null,p_contact:contact||null});if(error)throw error;showStatus('admin-status','ok','Player unbanned.');await Promise.all([loadAdminGuilds(),loadBans()]);}catch(error){showStatus('admin-status','error',humanizeError(error));}}

function weeklyDayDefinitions(weekStart){
  const start=new Date(weekStart);
  const labels=['SUN','MON','TUE','WED','THU','FRI','SAT'];
  const keys=['sunday_matches','monday_matches','tuesday_matches','wednesday_matches','thursday_matches','friday_matches','saturday_matches'];
  return labels.map((label,i)=>({label,key:keys[i],date:new Date(start.getTime()+i*24*60*60*1000)}));
}

function openAdminSection(name){
  closeModal();
  const section=['guilds','name-changes','results','reports','ban','trophies','rules'].includes(name)?name:'guilds';
  document.querySelectorAll('.admin-panel-view').forEach(el=>{
    const active=el.id===`admin-section-${section}`;
    el.classList.toggle('active',active);
    el.style.display=active?'block':'none';
  });
  document.querySelectorAll('[data-admin-section]').forEach(btn=>{
    const active=btn.dataset.adminSection===section;
    btn.classList.toggle('active',active);
    btn.setAttribute('aria-selected',active?'true':'false');
  });
  if(section==='guilds') loadSectionCached('admin:guilds',loadAdminGuilds,15000);
  if(section==='name-changes') loadSectionCached('admin:name-changes',loadAdminGuildNameChangeRequests,15000);
  if(section==='results') loadSectionCached('admin:results',loadAdminResults,10000);
  if(section==='ban') loadSectionCached('admin:bans',loadBans,15000);
  if(section==='trophies') loadSectionCached('admin:trophies',loadHofAdmin,20000);
  if(section==='rules') loadAdminRules();
  if(section==='reports') loadSectionCached('admin:reports',()=>loadStaffReports('admin'),10000);
  if(staffMode()==='admin') renderStaffNav('admin');
  window.scrollTo({top:0,behavior:'smooth'});
}


/* ------------------------- LIMITED MODERATOR ------------------------- */
async function isModerator(){
  const {data,error}=await moderatorDb.rpc('is_gvg_moderator');
  if(error){console.error('Moderator role check failed:',error);return false;}
  return Boolean(data);
}
function setModeratorPanel(loggedIn){
  $('moderator-login-view')?.classList.toggle('hidden',!!loggedIn);
  $('moderator-dashboard')?.classList.toggle('hidden',!loggedIn);
  syncMenuButton();
}
async function handleModeratorLogin(e){
  e.preventDefault();clearStatus('moderator-login-status');
  const email=$('moderator-email').value.trim().toLowerCase();
  const password=$('moderator-password').value;
  if(!email||!password)return showStatus('moderator-login-status','error','Moderator email and password are required.');
  setBusy('moderator-login-submit',true,'LOGIN AS MODERATOR');
  try{
    const {data,error}=await moderatorDb.auth.signInWithPassword({email,password,options:{captchaToken:await getCaptchaToken('moderator')}});
    if(error)throw error;
    const ok=await isModerator();
    if(!ok){await moderatorDb.auth.signOut();throw new Error('This account is not an active moderator. Admin accounts use the separate Admin Access button.');}
    state.moderatorUser=data.user;state.moderatorOk=true;setModeratorPanel(true);openView('moderator');
    $('moderator-session-label').textContent=`${state.moderatorUser?.email||''} • Limited moderator access`;
    $('moderator-password').value='';showStatus('moderator-results-status','ok','Moderator login successful. Review pending results or manage player approvals.');
    clearSectionCache('moderator:');
    openModeratorSection('results');
  }catch(error){state.moderatorUser=null;state.moderatorOk=false;setModeratorPanel(false);showStatus('moderator-login-status','error',humanizeError(error));}
  finally{setBusy('moderator-login-submit',false,'LOGIN AS MODERATOR');}
}
async function restoreModerator(){
  const {data:{session}}=await moderatorDb.auth.getSession();
  if(!session){state.moderatorUser=null;state.moderatorOk=false;setModeratorPanel(false);return;}
  state.moderatorUser=session.user;state.moderatorOk=await isModerator();
  clearSectionCache('moderator:');
  if(!state.moderatorOk){await moderatorDb.auth.signOut();state.moderatorUser=null;setModeratorPanel(false);return;}
  setModeratorPanel(true);$('moderator-session-label').textContent=`${state.moderatorUser?.email||''} • Limited moderator access`;
  clearSectionCache('moderator:');
  openModeratorSection('results');
}
async function handleModeratorLogout(){
  try{await moderatorDb.auth.signOut();}catch{}
  state.moderatorUser=null;state.moderatorOk=false;state.moderatorGuilds=[];state.moderatorResults=[];
  setModeratorPanel(false);$('moderator-password').value='';openView(state.user?'member':'public');
}
async function loadModeratorData(){
  if(!state.moderatorOk)return;
  await Promise.all([loadModeratorResults(),loadModeratorGuilds()]);
}
function openModeratorSection(name){
  closeModal();
  const section=['results','guilds','reports'].includes(name)?name:'results';
  document.querySelectorAll('[data-moderator-section]').forEach(btn=>{
    const active=btn.dataset.moderatorSection===section;
    btn.classList.toggle('active',active);
    btn.setAttribute('aria-selected',active?'true':'false');
  });
  document.querySelectorAll('.moderator-section-view').forEach(panel=>{
    const active=panel.id===`moderator-section-${section}`;
    panel.classList.toggle('active',active);
    panel.style.display=active?'block':'none';
  });
  if(section==='results')loadSectionCached('moderator:results',loadModeratorResults,10000);
  if(section==='guilds')loadSectionCached('moderator:guilds',loadModeratorGuilds,15000);
  if(section==='reports')loadSectionCached('moderator:reports',()=>loadStaffReports('moderator'),10000);
  if(staffMode()==='moderator') renderStaffNav('moderator');
}
function moderatorStatusLabel(g){
  if(g.is_banned || (g.ban_until && new Date(g.ban_until)>new Date()))return 'BANNED';
  return String(g.approval_status||'unknown').toUpperCase();
}
function renderModeratorGuilds(){
  const target=$('moderator-guild-table');if(!target)return;
  const term=String($('moderator-guild-search')?.value||'').trim().toLowerCase();
  const rows=(state.moderatorGuilds||[]).filter(g=>!term||String(g.guild_name||'').toLowerCase().includes(term));
  target.innerHTML=rows.length?rows.map(g=>{
    const norm=escapeHtml(g.guild_name_normalized||'');
    const status=moderatorStatusLabel(g);
    const isBanned=Boolean(g.is_banned || (g.ban_until && new Date(g.ban_until)>new Date()));
    const cls=isBanned?'status-banned':g.approval_status==='approved'?'status-approved':g.approval_status==='pending'?'status-pending':'status-rejected';
    const approve=g.approval_status==='pending'?`<button class="btn btn-green moderator-action-btn" type="button" data-action="mod-approve-guild" data-guild="${norm}">APPROVE</button>`:'';
    return `<tr><td><div class="moderator-guild-name">${escapeHtml(g.guild_name)}</div><div class="muted" style="margin-top:4px">${escapeHtml(g.leader_count||0)} leader(s)</div></td><td><span class="status-pill ${cls}">${escapeHtml(status)}</span></td><td><div class="moderator-actions">${approve}<button class="btn btn-red moderator-action-btn" type="button" data-action="mod-remove-guild" data-guild="${norm}">REMOVE</button></div></td></tr>`;
  }).join(''):'<tr><td colspan="3">No players found.</td></tr>';
}
async function loadModeratorGuilds(){
  const target=$('moderator-guild-table');
  try{
    if(target)target.innerHTML='<tr><td colspan="3">Loading players...</td></tr>';
    const {data,error}=await moderatorDb.rpc('moderator_get_guild_directory');if(error)throw error;
    state.moderatorGuilds=data||[];renderModeratorGuilds();window.gvgStaffRecount?.('guilds');
  }catch(error){console.error(error);showStatus('moderator-guild-status','error',humanizeError(error));}
}
async function loadModeratorResults(){
  const target=$('moderator-result-table');if(!target)return;
  target.innerHTML='<tr><td colspan="5">Loading result submissions...</td></tr>';
  try{
    const {data,error}=await moderatorDb.rpc('moderator_get_results');if(error)throw error;
    const rows=data||[];state.moderatorResults=rows;window.gvgStaffRecount?.('results');
    target.innerHTML=rows.length?rows.map(r=>{
      const imgs=preferredResultProofUrls(r.image_urls);
      const gallery=imgs.length?`<details class="proof-details"><summary>OPEN RESULT PROOF</summary><div class="proof-gallery">${imgs.map((u,i)=>`<a href="${escapeHtml(u)}" target="_blank" rel="noopener"><span class="proof-tag">RESULT PROOF</span><img data-proof-src="${escapeHtml(u)}" loading="lazy" decoding="async" alt="${escapeHtml(r.winner_guild)} vs ${escapeHtml(r.loser_guild)} result proof" /></a>`).join('')}</div></details>`:'<span class="muted">No proof</span>';
      const status=String(r.status||'unknown').toLowerCase();
      const actions=status==='pending'?`<div class="moderator-actions"><button class="btn btn-green btn-small moderator-action-btn" type="button" data-action="mod-approve-result" data-id="${escapeHtml(r.id)}">&#10003; APPROVE</button><button class="btn btn-red btn-small moderator-action-btn" type="button" data-action="mod-reject-result" data-id="${escapeHtml(r.id)}">&#10005; REJECT</button></div>`:'—';
      return `<tr><td class="mr-match"><div class="mr-team win"><span class="mr-tag">WIN</span><strong>${escapeHtml(r.winner_guild)}</strong></div><div class="mr-team loss"><span class="mr-tag">DEFEAT</span><strong>${escapeHtml(r.loser_guild)}</strong></div></td><td>${escapeHtml(r.score)}</td><td><strong class="cell-time">${escapeHtml(formatDateTime(r.created_at))}</strong><div class="muted cell-note">PAKISTAN TIME</div></td><td class="mr-statuscell"><div class="mr-proof">${gallery}</div><div class="mr-status"><span class="status-pill ${status==='approved'?'status-approved':status==='pending'?'status-pending':'status-rejected'}">${escapeHtml(status)}</span></div>${r.rejection_reason?`<div class="muted" style="margin-top:5px">${escapeHtml(r.rejection_reason)}</div>`:''}</td><td>${actions}</td></tr>`;
    }).join(''):'<tr><td colspan="5">No result submissions.</td></tr>';
  }catch(error){console.error(error);target.innerHTML=`<tr><td colspan="5">${escapeHtml(humanizeError(error))}</td></tr>`;showStatus('moderator-results-status','error',humanizeError(error));}
}
async function moderatorApproveGuild(norm){
  const g=state.moderatorGuilds.find(x=>String(x.guild_name_normalized)===String(norm));if(!g)return;
  if(!await appConfirm(`Approve this registered player?\n\n${g.guild_name}`,{title:'Approve player registration',confirmText:'APPROVE PLAYER'}))return;
  try{const {error}=await moderatorDb.rpc('moderator_approve_guild',{p_guild_name_normalized:norm});if(error)throw error;invalidateGuildDirectoryCaches();showStatus('moderator-guild-status','ok',`${g.guild_name} has been approved.`);await loadModeratorGuilds();}
  catch(error){showStatus('moderator-guild-status','error',humanizeError(error));}
}
async function moderatorRemoveGuild(norm){
  const g=state.moderatorGuilds.find(x=>String(x.guild_name_normalized)===String(norm));if(!g)return;
  if(!await appConfirm(`Remove this player registration?\n\n${g.guild_name}\n\nHistorical challenge/result records may remain.`,{title:'Remove player registration',confirmText:'REMOVE PLAYER',danger:true}))return;
  try{const {error}=await moderatorDb.rpc('moderator_remove_guild',{p_guild_name_normalized:norm});if(error)throw error;invalidateGuildDirectoryCaches();showStatus('moderator-guild-status','ok',`${g.guild_name} was removed from the player registry.`);await loadModeratorGuilds();}
  catch(error){showStatus('moderator-guild-status','error',humanizeError(error));}
}
async function moderatorApproveResult(id){
  const row=state.moderatorResults.find(r=>String(r.id)===String(id));if(!row)return;
  if(!await appConfirm(`Approve this result and award weekly points?\n\n${row.winner_guild} defeated ${row.loser_guild}\nScore: ${row.score}\n\nThe existing weekly point-award function will run.`,{title:'Approve match result',confirmText:'APPROVE & AWARD POINTS'}))return;
  try{
    const {error}=await moderatorDb.rpc('moderator_approve_result',{p_result_id:id});if(error)throw error;
    invalidateResultViewCaches();
    showStatus('moderator-results-status','ok','Result approved. The database point-award function completed; member rankings will reload after you return. WhatsApp delivery runs through the webhook bridge.');
    await loadModeratorResults();
  }catch(error){showStatus('moderator-results-status','error',humanizeError(error));}
}
async function moderatorRejectResult(id){
  const reason=await appPrompt('Add a short reason for rejecting this result.','Proof or result issue',{title:'Reject result',confirmText:'REJECT RESULT',placeholder:'Describe the issue...',required:true,danger:true});if(reason===null)return;
  try{
    const {error}=await moderatorDb.rpc('moderator_reject_result',{p_result_id:id,p_reason:reason.trim()||'Rejected by moderator'});if(error)throw error;
    invalidateResultViewCaches();
    showStatus('moderator-results-status','ok','Result rejected. The challenge was reopened when eligible.');
    await loadModeratorResults();
  }catch(error){showStatus('moderator-results-status','error',humanizeError(error));}
}


/* ---------------- GUILD PROFILES, 40 BADGES & HALL OF FAME ---------------- */
/* ===== v1.11: 100-badge achievement system (20 missions x 5 tiers) ===== */
const GVG_TIER_NAMES=['BRONZE','SILVER','GOLD','PLATINUM','DIAMOND'];
const GVG_TIER_KEYS=['bronze','silver','gold','platinum','diamond'];
const GVG_MISSIONS=[
 {n:1,name:'FRONTLINE VETERAN',req:t=>`Play ${t} approved matches`},
 {n:2,name:'VICTORY LEGION',req:t=>`Win ${t} matches`},
 {n:3,name:'ELITE SEASONS',req:t=>`Finish ${t} completed week${t>1?'s':''} in the Top 10 (3+ matches each)`},
 {n:4,name:'WEEK WARLORD',req:t=>`Win ${t} matches in a single week`},
 {n:5,name:'WEEKLY CHAMPION',req:t=>`Be crowned Weekly Champion ${t} time${t>1?'s':''}`},
 {n:6,name:'MONTHLY CHAMPION',req:t=>`Be crowned Monthly Champion ${t} time${t>1?'s':''}`},
 {n:7,name:'IRON WALL',req:t=>`Finish ${t} week${t>1?'s':''} unbeaten (3+ matches, zero losses)`},
 {n:8,name:'SUMMIT POINTS',req:t=>`Score ${t}+ points in a single week`},
 {n:9,name:'CONQUEROR',req:t=>`Defeat ${t} different players`},
 {n:10,name:'WORLD TOUR',req:t=>`Face ${t} different players`},
 {n:11,name:'FLAWLESS DAYS',req:t=>`Earn ${t} Flawless Day${t>1?'s':''} (3+ matches in a day, all won)`},
 {n:12,name:'RESILIENCE',req:t=>`Win ${t} match${t>1?'es':''} right after a loss`},
 {n:13,name:'NEMESIS',req:t=>`Defeat the same rival ${t} times`},
 {n:14,name:'PODIUM FINISH',req:t=>`Finish ${t} completed week${t>1?'s':''} in the Top 3 (3+ matches each)`},
 {n:15,name:'PRECISION',req:(t,min)=>`Hold a ${t}% win rate over ${min}+ matches`},
 {n:16,name:'WINNING STREAK',req:t=>`Win ${t} matches in a row`},
 {n:17,name:'GIANT SLAYER',req:t=>`Beat ${t} player${t>1?'s':''} that finished a week in the Top 10`},
 {n:18,name:'ENDURANCE',req:t=>`Play 3+ matches for ${t} weeks in a row`},
 {n:19,name:'LOYALTY',req:t=>`Be active on ${t} different days`},
 {n:20,name:'UNIVERSE LEGEND',req:t=>`Unlock ${t} badges across missions 1 to 19`}
];
function badgeLegacyFile(n){
  const tier=((n-1)%5)+1, set=Math.floor((n-1)/20)+1, row=Math.floor(((n-1)%20)/5)+1;
  return `./assets/badges/badge_${String(n).padStart(3,'0')}_set${set}_row${row}_${GVG_TIER_KEYS[tier-1]}.png`;
}
/* Small WebP badges (about 19 KB each) are used when they exist in assets/b/; otherwise the original PNG is loaded automatically. */
/* v45: on GitHub the badge folder was uploaded as "assets /badges" (a space after "assets"), so ./assets/badges/ gave 404.
   The site now tries the normal folder first, then the space-named folder, remembers the one that works,
   and hides the broken-picture icon if both fail. Once the folder is fixed on GitHub nothing else needs to change. */
const BADGE_DIRS=['./assets/badges/','./assets%20/badges/'];
let badgeDirIdx=0;
try{badgeDirIdx=localStorage.getItem('gvg-badge-dir')==='1'?1:0;}catch{}
function badgeFile(mission,tier){
  const n=(mission-1)*5+tier;
  return `${BADGE_DIRS[badgeDirIdx]}Badge_${String(n).padStart(3,'0')}.png`;   /* 1V1: Badge_001.png ... Badge_100.png */
}
const BADGE_SRC_RE=/^(\.\/assets(?:%20)?\/badges\/)(Badge_\d{3}\.png)$/;
document.addEventListener('error',e=>{
  const img=e.target;
  if(!img||img.tagName!=='IMG') return;
  const m=BADGE_SRC_RE.exec(img.getAttribute('src')||'');
  if(!m) return;
  if(img.dataset.fb){img.classList.add('img-missing');return;}   /* both folders failed */
  img.dataset.fb='1';
  img.src=BADGE_DIRS[m[1]===BADGE_DIRS[0]?1:0]+m[2];
},true);
document.addEventListener('load',e=>{
  const img=e.target;
  if(!img||img.tagName!=='IMG'||!img.dataset.fb) return;
  const m=BADGE_SRC_RE.exec(img.getAttribute('src')||'');
  if(!m) return;
  const idx=m[1]===BADGE_DIRS[1]?1:0;
  if(idx!==badgeDirIdx){badgeDirIdx=idx;try{localStorage.setItem('gvg-badge-dir',String(idx));}catch{}}
},true);
/* Badge picture. Platinum (tier 4) and Diamond (tier 5) that are UNLOCKED get a glow + shine wrapper (see v37.2 block).
   alt, title and attrs must already be HTML-escaped by the caller. */
function badgeImgMarkup(mission,tier,{alt='',title='',attrs='',loading='lazy',fx=true}={}){
  const src=badgeFile(mission,tier);
  const img=`<img src="${src}" alt="${alt}"${title?` title="${title}"`:''}${loading?` loading="${loading}"`:''}${attrs?` ${attrs}`:''} />`;
  if(!fx||tier<4) return img;
  const mask=`-webkit-mask-image:url(${src});mask-image:url(${src})`;
  return `<i class="bfx t${tier}"><i class="bfx-glow"></i>${img}<i class="bfx-sh" style="${mask}"><i></i></i><i class="bfx-sp a"></i>${tier===5?'<i class="bfx-sp b"></i>':''}</i>`;
}
function syncHubTitle(){
  const card=$('my-guild-hub');if(!card)return;
  card.querySelectorAll(':scope > .tt-top,:scope > .tt-fl,:scope > .tt-gl').forEach(x=>x.remove());
  const g=state.guild,kd=g?ttFor(g.guild_name):null;
  card.classList.toggle('has-tt',Boolean(kd));
  if(kd){card.setAttribute('data-tt',kd.k);card.insertAdjacentHTML('afterbegin',ttTopHtml(kd));}
  else card.removeAttribute('data-tt');
}
function applyBadgeData(data){
  const d=Array.isArray(data)?data[0]:data;
  state.badgeConfig=Array.isArray(d?.config)?d.config:[];
  state.badgeTierMap={};
  state.badgeConfig.forEach(r=>{(state.badgeTierMap[r.m]=state.badgeTierMap[r.m]||[])[Number(r.t)-1]=r;});
  state.badgeByGuild=new Map((Array.isArray(d?.guilds)?d.guilds:[]).map(g=>[normalizeGuild(g.n),g]));
  try{syncHubTitle();}catch{}
}
function guildBadgeInfo(p){return state.badgeByGuild?.get(normalizeGuild(p?.guild_name_normalized||p?.guild_name||''))||null;}
function titleTierFromText(t){const x=String(t||'');return x.startsWith('🥉')?1:x.startsWith('🥈')?2:x.startsWith('🥇')?3:x.startsWith('💠')?4:x.startsWith('💎')?5:0;}
function titleChipMarkup(text){
  if(!text) return '';
  const tier=titleTierFromText(text);
  return `<span class="rank-chip ${tier?`tier-${tier}`:'champ'}">${escapeHtml(text)}</span>`;
}
function topBadgeStripMarkup(info){
  if(!info) return '';
  const list=GVG_MISSIONS.map((m,i)=>({m,t:Number(info.t?.[i])||0})).filter(x=>x.t>0).sort((a,b)=>b.t-a.t||a.m.n-b.m.n).slice(0,4);
  if(!list.length) return '';
  return `<div class="badge-strip">${list.map(x=>badgeImgMarkup(x.m.n,x.t,{alt:`${escapeHtml(x.m.name)} ${GVG_TIER_NAMES[x.t-1]}`,title:`${escapeHtml(x.m.name)} · ${GVG_TIER_NAMES[x.t-1]}`})).join('')}</div>`;
}
function fmtMissionValue(n,v){const x=Number(v)||0;return n===15?`${x.toFixed(1)}%`:String(Math.round(x*10)/10);}
const GVG_TIER_ICONS=['🥉','🥈','🥇','💠','💎'];
function achInner(norm,tier,sel){
  const info=state.badgeByGuild?.get(norm)||null;
  const tierOf=i=>Number(info?.t?.[i])||0;
  const counts=[1,2,3,4,5].map(T=>GVG_MISSIONS.filter((m,i)=>tierOf(i)>=T).length);
  const tabs=`<div class="ach-tabs">${[1,2,3,4,5].map(T=>`<button type="button" class="ach-tab k${T} ${T===tier?'active':''}" data-ach-tier="${T}"><b>${GVG_TIER_ICONS[T-1]}</b>${GVG_TIER_NAMES[T-1]}<span>${counts[T-1]}/20</span></button>`).join('')}</div>`;
  let detail=`<div class="hint" style="margin:0 0 10px">${GVG_TIER_NAMES[tier-1]} badges: ${counts[tier-1]}/20 unlocked. Tap any badge to see its mission.</div>`;
  if(sel){
    const m=GVG_MISSIONS[sel-1], i=sel-1, v=Number(info?.v?.[i])||0, row=state.badgeTierMap?.[m.n]?.[tier-1];
    const th=Number(row?.th)||0, min=Number(row?.min||0), unlocked=tierOf(i)>=tier;
    const played=Number(info?.v?.[0])||0;
    const pct=unlocked?100:(th?Math.max(0,Math.min(100,Math.round(v/th*100))):0);
    let progress=unlocked?'UNLOCKED':`${fmtMissionValue(m.n,v)} / ${fmtMissionValue(m.n,th)}`;
    if(!unlocked&&m.n===15&&played<min) progress=`${fmtMissionValue(15,v)} · needs ${min}+ matches (${played} played)`;
    detail=`<div class="ach-detail">${badgeImgMarkup(m.n,tier,{alt:escapeHtml(m.name),loading:'',fx:unlocked})}<div><strong>${m.name} • ${GVG_TIER_NAMES[tier-1]}</strong><small>${escapeHtml(m.req(th,min))}</small><div class="ach-bar"><i style="width:${pct}%"></i></div><em>${escapeHtml(progress)}</em></div></div>`;
  }
  const cells=GVG_MISSIONS.map((m,i)=>`<button type="button" class="ach-cell ${tierOf(i)>=tier?'on':'off'} ${sel===m.n?'sel':''}" data-ach-badge="${m.n}" aria-label="${escapeHtml(m.name)} ${GVG_TIER_NAMES[tier-1]}">${badgeImgMarkup(m.n,tier,{fx:tierOf(i)>=tier})}<span>${m.name}</span></button>`).join('');
  return `${tabs}${detail}<div class="ach-grid2">${cells}</div>`;
}
function renderAchievements(profile){
  if(!state.badgeConfig?.length) return '<div class="guild-badge-section-title">ACHIEVEMENTS</div><div class="hint">Achievements are not available right now.</div>';
  const norm=normalizeGuild(profile?.guild_name_normalized||profile?.guild_name||'');
  const info=state.badgeByGuild?.get(norm)||null;
  const score=info?.score||0;
  let start=1;
  for(let T=5;T>=1;T-=1){ if(GVG_MISSIONS.some((m,i)=>(Number(info?.t?.[i])||0)>=T)){start=T;break;} }
  return `<div class="guild-badge-section-title">ACHIEVEMENTS • ${score}/100 BADGES</div><div class="ach-wrap" data-guild="${escapeHtml(norm)}" data-tier="${start}">${achInner(norm,start,0)}</div>`;
}
document.addEventListener('click',event=>{
  const tab=event.target.closest?.('[data-ach-tier]');
  if(tab){const w=tab.closest('.ach-wrap'); if(w){w.dataset.tier=tab.dataset.achTier; w.innerHTML=achInner(w.dataset.guild,Number(w.dataset.tier),0);} return;}
  const cell=event.target.closest?.('[data-ach-badge]');
  if(cell){const w=cell.closest('.ach-wrap'); if(w){const cur=Number(cell.dataset.achBadge); w.innerHTML=achInner(w.dataset.guild,Number(w.dataset.tier),cur);} }
});
function numberMetric(p,key){return Number(p?.[key]||0);}
function guildAvatarMarkup(p,small=false){return p?.guild_logo_url?`<div class="guild-profile-avatar" ${small?'style="width:56px;height:56px;flex-basis:56px"':''}><img src="${escapeHtml(p.guild_logo_url)}" alt="${escapeHtml(p.guild_name)} logo" loading="lazy" /></div>`:`<div class="guild-profile-avatar" ${small?'style="width:56px;height:56px;flex-basis:56px"':''}><span class="avatar-fallback">🛡️</span></div>`;}

/* Player list (All Players): ordered by total WINS, highest first. Ties: higher win rate, then fewer losses, then name. */
const GVG_MIN_RANKED_MATCHES=5;
function guildWinStats(p){const w=Number(p?.wins)||0,l=Number(p?.losses)||0,t=w+l;return {w,l,t,rate:t?w/t:-1};}
function rankGuildProfiles(list){
  const decorated=list.map(p=>({p,s:guildWinStats(p)}));
  decorated.sort((A,B)=>B.s.w-A.s.w||B.s.rate-A.s.rate||A.s.l-B.s.l||String(A.p.guild_name||'').localeCompare(String(B.p.guild_name||'')));
  let n=0;
  return decorated.map(x=>{x.p.rank_no=x.s.w>0?++n:0;x.p.win_rate_pct=x.s.t?Math.round(x.s.rate*1000)/10:null;x.p.matches_played=x.s.t;return x.p;});
}
function renderPublicGuildProfiles(){
  const target=$('public-guild-profile-grid'); if(!target)return;
  const q=String($('public-guild-profile-search')?.value||'').trim().toLowerCase();
  const rows=(state.guildProfiles||[]).filter(p=>!q||String(p.guild_name||'').toLowerCase().includes(q)||String(p.guild_uid||'').toLowerCase().includes(q));
  const count=$('public-profile-count');if(count)count.textContent=`${rows.length} PLAYERS`;
  target.innerHTML=rows.length?rows.map(p=>{const info=guildBadgeInfo(p),kd=ttKind(info?.title);return `<article class="guild-profile-card${kd?' has-tt':''}" data-rt="${Number(info?.rt)||0}"${ttAttr(kd)}>${ttTopHtml(kd)}${guildAvatarMarkup(p,true)}<div class="guild-profile-main"><div class="guild-profile-name">${p.rank_no?`<span class="rank-no">#${p.rank_no}</span>`:''}${escapeHtml(p.guild_name)}</div><div class="guild-profile-uid">UID: ${escapeHtml(p.guild_uid||'Not added')}</div>${titleChipMarkup(info?.title)}${p.profile_incomplete?'<div class="guild-profile-meta">PROFILE SETUP PENDING · MATCH STATS NOT AVAILABLE</div>':`<div class="guild-profile-meta">${numberMetric(p,'total_played')} PLAYED · ${numberMetric(p,'wins')}W / ${numberMetric(p,'losses')}L${p.win_rate_pct!==null&&p.win_rate_pct!==undefined?` · <span class="wr-chip">${p.win_rate_pct}% WIN RATE</span>`:''}</div><div class="guild-profile-meta">🏆 ${numberMetric(p,'weekly_trophies')} weekly · ${numberMetric(p,'monthly_trophies')} monthly</div>${topBadgeStripMarkup(info)}`}<button class="btn btn-green btn-small" style="margin-top:8px" type="button" data-action="open-public-guild-profile" data-guild="${escapeHtml(p.guild_name_normalized||normalizeGuild(p.guild_name))}">VIEW PROFILE</button></div></article>`;}).join(''):'<div class="empty">No approved player profiles match this search.</div>';
}
function setLogoCooldownNote(profile){
  const note=$('guild-logo-cooldown-note'),file=$('guild-profile-logo');if(!note||!file)return;
  const changed=profile?.guild_logo_changed_at?new Date(profile.guild_logo_changed_at).getTime():0;
  const readyAt=changed?changed+3*24*60*60*1000:Date.now();
  const remaining=readyAt-Date.now();
  if(remaining>0){const days=Math.floor(remaining/86400000),hours=Math.ceil((remaining%86400000)/3600000);note.textContent=`Logo change cooldown active. You can change the logo again in approximately ${days} day(s), ${hours} hour(s). Player UID can still be edited.`;file.disabled=true;}
  else{note.textContent=changed?'Logo change is available. After saving a new logo, the next change is locked for 3 days.':'First logo upload is available immediately. After changing it, a 3-day cooldown applies.';file.disabled=false;}
}
function populateMyGuildProfileEditor(){
  const input=$('guild-profile-uid');if(!input||!state.guild){refreshMyProfileForm();return;}
  const mine=(state.guildProfiles||[]).find(p=>String(p.guild_name_normalized||'')===String(state.guild.guild_name_normalized||normalizeGuild(state.guild.guild_name)));
  if(mine){input.value=mine.guild_uid||'';setLogoCooldownNote(mine);}else{input.value='';setLogoCooldownNote(null);}
}
async function loadPublicGuildProfiles(){
  const target=$('public-guild-profile-grid');
  if(target)target.innerHTML='<div class="empty">Loading approved player profiles...</div>';
  try{
    const registryPromise=state.guest
      ? Promise.resolve({data:null,error:new Error('guest')})
      : state.registeredGuildsLoaded
      ? Promise.resolve({data:state.registeredGuilds,error:null})
      : Promise.resolve(db.rpc('get_gvg_registered_guilds')).catch(error=>({data:null,error}));
    const [profilesResult,badgeResult,registryResult]=await Promise.all([
      Promise.resolve(readRpc('get_gvg_public_guild_profiles')).catch(error=>({data:null,error})),
      Promise.resolve(readRpc('get_gvg_badges_v2')).catch(error=>({data:null,error})),
      registryPromise
    ]);

    const profilesOk=!profilesResult.error;
    const registryOk=!registryResult.error&&Array.isArray(registryResult.data);
    if(!profilesOk)console.warn('Public player profile RPC failed; attempting approved registry fallback:',profilesResult.error);
    if(badgeResult.error)console.warn('Badge progress is temporarily unavailable; player cards will still load:',badgeResult.error);
    if(registryOk){
      state.registeredGuilds=registryResult.data;
      state.registeredGuildsLoaded=true;
    }

    const profiles=profilesOk&&Array.isArray(profilesResult.data)?profilesResult.data:[];
    applyBadgeData(!badgeResult.error?badgeResult.data:null);
    const byGuild=new Map();
    profiles.forEach(profile=>{
      const key=normalizeGuild(profile.guild_name_normalized||profile.guild_name||'');
      if(key&&!byGuild.has(key))byGuild.set(key,{...profile});
    });

    // Approved guilds with missing profile rows remain visible as incomplete cards.
    // Never expose pending/rejected/banned entries through this fallback.
    (state.registeredGuilds||[]).forEach(guild=>{
      const key=normalizeGuild(guild.guild_name_normalized||guild.guild_name||'');
      const status=String(guild.approval_status||'').toLowerCase();
      const isBanned=Boolean(guild.is_banned||(guild.ban_until&&new Date(guild.ban_until)>new Date()));
      if(!key||status!=='approved'||isBanned||byGuild.has(key))return;
      byGuild.set(key,{
        guild_name:guild.guild_name,
        guild_name_normalized:key,
        guild_uid:'',guild_logo_url:'',
        total_played:0,wins:0,losses:0,win_rate:0,
        weekly_trophies:0,monthly_trophies:0,
        profile_incomplete:true
      });
    });

    if(!byGuild.size&&!profilesOk&&!registryOk){
      throw profilesResult.error||registryResult.error||new Error('Could not load player profiles or the approved player directory.');
    }

    state.guildProfiles=rankGuildProfiles([...byGuild.values()].map(profile=>({...profile})));
    renderPublicGuildProfiles();
    populateMyGuildProfileEditor();
  }catch(error){
    console.error('Player profiles failed:',error);
    if(target)target.innerHTML=`<div class="empty">Could not load profiles: ${escapeHtml(humanizeError(error))}</div>`;
    showStatus('guild-profile-status','error',humanizeError(error));
  }
}
function openPublicGuildProfile(norm){
  const p=(state.guildProfiles||[]).find(x=>normalizeGuild(x.guild_name_normalized||x.guild_name)===normalizeGuild(norm));if(!p)return;
  const info=guildBadgeInfo(p);
  const unlocked=info?.score||0;
  const statsMarkup=p.profile_incomplete
    ? '<div class="hint" style="margin-top:10px">This approved player is listed, but its public profile data has not been created yet. UID, logo, match statistics and achievements will appear after profile data is available.</div>'
    : `<div class="guild-badge-section-title">MATCH RECORD</div><div class="guild-profile-kpis"><div class="guild-profile-kpi"><span>Played</span><strong>${numberMetric(p,'total_played')}</strong></div><div class="guild-profile-kpi"><span>Wins</span><strong>${numberMetric(p,'wins')}</strong></div><div class="guild-profile-kpi"><span>Losses</span><strong>${numberMetric(p,'losses')}</strong></div><div class="guild-profile-kpi"><span>Win Rate</span><strong>${Number(p.win_rate||0).toFixed(1)}%</strong></div></div>
    <div class="guild-badge-section-title">HONOURS &amp; STREAKS</div><div class="guild-profile-kpis"><div class="guild-profile-kpi"><span>Weekly trophies</span><strong>🏆 ${numberMetric(p,'weekly_trophies')}</strong></div><div class="guild-profile-kpi"><span>Monthly trophies</span><strong>👑 ${numberMetric(p,'monthly_trophies')}</strong></div><div class="guild-profile-kpi"><span>Top 10 weeks</span><strong>${numberMetric(p,'top10_weeks')}</strong></div><div class="guild-profile-kpi"><span>Longest streak</span><strong>${numberMetric(p,'max_win_streak')}</strong></div></div>${renderAchievements(p)}<div class="hint" style="margin-top:12px">Statistics use approved results only. Trophies are official awards added by the 1V1 Admin.</div>`;
  const html=`<div class="modal-head"><div><div class="kicker">Public Player Profile</div><h3>${escapeHtml(p.guild_name)}</h3></div><button class="close-btn" type="button" data-action="close-modal" aria-label="Back">&#8592; BACK</button></div>
    <div style="display:flex;align-items:center;gap:12px;margin:12px 0">${guildAvatarMarkup(p,true)}<div><div style="font-weight:900">PLAYER UID</div><div class="guild-profile-uid">${escapeHtml(p.guild_uid||'Not added yet')}</div>${p.profile_incomplete?'':`<div class="guild-profile-meta">${unlocked}/100 badges earned</div>`}${titleChipMarkup(info?.title)}</div></div>${statsMarkup}`;
  openModal(html);
  fillGuildProfileExtras(p.guild_name_normalized||normalizeGuild(p.guild_name));
}
function publicStoragePathFromUrl(publicUrl,bucket){
  try{
    const url=new URL(String(publicUrl||''));
    const projectHost=new URL(SUPABASE_URL).hostname.toLowerCase();
    if(url.protocol!=='https:'||url.hostname.toLowerCase()!==projectHost)return null;
    const marker=`/storage/v1/object/public/${bucket}/`;
    const index=url.pathname.indexOf(marker);
    if(index<0)return null;
    const path=decodeURIComponent(url.pathname.slice(index+marker.length));
    return path && !path.split('/').some(part=>part==='..') ? path : null;
  }catch{return null;}
}
async function removeReplacedStorageObject(publicUrl,bucket){
  const objectPath=publicStoragePathFromUrl(publicUrl,bucket);
  if(!objectPath)return;
  try{
    const {error}=await db.storage.from(bucket).remove([objectPath]);
    if(error)console.warn(`Could not remove replaced ${bucket} object:`,error.message);
  }catch(error){console.warn(`Could not remove replaced ${bucket} object:`,error?.message||error);}
}

async function uploadGuildLogo(file){
  if(!state.user)throw new Error('LOGIN_REQUIRED: Login to update your player profile.');
  if(file.size>2*1024*1024)throw new Error('Player logo must be 2 MB or smaller.');
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('Use JPG, PNG or WEBP for the player logo.');
  const optimized=await compressImageForStorage(file,{maxDimension:640,targetBytes:320*1024,qualities:[0.86,0.80,0.74]});
  const ext=getUploadImageExtension(optimized);
  const path=`${state.user.id}/${crypto.randomUUID()}.${ext}`;
  const {error}=await db.storage.from('guild-logos').upload(path,optimized,{
    upsert:false,
    contentType:optimized.type||file.type,
    cacheControl:'31536000'
  });
  if(error)throw error;
  const {data}=db.storage.from('guild-logos').getPublicUrl(path);
  if(!data?.publicUrl)throw new Error('Could not create public Player Logo URL.');
  return data.publicUrl;
}
async function saveMyGuildProfile(e){
  e.preventDefault();clearStatus('guild-profile-status');
  if(!guildApproved())return showStatus('guild-profile-status','error','Only an approved, active player can update its profile.');
  const myNorm=normalizeGuild(state.guild?.guild_name_normalized||state.guild?.guild_name||'');
  const profile=(state.guildProfiles||[]).find(p=>normalizeGuild(p.guild_name_normalized||p.guild_name||'')===myNorm);
  const file=$('guild-profile-logo').files?.[0]||null;
  if(file){const changed=profile?.guild_logo_changed_at?new Date(profile.guild_logo_changed_at).getTime():0;if(changed&&Date.now()<changed+3*24*60*60*1000)return showStatus('guild-profile-status','error','LOGO COOLDOWN: Your player logo can only be changed once every 3 days.');}
  let uploadedLogoUrl=null;
  const previousLogoUrl=profile?.guild_logo_url ?? state.guild?.guild_logo_url ?? null;
  try{
    setBusy('guild-profile-save',true,'SAVE PLAYER PROFILE');
    let logoUrl=previousLogoUrl;
    if(file){uploadedLogoUrl=await uploadGuildLogo(file);logoUrl=uploadedLogoUrl;}
    const {error}=await db.rpc('save_gvg_guild_profile',{p_guild_uid:$('guild-profile-uid').value.trim()||null,p_logo_url:logoUrl});
    if(error)throw error;
    if(file&&previousLogoUrl&&previousLogoUrl!==logoUrl)await removeReplacedStorageObject(previousLogoUrl,'guild-logos');
    $('guild-profile-logo').value='';
    showStatus('guild-profile-status','ok','Player profile saved. Old logo file cleanup was requested; the active logo was kept.');
    clearSectionCache('member:guild-profiles');
    await loadPublicGuildProfiles();markSectionLoaded('member:guild-profiles');
  }catch(error){
    if(uploadedLogoUrl)await removeReplacedStorageObject(uploadedLogoUrl,'guild-logos');
    showStatus('guild-profile-status','error',humanizeError(error));
  }
  finally{setBusy('guild-profile-save',false,'SAVE PLAYER PROFILE');}
}
function setPfChip(id,kind,text){const c=$(id);if(!c)return;c.className=`pf-chip ${kind}`;c.textContent=text;}
async function loadMyGuildNameChangeStatus(){
  const input=$('pf-name'),note=$('pf-note-name');
  if(!input||!note)return;
  if(!state.user||!state.guild){setPfChip('pf-chip-name','','LOGIN');note.textContent='Login with an approved player account.';input.disabled=true;return;}
  try{
    const {data,error}=await db.rpc('get_my_gvg_guild_name_change_status');if(error)throw error;
    const row=Array.isArray(data)?(data[0]||null):data;state.guildNameChangeStatus=row;
    const status=String(row?.request_status||'');
    const requested=String(row?.requested_guild_name||'');
    const availableAt=row?.name_change_available_at?new Date(row.name_change_available_at):null;
    const cooldown=Boolean(availableAt&&Number.isFinite(availableAt.getTime())&&availableAt.getTime()>Date.now()+60000);
    if(status==='pending'){
      setPfChip('pf-chip-name','pending','PENDING APPROVAL');
      note.textContent=`Your request for "${requested}" is waiting for Admin approval. Your current name stays active until then.`;
      input.disabled=true;
    }else if(cooldown){
      setPfChip('pf-chip-name','locked','LOCKED');
      note.textContent=`Locked until ${formatDateTime(availableAt.toISOString())} Pakistan time (3-day rule after an approved change).`;
      input.disabled=true;
    }else{
      setPfChip('pf-chip-name','ready','READY');
      note.textContent=status==='rejected'?'Your last request was rejected. A new name needs Admin approval.':'A new name needs Admin approval. Your current name stays active until then.';
      input.disabled=false;
    }
  }catch(error){
    state.guildNameChangeStatus=null;
    setPfChip('pf-chip-name','locked','UNAVAILABLE');
    note.textContent=`Could not check the name status: ${humanizeError(error)}`;
    input.disabled=true;
    console.error('Player name-change status check failed:',error);
  }
}
function myGuildProfileRow(){
  const myNorm=normalizeGuild(state.guild?.guild_name_normalized||state.guild?.guild_name||'');
  return (state.guildProfiles||[]).find(p=>normalizeGuild(p.guild_name_normalized||p.guild_name||'')===myNorm)||null;
}
function logoLockInfo(profile){
  const changed=profile?.guild_logo_changed_at?new Date(profile.guild_logo_changed_at).getTime():0;
  const readyAt=changed?changed+3*24*60*60*1000:0;
  return {locked:Boolean(readyAt&&readyAt>Date.now()),readyAt,hasLogo:Boolean(profile?.guild_logo_url)};
}
async function refreshMyProfileForm(){
  const g=state.guild;
  if(!g||!$('my-profile-form'))return;
  $('pf-current-name').textContent=g.guild_name||'—';
  $('pf-current-contact').textContent=g.contact?formatContact(g.contact):'—';
  if(!(state.guildProfiles||[]).length){try{await loadPublicGuildProfiles();}catch{}}
  const mine=myGuildProfileRow();
  $('pf-current-uid').textContent=mine?.guild_uid?String(mine.guild_uid):'Not added yet';
  const lock=logoLockInfo(mine);
  const logoInput=$('pf-logo');
  $('pf-current-logo').textContent=lock.hasLogo?'A logo is set. PNG / JPG / WEBP, max 2 MB.':'No logo yet. PNG / JPG / WEBP, max 2 MB.';
  if(lock.locked){
    setPfChip('pf-chip-logo','locked','LOCKED');
    $('pf-note-logo').textContent=`Locked until ${formatDateTime(new Date(lock.readyAt).toISOString())} Pakistan time (3-day rule).`;
    if(logoInput){logoInput.value='';logoInput.disabled=true;}
  }else{
    setPfChip('pf-chip-logo','ready','READY');
    $('pf-note-logo').textContent=lock.hasLogo?'After you change the logo it is locked for 3 days.':'Your first logo upload is allowed at once. After that it is locked for 3 days.';
    if(logoInput)logoInput.disabled=false;
  }
  const uidInput=$('pf-uid');if(uidInput)uidInput.disabled=false;
  await loadMyGuildNameChangeStatus();
}
async function saveMyProfile(e){
  e.preventDefault();clearStatus('my-profile-status');
  if(!guildApproved())return showStatus('my-profile-status','error','Only an approved, active player can update its profile.');
  const nameNew=$('pf-name').value.trim().replace(/\s+/g,' ');
  const contactNew=$('pf-contact').value.trim();
  const uidNew=$('pf-uid').value.trim();
  const file=$('pf-logo').files?.[0]||null;
  if(!nameNew&&!contactNew&&!uidNew&&!file)return showStatus('my-profile-status','error','Nothing to save. Fill in at least one field.');
  const results=[];let anyError=false,anyOk=false;
  const add=(kind,text)=>{results.push({kind,text});if(kind==='error')anyError=true;if(kind==='ok')anyOk=true;};
  setBusy('my-profile-save',true,'SAVE CHANGES');
  try{
    await refreshMyProfileForm();
    const mine=myGuildProfileRow();
    const lock=logoLockInfo(mine);

    /* ---- UID + logo (one database call) ---- */
    const currentUid=String(mine?.guild_uid||'');
    const uidChanged=Boolean(uidNew)&&uidNew!==currentUid;
    const useLogo=Boolean(file)&&!lock.locked;
    if(file&&lock.locked)add('skip',`Logo skipped: locked until ${formatDateTime(new Date(lock.readyAt).toISOString())} Pakistan time.`);
    if(uidNew&&!uidChanged)add('skip','UID skipped: it is already '+uidNew+'.');
    if(uidChanged||useLogo){
      let uploaded=null;
      const previousLogo=mine?.guild_logo_url??state.guild?.guild_logo_url??null;
      try{
        let logoUrl=previousLogo;
        if(useLogo){uploaded=await uploadGuildLogo(file);logoUrl=uploaded;}
        const {error}=await db.rpc('save_gvg_guild_profile',{p_guild_uid:(uidChanged?uidNew:currentUid)||null,p_logo_url:logoUrl});
        if(error)throw error;
        if(useLogo&&previousLogo&&previousLogo!==logoUrl)await removeReplacedStorageObject(previousLogo,'guild-logos');
        add('ok',[uidChanged?'Player UID updated':'',useLogo?'Player logo updated':''].filter(Boolean).join(' and ')+'.');
        $('pf-uid').value='';$('pf-logo').value='';
      }catch(error){
        if(uploaded)await removeReplacedStorageObject(uploaded,'guild-logos');
        add('error','UID / logo: '+humanizeError(error));
      }
    }

    /* ---- Contact number ---- */
    if(contactNew){
      const digits=contactNew.replace(/\D/g,'');
      if(digits.length<10||digits.length>15)add('error','Phone number: enter 10 to 15 digits.');
      else{
        try{
          const {error}=await db.rpc('update_my_gvg_contact',{p_contact:contactNew});
          if(error)throw error;
          add('ok','Phone number updated. New challenges will use it.');
          $('pf-contact').value='';
        }catch(error){add('error','Phone number: '+humanizeError(error));}
      }
    }

    /* ---- Guild name (goes to Admin approval) ---- */
    if(nameNew){
      const st=state.guildNameChangeStatus;
      const availableAt=st?.name_change_available_at?new Date(st.name_change_available_at):null;
      if(st?.request_status==='pending')add('skip','Name skipped: a name request is already waiting for Admin approval.');
      else if(availableAt&&Number.isFinite(availableAt.getTime())&&availableAt.getTime()>Date.now()+60000)add('skip',`Name skipped: locked until ${formatDateTime(availableAt.toISOString())} Pakistan time.`);
      else if(!isSimpleGuildName(nameNew))add('error','Name: '+SIMPLE_GUILD_NAME_MESSAGE);
      else if(normalizeGuild(nameNew)===normalizeGuild(state.guild?.guild_name))add('skip','Name skipped: it is the same as your current name.');
      else{
        try{
          const {error}=await db.rpc('request_gvg_guild_name_change',{p_requested_guild_name:nameNew});
          if(error)throw error;
          add('ok',`Name request "${nameNew}" sent to Admin for approval. Your current name stays active until it is approved.`);
          $('pf-name').value='';
        }catch(error){add('error','Name: '+humanizeError(error));}
      }
    }

    clearSectionCache('member:guild-profiles');cacheClear('rpc:get_gvg_public_guild_profiles');cacheClear('rpc:get_gvg_badges_v2');
    try{await loadMyGuild();await renderMemberIdentity();await loadPublicGuildProfiles();markSectionLoaded('member:guild-profiles');}catch(refreshError){console.warn('Profile refresh failed:',refreshError);}
    await loadMyGuildHub();
    await refreshMyProfileForm();
  }finally{setBusy('my-profile-save',false,'SAVE CHANGES');}
  const el=$('my-profile-status');
  if(el){
    el.className=`status show ${anyError?'error':(anyOk?'ok':'error')}`;
    el.innerHTML=`<ul class="pf-results">${results.map(r=>`<li>${r.kind==='ok'?'✅':(r.kind==='skip'?'⏸️':'⚠️')} ${escapeHtml(r.text)}</li>`).join('')}</ul>`;
  }
}
async function submitGuildNameChangeRequest(e){
  e.preventDefault();clearStatus('guild-name-change-status');
  if(!guildApproved())return showStatus('guild-name-change-status','error','Only an approved, active player can request a name change.');
  const liveStatus=state.guildNameChangeStatus;
  const availableAt=liveStatus?.name_change_available_at?new Date(liveStatus.name_change_available_at):null;
  if(liveStatus?.request_status==='pending')return showStatus('guild-name-change-status','error','Your current name-change request is already pending Admin approval.');
  if(availableAt&&Number.isFinite(availableAt.getTime())&&availableAt.getTime()>Date.now()+60000)return showStatus('guild-name-change-status','error',`Name-change cooldown is active until ${formatDateTime(availableAt.toISOString())} Pakistan time.`);
  const requested=$('guild-name-change-input').value.trim().replace(/\s+/g,' ');
  if(!isSimpleGuildName(requested))return showStatus('guild-name-change-status','error',SIMPLE_GUILD_NAME_MESSAGE);
  if(normalizeGuild(requested)===normalizeGuild(state.guild?.guild_name))return showStatus('guild-name-change-status','error','Enter a different player name.');
  try{
    setBusy('guild-name-change-submit',true,'SENDING REQUEST');
    const {error}=await db.rpc('request_gvg_guild_name_change',{p_requested_guild_name:requested});if(error)throw error;
    $('guild-name-change-input').value='';
    showStatus('guild-name-change-status','ok','Name-change request sent. Your current name has not changed. Admin approval is required.');
    await loadMyGuildNameChangeStatus();
  }catch(error){showStatus('guild-name-change-status','error',humanizeError(error));}
  finally{setBusy('guild-name-change-submit',false,'SEND NAME CHANGE REQUEST');await loadMyGuildNameChangeStatus();}
}
function renderAdminGuildNameChangeRequests(){
  const target=$('admin-name-change-list');if(!target)return;
  const rows=state.guildNameChangeRequests||[];
  const tab=$('admin-name-change-tab');if(tab)tab.textContent='NAME CHANGE REQUESTS';
  target.innerHTML=rows.length?rows.map(r=>`<article class="challenge-card"><div class="meta-row"><div><div class="kicker">Pending approval</div><div class="name">${escapeHtml(r.current_guild_name||'Guild')} → ${escapeHtml(r.requested_guild_name||'New name')}</div><div class="subtle">Requested: ${escapeHtml(formatDateTime(r.requested_at))} PKT</div><div class="subtle">Request ID: ${escapeHtml(String(r.id||'').slice(0,8))}</div></div><span class="status-pill status-pending">PENDING</span></div><div class="divider"></div><div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn btn-green btn-small" type="button" data-action="approve-guild-name-change" data-id="${escapeHtml(r.id)}">APPROVE NAME</button><button class="btn btn-red btn-small" type="button" data-action="reject-guild-name-change" data-id="${escapeHtml(r.id)}">REJECT REQUEST</button></div></article>`).join(''):'<div class="empty">No pending player name-change requests.</div>';
}
async function loadAdminGuildNameChangeRequests(){
  const target=$('admin-name-change-list');if(target)target.innerHTML='<div class="empty">Loading name-change requests...</div>';
  try{const {data,error}=await adminDb.rpc('admin_get_gvg_guild_name_change_requests');if(error)throw error;state.guildNameChangeRequests=data||[];renderAdminGuildNameChangeRequests();window.gvgStaffRecount?.('names');}
  catch(error){if(target)target.innerHTML=`<div class="empty">Could not load requests: ${escapeHtml(humanizeError(error))}</div>`;console.error('Name-change requests failed:',error);}
}
async function reviewGuildNameChangeRequest(id,approve){
  const request=(state.guildNameChangeRequests||[]).find(r=>String(r.id)===String(id));if(!request)return;
  const decision=approve?'APPROVE':'REJECT';
  let reason='';
  if(approve){
    const yes=await appConfirm(`Are you sure you want to approve this name change?\n\n${request.current_guild_name} → ${request.requested_guild_name}`,{title:'Approve name change',confirmText:'YES',cancelText:'NO'});
    if(!yes)return;
  }else{
    const typed=await appPrompt(`Enter the reason for rejecting ${request.current_guild_name} → ${request.requested_guild_name}.`,'Name-change request not approved.',{title:'Reject player name change',confirmText:'REJECT REQUEST',placeholder:'Reason for rejection',required:true,danger:true});
    if(typed===null)return;
    reason=typed;
  }
  try{const {error}=await adminDb.rpc('admin_review_gvg_guild_name_change',{p_request_id:id,p_approve:approve,p_reason:reason.trim()||null});if(error)throw error;
    if(approve)invalidateGuildDirectoryCaches();
    showStatus('admin-name-change-status','ok',approve?`Player name approved: ${request.current_guild_name} is now ${request.requested_guild_name}.`:'Player name-change request rejected.');
    await Promise.all([loadAdminGuildNameChangeRequests(),loadAdminGuilds()]);
  }catch(error){showStatus('admin-name-change-status','error',humanizeError(error));}
}

function trophySvg(){return `<svg viewBox="0 0 220 250" role="img" aria-label="Gold and ruby 3D 1V1 championship trophy" focusable="false"><defs>
<linearGradient id="gvg-cup-front" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#fff7c8"/><stop offset=".16" stop-color="#f7d36b"/><stop offset=".34" stop-color="#9e6719"/><stop offset=".52" stop-color="#fff0a0"/><stop offset=".72" stop-color="#cc8b21"/><stop offset="1" stop-color="#fff0a0"/></linearGradient>
<linearGradient id="gvg-cup-side" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#57340a"/><stop offset=".34" stop-color="#b87919"/><stop offset=".62" stop-color="#70430d"/><stop offset="1" stop-color="#2d220b"/></linearGradient>
<linearGradient id="gvg-cup-rim" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#fffbd5"/><stop offset=".32" stop-color="#e4b64c"/><stop offset=".65" stop-color="#80500f"/><stop offset="1" stop-color="#ffeaa0"/></linearGradient>
<linearGradient id="gvg-cup-green" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#d6ffd9"/><stop offset=".24" stop-color="#4dff5b"/><stop offset=".56" stop-color="#10c81e"/><stop offset="1" stop-color="#054a0a"/></linearGradient>
<linearGradient id="gvg-cup-base" x1="0" y1="0" x2="1" y2="0"><stop stop-color="#332008"/><stop offset=".18" stop-color="#f0c75c"/><stop offset=".45" stop-color="#8a5a13"/><stop offset=".72" stop-color="#ffe6a0"/><stop offset="1" stop-color="#503008"/></linearGradient>
<radialGradient id="gvg-cup-glow"><stop stop-color="#ffd27a" stop-opacity=".42"/><stop offset="1" stop-color="#10c81e" stop-opacity="0"/></radialGradient>
<filter id="gvg-cup-shadow" x="-40%" y="-35%" width="180%" height="190%"><feGaussianBlur stdDeviation="5"/></filter>
</defs>
<ellipse cx="110" cy="225" rx="74" ry="13" fill="#000" opacity=".65" filter="url(#gvg-cup-shadow)"/><ellipse cx="110" cy="220" rx="68" ry="15" fill="url(#gvg-cup-glow)"/>
<!-- Deep rear/side silhouette gives the cup visible thickness when tilted. -->
<path d="M48 47Q30 42 25 55Q21 93 54 111L68 113L74 100L59 93Q39 78 42 59L53 61Z" fill="url(#gvg-cup-side)" stroke="#4a2d0a" stroke-width="3"/>
<path d="M172 47Q190 42 195 55Q199 93 166 111L152 113L146 100L161 93Q181 78 178 59L167 61Z" fill="url(#gvg-cup-side)" stroke="#4a2d0a" stroke-width="3"/>
<path d="M51 37L169 37L160 93Q156 120 128 132L126 158L94 158L92 132Q64 120 60 93Z" fill="url(#gvg-cup-side)" stroke="#4e300a" stroke-width="4" stroke-linejoin="round"/>
<path d="M55 39L165 39L157 90Q153 113 110 130Q67 113 63 90Z" fill="url(#gvg-cup-front)" stroke="#fff0a0" stroke-width="2.5" stroke-linejoin="round"/>
<!-- Inner cup panel, bevelled edges and engraved facets. -->
<path d="M68 49L152 49L145 88Q142 106 110 119Q78 106 75 88Z" fill="#704711" opacity=".75"/>
<path d="M72 48L148 48L142 85Q139 101 110 114Q81 101 78 85Z" fill="url(#gvg-cup-front)" stroke="#fff4c0" stroke-width="1.6"/>
<path d="M72 49L87 55L87 91L101 108L82 94Q77 89 75 77Z" fill="#fff6ce" opacity=".55"/>
<path d="M148 49L135 55L132 91L119 108L138 94Q143 89 145 77Z" fill="#6d410c" opacity=".50"/>
<path d="M110 58L131 80L110 103L89 80Z" fill="url(#gvg-cup-green)" stroke="#f7d66e" stroke-width="3" stroke-linejoin="round"/>
<path d="M110 64L122 80L110 93Z" fill="#e3ffe5" opacity=".85"/><path d="M110 64L98 80L110 93Z" fill="#0d7d15" opacity=".92"/>
<path d="M58 38L162 38L165 46L55 46Z" fill="url(#gvg-cup-rim)" stroke="#68410e" stroke-width="2"/>
<path d="M49 39Q110 31 171 39" fill="none" stroke="#fff6c1" stroke-width="3" stroke-linecap="round"/>
<!-- Stem and beveled plinth. -->
<path d="M94 128L126 128L131 166L119 176L101 176L89 166Z" fill="url(#gvg-cup-side)" stroke="#5d3a0b" stroke-width="3"/>
<path d="M100 132L120 132L124 163L116 169L104 169L96 163Z" fill="url(#gvg-cup-front)" stroke="#ffe8a0" stroke-width="2"/>
<path d="M101 140L119 140L117 158L103 158Z" fill="url(#gvg-cup-green)" stroke="#f7d66e" stroke-width="1.5"/>
<path d="M78 169L142 169L151 188L69 188Z" fill="url(#gvg-cup-side)" stroke="#4e300a" stroke-width="3"/>
<path d="M71 176L149 176L143 187L77 187Z" fill="url(#gvg-cup-rim)" stroke="#fff0a0" stroke-width="1.5"/>
<path d="M62 188L158 188L170 204L50 204Z" fill="url(#gvg-cup-side)" stroke="#4e300a" stroke-width="3"/>
<path d="M55 191L165 191L156 201L64 201Z" fill="url(#gvg-cup-base)" stroke="#ffe6a0" stroke-width="1.5"/>
<path d="M47 204L173 204L182 215L38 215Z" fill="url(#gvg-cup-rim)" stroke="#70470f" stroke-width="3"/>
<path d="M40 214L180 214L174 225L46 225Z" fill="url(#gvg-cup-base)" stroke="#3d290a" stroke-width="3"/>
<path d="M70 52L76 79M82 45L86 57M143 50L137 76" stroke="#fffbd7" stroke-width="3" stroke-linecap="round" opacity=".76"/>
<path d="M52 233H168" stroke="#4dff5b" stroke-width="2.5" stroke-linecap="round" opacity=".85"/>
</svg>`;}
function bindTrophy3D(root=document){root.querySelectorAll('[data-trophy-3d]:not([data-trophy-bound])').forEach(el=>{el.dataset.trophyBound='1';let down=false,lastX=0,lastY=0,rx=-7,ry=-8,pointerId=null;const apply=()=>{el.style.transform=`perspective(1050px) rotateX(${rx}deg) rotateY(${ry}deg)`;};apply();el.addEventListener('pointerdown',e=>{down=true;pointerId=e.pointerId;lastX=e.clientX;lastY=e.clientY;el.classList.add('is-dragging');try{el.setPointerCapture(e.pointerId);}catch{};e.preventDefault();});el.addEventListener('pointermove',e=>{if(!down||e.pointerId!==pointerId)return;const dx=e.clientX-lastX,dy=e.clientY-lastY;lastX=e.clientX;lastY=e.clientY;/* Keep the cup broadside: never rotate to a paper-thin edge view. */ry=Math.max(-42,Math.min(42,ry+dx*.55));rx=Math.max(-27,Math.min(27,rx-dy*.45));apply();});const end=e=>{if(pointerId!==null&&e?.pointerId!==undefined&&e.pointerId!==pointerId)return;down=false;pointerId=null;el.classList.remove('is-dragging');};el.addEventListener('pointerup',end);el.addEventListener('pointercancel',end);el.addEventListener('lostpointercapture',end);});}

/* Monthly tournaments are SEASONS: September 2026 = Season 1, October 2026 = Season 2, November = Season 3,
   December = Season 4, January 2027 = Season 5, and so on (counted without a break). */
const GVG_SEASON_BASE_YEAR=2026, GVG_SEASON_BASE_MONTH=9;
function hofSeasonNumber(year,month){return (Number(year)-GVG_SEASON_BASE_YEAR)*12+Number(month)-GVG_SEASON_BASE_MONTH+1;}
/* In 2026 nothing was played before September, so a saved number below 9 is read directly as the season number (1, 2, ...). */
function hofSeasonOf(year,p){return (Number(year)===GVG_SEASON_BASE_YEAR&&Number(p)<GVG_SEASON_BASE_MONTH)?Number(p):hofSeasonNumber(year,p);}
function hofSeasonMonthName(season){const m=((Number(season)+GVG_SEASON_BASE_MONTH-2)%12+12)%12+1;return HOF_MONTH_NAMES[m-1];}
function hallPeriodLabel(type,number,year){
  if(type==='weekly')return `WEEK ${number}`;
  const y=Number(year)||Number(state.hofYear)||new Date().getFullYear();
  const season=hofSeasonOf(y,number);
  return season>=1?`SEASON ${season}`:new Intl.DateTimeFormat('en',{month:'long'}).format(new Date(Date.UTC(2020,number-1,1)));
}
const HOF_MONTH_NAMES=['JANUARY','FEBRUARY','MARCH','APRIL','MAY','JUNE','JULY','AUGUST','SEPTEMBER','OCTOBER','NOVEMBER','DECEMBER'];
function isDefaultHofLabel(value){return /^(WEEK\s+\d+\s+CHAMPION|MONTHLY\s+CHAMPION|JANUARY\s+CHAMPION|FEBRUARY\s+CHAMPION|MARCH\s+CHAMPION|APRIL\s+CHAMPION|MAY\s+CHAMPION|JUNE\s+CHAMPION|JULY\s+CHAMPION|AUGUST\s+CHAMPION|SEPTEMBER\s+CHAMPION|OCTOBER\s+CHAMPION|NOVEMBER\s+CHAMPION|DECEMBER\s+CHAMPION)$/i.test(String(value||'').trim());}
function syncHofAwardLabelFromPeriod(force=false){
  const label=$('hof-award-label'),type=$('hof-award-type'),period=$('hof-award-period');
  if(!label||!type||!period)return;
  const current=String(label.value||'').trim();
  if(force||label.dataset.autoGenerated==='1'||!current||isDefaultHofLabel(current)){
    const number=Number(period.value)||1;
    label.value=type.value==='weekly'?`WEEK ${number} CHAMPION`:`${hallPeriodLabel('monthly',number,Number($('hof-award-year')?.value)||new Date().getFullYear())} CHAMPION`;
    label.dataset.autoGenerated='1';
  }
}
function isGenericTrophyLabel(label,type,period){
  const value=String(label||'').trim().replace(/\s+/g,' ').toUpperCase();
  const canonical=`${hallPeriodLabel(type,period)} CHAMPION`.toUpperCase();
  if(!value||value===canonical)return true;
  return /^(WEEK\s+\d+\s+CHAMPION|MONTHLY\s+CHAMPION|JANUARY\s+CHAMPION|FEBRUARY\s+CHAMPION|MARCH\s+CHAMPION|APRIL\s+CHAMPION|MAY\s+CHAMPION|JUNE\s+CHAMPION|JULY\s+CHAMPION|AUGUST\s+CHAMPION|SEPTEMBER\s+CHAMPION|OCTOBER\s+CHAMPION|NOVEMBER\s+CHAMPION|DECEMBER\s+CHAMPION)$/.test(value);
}
function canonicalTrophyTitle(award){
  const type=award?.award_type==='monthly'?'monthly':'weekly';
  const period=Number(award?.period_number)||1;
  return `${hallPeriodLabel(type,period,award?.award_year)} CHAMPION`;
}
function customTrophyLabel(award){
  const value=String(award?.trophy_label||'').trim();
  return value&&!isGenericTrophyLabel(value,award?.award_type,Number(award?.period_number))?value:'';
}
async function loadHallOfFame(){
  try{
    const [settingsRes,yearsRes]=await Promise.all([readRpc('get_gvg_hof_settings'),readRpc('get_gvg_hall_of_fame_years',{p_award_type:state.hofMode})]);
    if(settingsRes.error)throw settingsRes.error;if(yearsRes.error)throw yearsRes.error;
    const s=Array.isArray(settingsRes.data)?settingsRes.data[0]:settingsRes.data;if(s)state.hofSettings=s;
    const years=(yearsRes.data||[]).map(x=>Number(x&&typeof x==='object'?x.award_year:x)).filter(Number.isFinite);state.hofYears=years;if(!state.hofYear||!years.includes(Number(state.hofYear)))state.hofYear=Number(state.hofSettings.season_year||years[0]||new Date().getFullYear());
    document.querySelectorAll('[data-hof-type]').forEach(b=>b.classList.toggle('active',b.dataset.hofType===state.hofMode));
    renderHofYearGrid(years);await loadHallOfFameYear();
  }catch(error){console.error('Hall of Fame load failed:',error);$('hof-year-grid').innerHTML=`<div class="empty">Could not load Hall of Fame. Run the supplied Supabase migration first. ${escapeHtml(humanizeError(error))}</div>`;}
}
function renderHofYearGrid(years){const target=$('hof-year-grid');if(!target)return;target.innerHTML=(years||[]).length?years.map(y=>`<button class="hof-year-tile ${Number(y)===Number(state.hofYear)?'active':''}" type="button" data-action="hof-select-year" data-year="${Number(y)}">${Number(y)}<small>${state.hofMode==='weekly'?'WEEKLY SEASON':'MONTHLY ARCHIVE'}</small></button>`).join(''):'<div class="empty">No years available.</div>';}
async function loadHallOfFameYear(){
  const target=$('hof-selected-award');if(target)target.innerHTML='<div class="empty">Loading trophy archive...</div>';
  const {data,error}=await readRpc('get_gvg_hall_of_fame',{p_award_type:state.hofMode,p_award_year:Number(state.hofYear)});if(error)throw error;state.hofAwards=data||[];updateHofStats();
  const heading=$('hof-period-heading');if(heading)heading.textContent=state.hofMode==='weekly'?`${state.hofYear} • SELECT WEEK`:`${state.hofYear} • SELECT SEASON`;
  const maxAwardWeek=Math.max(0,...state.hofAwards.filter(a=>a.award_type==='weekly').map(a=>Number(a.period_number)||0));
  const maxAwardMonth=Math.max(0,...state.hofAwards.filter(a=>a.award_type==='monthly').map(a=>Number(a.period_number)||0));
  const selectedYear=Number(state.hofYear),seasonYear=Number(state.hofSettings.season_year);
  /* A new week tile appears by itself: the grid always reaches the highest week that has a champion (or the current week setting). */
  const maxWeek=selectedYear===seasonYear?Math.max(Number(state.hofSettings.current_week||1),maxAwardWeek):(selectedYear<seasonYear?Math.max(53,maxAwardWeek):Math.max(1,maxAwardWeek));
  let periods;
  if(state.hofMode==='weekly'){periods=Array.from({length:Math.max(1,Math.min(60,maxWeek))},(_,i)=>i+1);}
  else{
    const now=new Date(),curYear=now.getFullYear(),curMonth=now.getMonth()+1;
    const first=selectedYear===GVG_SEASON_BASE_YEAR?GVG_SEASON_BASE_MONTH:1;
    const last=selectedYear<curYear?12:(selectedYear===curYear?Math.max(curMonth,maxAwardMonth):Math.max(maxAwardMonth,0));
    const bySeason=new Map();
    state.hofAwards.filter(x=>x.award_type==='monthly').forEach(x=>{const p=Number(x.period_number);bySeason.set(hofSeasonOf(selectedYear,p),p);});
    for(let m=first;m<=Math.min(12,last);m+=1){const sn=hofSeasonOf(selectedYear,m);if(!bySeason.has(sn))bySeason.set(sn,m);}
    periods=[...bySeason.entries()].sort((x,y)=>x[0]-y[0]).map(e=>e[1]);
  }
  const count=periods.length;
  $('hof-period-grid').innerHTML=periods.slice().sort((a,b)=>{const fa=state.hofAwards.some(x=>Number(x.period_number)===a),fb=state.hofAwards.some(x=>Number(x.period_number)===b);return fa!==fb?(fa?-1:1):b-a;}).map(n=>{const found=state.hofAwards.find(a=>Number(a.period_number)===n);const logo=found&&found.guild_logo_url?String(found.guild_logo_url):'';const latest=found&&n===Math.max(...state.hofAwards.map(a=>Number(a.period_number)));return `<button class="hof-period-tile ${found?'has-award':'is-empty'}${logo?' has-logo':''} ${Number(state.hofPeriod)===n?'active':''}" type="button" data-action="hof-select-period" data-period="${n}">${latest?'<i class="pt-new">NEW</i>':''}<span class="pt-ring">${found?(logo?`<img src="${escapeHtml(logo)}" alt="" loading="lazy" decoding="async" />`:'🏆'):'🔒'}</span><b>${escapeHtml(hallPeriodLabel(state.hofMode,n,state.hofYear))}</b>${state.hofMode==='monthly'?`<em class="pt-month">${hofSeasonMonthName(hofSeasonOf(state.hofYear,n))}</em>`:''}<small>${found?escapeHtml(found.guild_name||'CHAMPION'):'AWAITING'}</small></button>`;}).join('');
  if(!state.hofPeriod||!periods.includes(Number(state.hofPeriod))){const got=(state.hofAwards||[]).map(a=>Number(a.period_number)).filter(n=>periods.includes(n));state.hofPeriod=got.length?Math.max(...got):periods[periods.length-1];}renderHallSelectedAward();
}
function updateHofStats(){
  const list=(state.hofAwards||[]).filter(a=>String(a.award_type)===String(state.hofMode)&&Number(a.award_year)===Number(state.hofYear));
  const set=id=>$(id);
  if(set('hof2-total')) set('hof2-total').textContent=String(list.length);
  if(set('hof2-champs')) set('hof2-champs').textContent=String(new Set(list.map(a=>a.guild_name_normalized||normalizeGuild(a.guild_name))).size);
  const latest=list.slice().sort((a,b)=>Number(b.period_number)-Number(a.period_number))[0];
  if(set('hof2-latest')) set('hof2-latest').textContent=latest?String(latest.guild_name||'—'):'—';
}
function currentHallAward(){
  return (state.hofAwards||[]).find(x=>String(x.award_type)===String(state.hofMode)&&Number(x.award_year)===Number(state.hofYear)&&Number(x.period_number)===Number(state.hofPeriod))||null;
}
function renderHallSelectedAward(){
  const target=$('hof-selected-award');if(!target)return;
  document.querySelectorAll('[data-action="hof-select-period"]').forEach(b=>b.classList.toggle('active',Number(b.dataset.period)===Number(state.hofPeriod)));
  const a=currentHallAward();
  const periodName=hallPeriodLabel(state.hofMode,state.hofPeriod);
  if(!a){
    target.innerHTML=`<div class="hof-awaiting-card"><div class="hof-awaiting-icon">♔</div><div><strong>${escapeHtml(periodName)} ${escapeHtml(String(state.hofYear||''))} · CHAMPION NOT ADDED</strong><div class="hof-awaiting-copy">This period is saved in the archive. When the Admin awards its official trophy, the champion showcase will appear here.</div></div><button class="btn btn-gold btn-small" type="button" data-action="hof-open-details">VIEW PERIOD</button></div>`;
    return;
  }
  const date=a.awarded_at?formatDateTime(a.awarded_at):'';
  const logoUrl=a.guild_logo_url||'';
  const logoHtml=logoUrl?`<img src="${escapeHtml(logoUrl)}" alt="" loading="lazy" />`:'<span>🛡️</span>';
  target.innerHTML=`<article class="hof-award-card hof2-showcase"><div class="hof2-spot" aria-hidden="true"></div><div class="hof2-ribbon">${escapeHtml(canonicalTrophyTitle(a))}</div><div class="hof2-stage"><div class="trophy-3d trophy-inline" data-trophy-3d aria-label="Drag to rotate trophy">${trophySvg()}</div></div><div class="hof2-champ"><div class="hof2-logo">${logoHtml}</div><div class="hof2-guild">${escapeHtml(a.guild_name)}</div><div class="hof2-uid">PLAYER UID · ${escapeHtml(a.guild_uid||'NOT ADDED')}</div><div class="hof2-meta">${escapeHtml(String(a.award_year))} · ${escapeHtml(hallPeriodLabel(a.award_type,Number(a.period_number)))}${date?' · '+escapeHtml(date):''}</div>${customTrophyLabel(a)?`<div class="hof2-notes">${escapeHtml(customTrophyLabel(a))}</div>`:''}${a.notes?`<div class="hof2-notes">${escapeHtml(a.notes)}</div>`:''}<div class="hof2-cta"><button class="btn btn-gold btn-small" type="button" data-action="hof-open-details">OPEN CHAMPION SHOWCASE ↗</button></div></div></article>`;
  bindTrophy3D(target);
}
async function openHallOfFamePeriodDetails(){
  const period=Number(state.hofPeriod)||1;
  const year=Number(state.hofYear)||Number(state.hofSettings?.season_year)||new Date().getFullYear();
  const mode=state.hofMode==='monthly'?'monthly':'weekly';
  const periodLabel=hallPeriodLabel(mode,period);
  let award=currentHallAward();
  if(!award){
    openModal(`<div class="hof-detail-shell hof-detail-awaiting"><div class="hof-detail-top"><div><div class="hof-detail-kicker">7TH UNIVERSE · CHAMPIONS LEGACY</div><h2>${escapeHtml(periodLabel)} ${year}</h2><p>This archive slot is ready, but the official champion trophy has not been added yet.</p></div><button class="close-btn" type="button" data-action="close-modal" aria-label="Close champion details">×</button></div><div class="hof-awaiting-hero"><div class="hof-awaiting-orbit"><div class="trophy-3d trophy-awaiting" data-trophy-3d aria-label="Drag to rotate trophy">${trophySvg()}</div></div><span class="hof-detail-status-pill">AWAITING OFFICIAL CHAMPION</span><h3>${escapeHtml(periodLabel)} · ${year}</h3><p>When the Admin awards this period, the player logo, name, Player UID and official trophy details will appear in this showcase.</p><button class="btn btn-gold" type="button" data-action="close-modal">BACK TO HALL OF FAME</button></div></div>`, 'hof-detail-modal');
    bindTrophy3D($('modal'));return;
  }
  let profile=(state.guildProfiles||[]).find(p=>String(p.guild_name_normalized||normalizeGuild(p.guild_name))===String(award.guild_name_normalized||normalizeGuild(award.guild_name)))||null;
  if(!profile||(!profile.guild_logo_url&&!award.guild_logo_url)){
    try{
      const {data,error}=await readRpc('get_gvg_public_guild_profiles');
      if(!error&&Array.isArray(data)){
        state.guildProfiles=data;
        profile=data.find(p=>String(p.guild_name_normalized||normalizeGuild(p.guild_name))===String(award.guild_name_normalized||normalizeGuild(award.guild_name)))||profile;
      }
    }catch(error){console.warn('Player logo could not be refreshed for Hall of Fame modal:',error);}
  }
  const logo=award.guild_logo_url||profile?.guild_logo_url||'';
  const avatar=logo?`<img src="${escapeHtml(logo)}" alt="${escapeHtml(award.guild_name)} player logo" />`:`<span class="hof-detail-avatar-fallback">🛡️</span>`;
  const played=profile?numberMetric(profile,'total_played'):null;
  const wins=profile?numberMetric(profile,'wins'):null;
  const losses=profile?numberMetric(profile,'losses'):null;
  const winRate=profile?Number(profile.win_rate||0).toFixed(1)+'%':null;
  const date=award.awarded_at?formatDateTime(award.awarded_at):'Official award';
  const periodTitle=hallPeriodLabel(mode,Number(award.period_number),award.award_year);
  const typeTitle=mode==='weekly'?'WEEKLY CHAMPION':'MONTHLY CHAMPION';
  const detailHtml=`<div class="hof-detail-shell"><div class="hof-detail-top"><div><div class="hof-detail-kicker">7TH UNIVERSE · CHAMPIONS LEGACY</div><h2>HALL OF FAME</h2><p>Official champion archive · permanent recognition</p></div><button class="close-btn" type="button" data-action="close-modal" aria-label="Close champion showcase">×</button></div><div class="hof-detail-ribbon"><span>✦ ${escapeHtml(typeTitle)} ✦</span><strong>${escapeHtml(String(award.award_year))} · ${escapeHtml(periodTitle)}</strong></div><div class="hof-detail-layout"><section class="hof-detail-guild-panel"><div class="hof-detail-panel-kicker">CHAMPION PLAYER</div><div class="hof-detail-avatar">${avatar}</div><h3>${escapeHtml(award.guild_name||'Champion Player')}</h3><div class="hof-detail-uid-label">PLAYER UID</div><div class="hof-detail-uid">${escapeHtml(award.guild_uid||profile?.guild_uid||'NOT ADDED')}</div>${profile?`<div class="hof-detail-record"><div><small>PLAYED</small><strong>${played}</strong></div><div><small>WINS</small><strong>${wins}</strong></div><div><small>LOSSES</small><strong>${losses}</strong></div><div><small>WIN RATE</small><strong>${winRate}</strong></div></div>`:''}<div class="hof-detail-guild-tag">🏆 OFFICIAL HALL OF FAME PLAYER</div></section><section class="hof-detail-trophy-panel"><div class="hof-detail-trophy-glow"></div><div class="hof-detail-trophy-ring"></div><div class="trophy-3d trophy-modal" data-trophy-3d aria-label="Touch and drag to rotate the 3D-style trophy">${trophySvg()}</div><div class="hof-detail-touch-hint"><span>↔</span> TOUCH & DRAG TO ROTATE <span>↕</span></div><div class="hof-detail-floor"></div></section><section class="hof-detail-award-panel"><div class="hof-detail-panel-kicker">OFFICIAL AWARD</div><div class="hof-detail-laurel">♛</div><h3>${escapeHtml(canonicalTrophyTitle(award))}</h3>${customTrophyLabel(award)?`<div class="hof-detail-award-custom-label">${escapeHtml(customTrophyLabel(award))}</div>`:''}<div class="hof-detail-data"><span>SEASON / YEAR</span><strong>${escapeHtml(String(award.award_year))}</strong></div><div class="hof-detail-data"><span>PERIOD</span><strong>${escapeHtml(periodTitle)}</strong></div><div class="hof-detail-data"><span>AWARDED</span><strong>${escapeHtml(date)}</strong></div>${award.notes?`<div class="hof-detail-notes"><span>ADMIN NOTE</span><p>${escapeHtml(award.notes)}</p></div>`:''}<div class="hof-detail-seal">7U <small>CHAMPIONS</small></div></section></div><div class="hof-detail-footer"><span>★ LEGACY EARNED. LEGACY REMEMBERED. ★</span><button class="btn btn-gold" type="button" data-action="close-modal">CLOSE SHOWCASE</button></div></div>`;
  openModal(detailHtml,'hof-detail-modal');bindTrophy3D($('modal'));
}

async function changeHallType(type){if(!['weekly','monthly'].includes(type))return;window.gvgNotifySeen?.('hof:'+type);state.hofMode=type;state.hofYear=null;state.hofPeriod=0;await loadHallOfFame();}
function renderAdminHofAwards(){const target=$('admin-hof-awards-list');if(!target)return;const rows=(state.adminHofAwards||[]).sort((a,b)=>String(b.awarded_at).localeCompare(String(a.awarded_at)));target.innerHTML=rows.length?rows.slice(0,60).map(a=>`<div class="admin-hof-award-row"><div class="admin-hof-award-main"><strong>${escapeHtml(canonicalTrophyTitle(a))} — ${escapeHtml(a.guild_name)}</strong><small>${escapeHtml(String(a.award_year))} · ${escapeHtml(hallPeriodLabel(a.award_type,Number(a.period_number)))} · UID ${escapeHtml(a.guild_uid||'not added')}${customTrophyLabel(a)?' · '+escapeHtml(customTrophyLabel(a)):''}</small></div><button class="btn btn-red btn-small" type="button" data-action="admin-remove-hof-award" data-id="${escapeHtml(a.id)}">REMOVE</button></div>`).join(''):'<div class="empty">No official trophies have been awarded yet.</div>';}
async function loadHofAdmin(){cacheClear('rpc:get_gvg_h');
  try{
    const [profileRes,settingsRes,weeklyYearsRes,monthlyYearsRes]=await Promise.all([
      adminDb.rpc('get_gvg_public_guild_profiles'),adminDb.rpc('get_gvg_hof_settings'),
      adminDb.rpc('get_gvg_hall_of_fame_years',{p_award_type:'weekly'}),adminDb.rpc('get_gvg_hall_of_fame_years',{p_award_type:'monthly'})
    ]);
    for(const r of [profileRes,settingsRes,weeklyYearsRes,monthlyYearsRes])if(r.error)throw r.error;
    const profiles=profileRes.data||[];state.guildProfiles=profiles;
    $('hof-award-guild').innerHTML=profiles.length?profiles.map(p=>`<option value="${escapeHtml(p.guild_name_normalized)}">${escapeHtml(p.guild_name)}${p.guild_uid?' • UID '+escapeHtml(p.guild_uid):''}</option>`).join(''):'<option value="">No approved players found</option>';
    const settings=Array.isArray(settingsRes.data)?settingsRes.data[0]:settingsRes.data;if(settings){state.hofSettings=settings;$('hof-season-year').value=settings.season_year;$('hof-current-week').value=settings.current_week;$('hof-award-year').value=settings.season_year;$('hof-award-period').value=settings.current_week;$('hof-award-label').value=`WEEK ${settings.current_week} CHAMPION`;$('hof-award-label').dataset.autoGenerated='1';}
    const pairs=[['weekly',weeklyYearsRes.data||[]],['monthly',monthlyYearsRes.data||[]]],all=[];
    for(const [type,years] of pairs){for(const y of years){const result=await adminDb.rpc('get_gvg_hall_of_fame',{p_award_type:type,p_award_year:Number(y.award_year)});if(result.error)throw result.error;all.push(...(result.data||[]));}}
    state.adminHofAwards=all;renderAdminHofAwards();
  }catch(error){console.error('Admin HoF load failed:',error);showStatus('admin-status','error',`Hall of Fame controls: ${humanizeError(error)}. Apply database/05 migration first.`);const list=$('admin-hof-awards-list');if(list)list.innerHTML=`<div class="empty">${escapeHtml(humanizeError(error))}</div>`;}
}
async function saveHofSeasonSettings(e){e.preventDefault();clearStatus('hof-season-status');try{const year=Number($('hof-season-year').value),week=Number($('hof-current-week').value);const {error}=await adminDb.rpc('admin_update_gvg_hof_settings',{p_season_year:year,p_current_week:week});if(error)throw error;state.hofSettings={season_year:year,current_week:week};cacheClear('rpc:get_gvg_h');showStatus('hof-season-status','ok','Current Hall of Fame season settings saved.');await loadHofAdmin();}catch(error){showStatus('hof-season-status','error',humanizeError(error));}}
async function awardHofTrophy(e){e.preventDefault();clearStatus('hof-award-status');const type=$('hof-award-type').value,year=Number($('hof-award-year').value),period=Number($('hof-award-period').value),guildNorm=$('hof-award-guild').value,label=$('hof-award-label').value.trim(),notes=$('hof-award-notes').value.trim();if(!guildNorm||!label)return showStatus('hof-award-status','error','Choose an approved player and enter a trophy label.');const already=state.adminHofAwards.find(a=>a.award_type===type&&Number(a.award_year)===year&&Number(a.period_number)===period);if(already&&!await appConfirm(`${hallPeriodLabel(type,period)} ${year} already has ${already.guild_name} as champion. Replace this award with the selected player?`,{title:'Replace Hall of Fame champion',confirmText:'REPLACE AWARD',danger:true}))return;try{setBusy('hof-award-submit',true,'SAVING AWARD');const {error}=await adminDb.rpc('admin_add_gvg_hall_of_fame_award',{p_guild_name_normalized:guildNorm,p_award_type:type,p_award_year:year,p_period_number:period,p_trophy_label:label,p_notes:notes||null});if(error)throw error;cacheClear('rpc:get_gvg_h');cacheClear('rpc:get_gvg_badges_v2');showStatus('hof-award-status','ok','Official champion trophy saved to Hall of Fame and player profile.');await loadHofAdmin();}catch(error){showStatus('hof-award-status','error',humanizeError(error));}finally{setBusy('hof-award-submit',false,'AWARD TROPHY');}}
async function removeHofAward(id){const a=state.adminHofAwards.find(x=>String(x.id)===String(id));if(!a)return;if(!await appConfirm(`Remove the official Hall of Fame award?\n\n${a.trophy_label} — ${a.guild_name}\n\nMatch results and ranking points will not be deleted.`,{title:'Remove Hall of Fame award',confirmText:'REMOVE AWARD',danger:true}))return;try{const {error}=await adminDb.rpc('admin_remove_gvg_hall_of_fame_award',{p_award_id:id});if(error)throw error;showStatus('admin-status','ok','Hall of Fame trophy removed.');await loadHofAdmin();}catch(error){showStatus('admin-status','error',humanizeError(error));}}

/* ------------------------- Events ------------------------- */
/* Do not fetch stored proof screenshots until the user expands a proof panel. */
document.addEventListener('toggle',(event)=>{
  const panel=event.target;
  if(!(panel instanceof HTMLDetailsElement)||!panel.matches('.proof-details')||!panel.open)return;
  panel.querySelectorAll('img[data-proof-src]').forEach(img=>{
    if(!img.getAttribute('src'))img.setAttribute('src',img.getAttribute('data-proof-src')||'');
  });
},true);

document.addEventListener('click',async(e)=>{
  const actionEl=e.target.closest('[data-action]');
  if(actionEl){const action=actionEl.dataset.action,id=actionEl.dataset.id;if(action==='result-from-challenge')return selectChallengeForResult(id);if(action==='close-modal')return closeModal();if(action==='guild-info'){const g=findGuild(id);if(g)adminGuildInfo(g);return;}if(action==='guild-edit'){const g=findGuild(id);if(g)adminGuildEdit(g);return;}if(action==='guild-remove')return removeGuild(id);if(action==='approve-leader')return setLeaderApproval(id,'approved');if(action==='reject-leader')return setLeaderApproval(id,'rejected');if(action==='remove-leader')return removeLeader(id,actionEl.dataset.guild||'');if(action==='reset-password')return resetLeaderPassword(actionEl.dataset.email||'');if(action==='approve-result')return approveResult(id);if(action==='reject-result')return rejectResult(id);if(action==='unban-identity')return unbanIdentity(actionEl.dataset.guild||'',actionEl.dataset.contact||'');if(action==='mod-approve-guild')return moderatorApproveGuild(actionEl.dataset.guild||'');if(action==='mod-remove-guild')return moderatorRemoveGuild(actionEl.dataset.guild||'');if(action==='mod-approve-result')return moderatorApproveResult(id);if(action==='mod-reject-result')return moderatorRejectResult(id);if(action==='open-public-guild-profile')return openPublicGuildProfile(actionEl.dataset.guild||'');if(action==='hof-select-year'){state.hofYear=Number(actionEl.dataset.year);state.hofPeriod=0;renderHofYearGrid(state.hofYears||[]);return loadHallOfFameYear();}if(action==='hof-select-period'){state.hofPeriod=Number(actionEl.dataset.period);renderHallSelectedAward();return openHallOfFamePeriodDetails();}if(action==='hof-open-details')return openHallOfFamePeriodDetails();if(action==='admin-remove-hof-award')return removeHofAward(id);if(action==='player-approve')return adminQuickPlayerReview(id,true);if(action==='player-reject')return adminQuickPlayerReview(id,false);if(action==='approve-guild-name-change')return reviewGuildNameChangeRequest(id,true);if(action==='reject-guild-name-change')return reviewGuildNameChangeRequest(id,false);}
  const menuBtn=e.target.closest('[data-menu-button]');if(menuBtn){const id=menuBtn.dataset.menuButton;document.querySelectorAll('.dots-menu.open').forEach(x=>{if(x.id!==`menu-${id}`)x.classList.remove('open')});document.getElementById(`menu-${id}`)?.classList.toggle('open');return;}document.querySelectorAll('.dots-menu.open').forEach(x=>x.classList.remove('open'));
});
document.addEventListener('click',e=>{const b=e.target.closest?.('[data-member-section]');if(b)openMemberSection(b.dataset.memberSection);});
document.querySelectorAll('[data-ranking-mode]').forEach(btn=>btn.addEventListener('click',()=>setRankingMode(btn.dataset.rankingMode)));
document.querySelectorAll('[data-admin-section]').forEach(btn=>btn.addEventListener('click',()=>openAdminSection(btn.dataset.adminSection)));
$('nav-moderator').addEventListener('click',async()=>{openView('moderator');await restoreModerator();});

$('moderator-login-form').addEventListener('submit',handleModeratorLogin);
$('moderator-open-admin-login').addEventListener('click',async()=>{state.adminReturnToModerator=state.moderatorOk;openView('admin');await restoreAdmin();});
$('moderator-admin-access').addEventListener('click',async()=>{state.adminReturnToModerator=state.moderatorOk;openView('admin');await restoreAdmin();});
$('moderator-back').addEventListener('click',async()=>{const target=state.user?'member':'public';openView(target);if(target==='member')await refreshMemberAfterPrivilegedView();});
$('moderator-logout').addEventListener('click',handleModeratorLogout);
$('moderator-guild-search').addEventListener('input',renderModeratorGuilds);
document.querySelectorAll('[data-moderator-section]').forEach(btn=>btn.addEventListener('click',()=>openModeratorSection(btn.dataset.moderatorSection)));

$('nav-register').addEventListener('click',()=>{openView('register');showRegisterStep(verifyCtx?'verify':'form');});
$('nav-logout').addEventListener('click',handleLogout);
$('back-login').addEventListener('click',()=>{leaveEmailVerification();openView('public');});
$('verify-form')?.addEventListener('submit',handleVerifySubmit);
$('verify-resend')?.addEventListener('click',handleVerifyResend);
$('verify-change')?.addEventListener('click',leaveEmailVerification);
$('admin-back').addEventListener('click',()=>openView(state.adminReturnToModerator&&state.moderatorOk?'moderator':state.user?'member':'public'));
$('login-form').addEventListener('submit',handleLogin);
$('register-form').addEventListener('submit',handleRegister);
$('forgot-password').addEventListener('click',handleForgot);
$('challenge-form').addEventListener('submit',handleChallengeSubmit);
$('result-form').addEventListener('submit',handleResultSubmit);
$('guild-profile-form')?.addEventListener('submit',saveMyGuildProfile);
$('my-profile-form')?.addEventListener('submit',saveMyProfile);

/* ===== v1.9: My Guild hub, phone change, delete account, ban form, temporary password ===== */
function renderHubLogo(g){
  const box=$('my-hub-logo'); if(!box) return;
  const url=String(g?.guild_logo_url||'');
  if(url){ box.innerHTML=''; const img=document.createElement('img'); img.alt=''; img.loading='lazy'; img.src=url; box.appendChild(img); }
  else box.innerHTML='<span>&#9876;</span>';
}
/* v43: dashboard shows the guild's UID + logo even when they were saved on another leader's row (same source as the public Guild Profile) */
function syncHubIdentity(){
  const g=state.guild; if(!g||!$('my-hub-meta')) return;
  let p=null; try{p=myGuildProfileRow();}catch{}
  const uid=g.guild_uid||p?.guild_uid||'', logo=g.guild_logo_url||p?.guild_logo_url||'';
  const parts=[uid?`UID ${uid}`:'UID not added yet'];
  if(g.contact) parts.push(formatContact(g.contact));
  $('my-hub-meta').textContent=parts.join(' • ');
  renderHubLogo({guild_logo_url:logo});
}
async function loadMyGuildHub(){
  const card=$('my-guild-hub'); if(!card) return;
  const g=state.guild;
  const badge=$('my-hub-status');
  $('my-hub-error').textContent='';
  if(!state.user||!g){
    $('my-hub-name').textContent='NO PLAYER';
    $('my-hub-meta').textContent='Login with an approved player account to see your player.';
    badge.className='badge badge-red'; badge.textContent='NOT AVAILABLE';
    return;
  }
  $('my-hub-name').textContent=g.guild_name||'GUILD';
  syncHubIdentity();
  try{ttEnsure();syncHubTitle();}catch{}
  const current=$('guild-contact-current'); if(current) current.textContent=`Current number: ${g.contact?formatContact(g.contact):'—'}`;
  const banned=g.is_banned&&(!g.ban_until||new Date(g.ban_until)>new Date());
  if(banned){badge.className='badge badge-red';badge.textContent='BANNED';}
  else if(g.approval_status==='approved'){badge.className='badge badge-green';badge.textContent='APPROVED';}
  else {badge.className='badge badge-gold';badge.textContent=String(g.approval_status||'PENDING').toUpperCase();}
  try{
    const {data,error}=await db.rpc('get_my_gvg_week_summary');
    if(error) throw error;
    const d=Array.isArray(data)?data[0]:data; if(!d) return;
    $('my-hub-points').textContent=String(d.points??0);
    $('my-hub-wins').textContent=String(d.wins??0);
    $('my-hub-losses').textContent=String(d.losses??0);
    $('my-hub-rank').textContent=d.rank?`#${d.rank}`:'—';
    const used=Number(d.today_matches)||0, limit=Number(d.today_limit)||7;
    $('my-hub-today').textContent=`${used} / ${limit}`;
    $('my-hub-today-bar').style.width=`${Math.min(100,Math.round(used/limit*100))}%`;
  }catch(error){
    console.error('Player week summary failed:',error);
    $('my-hub-error').textContent=`Could not load this week's numbers: ${humanizeError(error)}`;
  }
}
async function submitGuildContact(e){
  e.preventDefault(); clearStatus('guild-contact-status');
  if(!guildApproved()) return showStatus('guild-contact-status','error','Only an approved, active player can change its phone number.');
  const contact=$('guild-contact-input').value.trim();
  const digits=contact.replace(/\D/g,'');
  if(digits.length<10||digits.length>15) return showStatus('guild-contact-status','error','Enter a valid phone number (10 to 15 digits).');
  try{
    setBusy('guild-contact-save',true,'SAVING');
    const {error}=await db.rpc('update_my_gvg_contact',{p_contact:contact});
    if(error) throw error;
    $('guild-contact-input').value='';
    await loadMyGuild(); await renderMemberIdentity(); await loadMyGuildHub();
    showStatus('guild-contact-status','ok','Phone number updated. New challenges will use the new number.');
  }catch(error){ showStatus('guild-contact-status','error',humanizeError(error)); }
  finally{ setBusy('guild-contact-save',false,'SAVE PHONE NUMBER'); }
}
async function submitDeleteAccount(e){
  e.preventDefault(); clearStatus('guild-delete-status');
  if(String($('guild-delete-confirm').value).trim().toUpperCase()!=='DELETE') return showStatus('guild-delete-status','error','Type DELETE in the box to confirm.');
  const ok=await appConfirm('Delete your account?\n\nYour login and phone number will be erased and your access ends immediately. Points, results and Hall of Fame records stay. To come back you must register again and wait for Admin approval.',{title:'Delete my account',confirmText:'DELETE MY ACCOUNT',danger:true});
  if(!ok) return;
  try{
    setBusy('guild-delete-submit',true,'DELETING');
    const {error}=await db.rpc('delete_my_gvg_account',{p_confirm:'DELETE'});
    if(error) throw error;
    $('guild-delete-confirm').value='';
    await handleLogout();
    await appAlert('Your account was deleted. To return, register again and wait for Admin approval.',{title:'Account deleted',confirmText:'OK'});
  }catch(error){ showStatus('guild-delete-status','error',humanizeError(error)); }
  finally{ setBusy('guild-delete-submit',false,'DELETE MY ACCOUNT'); }
}
async function setLeaderTempPassword(registryId,guildName){
  if(!registryId) return;
  const pw=await appPrompt(`Type a TEMPORARY password for the player of ${guildName||'this player'} (8 to 72 characters). Send it to the player privately; they should change it after logging in.`,'',{title:'Set temporary password',confirmText:'SET PASSWORD'});
  if(pw===null||pw===undefined) return;
  const value=String(pw);
  if(value.length<8||value.length>72) return appAlert('The password must be 8 to 72 characters.',{title:'Password too short',danger:true,confirmText:'CLOSE'});
  try{
    const {error}=await adminDb.rpc('admin_set_leader_password',{p_registry_id:registryId,p_new_password:value});
    if(error) throw error;
    await appAlert('Password set. The player was signed out everywhere and can login with the new password now.',{title:'Done',confirmText:'GOT IT'});
  }catch(error){ await appAlert(humanizeError(error),{title:'Could not set password',danger:true,confirmText:'CLOSE'}); }
}
document.addEventListener('click',event=>{
  const el=event.target.closest?.('[data-action="set-temp-password"]'); if(!el) return;
  event.preventDefault(); setLeaderTempPassword(el.dataset.id,el.dataset.guild);
});

$('guild-name-change-form')?.addEventListener('submit',submitGuildNameChangeRequest);


/* ===== v1.11: title chooser (My Profile) ===== */
async function loadMyTitleOptions(){
  const box=$('title-options'); if(!box||!state.user||!state.guild) return;
  try{
    const {data,error}=await db.rpc('get_my_gvg_title_options');
    if(error) throw error;
    const d=(Array.isArray(data)?data[0]:data)||{};
    state.myTitle=d;
    const items=[
      {key:'rank',label:'RANK TITLE',text:d.rank,locked:'Locked. Earn badges to unlock your first rank title.'},
      {key:'weekly',label:'WEEKLY CHAMPION',text:d.weekly,locked:'Locked. Win a Weekly Champion title.'},
      {key:'monthly',label:'MONTHLY CHAMPION',text:d.monthly,locked:'Locked. Win a Monthly Champion title.'},
      {key:'none',label:'NO TITLE',text:'Show only my player name.',locked:''}
    ];
    box.innerHTML=items.map(it=>{
      const avail=it.key==='none'||Boolean(it.text);
      return `<label class="title-opt ${avail?'':'disabled'}"><input type="radio" name="guild-title-choice" value="${it.key}" ${d.choice===it.key?'checked':''} ${avail?'':'disabled'} /><span><b>${it.label}</b><em>${escapeHtml(avail?(it.text||''):it.locked)}</em></span></label>`;
    }).join('');
    const slot=$('my-hub-title'); if(slot) slot.innerHTML=titleChipMarkup(d.current);
  }catch(error){ console.error('Title options failed:',error); const st=$('guild-title-status'); if(st) showStatus('guild-title-status','error',humanizeError(error)); }
}
async function submitGuildTitle(e){
  e.preventDefault(); clearStatus('guild-title-status');
  const picked=document.querySelector('input[name="guild-title-choice"]:checked')?.value;
  if(!picked) return showStatus('guild-title-status','error','Choose one option first.');
  try{
    setBusy('guild-title-save',true,'SAVING');
    const {error}=await db.rpc('set_my_gvg_title_choice',{p_choice:picked});
    if(error) throw error;
    await loadMyTitleOptions();
    state.guildProfiles=null; clearSectionCache('member:guild-profiles');
    showStatus('guild-title-status','ok','Title saved. It now shows on your profile and in new WhatsApp challenges and results.');
  }catch(error){ showStatus('guild-title-status','error',humanizeError(error)); }
  finally{ setBusy('guild-title-save',false,'SAVE TITLE'); }
}

/* ===== v1.10: Guild section switch, team roster, guild code, guest access, profile extras ===== */
const READ_CACHE_TTL={get_gvg_public_guild_profiles:5*60*1000,get_gvg_badges_v2:15*60*1000,get_gvg_hof_settings:15*60*1000,get_gvg_hall_of_fame_years:15*60*1000,get_gvg_hall_of_fame:10*60*1000,get_gvg_guild_roster:10*60*1000,get_gvg_guild_rival:10*60*1000};
async function readRpc(name,args){
  const ttl=READ_CACHE_TTL[name];
  const key=ttl?`rpc:${name}:${JSON.stringify(args||{})}`:null;
  if(key){const hit=cacheGet(key,ttl);if(hit!==null)return {data:hit,error:null};}
  const res=await readRpcRaw(name,args);
  if(key&&res&&!res.error&&res.data!=null)cacheSet(key,res.data);
  return res;
}
async function readRpcRaw(name,args){
  if(state.guest){
    const map={
      get_gvg_public_guild_profiles:['profiles'],
      get_gvg_public_badge_progress:['badges'],
      get_gvg_badges_v2:['badges2'],
      get_gvg_hof_settings:['hof_settings'],
      get_gvg_hall_of_fame_years:['hof_years',args?.p_award_type],
      get_gvg_hall_of_fame:['hof',args?.p_award_type,args?.p_award_year],
      get_gvg_guild_roster:['roster',args?.p_norm],
      get_gvg_guild_rival:['rival',args?.p_norm]
    };
    const m=map[name];
    if(!m) return {data:null,error:new Error('Not available in guest mode.')};
    return Promise.resolve(db.rpc('guest_read',{p_guild:state.guest.guild_name,p_code:state.guest.code,p_what:m[0],p_arg:m[1]??null,p_year:m[2]??null}));
  }
  return Promise.resolve(db.rpc(name,args));
}
function setGuildView(view){
  const mine=view==='mine'&&!state.guest;
  $('guild-view-mine')?.classList.toggle('hidden',!mine);
  $('guild-view-all')?.classList.toggle('hidden',mine);
  document.querySelectorAll('[data-guild-view]').forEach(b=>{const on=b.dataset.guildView===(mine?'mine':'all');b.classList.toggle('active',on);b.setAttribute('aria-selected',on?'true':'false');});
  $('gs-mine')?.classList.toggle('hidden',Boolean(state.guest));
  if(mine){
    loadMyGuildHub();
    refreshMyProfileForm();
    loadMyTitleOptions();
    loadMyRoster();
  }
}
async function loadMyRoster(){
  if(!state.user||!state.guild) return;
  try{
    const {data,error}=await Promise.resolve({data:null,error:null});
    if(error) throw error;
    state.myRoster=(Array.isArray(data)?data[0]:data)||{};
    renderRosterForm();
  }catch(error){ console.error('Roster load failed:',error); showStatus('guild-roster-status','error',humanizeError(error)); }
}
function updateRosterCount(){
  const n=[...document.querySelectorAll('#roster-grid input')].filter(i=>i.value.trim()).length;
  const c=$('roster-count'); if(c) c.textContent=`${n} / 10`;
}
function renderRosterForm(){
  const grid=$('roster-grid'); if(!grid) return;
  const r=state.myRoster||{};
  const members=Array.isArray(r.members)?r.members:[];
  const locked=r.can_change===false;
  if(!grid.children.length){
    grid.innerHTML=Array.from({length:10},(_,i)=>`<label class="roster-slot"><span>${i+1}</span><input type="text" maxlength="24" data-roster-slot="${i}" placeholder="Member ${i+1}" autocomplete="off" /></label>`).join('');
    grid.addEventListener('input',updateRosterCount);
  }
  grid.querySelectorAll('input').forEach((el,i)=>{el.value=members[i]||'';el.disabled=locked;});
  const save=$('guild-roster-save'); if(save) save.disabled=locked;
  const note=$('roster-lock-note');
  if(note) note.textContent=locked
    ? `Team list is locked until ${formatDateTime(r.next_change_at)} (7-day rule).`
    : (members.length?'You can change the list now. After saving, it is locked for 7 days.':'Your first list is saved immediately. After saving, it is locked for 7 days.');
  const codeNote=$('guild-code-current');
  if(codeNote) codeNote.textContent=r.code?`Current player code: ${r.code}`:'No code set yet. Guests cannot enter until you set one.';
  updateRosterCount();
}
async function submitRoster(e){
  e.preventDefault(); clearStatus('guild-roster-status');
  if(!guildApproved()) return showStatus('guild-roster-status','error','Only an approved, active player can submit a team list.');
  const names=[...document.querySelectorAll('#roster-grid input')].map(i=>i.value.trim()).filter(Boolean);
  if(!names.length) return showStatus('guild-roster-status','error','Add at least 1 team member.');
  if(names.some(n=>n.length<2||n.length>24)) return showStatus('guild-roster-status','error','Each name must be 2 to 24 characters.');
  const ok=await appConfirm('Save this team list?\n\nAfter saving you cannot change it for 7 days.',{title:'Save team list',confirmText:'SAVE TEAM LIST'});
  if(!ok) return;
  try{
    setBusy('guild-roster-save',true,'SAVING');
    const {error}=await db.rpc('save_my_gvg_roster',{p_members:names});
    if(error) throw error;
    await loadMyRoster();
    showStatus('guild-roster-status','ok','Team list saved. It is locked for the next 7 days.');
  }catch(error){ showStatus('guild-roster-status','error',humanizeError(error)); }
  finally{ setBusy('guild-roster-save',false,'SAVE TEAM LIST'); }
}
async function submitGuildCode(e){
  e.preventDefault(); clearStatus('guild-code-status');
  if(!guildApproved()) return showStatus('guild-code-status','error','Only an approved, active player can set a player code.');
  const code=$('guild-code-input').value.trim();
  if(!/^\d{4}$/.test(code)) return showStatus('guild-code-status','error','The player code must be exactly 4 digits.');
  try{
    setBusy('guild-code-save',true,'SAVING');
    const {error}=await db.rpc('set_my_gvg_guild_code',{p_code:code});
    if(error) throw error;
    $('guild-code-input').value='';
    await loadMyRoster();
    showStatus('guild-code-status','ok','Player code saved. Share it only with people who should see the profiles.');
  }catch(error){ showStatus('guild-code-status','error',humanizeError(error)); }
  finally{ setBusy('guild-code-save',false,'SAVE PLAYER CODE'); }
}
async function submitGuestLogin(e){
  e.preventDefault(); clearStatus('guest-status');
  const guild=$('guest-guild').value.trim(), code=$('guest-code').value.trim();
  if(!guild||!/^\d{4}$/.test(code)) return showStatus('guest-status','error','Enter the player name and its 4-digit code.');
  try{
    setBusy('guest-submit',true,'CHECKING');
    const {data,error}=await db.rpc('guest_login',{p_guild:guild,p_code:code});
    if(error) throw error;
    const d=Array.isArray(data)?data[0]:data;
    if(!d||!d.guild_name) throw new Error('Player name or code is wrong.');
    state.guest={guild_name:d.guild_name,guild_name_normalized:d.guild_name_normalized,code};
    try{sessionStorage.setItem('gvg_guest',JSON.stringify({g:guild,c:code}));}catch{}
    $('guest-code').value='';
    enterGuest();
  }catch(error){ showStatus('guest-status','error',humanizeError(error)); }
  finally{ setBusy('guest-submit',false,'VIEW AS GUEST'); }
}
function enterGuest(){
  clearSectionCache('member:');
  openView('member');
  renderMemberIdentity();
  setMemberAccessGate();
  syncRegisterNav();
  openMemberSection('guild-profiles');
  window.gvgBadgeKick?.();window.gvgNotifyKick?.();
}
async function restoreGuest(){
  let saved=null; try{saved=JSON.parse(sessionStorage.getItem('gvg_guest')||'null');}catch{}
  if(!saved?.g||!saved?.c) return;
  try{
    const {data,error}=await db.rpc('guest_login',{p_guild:saved.g,p_code:saved.c});
    if(error) throw error;
    const d=Array.isArray(data)?data[0]:data;
    if(!d?.guild_name) throw new Error('expired');
    state.guest={guild_name:d.guild_name,guild_name_normalized:d.guild_name_normalized,code:saved.c};
    enterGuest();
  }catch{ try{sessionStorage.removeItem('gvg_guest');}catch{} }
}
async function fillGuildProfileExtras(norm){
  const host=$('modal'); if(!host||!norm) return;
  host.insertAdjacentHTML('beforeend','<div id="pp-extras" class="pp-extras"><div class="hint">Loading team and rival...</div></div>');
  const safe=p=>Promise.resolve(p).catch(error=>({data:null,error}));
  const [rosterRes,rivalRes]=await Promise.all([safe(readRpc('get_gvg_guild_roster',{p_norm:norm})),safe(readRpc('get_gvg_guild_rival',{p_norm:norm}))]);
  const box=$('pp-extras'); if(!box) return;
  const roster=Array.isArray(rosterRes.data)?rosterRes.data[0]:rosterRes.data;
  const members=Array.isArray(roster?.members)?roster.members:[];
  const rival=Array.isArray(rivalRes.data)?rivalRes.data[0]:rivalRes.data;
  let html='';
  html+=`<div class="pp-block"><h4>TEAM ROSTER${members.length?` • ${members.length}`:''}</h4>${members.length?`<ol class="pp-roster">${members.map((n,i)=>`<li><span class="n">${i+1}</span><b>${escapeHtml(n)}</b></li>`).join('')}</ol>`:'<div class="hint">The player has not submitted a team list yet.</div>'}</div>`;
  if(rival&&Number(rival.matches)>=2){
    html+=`<div class="pp-block"><h4>MAIN RIVAL</h4><div class="pp-rival">${guildAvatarMarkup(rival,true)}<div class="pp-rival-main"><div class="pp-rival-name">${escapeHtml(rival.guild_name||'')}</div><div class="pp-rival-meta">${Number(rival.matches)} matches played • ${Number(rival.wins)} won • ${Number(rival.losses)} lost</div></div></div></div>`;
  }else{
    html+=`<div class="pp-block"><h4>MAIN RIVAL</h4><div class="hint">A rival appears after a player plays the same opponent at least 2 times.</div></div>`;
  }
  box.innerHTML=html;
}
document.addEventListener('click',event=>{
  const b=event.target.closest?.('[data-guild-view]'); if(b){event.preventDefault();setGuildView(b.dataset.guildView);}
  const cv=event.target.closest?.('[data-challenge-view]'); if(cv){event.preventDefault();setChallengeView(cv.dataset.challengeView);}
  const rv=event.target.closest?.('[data-result-view]'); if(rv){event.preventDefault();setResultView(rv.dataset.resultView);}
  const rd=event.target.closest?.('[data-result-day]'); if(rd){event.preventDefault();setResultDay(rd.dataset.resultDay);}
  const t=event.target.closest?.('#guest-toggle'); if(t){const f=$('guest-form');const open=f.classList.toggle('hidden')===false;t.setAttribute('aria-expanded',open?'true':'false');}
});

$('guild-contact-form')?.addEventListener('submit',submitGuildContact);
$('guild-roster-form')?.addEventListener('submit',submitRoster);
$('guild-title-form')?.addEventListener('submit',submitGuildTitle);
$('guild-code-form')?.addEventListener('submit',submitGuildCode);
$('guest-form')?.addEventListener('submit',submitGuestLogin);
$('guild-delete-form')?.addEventListener('submit',submitDeleteAccount);
$('ban-form')?.addEventListener('submit',handleBan);
$('public-guild-profile-search')?.addEventListener('input',renderPublicGuildProfiles);
$('admin-name-change-refresh')?.addEventListener('click',loadAdminGuildNameChangeRequests);
$('hof-season-form')?.addEventListener('submit',saveHofSeasonSettings);
$('hof-award-form')?.addEventListener('submit',awardHofTrophy);
$('hof-admin-refresh')?.addEventListener('click',loadHofAdmin);
document.querySelectorAll('[data-hof-type]').forEach(btn=>btn.addEventListener('click',()=>changeHallType(btn.dataset.hofType)));
$('hof-award-type')?.addEventListener('change',()=>{const type=$('hof-award-type').value;const lab=$('hof-period-number-label');const period=$('hof-award-period');if(type==='weekly'){lab.firstChild.textContent='WEEK NUMBER (1–60)';period.min='1';period.max='60';period.value=String(state.hofSettings.current_week||11);}else{lab.firstChild.textContent='MONTH NUMBER (1–12) • THE SEASON IS CALCULATED';period.min='1';period.max='12';period.value=String(new Date().getMonth()+1);}syncHofAwardLabelFromPeriod(true);});
$('hof-award-period')?.addEventListener('input',()=>syncHofAwardLabelFromPeriod(false));
$('hof-award-year')?.addEventListener('input',()=>syncHofAwardLabelFromPeriod(false));
$('hof-award-label')?.addEventListener('input',()=>{ $('hof-award-label').dataset.autoGenerated='0'; });
$('admin-login-form').addEventListener('submit',handleAdminLogin);
$('admin-logout').addEventListener('click',async()=>{try{await adminDb.auth.signOut();}catch{}state.adminUser=null;state.adminOk=false;const target=state.adminReturnToModerator&&state.moderatorOk?'moderator':state.user?'member':'public';state.adminReturnToModerator=false;openView(target);if(target==='member')await refreshMemberAfterPrivilegedView();});
$('admin-guild-search').addEventListener('input',()=>renderGuildTable('all-guild-table',filteredGuilds()));
$('modal-backdrop').addEventListener('click',(e)=>{if(e.target===$('modal-backdrop'))closeModal();});

db.auth.onAuthStateChange((event,session)=>{
  // Auth event callbacks can fire during login, initial session restore and token refresh.
  // Login/register/boot flows below handle their own data fetches; don't query Supabase
  // again for INITIAL_SESSION, SIGNED_IN or TOKEN_REFRESHED events.
  if(event==='PASSWORD_RECOVERY'){
    $('password-recovery-backdrop').classList.add('open');
    $('recovery-password')?.focus();
    return;
  }
  if(event==='USER_UPDATED'&&session?.user){
    state.user=session.user;
    syncRegisterNav();
    return;
  }
  if(event==='SIGNED_OUT'){
    state.user=null;state.guild=null;clearSectionCache('member:');syncRegisterNav();
    if($('member-dashboard')?.style.display!=='none')openView('public');
  }
});

$('password-recovery-form').addEventListener('submit',async(e)=>{
  e.preventDefault();clearStatus('recovery-status');
  const a=$('recovery-password').value,b=$('recovery-password-confirm').value;
  if(a.length<8)return showStatus('recovery-status','error','Password must be at least 8 characters.');
  if(a!==b)return showStatus('recovery-status','error','Passwords do not match.');
  try{
    const {error}=await db.auth.updateUser({password:a});
    if(error)throw error;
    showStatus('recovery-status','ok','Password updated successfully. You can now login with your new password.');
    setTimeout(async()=>{try{await db.auth.signOut();}catch{}$('password-recovery-backdrop').classList.remove('open');openView('public');},900);
  }catch(error){showStatus('recovery-status','error',humanizeError(error));}
});


/* ===== v37.2: PLATINUM & DIAMOND BADGE SHINE + GLOW =====
   Unlocked Platinum and Diamond badges get a coloured glow, a light streak that sweeps across the badge (clipped to the
   badge's own shape) and small twinkling stars. The glow is plain CSS. The moving parts use the Web Animations API because
   style.css disables CSS animations site-wide. To stay light on phones, badges only animate while they are on screen,
   and nothing moves for visitors who prefer reduced motion (they still see the static glow). */
(function(){
  'use strict';
  if(typeof IntersectionObserver==='undefined'||typeof Element==='undefined'||!Element.prototype.animate) return;
  const still=()=>{try{return window.matchMedia('(prefers-reduced-motion: reduce)').matches;}catch{return false;}};
  const rnd=(a,b)=>a+Math.random()*(b-a);
  let moving=false,idleT=null;
  function start(el){
    if(el._fx||still()) return;
    const fx=[], dia=el.classList.contains('t5');
    const glow=el.querySelector(':scope > .bfx-glow');
    if(glow) fx.push(glow.animate([{opacity:.6,transform:'scale(.93)'},{opacity:1,transform:'scale(1.07)'}],{duration:dia?2200:2800,delay:rnd(0,1200),direction:'alternate',iterations:Infinity,easing:'ease-in-out'}));
    const streak=el.querySelector(':scope > .bfx-sh > i');
    if(streak) fx.push(streak.animate([{transform:'translateX(-170%) skewX(-18deg)'},{transform:'translateX(320%) skewX(-18deg)'}],{duration:dia?1100:1400,delay:rnd(0,2800),endDelay:dia?2600:3600,iterations:Infinity,easing:'ease-in-out'}));
    el.querySelectorAll(':scope > .bfx-sp').forEach((s,i)=>{
      fx.push(s.animate([{opacity:0,transform:'scale(.2) rotate(0deg)'},{opacity:1,transform:'scale(1) rotate(45deg)',offset:.35},{opacity:0,transform:'scale(.2) rotate(90deg)'}],{duration:1500,delay:rnd(0,3200)+i*900,endDelay:rnd(1800,3200),iterations:Infinity,easing:'ease-in-out'}));
    });
    el._fx=fx;
    if(moving) fx.forEach(a=>{try{a.pause();}catch{}});
  }
  function stop(el){ if(el._fx){el._fx.forEach(a=>{try{a.cancel();}catch{}});el._fx=null;} }
  const io=new IntersectionObserver(entries=>{
    entries.forEach(e=>{
      const el=e.target;
      if(!el.isConnected){stop(el);io.unobserve(el);return;}
      if(e.isIntersecting) start(el); else stop(el);
    });
  },{rootMargin:'60px'});
  const watch=root=>{ if(root.nodeType!==1) return; if(root.matches?.('.bfx')) io.observe(root); root.querySelectorAll?.('.bfx').forEach(x=>io.observe(x)); };
  new MutationObserver(list=>list.forEach(m=>m.addedNodes.forEach(watch))).observe(document.documentElement,{childList:true,subtree:true});
  watch(document.documentElement);
  const setPaused=p=>document.querySelectorAll('.bfx').forEach(el=>{if(el._fx) el._fx.forEach(a=>{try{p?a.pause():a.play();}catch{}});});
  const onMove=()=>{if(!moving){moving=true;setPaused(true);} clearTimeout(idleT); idleT=setTimeout(()=>{moving=false;setPaused(false);},200);};
  document.addEventListener('scroll',onMove,{passive:true,capture:true});
  document.addEventListener('touchmove',onMove,{passive:true,capture:true});
  document.addEventListener('visibilitychange',()=>{ if(!document.hidden) document.querySelectorAll('.bfx').forEach(el=>{ if(!el._fx&&!still()){const r=el.getBoundingClientRect(); if(r.bottom>0&&r.top<innerHeight)start(el);} }); });
})();

/* ===== v37.1: BADGE UNLOCK ANNOUNCEMENTS =====
   When any guild unlocks a new badge, a golden announcement card appears at the TOP of the screen for logged-in
   leaders (and guest viewers). It is position:fixed, so it is always visible wherever the page is scrolled.
   It slides in from the right, rests for a few seconds so it can be read, then glides slowly off to the left.
   - Each badge unlock is shown ONCE per viewer (tracked in localStorage). Same badge never repeats.
   - The first visit only records the current state silently, so nobody gets flooded with old badges.
   - Cards wait while the tab is hidden, so an announcement can never pass by unseen.
   - No extra database load: it re-uses the cached get_gvg_badges_v2 data that Guild Profiles already uses. */
(function(){
  'use strict';
  const POLL_MS=3*60*1000;      // re-check interval (the RPC itself is cached for 15 min, so this is cheap)
  const MAX_CARDS=5;            // more than this in one burst are merged into one summary card
  const GAP_MS=800;             // pause between two cards
  const STATIC_MS=9000;         // on-screen time when the visitor prefers reduced motion
  const TRAVEL_MS=18000;        // total on-screen time: slide in, rest, then glide slowly to the left
  /* NOTE: style.css has a site-wide rule (*{animation:none!important}), so this card is animated with the Web Animations API
     (JavaScript) instead of CSS keyframes. That keeps the rest of the site's performance settings untouched. */
  const STORE_PREFIX='gvg-bu-seen-v1:';
  const ZERO='0'.repeat(20);

  const queue=[];               // events waiting to be shown
  const queued=new Map();       // "viewer|guild|mission" -> event already in the queue
  const memSeen={};             // fallback when localStorage is blocked
  let cur=null, locked=false, busy=false, lastCheck=0, burst=0, hovering=false;

  const reduced=()=>{try{return window.matchMedia('(prefers-reduced-motion: reduce)').matches;}catch{return false;}};

  function viewerNorm(){
    if(state.guest) return normalizeGuild(state.guest.guild_name_normalized||state.guest.guild_name);
    if(state.user&&state.guild&&state.guild.approval_status==='approved') return normalizeGuild(state.guild.guild_name_normalized||state.guild.guild_name);
    return '';
  }
  function loadSeen(v){
    try{const raw=localStorage.getItem(STORE_PREFIX+v);if(raw){const o=JSON.parse(raw);if(o&&o.s&&typeof o.s==='object')return o;}}catch{}
    return memSeen[v]||null;
  }
  function saveSeen(v,o){memSeen[v]=o;try{localStorage.setItem(STORE_PREFIX+v,JSON.stringify(o));}catch{}}
  function digitsOf(arr){let s='';for(let i=0;i<20;i++)s+=String(Math.max(0,Math.min(5,Number(arr?.[i])||0)));return s;}
  function commit(v,events){
    const o=loadSeen(v)||{ts:Date.now(),s:{}};
    events.forEach(e=>{
      const cur=(o.s[e.norm]||ZERO).split('');
      cur[e.mission-1]=String(Math.max(Number(cur[e.mission-1])||0,e.tier));
      o.s[e.norm]=cur.join('');
    });
    o.ts=Date.now();saveSeen(v,o);
  }
  function guildDisplayName(norm,fallback){
    if(state.guild&&normalizeGuild(state.guild.guild_name_normalized||state.guild.guild_name)===norm&&state.guild.guild_name)return state.guild.guild_name;
    if(state.guest&&normalizeGuild(state.guest.guild_name_normalized||state.guest.guild_name)===norm&&state.guest.guild_name)return state.guest.guild_name;
    const hit=(state.guildProfiles||[]).find(p=>normalizeGuild(p.guild_name_normalized||p.guild_name)===norm)
      ||(state.registeredGuilds||[]).find(p=>normalizeGuild(p.guild_name_normalized||p.guild_name)===norm);
    return hit?.guild_name||String(fallback||norm).toUpperCase();
  }
  const sortEvents=()=>queue.sort((a,b)=>(b.mine-a.mine)||(b.tier-a.tier)||(a.mission-b.mission)||String(a.name).localeCompare(String(b.name)));

  /* ---- 1. find new unlocks ---- */
  async function check(){
    const v=viewerNorm();
    if(!v){reset();return;}
    if(busy)return;
    busy=true;
    try{
      const res=await readRpc('get_gvg_badges_v2');
      if(!res||res.error||v!==viewerNorm())return;
      const d=Array.isArray(res.data)?res.data[0]:res.data;
      const guilds=Array.isArray(d?.guilds)?d.guilds:[];
      const config=Array.isArray(d?.config)?d.config:[];
      if(!guilds.length)return;
      const seen=loadSeen(v);
      if(!seen){ // first visit on this device: remember today's state, announce nothing old
        const base={ts:Date.now(),s:{}};
        guilds.forEach(g=>{const n=normalizeGuild(g.n);if(n)base.s[n]=digitsOf(g.t);});
        saveSeen(v,base);
        return;
      }
      guilds.forEach(g=>{
        const norm=normalizeGuild(g.n);if(!norm)return;
        const old=seen.s[norm]||ZERO;
        const missions=Array.from({length:20},(_,i)=>Number(g.t?.[i])||0).filter(t=>t>0).length;
        const sumTiers=Array.from({length:20},(_,i)=>Number(g.t?.[i])||0).reduce((a,b)=>a+b,0);
        const score=(g.score!=null&&Number.isFinite(Number(g.score)))?Number(g.score):sumTiers;
        for(let i=0;i<20;i++){
          const nt=Math.max(0,Math.min(5,Number(g.t?.[i])||0)),ot=Number(old[i])||0;
          if(nt<=ot)continue;
          const row=config.find(r=>Number(r.m)===i+1&&Number(r.t)===nt);
          const ev={v,norm,name:guildDisplayName(norm,g.n),mission:i+1,tier:nt,missions,score,th:Number(row?.th)||0,min:Number(row?.min)||0,mine:norm===v?1:0};
          const key=`${v}|${norm}|${i+1}`,ex=queued.get(key);
          if(ex){if(nt>ex.tier)Object.assign(ex,ev);}
          else{queued.set(key,ev);queue.push(ev);}
        }
      });
      sortEvents();
    }catch(error){console.warn('Badge announcements could not check for new unlocks:',error);}
    finally{busy=false;lastCheck=Date.now();pump();}
  }
  function reset(){
    queue.length=0;queued.clear();burst=0;
    if(cur)finish(cur,true);
  }

  /* ---- 2. show cards one by one ---- */
  function topOffset(){
    const h=document.querySelector('header');
    const b=h?h.getBoundingClientRect().bottom:0;
    return Math.max(0,Math.round(b))+4;
  }
  function cardHtml(card){
    if(card.kind==='summary'){
      const n=card.events.length;
      return `<div class="bu-card bu-summary" role="status"><i class="bu-shine" aria-hidden="true"></i><div class="bu-medal bu-medal-sum" aria-hidden="true">🏆</div><div class="bu-body"><div class="bu-eyebrow">UNIVERSE UPDATE</div><div class="bu-title"><b class="bu-guild">${n} more badge${n>1?'s were':' was'}</b> unlocked across the Universe</div><div class="bu-meta">Open Player Profiles to review every player's achievements.</div></div><button type="button" class="bu-x" aria-label="Dismiss announcement">×</button></div>`;
    }
    const e=card.ev,m=GVG_MISSIONS[e.mission-1],tn=GVG_TIER_NAMES[e.tier-1];
    const req=e.th?m.req(e.th,e.min):'';
    return `<div class="bu-card" role="status"><i class="bu-shine" aria-hidden="true"></i><div class="bu-medal">${badgeImgMarkup(e.mission,e.tier,{alt:`${escapeHtml(m.name)} ${tn}`,loading:'',attrs:'width="52" height="52" decoding="async"'})}</div><div class="bu-body"><div class="bu-eyebrow">BADGE UNLOCKED${e.mine?'<span class="bu-you">YOUR PLAYER</span>':''}</div><div class="bu-title"><b class="bu-guild">${escapeHtml(e.name)}</b> has unlocked the <b class="bu-tier t${e.tier}">${tn}</b> badge</div><div class="bu-mission">${escapeHtml(m.name)}${req?`<span> · ${escapeHtml(req)}</span>`:''}</div><div class="bu-meta">${e.missions}/20 missions completed · ${e.score}/100 badges</div></div><button type="button" class="bu-x" aria-label="Dismiss announcement">×</button></div>`;
  }
  function applyPause(){
    const rec=cur; if(!rec)return;
    const hold=hovering||document.hidden;
    if(rec.anim){
      if(hold){if(rec.anim.playState==='running')rec.anim.pause();}
      else if(rec.anim.playState==='paused')rec.anim.play();
    }else{ // static mode (reduced motion): the on-screen timer only runs while the card is really visible
      if(hold){clearTimeout(rec.timer);rec.timer=null;}
      else if(!rec.timer)rec.timer=setTimeout(()=>finish(rec),4000);
    }
  }
  function pump(){
    if(cur||locked)return;
    while(queue.length&&!queue[0].preview&&queue[0].v!==viewerNorm()){const x=queue.shift();queued.delete(`${x.v}|${x.norm}|${x.mission}`);}
    if(!queue.length){burst=0;return;}
    if(document.hidden)return; // resumes on visibilitychange, so a card is never missed in a background tab
    let card;
    if(burst>=MAX_CARDS&&queue.length>1&&!queue[0].preview){
      const rest=queue.splice(0);
      card={kind:'summary',v:rest[0].v,events:rest};
    }else{
      card={kind:'unlock',ev:queue.shift()};card.v=card.ev.v;
    }
    burst+=1;
    const list=card.kind==='summary'?card.events:[card.ev];
    list.forEach(x=>queued.delete(`${x.v}|${x.norm}|${x.mission}`));
    if(!list[0].preview)commit(card.v,list); // mark as seen the moment it is shown: never repeats
    present(card);
  }
  function present(card){
    const layer=document.createElement('div');
    layer.className='bu-layer';
    layer.style.top=topOffset()+'px';
    layer.innerHTML=cardHtml(card);
    document.body.appendChild(layer);
    const el=layer.firstElementChild;
    const rec={layer,el,done:false,timer:null,anim:null};
    cur=rec;
    el.addEventListener('pointerenter',()=>{hovering=true;applyPause();});
    el.addEventListener('pointerleave',()=>{hovering=false;applyPause();});
    el.addEventListener('pointercancel',()=>{hovering=false;applyPause();});
    el.querySelector('.bu-x')?.addEventListener('click',()=>finish(rec));
    if(!reduced()&&typeof el.animate==='function'){
      // 0-8%: slide in from the right | 8-50%: rest so it can be read | 50-100%: glide slowly off to the left
      rec.anim=el.animate([
        {transform:'translateX(calc(50vw + 60%))',offset:0,easing:'cubic-bezier(.16,.84,.3,1)'},
        {transform:'translateX(0)',offset:.08,easing:'linear'},
        {transform:'translateX(0)',offset:.5,easing:'cubic-bezier(.38,0,.78,.92)'},
        {transform:'translateX(calc(-50vw - 60%))',offset:1}
      ],{duration:TRAVEL_MS,fill:'both'});
      rec.anim.onfinish=()=>finish(rec);
      el.querySelector('.bu-shine')?.animate([{transform:'translateX(-130%)'},{transform:'translateX(130%)'}],{duration:1500,delay:1500,easing:'ease-in-out',fill:'both'});
    }else{
      el.classList.add('bu-static');
      rec.timer=setTimeout(()=>finish(rec),STATIC_MS);
    }
    applyPause();
  }
  function finish(rec,silent){
    if(!rec||rec.done)return;
    rec.done=true;clearTimeout(rec.timer);try{rec.anim?.cancel();}catch{}
    rec.layer.remove();
    if(cur===rec)cur=null;
    hovering=false;
    if(silent)return;
    locked=true;
    setTimeout(()=>{locked=false;pump();},GAP_MS);
  }

  /* ---- 3. triggers ---- */
  function kick(force){
    if(!force&&Date.now()-lastCheck<20000)return;
    check();
  }
  window.gvgBadgeKick=()=>kick(true);
  setInterval(()=>{if(!document.hidden)kick(false);},POLL_MS);
  document.addEventListener('visibilitychange',()=>{
    applyPause();
    if(!document.hidden){pump();if(Date.now()-lastCheck>POLL_MS/2)kick(false);}
  });

  /* Preview helper (type in the browser console): gvgPreviewBadgeUnlock(3)  -> shows a sample card, tier 1-5.
     It never saves anything, so it can be used any time to see how the announcement looks. */
  window.gvgPreviewBadgeUnlock=function(tier){
    const t=Math.max(1,Math.min(5,Number(tier)||3));
    queue.push({preview:true,v:'preview',norm:'preview',name:(state.guild?.guild_name||state.guest?.guild_name||'7TH UNIVERSE'),mission:1,tier:t,missions:6,score:14,th:50,min:0,mine:1});
    pump();
    return 'Preview queued.';
  };
})();

/* ===== v45: RED DOTS =====
   A red dot shows on the 3-line menu and on the section itself when something is new:
     CHALLENGES    -> a new open challenge from another player
     RESULTS       -> a new approved result
     HALL OF FAME  -> a new weekly and/or monthly champion (the WEEKLY / MONTHLY tab inside also gets its own dot)
   The dot disappears as soon as the player opens that section (or that tab).
   Data comes from the same database functions those sections already use; it is re-checked every 3 minutes,
   only while the page is on screen, and the answers are remembered on the phone (localStorage). */
(function(){
  'use strict';
  const POLL_MS=3*60*1000, STORE='gvg-dots-v1:', MAXIDS=700;
  const KEYS=['c','r','w','m','p'];                    // challenges, results, hall of fame weekly, hall of fame monthly
  const MISSING=/could not find the function|does not exist|PGRST202|42883/i;
  const mem={};
  const cur={c:null,r:null,w:null,m:null,p:null};         // ids found by the latest check (null = not fetched yet)
  let dots={c:false,r:false,w:false,m:false,p:false};
  let counts={c:0,r:0,w:0,m:0,p:0};
  let busy=false,last=0,lastV='';

  function viewer(){
    if(state.guest) return 'g:'+normalizeGuild(state.guest.guild_name_normalized||state.guest.guild_name);
    if(state.user&&state.guild&&state.guild.approval_status==='approved') return 'm:'+normalizeGuild(state.guild.guild_name_normalized||state.guild.guild_name);
    return '';
  }
  function load(v){try{const raw=localStorage.getItem(STORE+v);if(raw){const o=JSON.parse(raw);if(o&&typeof o==='object')return o;}}catch{}return mem[v]||{};}
  function save(v,o){mem[v]=o;try{localStorage.setItem(STORE+v,JSON.stringify(o));}catch{}}
  function reset(){KEYS.forEach(k=>{cur[k]=null;dots[k]=false;counts[k]=0;});paint();}

  const challengeIds=rows=>(rows||[]).filter(c=>String(c.status||'open')==='open'&&!isMyGuildName(c.guild_name)).map(c=>String(c.id));
  const resultIds=rows=>(rows||[]).map(r=>String(r.id!=null?r.id:[r.created_at,r.winner_guild,r.loser_guild,r.score].join('|')));
  const viewing=k=>state.view==='member'&&!document.hidden&&((k==='c'&&state.memberSection==='challenges')||(k==='r'&&state.memberSection==='results'));

  function paint(){
    const staff=typeof staffMode==='function'?staffMode():'';
    const sp=window.gvgStaffPend||{guilds:0,names:0,results:0,reports:0};
    const any=staff?(sp.guilds+sp.names+sp.results+(sp.reports||0)>0):(dots.c||dots.r||dots.w||dots.m||dots.p||window.gnDot);
    const mb=$('nav-menu');
    if(mb){mb.classList.toggle('has-dot',Boolean(any));mb.setAttribute('aria-label',any?'Open menu - new updates':'Open menu');}
    const set=(sel,on)=>document.querySelectorAll(sel).forEach(el=>el.classList.toggle('has-dot',Boolean(on)));
    set('#member-nav [data-member-section="challenges"]',dots.c);
    set('#member-nav [data-member-section="results"]',dots.r);
    set('#member-nav [data-member-section="guess"]',window.gnDot);
    set('#member-nav [data-member-section="report"]',dots.p);
    set('#member-nav [data-member-section="hall-of-fame"]',dots.w||dots.m);
    set('.hof-type-tab[data-hof-type="weekly"]',dots.w);
    set('.hof-type-tab[data-hof-type="monthly"]',dots.m);
    set('#staff-nav [data-staff-section="guilds"]',staff&&sp.guilds>0);
    set('#staff-nav [data-staff-section="name-changes"]',staff==='admin'&&sp.names>0);
    set('#staff-nav [data-staff-section="results"]',staff&&sp.results>0);
    set('#staff-nav [data-staff-section="reports"]',staff&&(sp.reports||0)>0);
  }

  /* compare what the latest check found with what the player has already seen */
  function compute(v){
    const o=load(v);let changed=false;
    const prev={...counts};
    KEYS.forEach(k=>{
      const ids=cur[k];if(!ids)return;
      if(!Array.isArray(o[k])){o[k]=ids.slice(-MAXIDS);changed=true;counts[k]=0;dots[k]=false;return;}   // first time on this phone: nothing old gets a dot
      const seen=new Set(o[k]);
      counts[k]=ids.filter(id=>!seen.has(id)).length;
      dots[k]=counts[k]>0;
    });
    if(changed)save(v,o);
    paint();
    // sound: a different one for a new challenge and for a new approved result (only when more unseen items than before)
    if(!document.hidden&&!state.guest){
      if(counts.c>prev.c)window.gvgNotifySound?.('challenge');
      if(counts.r>prev.r)setTimeout(()=>window.gvgNotifySound?.('result'),counts.c>prev.c?1300:0);
    }
    // the player is looking at that very list right now: refresh it so the new item is really on screen (this also clears the dot)
    if(dots.c&&viewing('c'))loadSectionCached('member:challenges',loadLiveChallenges,0);
    if(dots.r&&viewing('r'))loadSectionCached('member:approved-results',loadApprovedResults,0);
  }
  function markSeen(k){
    const v=viewer();
    if(!v){dots[k]=false;counts[k]=0;paint();return;}
    if(cur[k]){
      const o=load(v);const set=new Set(Array.isArray(o[k])?o[k]:[]);
      cur[k].forEach(id=>set.add(id));
      o[k]=[...set].slice(-MAXIDS);save(v,o);
    }
    dots[k]=false;counts[k]=0;paint();
  }

  /* ---- fetchers (re-use data the sections loaded a moment ago, otherwise one small request each) ---- */
  async function fetchChallenges(){
    if(Date.now()-(sectionLoadCache.get('member:challenges')||0)<POLL_MS&&Array.isArray(state.challenges))return challengeIds(state.challenges);
    let res=await db.rpc('get_gvg_live_challenges_v2');
    if(res.error&&MISSING.test(String(res.error.message||res.error.code||res.error)))res=await db.rpc('get_gvg_live_challenges');
    if(res.error||!Array.isArray(res.data))return null;
    return challengeIds(res.data);
  }
  async function fetchResults(){
    if(Date.now()-(sectionLoadCache.get('member:approved-results')||0)<POLL_MS&&Array.isArray(state.weekResults))return resultIds(state.weekResults);
    let res=await db.rpc('get_gvg_week_results');
    if(res.error&&MISSING.test(String(res.error.message||res.error.code||res.error))){
      res=await db.rpc('get_gvg_approved_results');
      if(res.error||!Array.isArray(res.data))return null;
      const ws=gvgWeekStartMs();
      return resultIds(res.data.filter(r=>Date.parse(r.created_at)>=ws));
    }
    if(res.error||!Array.isArray(res.data))return null;
    return resultIds(res.data);
  }
  async function fetchReportsMe(){
    const res=await db.rpc('get_report_notifications');
    if(res.error||!Array.isArray(res.data))return null;
    return res.data.map(r=>String(r.rid!=null?r.rid:r));
  }
  async function fetchHof(){
    const st=await readRpc('get_gvg_hof_settings');
    if(!st||st.error)return null;
    const s=Array.isArray(st.data)?st.data[0]:st.data;
    const year=Number(s&&s.season_year)||new Date().getFullYear();
    const one=async type=>{
      const res=await readRpc('get_gvg_hall_of_fame',{p_award_type:type,p_award_year:year});
      if(!res||res.error||!Array.isArray(res.data))return null;
      return res.data.filter(a=>String(a.award_type||type)===type).map(a=>String(a.id!=null?a.id:`${type}|${a.award_year!=null?a.award_year:year}|${a.period_number}`));
    };
    const [w,m]=await Promise.all([one('weekly'),one('monthly')]);
    return {weekly:w,monthly:m};
  }

  async function check(){
    const v=viewer();
    if(!v){lastV='';reset();return;}
    if(v!==lastV){lastV=v;reset();}
    if(busy||document.hidden)return;
    busy=true;last=Date.now();
    try{
      const jobs=[];
      if(!state.guest){
        jobs.push(fetchChallenges().then(x=>{if(x)cur.c=x;}));
        jobs.push(fetchResults().then(x=>{if(x)cur.r=x;}));
        jobs.push(fetchReportsMe().then(x=>{if(x)cur.p=x;}));
      }
      jobs.push(fetchHof().then(x=>{if(x){if(x.weekly)cur.w=x.weekly;if(x.monthly)cur.m=x.monthly;}}));
      await Promise.allSettled(jobs);
      if(v===viewer())compute(v);
    }catch(error){console.warn('Red dots check failed:',error);}
    finally{busy=false;}
  }

  /* ---- hooks used by the rest of the site ---- */
  window.gvgNotifyKick=()=>{check();};
  window.gvgNotifyPaint=paint;
  window.gvgNotifyLoaded=function(section){      // a list was just (re)loaded
    const v=viewer();if(!v||state.guest)return;
    const k=section==='challenges'?'c':'r';
    cur[k]=k==='c'?challengeIds(state.challenges):resultIds(state.weekResults);
    if(viewing(k))markSeen(k);else compute(v);
  };
  window.gvgNotifySeen=function(section){        // the player opened a section / tab
    if(section==='challenges')markSeen('c');
    else if(section==='results')markSeen('r');
    else if(section==='report')markSeen('p');
    else if(section==='hall-of-fame')markSeen(state.hofMode==='monthly'?'m':'w');
    else if(section==='hof:weekly')markSeen('w');
    else if(section==='hof:monthly')markSeen('m');
  };
  setInterval(()=>{if(!document.hidden&&Date.now()-last>=POLL_MS)check();},30000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&Date.now()-last>POLL_MS/2)check();});
})();

/* ===== v46: red dots for Admin / Moderator =====
   A dot on the 3-line menu and on PLAYERS / NAME CHANGE REQUESTS / RESULTS REVIEW while something is waiting for review.
   It goes away by itself when nothing is pending any more. Checked every 4 minutes, only while the staff panel is on screen. */
(function(){
  'use strict';
  const POLL_MS=4*60*1000;
  const pend={guilds:0,names:0,results:0,reports:0};
  const stamp={guilds:0,names:0,results:0,reports:0};
  window.gvgStaffPend=pend;
  let last=0,busy=false,lastMode='';
  const isPending=v=>String(v||'').toLowerCase()==='pending';
  const mode=()=>typeof staffMode==='function'?staffMode():'';

  window.gvgStaffRecount=function(key){        // called right after a list was loaded / changed: no extra request
    const m=mode();
    if(key==='guilds'){
      const rows=m==='moderator'?state.moderatorGuilds:state.guilds;
      pend.guilds=(rows||[]).filter(g=>isPending(g.approval_status)).length;
    }else if(key==='names'){
      pend.names=(state.guildNameChangeRequests||[]).filter(r=>!r.request_status||isPending(r.request_status)).length;
    }else if(key==='results'){
      const rows=m==='moderator'?state.moderatorResults:state.results;
      pend.results=(rows||[]).filter(r=>isPending(r.status)).length;
    }else if(key==='reports'){
      const rows=m==='moderator'?state.moderatorReports:state.adminReports;
      pend.reports=(rows||[]).filter(r=>r.status==='open').length;
    }
    stamp[key]=Date.now();
    window.gvgNotifyPaint?.();
  };

  async function check(){
    const m=mode();
    if(!m){lastMode='';pend.guilds=pend.names=pend.results=pend.reports=0;stamp.guilds=stamp.names=stamp.results=stamp.reports=0;window.gvgNotifyPaint?.();return;}
    if(m!==lastMode){lastMode=m;pend.guilds=pend.names=pend.results=pend.reports=0;stamp.guilds=stamp.names=stamp.results=stamp.reports=0;}
    if(busy||document.hidden)return;
    busy=true;last=Date.now();
    try{
      const fresh=k=>Date.now()-stamp[k]<POLL_MS;
      const db2=m==='admin'?adminDb:moderatorDb;
      const calls=[];
      const run=(key,rpc,apply)=>{if(fresh(key))return;calls.push(db2.rpc(rpc).then(res=>{if(res.error||!Array.isArray(res.data))return;apply(res.data);stamp[key]=Date.now();}));};
      run('guilds',m==='admin'?'admin_get_guild_directory':'moderator_get_guild_directory',rows=>{pend.guilds=rows.filter(g=>isPending(g.approval_status)).length;});
      run('results',m==='admin'?'admin_get_results':'moderator_get_results',rows=>{pend.results=rows.filter(r=>isPending(r.status)).length;});
      run('reports',m==='admin'?'admin_get_player_reports':'moderator_get_player_reports',rows=>{pend.reports=rows.filter(r=>r.status==='open').length;});
      if(m==='admin')run('names','admin_get_gvg_guild_name_change_requests',rows=>{pend.names=rows.filter(r=>!r.request_status||isPending(r.request_status)).length;});
      await Promise.allSettled(calls);
    }catch(error){console.warn('Staff dots check failed:',error);}
    finally{busy=false;window.gvgNotifyPaint?.();}
  }
  window.gvgStaffKick=()=>{setTimeout(check,2500);};   // short wait: the section that opens at login loads its own list first
  setInterval(()=>{if(mode()&&!document.hidden&&Date.now()-last>=POLL_MS)check();},30000);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&mode()&&Date.now()-last>POLL_MS/2)check();});
})();

/* ===== v46: SETTINGS = short list of buttons =====
   Profile / Change password / Display title / Delete account are folded behind one button each.
   Tap the button (or the title) to open it, tap again to hide it. Only one is open at a time. */
(function(){
  'use strict';
  const LABELS={'my-profile-card':['EDIT PROFILE','HIDE'],'password-card':['CHANGE PASSWORD','HIDE'],'title-card':['CHANGE TITLE','HIDE'],'danger':['DELETE ACCOUNT','HIDE'],'alerts-card':['OPEN','HIDE'],'install-card':['INSTALL','HIDE']};
  function init(){
    const stack=document.querySelector('#member-section-settings .settings-stack');
    if(!stack||stack.dataset.acc)return;
    stack.dataset.acc='1';
    const cards=[...stack.querySelectorAll(':scope > .card')].filter(c=>!c.classList.contains('about-card'));
    const closeCard=card=>{const b=card.querySelector(':scope > .set-body');if(!b)return;b.hidden=true;card.classList.remove('set-open');const t=card.querySelector('.set-toggle');if(t){t.textContent=t.dataset.open;t.setAttribute('aria-expanded','false');}};
    cards.forEach(card=>{
      const head=card.querySelector(':scope > .panel-head');if(!head)return;
      const body=document.createElement('div');body.className='set-body';body.hidden=true;
      [...card.children].forEach(ch=>{if(ch!==head)body.appendChild(ch);});
      card.appendChild(body);
      const key=card.id||(card.classList.contains('danger-zone')?'danger':'');
      const [openTxt,closeTxt]=LABELS[key]||['OPEN','HIDE'];
      const btn=document.createElement('button');btn.type='button';btn.className='set-toggle';btn.textContent=openTxt;btn.dataset.open=openTxt;btn.dataset.close=closeTxt;btn.setAttribute('aria-expanded','false');
      head.appendChild(btn);
      head.addEventListener('click',()=>{
        const open=body.hidden;
        cards.forEach(c=>{if(c!==card)closeCard(c);});
        body.hidden=!open;card.classList.toggle('set-open',open);
        btn.textContent=open?closeTxt:openTxt;btn.setAttribute('aria-expanded',open?'true':'false');
        if(open)setTimeout(()=>{try{card.scrollIntoView({block:'nearest',behavior:'smooth'});}catch{}},40);
      });
    });
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init);else init();
})();


/* ===== v39: side menu (3 lines), Dashboard, Settings ===== */
const MEMBER_SECTIONS={
  'dashboard':'DASHBOARD','challenges':'CHALLENGES','results':'RESULTS','guess':'GUESS NUMBER','ranking':'RANKING',
  'guild-profiles':'ALL PLAYERS','hall-of-fame':'HALL OF FAME','report':'REPORT','rules':'RULES & GUIDELINES','settings':'SETTINGS','about':'ABOUT'
};
const GUEST_SECTIONS=['guild-profiles','hall-of-fame','about'];

/* v45: Admin / Moderator sections now live in the same 3-line menu */
const STAFF_ITEMS={
  admin:[['guilds','PLAYERS','\u{1F465}'],['name-changes','NAME CHANGE REQUESTS','\u270F\uFE0F'],['results','RESULTS REVIEW','\u2705'],['reports','REPORTS','\u{1F6A9}'],['ban','BAN PLAYER','\u{1F6AB}'],['trophies','HALL OF FAME','\u{1F3C6}'],['rules','RULES EDITOR','\u{1F4DC}']],
  moderator:[['results','RESULTS REVIEW','\u2705'],['guilds','PLAYERS','\u{1F465}'],['reports','REPORTS','\u{1F6A9}']]
};
function staffMode(){
  if(state.view==='admin'&&state.adminOk) return 'admin';
  if(state.view==='moderator'&&state.moderatorOk) return 'moderator';
  return '';
}
function staffActiveSection(mode){
  const sel=mode==='admin'?'[data-admin-section].active':'[data-moderator-section].active';
  const el=document.querySelector(sel);
  return el?(mode==='admin'?el.dataset.adminSection:el.dataset.moderatorSection):STAFF_ITEMS[mode][0][0];
}
function renderStaffNav(mode){
  const nav=$('staff-nav'); if(!nav) return;
  if(!mode){nav.innerHTML='';return;}
  const act=staffActiveSection(mode);
  const arrow='<span class="di-arrow" aria-hidden="true">&#8250;</span>';
  nav.innerHTML=STAFF_ITEMS[mode].map(([key,label,ico])=>{
    const text=label;
    return `<button class="drawer-item staff-item${key===act?' active':''}" type="button" data-staff-section="${key}"><span class="di-ico staff-ico" aria-hidden="true">${ico}</span><span class="di-txt">${text}</span>${arrow}</button>`;
  }).join('');
  window.gvgNotifyPaint?.();
}
function syncMenuButton(){
  const btn=$('nav-menu'); if(!btn) return;
  const staff=staffMode();
  const inMember=state.view==='member', show=(inMember&&memberDashboardAllowed())||Boolean(staff);
  btn.classList.toggle('hidden',!show);
  $('nav-moderator')?.classList.toggle('hidden',show);
  document.body.dataset.guest=state.guest?'1':'';
  document.body.dataset.drawer=staff||'member';
  renderStaffNav(staff);
  const g=$('drawer-guild'); if(g) g.textContent=staff?(staff==='admin'?'ADMIN MENU':'MODERATOR MENU'):(state.guest?`GUEST \u2022 ${state.guest.guild_name}`:(state.guild?.guild_name||'1V1 MENU'));
  const lo=$('drawer-logout'); if(lo) lo.textContent=staff?(staff==='admin'?'ADMIN LOGOUT':'MODERATOR LOGOUT'):(state.guest?'EXIT GUEST':'LOGOUT');
  document.querySelectorAll('#member-nav .drawer-item').forEach(el=>el.classList.toggle('hidden',Boolean(state.guest)&&!GUEST_SECTIONS.includes(el.dataset.memberSection)));
  window.gvgNotifyPaint?.();
  if(staff)window.gvgStaffKick?.();
}
function openDrawer(){
  const d=$('side-drawer'),bk=$('drawer-backdrop'),btn=$('nav-menu'); if(!d||!bk) return;
  bk.hidden=false;
  requestAnimationFrame(()=>{d.classList.add('open');bk.classList.add('open');});
  d.setAttribute('aria-hidden','false'); btn?.setAttribute('aria-expanded','true');
  document.body.classList.add('drawer-open');
  pushOverlay();
  setTimeout(()=>d.querySelector('.drawer-item.active:not(.hidden)')?.focus({preventScroll:true}),80);
}
function closeDrawer({silent=false,fromPop=false}={}){
  const d=$('side-drawer'),bk=$('drawer-backdrop'),btn=$('nav-menu'); if(!d||!bk||!d.classList.contains('open')) return;
  d.classList.remove('open'); bk.classList.remove('open');
  d.setAttribute('aria-hidden','true'); btn?.setAttribute('aria-expanded','false');
  document.body.classList.remove('drawer-open');
  setTimeout(()=>{if(!d.classList.contains('open')) bk.hidden=true;},260);
  if(!silent) btn?.focus({preventScroll:true});
  if(!fromPop) popOverlay();
}
$('nav-menu')?.addEventListener('click',()=>($('side-drawer')?.classList.contains('open')?closeDrawer():openDrawer()));
$('drawer-close')?.addEventListener('click',()=>closeDrawer());
$('drawer-backdrop')?.addEventListener('click',()=>closeDrawer());
$('drawer-logout')?.addEventListener('click',()=>{
  closeDrawer({silent:true});
  const m=staffMode();
  if(m==='admin') $('admin-logout')?.click();
  else if(m==='moderator') $('moderator-logout')?.click();
  else $('nav-logout')?.click();
});
$('staff-nav')?.addEventListener('click',e=>{
  const b=e.target.closest?.('[data-staff-section]'); if(!b) return;
  const m=staffMode(); if(!m) return;
  closeDrawer({silent:true});
  if(m==='admin') openAdminSection(b.dataset.staffSection); else openModeratorSection(b.dataset.staffSection);
});
document.addEventListener('keydown',e=>{if(e.key==='Escape') closeDrawer();});
(function(){ /* swipe left on the open menu to close it */
  let x0=null;
  const d=$('side-drawer'); if(!d) return;
  d.addEventListener('touchstart',e=>{x0=e.touches[0].clientX;},{passive:true});
  d.addEventListener('touchend',e=>{if(x0!==null&&e.changedTouches[0].clientX-x0<-60) closeDrawer(); x0=null;},{passive:true});
})();

/* ----- Dashboard ----- */
async function loadDashboard(){
  if(!state.user||!state.guild) return;
  const hub=loadMyGuildHub();
  try{ await loadSectionCached('member:guild-profiles',loadPublicGuildProfiles,30000); }catch(error){ console.warn('Dashboard profile data:',error); }
  renderDashboardExtras();
  loadDashboardTeamAndRival();
  loadTitleMessageCard();
  await hub;
}
function renderDashboardExtras(){
  try{syncHubIdentity();}catch{}
  const rec=$('dash-record'),tit=$('dash-titles'),bad=$('dash-badges');
  if(!rec||!tit||!bad) return;
  const p=myGuildProfileRow();
  if(!p||p.profile_incomplete){
    const msg='<div class="empty">Your public profile data will appear here after your first approved match.</div>';
    rec.innerHTML=msg; tit.innerHTML=msg; bad.innerHTML=msg; return;
  }
  const info=guildBadgeInfo(p), unlocked=info?.score||0;
  rec.innerHTML=`<div class="guild-profile-kpis"><div class="guild-profile-kpi"><span>Played</span><strong>${numberMetric(p,'total_played')}</strong></div><div class="guild-profile-kpi"><span>Wins</span><strong>${numberMetric(p,'wins')}</strong></div><div class="guild-profile-kpi"><span>Losses</span><strong>${numberMetric(p,'losses')}</strong></div><div class="guild-profile-kpi"><span>Win Rate</span><strong>${Number(p.win_rate||0).toFixed(1)}%</strong></div></div>
    <div class="guild-profile-kpis"><div class="guild-profile-kpi"><span>Top 10 weeks</span><strong>${numberMetric(p,'top10_weeks')}</strong></div><div class="guild-profile-kpi"><span>Longest streak</span><strong>${numberMetric(p,'max_win_streak')}</strong></div><div class="guild-profile-kpi"><span>UID</span><strong class="kpi-small">${escapeHtml(p.guild_uid||'—')}</strong></div><div class="guild-profile-kpi"><span>Badges</span><strong>${unlocked}/100</strong></div></div>`;
  const wk=numberMetric(p,'weekly_trophies'),mo=numberMetric(p,'monthly_trophies');
  tit.innerHTML=`<div class="trophy-tiles"><div class="trophy-tile"><i>&#127942;</i><b>${wk}</b><small>WEEKLY CHAMPION${wk===1?'':'S'}</small></div><div class="trophy-tile"><i>&#128081;</i><b>${mo}</b><small>MONTHLY CHAMPION${mo===1?'':'S'}</small></div></div>
    <div class="title-line"><span>DISPLAY TITLE</span>${titleChipMarkup(info?.title)||'<em>No rank title earned yet</em>'}</div>`;
  bad.innerHTML=renderAchievements(p);
}
async function loadDashboardTeamAndRival(){
  const roster=$('dash-roster')||document.createElement('div'),rivalBox=$('dash-rival'),count=$('dash-roster-count')||document.createElement('span');
  const norm=normalizeGuild(state.guild?.guild_name_normalized||state.guild?.guild_name||'');
  const safe=x=>Promise.resolve(x).catch(error=>({data:null,error}));
  const [rosterRes,rivalRes]=await Promise.all([safe(Promise.resolve({data:null,error:null})),safe(readRpc('get_gvg_guild_rival',{p_norm:norm}))]);
  if(roster){
    const r=(Array.isArray(rosterRes.data)?rosterRes.data[0]:rosterRes.data)||{};
    const members=Array.isArray(r.members)?r.members.filter(Boolean):[];
    if(count) count.textContent=String(members.length);
    roster.innerHTML=members.length
      ?`<ol class="pp-roster dash-roster-list">${members.map((n,i)=>`<li><span class="n">${i+1}</span><b>${escapeHtml(n)}</b></li>`).join('')}</ol>`
      :'<div class="empty">No team list yet. Add your players in <button type="button" class="link-btn" data-member-section="settings">SETTINGS</button>.</div>';
  }
  if(rivalBox){
    const rv=Array.isArray(rivalRes.data)?rivalRes.data[0]:rivalRes.data;
    rivalBox.innerHTML=(rv&&Number(rv.matches)>=2)
      ?`<div class="pp-rival">${guildAvatarMarkup(rv,true)}<div class="pp-rival-main"><div class="pp-rival-name">${escapeHtml(rv.guild_name||'')}</div><div class="pp-rival-meta">${Number(rv.matches)} matches played &bull; ${Number(rv.wins)} won &bull; ${Number(rv.losses)} lost</div></div></div>`
      :'<div class="empty">A rival appears after your player plays the same opponent at least 2 times.</div>';
  }
}

/* ----- Settings ----- */
function loadSettings(){
  if(!state.user||!state.guild) return;
  refreshMyProfileForm();
  loadMyTitleOptions();
  loadMyRoster();
}
async function handlePasswordChange(e){
  e.preventDefault();
  clearStatus('pw-status');
  const current=$('pw-current')?.value||'',next=$('pw-new')?.value||'',confirm=$('pw-confirm')?.value||'';
  if(!current||!next||!confirm){showStatus('pw-status','error','Fill in all three password fields.');return;}
  if(next.length<8){showStatus('pw-status','error','The new password must be at least 8 characters.');return;}
  if(next!==confirm){showStatus('pw-status','error','The new password and its confirmation do not match.');return;}
  if(next===current){showStatus('pw-status','error','Choose a new password that is different from the current one.');return;}
  const email=state.user?.email; if(!email){showStatus('pw-status','error','Please login again.');return;}
  try{
    setBusy('pw-save',true,'UPDATE PASSWORD');
    const check=await db.auth.signInWithPassword({email,password:current,options:{captchaToken:await getCaptchaToken('password')}});
    if(check.error) throw new Error('Your current password is not correct.');
    const {error}=await db.auth.updateUser({password:next});
    if(error) throw error;
    ['pw-current','pw-new','pw-confirm'].forEach(id=>{const el=$(id); if(el) el.value='';});
    showStatus('pw-status','ok','Password updated successfully.');
  }catch(error){
    showStatus('pw-status','error',humanizeError(error));
  }finally{
    setBusy('pw-save',false,'UPDATE PASSWORD');
  }
}
$('password-form')?.addEventListener('submit',handlePasswordChange);


/* ===== v39: touch feel - ripple circle, click sound and button shine =====
   Everything is generated in the browser (no audio files, no downloads). Motion uses the Web Animations API because
   style.css disables CSS animations site-wide. Sound can be switched off from the menu (remembered on this device). */
(function(){
  'use strict';
  const CLICKABLE='.btn,.gs-btn,.day-tab,.drawer-item,.menu-btn,.ff-tile,.rules-tab,.ranking-mode-button,.hof-type-tab,.hof-year-tile,.hof-period-tile,.ach-tab,.ach-cell,.guest-toggle,.close-btn,.dots-btn,.dots-menu button,.time-picker-trigger,.time-picker-ampm button,.link-btn,.wa-btn,.social-btn,.app-dialog-btn,.app-dialog-close,.title-opt,.autocomplete-item,.ban-appeal,.moderator-action-btn,.admin-tab,.moderator-section-tab';
  const KEY='gvg-sound-v1';
  let soundOn=true; try{soundOn=localStorage.getItem(KEY)!=='off';}catch{}
  const reduced=()=>{try{return matchMedia('(prefers-reduced-motion: reduce)').matches;}catch{return false;}};
  let ctx=null;
  function audio(){
    if(!ctx){const AC=window.AudioContext||window.webkitAudioContext; if(!AC) return null; try{ctx=new AC();}catch{return null;}}
    if(ctx.state==='suspended') ctx.resume().catch(()=>{});
    return ctx;
  }
  /* A short, soft "game UI" click: a quick pitch drop plus a tiny high tick. */
  function click(strong){
    if(!soundOn) return;
    const c=audio(); if(!c) return;
    const t=c.currentTime,out=c.createGain();
    out.gain.setValueAtTime(0.0001,t);
    out.gain.exponentialRampToValueAtTime(strong?0.16:0.11,t+0.006);
    out.gain.exponentialRampToValueAtTime(0.0001,t+0.11);
    out.connect(c.destination);
    const o=c.createOscillator(); o.type='triangle';
    o.frequency.setValueAtTime(strong?980:820,t); o.frequency.exponentialRampToValueAtTime(strong?420:360,t+0.075);
    o.connect(out); o.start(t); o.stop(t+0.12);
    const o2=c.createOscillator(),g2=c.createGain(); o2.type='sine';
    o2.frequency.setValueAtTime(2400,t); g2.gain.setValueAtTime(0.05,t); g2.gain.exponentialRampToValueAtTime(0.0001,t+0.03);
    o2.connect(g2); g2.connect(c.destination); o2.start(t); o2.stop(t+0.04);
  }
  function ripple(el,e){
    if(reduced()||typeof el.animate!=='function') return;
    if(getComputedStyle(el).position==='static') el.style.position='relative';
    let layer=el.querySelector(':scope > .fx-layer');
    if(!layer){layer=document.createElement('span'); layer.className='fx-layer'; layer.setAttribute('aria-hidden','true'); el.appendChild(layer);}
    const r=el.getBoundingClientRect();
    const x=(e.clientX||r.left+r.width/2)-r.left,y=(e.clientY||r.top+r.height/2)-r.top;
    const size=Math.max(r.width,r.height)*2.2;
    const dot=document.createElement('span'); dot.className='fx-ripple';
    dot.style.cssText=`left:${x-size/2}px;top:${y-size/2}px;width:${size}px;height:${size}px`;
    layer.appendChild(dot);
    const a=dot.animate([{transform:'scale(.05)',opacity:.55},{transform:'scale(1)',opacity:0}],{duration:560,easing:'cubic-bezier(.2,.7,.25,1)'});
    a.onfinish=()=>dot.remove(); a.oncancel=()=>dot.remove();
  }
  /* v40: sound + ripple + vibration only for a real TAP. Press-and-drag, scroll and swipe stay silent. */
  let tap=null,lastFx=0;
  document.addEventListener('pointerdown',e=>{
    tap=null; if(e.button>0) return;
    const el=e.target.closest?.(CLICKABLE);
    if(!el||el.disabled||el.getAttribute('aria-disabled')==='true') return;
    tap={el,x:e.clientX,y:e.clientY,t:performance.now(),id:e.pointerId};
    if(soundOn&&!ctx){try{audio();}catch{}}
  },{passive:true});
  document.addEventListener('pointermove',e=>{if(tap&&e.pointerId===tap.id&&Math.hypot(e.clientX-tap.x,e.clientY-tap.y)>9) tap=null;},{passive:true});
  ['pointercancel','scroll','touchmove','dragstart','contextmenu'].forEach(n=>document.addEventListener(n,()=>{tap=null;},{passive:true,capture:true}));
  document.addEventListener('pointerup',e=>{
    const t0=tap; tap=null;
    if(!t0||e.pointerId!==t0.id||!t0.el.isConnected) return;
    const now=performance.now(); if(now-t0.t>650||now-lastFx<70) return;
    if(t0.el.disabled||t0.el.getAttribute('aria-disabled')==='true') return;
    lastFx=now; ripple(t0.el,e);
    click(t0.el.matches('.btn-primary,.btn-gold,.gs-btn.active,.wa-btn,.social-btn'));
    if(soundOn&&navigator.vibrate&&e.pointerType==='touch'){try{navigator.vibrate(8);}catch{}}
  },{passive:true});

  /* v46: notification sounds (made in the browser, no files).
     CHALLENGE = sharp double "ding-ding" alert, RESULT = warm rising chime. Both follow the SOUND ON / OFF switch. */
  function tone(c,freq,start,dur,type,vol){
    const o=c.createOscillator(),g=c.createGain();o.type=type;o.frequency.setValueAtTime(freq,start);
    g.gain.setValueAtTime(0.0001,start);g.gain.exponentialRampToValueAtTime(vol,start+0.012);g.gain.exponentialRampToValueAtTime(0.0001,start+dur);
    o.connect(g);g.connect(c.destination);o.start(start);o.stop(start+dur+0.03);
  }
  function notifySound(kind){
    if(!soundOn) return;
    const c=audio(); if(!c) return;
    const t=c.currentTime+0.03;
    if(kind==='challenge'){
      [0,0.5].forEach(d=>{tone(c,880,t+d,0.15,'square',0.05);tone(c,1319,t+d+0.17,0.24,'square',0.05);});
    }else{
      [523.25,659.25,783.99,1046.5].forEach((f,i)=>{tone(c,f,t+i*0.12,0.4,'sine',0.14);tone(c,f*2,t+i*0.12,0.22,'triangle',0.035);});
    }
    if(navigator.vibrate){try{navigator.vibrate(kind==='challenge'?[70,50,70]:[110]);}catch{}}
  }
  /* v48: every event has its own tone (made in the browser, no files). Each one can be switched in SETTINGS > ALERTS & SOUNDS.
     challenge = two rising dings, result = happy four-note climb, champion = fanfare, sentChallenge = da-da-DAA (your challenge is posted),
     sentResult = stamp chime (your result is sent), error = low buzzer, against = alarm beeps (a result was posted for your match).
     They play only while the site is open. When the site is closed, the phone uses its normal notification sound. */
  const NOTES={
    challenge:[[784,0,.16],[1047,.14,.24]],
    result:[[523,0,.13],[659,.11,.13],[784,.22,.13],[1047,.33,.3]],
    champion:[[523,0,.15],[659,.15,.15],[784,.3,.15],[1047,.45,.2],[784,.66,.12],[1319,.78,.6]],
    sentChallenge:[[659,0,.07],[659,.09,.07],[988,.2,.22]],
    sentResult:[[1047,0,.08],[784,.09,.08],[1047,.18,.08],[1568,.27,.3]],
    error:[[196,0,.14],[147,.17,.32]],
    against:[[880,0,.1],[698,.12,.1],[880,.24,.1],[698,.36,.2]]
  };
  const WAVE={error:['sawtooth','square',0.09,0.12]}; // [wave 1, wave 2, loudness, overtone mix]: the error buzzer is rougher than the chimes
  const VIB={challenge:[70,50,70],result:[110],against:[90,60,90,60,90],error:[160]};
  function playKind(kind){
    if(!soundOn) return;
    const seq=NOTES[kind]; if(!seq) return;
    const c=audio(); if(!c) return;
    const w=WAVE[kind]||['sine','sine',0.2,0.3],t0=c.currentTime+0.03;
    seq.forEach(([f,at,len])=>{
      const g=c.createGain(),h=c.createGain(),o=c.createOscillator(),o2=c.createOscillator();
      o.type=w[0];o2.type=w[1];
      o.frequency.setValueAtTime(f,t0+at);o2.frequency.setValueAtTime(f*2.01,t0+at);
      g.gain.setValueAtTime(0.0001,t0+at);
      g.gain.exponentialRampToValueAtTime(w[2],t0+at+0.012);
      g.gain.exponentialRampToValueAtTime(0.0001,t0+at+len+0.2);
      h.gain.value=w[3];
      o.connect(g);o2.connect(h);h.connect(g);g.connect(c.destination);
      o.start(t0+at);o2.start(t0+at);o.stop(t0+at+len+0.25);o2.stop(t0+at+len+0.25);
    });
    if(navigator.vibrate&&VIB[kind]){try{navigator.vibrate(VIB[kind]);}catch{}}
  }
  window.gvgPlayTone=(kind,alertKey)=>{try{if(alertKey&&window.gvgAlertOn&&!window.gvgAlertOn(alertKey))return;if(window.gvgSoundKindOn&&!window.gvgSoundKindOn(kind))return;playKind(kind);}catch{}};
  window.gvgNotifySound=k=>window.gvgPlayTone(k==='challenge'?'challenge':'result',k==='challenge'?'ch':'rs'); // old name, still used by the live-update dots

  /* sound switch (menu footer) */
  function paintSwitch(){
    const b=document.getElementById('sound-toggle'); if(!b) return;
    b.textContent=soundOn?'\u{1F50A} SOUND ON':'\u{1F507} SOUND OFF';
    b.setAttribute('aria-pressed',soundOn?'true':'false');
  }
  document.getElementById('sound-toggle')?.addEventListener('click',()=>{
    soundOn=!soundOn; try{localStorage.setItem(KEY,soundOn?'on':'off');}catch{}
    paintSwitch(); if(soundOn) setTimeout(()=>click(true),30);
  });
  paintSwitch();

  /* a soft light sweep across the main buttons that are on screen (only a few at a time, never in the background) */
  function sheenTick(){
    if(document.hidden||reduced()) return;
    const vh=innerHeight;
    let n=0;
    document.querySelectorAll('.btn-primary:not(:disabled),.btn-gold:not(:disabled)').forEach(btn=>{
      if(n>=4) return;
      const r=btn.getBoundingClientRect(); if(r.bottom<0||r.top>vh||r.width<40) return;
      n+=1;
      let sh=btn.querySelector(':scope > .fx-sheen');
      if(!sh){sh=document.createElement('i'); sh.className='fx-sheen'; sh.setAttribute('aria-hidden','true'); btn.appendChild(sh);}
      if(sh._busy) return;
      sh._busy=true;
      const a=sh.animate([{transform:'translateX(-140%) skewX(-22deg)'},{transform:'translateX(360%) skewX(-22deg)'}],{duration:900,delay:Math.random()*900,easing:'ease-in-out'});
      a.onfinish=()=>{sh._busy=false;}; a.oncancel=()=>{sh._busy=false;};
    });
  }
  setInterval(sheenTick,3800);
  setTimeout(sheenTick,1200);
})();

/* ===== v46: CHAMPION FULL SCREEN (weekly / monthly) + its own fanfare =====
   When a new Weekly or Monthly champion is crowned, every approved player sees ONE full-screen golden card, ONE time
   (the champion sees "YOU ARE THE CHAMPION"). Weekly and monthly have different sounds, made in the browser (no audio files).
   "Already shown" is remembered on the phone (localStorage). A phone that never opened the site only records the current
   champions silently, so old champions never pop up. It uses the same Hall of Fame functions the site already uses (cached).
   Test on a phone: open the site address followed by  #preview-champion  (weekly)  or  #preview-champion-monthly. */
(function(){
  'use strict';
  const STORE='gvg-champ-v2:',POLL_MS=3*60*1000,MAX_CARDS=2,SHOW_MS=7000,SOUND_KEY='gvg-sound-v1';
  const mem={},pending=new Set();
  const reduced=()=>{try{return matchMedia('(prefers-reduced-motion: reduce)').matches;}catch{return false;}};
  const soundOn=()=>{try{if(window.gvgSoundKindOn&&!window.gvgSoundKindOn('champion'))return false;return localStorage.getItem(SOUND_KEY)!=='off';}catch{return true;}};
  const vid=()=>(state.user&&state.guild&&state.guild.approval_status==='approved')?String(state.user.id):'';
  const myNorm=()=>normalizeGuild(state.guild?(state.guild.guild_name_normalized||state.guild.guild_name):'');
  const keyOf=a=>[a.award_type,a.award_year,a.period_key||a.period_number,normalizeGuild(a.guild_name_normalized||a.guild_name)].join('|');
  const load=v=>{try{const r=localStorage.getItem(STORE+v);if(r){const o=JSON.parse(r);if(o&&Array.isArray(o.k))return o;}}catch{}return mem[v]||null;};
  const save=(v,o)=>{o.k=o.k.slice(-300);mem[v]=o;try{localStorage.setItem(STORE+v,JSON.stringify(o));}catch{}};

  /* ---- sound ---- */
  let ctx=null;
  function audio(){
    if(!ctx){const AC=window.AudioContext||window.webkitAudioContext;if(!AC)return null;try{ctx=new AC();}catch{return null;}}
    return ctx;
  }
  function note(c,f,t,d,type,vol){
    const o=c.createOscillator(),g=c.createGain();
    o.type=type;o.frequency.setValueAtTime(f,t);
    g.gain.setValueAtTime(0.0001,t);g.gain.exponentialRampToValueAtTime(vol,t+0.02);g.gain.exponentialRampToValueAtTime(0.0001,t+d);
    o.connect(g);g.connect(c.destination);o.start(t);o.stop(t+d+0.05);
  }
  function fanfare(c,kind){
    const t=c.currentTime+0.05;
    if(kind==='monthly'){ // grand: low drum, long rising fanfare, big final chord
      note(c,65,t,0.55,'sine',0.35);note(c,98,t+0.02,0.4,'sine',0.25);
      [523.25,659.25,783.99,1046.5,1318.5].forEach((f,i)=>{note(c,f,t+0.18+i*0.16,0.5,'triangle',0.18);note(c,f*2,t+0.18+i*0.16,0.25,'sine',0.05);});
      const T=t+1.1;[523.25,659.25,783.99,1046.5,1568].forEach(f=>note(c,f,T,2.2,'triangle',0.13));note(c,130.81,T,2.2,'sawtooth',0.05);
    }else{ // weekly: bright short arpeggio + sparkle
      [523.25,659.25,783.99,1046.5].forEach((f,i)=>{note(c,f,t+i*0.12,0.34,'triangle',0.17);note(c,f*2,t+i*0.12,0.18,'sine',0.05);});
      const T=t+0.55;[659.25,783.99,1046.5].forEach(f=>note(c,f,T,1.1,'triangle',0.12));
      [2093,2637,3136].forEach((f,i)=>note(c,f,T+0.1+i*0.09,0.2,'sine',0.04));
    }
  }
  async function playSound(kind){ // 'ok' | 'off' | 'blocked' (phone needs a tap first)
    if(!soundOn())return 'off';
    const c=audio();if(!c)return 'off';
    try{if(c.state!=='running')await Promise.race([c.resume(),new Promise(r=>setTimeout(r,300))]);}catch{}
    if(c.state!=='running')return 'blocked';
    try{fanfare(c,kind);}catch{return 'off';}
    return 'ok';
  }

  /* ---- full-screen card ---- */
  if(!document.getElementById('champ-css')){
    const st=document.createElement('style');st.id='champ-css';
    st.textContent=`.champ-screen{position:fixed;inset:0;z-index:2147482000;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;text-align:center;overflow:hidden;color:#fff;cursor:pointer;-webkit-tap-highlight-color:transparent;background:radial-gradient(ellipse at 50% 36%,#13a83a 0%,#0a6f27 26%,#05401a 52%,#021a0b 78%,#010805 100%),#010805}
.champ-rays{position:absolute;left:50%;top:36%;width:170vmax;height:170vmax;margin:-85vmax 0 0 -85vmax;pointer-events:none;background:repeating-conic-gradient(from 0deg,rgba(246,220,143,.10) 0 6deg,transparent 6deg 18deg);-webkit-mask-image:radial-gradient(circle,#000 0,transparent 56%);mask-image:radial-gradient(circle,#000 0,transparent 56%)}
.champ-conf{position:absolute;inset:0;pointer-events:none;overflow:hidden}.champ-conf i{position:absolute;top:-16px;width:8px;height:14px;border-radius:2px}
.champ-body{position:relative;display:flex;flex-direction:column;align-items:center;gap:8px;max-width:520px}
.champ-logo{width:60px;height:60px;border-radius:50%;object-fit:cover;box-shadow:0 0 0 2px rgba(246,220,143,.6),0 0 22px rgba(77,255,91,.55)}
.champ-medal{font-size:84px;line-height:1;text-shadow:0 6px 24px rgba(0,0,0,.5)}
.champ-title{font:800 22px/1.1 'Barlow Condensed','Arial Narrow',Impact,sans-serif;letter-spacing:.22em;text-indent:.22em;text-transform:uppercase;color:#f6dc8f}
.champ-name{font:900 clamp(30px,9vw,46px)/1.05 'Barlow Condensed','Arial Narrow',Impact,sans-serif;text-transform:uppercase;word-break:break-word;color:#fff1c2;text-shadow:0 0 18px rgba(246,220,143,.55),0 3px 10px rgba(0,0,0,.6)}
.champ-trophy{font:700 12px/1.3 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;letter-spacing:.2em;text-transform:uppercase;color:#c2ffc6}
.champ-cheer{margin-top:6px;font:600 15px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#e9ffe9}.champ-mine .champ-cheer{color:#fff1c2;font-weight:800}
.champ-bar{position:absolute;left:50%;bottom:62px;width:min(54vw,200px);height:3px;transform:translateX(-50%);border-radius:3px;background:rgba(255,255,255,.18);overflow:hidden}.champ-bar i{display:block;width:100%;height:100%;transform-origin:left center;background:linear-gradient(90deg,#4dff5b,#fff1c2)}
.champ-hint{position:absolute;left:0;right:0;bottom:30px;font:700 10px/1 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;letter-spacing:.28em;text-indent:.28em;color:#c2ffc6;opacity:.85}`;
    document.head.appendChild(st);
  }
  function titleOf(ev){
    try{return canonicalTrophyTitle({award_type:ev.type,period_number:ev.period,award_year:ev.year});}catch{return ev.type==='monthly'?'MONTHLY CHAMPION':'WEEKLY CHAMPION';}
  }
  function showChampion(ev){
    return new Promise(resolve=>{
      const monthly=ev.type==='monthly',title=titleOf(ev);
      const root=document.createElement('div');
      root.className='champ-screen'+(ev.mine?' champ-mine':'');
      root.setAttribute('role','alertdialog');root.setAttribute('aria-label',title+': '+(ev.name||''));
      root.innerHTML=`<div class="champ-rays"></div><div class="champ-conf"></div><div class="champ-body">
        <img class="champ-logo" src="7th-universe-1v1-logo.jpg" alt="" width="60" height="60" />
        <div class="champ-medal">${monthly?'\u{1F451}':'\u{1F3C6}'}</div>
        <div class="champ-title">${escapeHtml(title)}</div>
        <div class="champ-name">${escapeHtml(ev.name||'')}</div>
        ${ev.trophy?`<div class="champ-trophy">${escapeHtml(ev.trophy)}</div>`:''}
        <div class="champ-cheer">${ev.mine?'Congratulations! You are the champion.':'Congratulations to the new champion!'}</div></div>
        <div class="champ-bar"><i></i></div><div class="champ-hint">TAP TO CLOSE</div>`;
      document.body.appendChild(root);
      const hint=root.querySelector('.champ-hint'),bar=root.querySelector('.champ-bar i'),fx=!reduced()&&typeof root.animate==='function';
      const anims=[];
      if(fx){
        root.animate([{opacity:0},{opacity:1}],{duration:320,easing:'ease-out'});
        root.querySelector('.champ-medal').animate([{transform:'scale(.2) rotate(-14deg)',opacity:0},{transform:'scale(1.18) rotate(4deg)',opacity:1,offset:.6},{transform:'scale(1) rotate(0deg)',opacity:1}],{duration:760,easing:'cubic-bezier(.2,.9,.3,1)',fill:'backwards'});
        root.querySelectorAll('.champ-title,.champ-name,.champ-trophy,.champ-cheer').forEach((x,i)=>x.animate([{opacity:0,transform:'translateY(18px)'},{opacity:1,transform:'none'}],{duration:480,delay:260+i*140,easing:'ease-out',fill:'backwards'}));
        anims.push(root.querySelector('.champ-rays').animate([{transform:'rotate(0deg)'},{transform:'rotate(360deg)'}],{duration:26000,iterations:Infinity}));
        const conf=root.querySelector('.champ-conf'),cols=['#f6dc8f','#e9c46a','#fff1c2','#4dff5b','#19e328','#ffffff'],H=innerHeight||700;
        for(let i=0;i<30;i++){
          const p=document.createElement('i');p.style.left=(Math.random()*100)+'%';p.style.background=cols[i%cols.length];conf.appendChild(p);
          p.animate([{transform:'translate3d(0,0,0) rotate(0deg)',opacity:1},{transform:`translate3d(${Math.round((Math.random()-.5)*90)}px,${H+60}px,0) rotate(${(Math.random()>.5?1:-1)*Math.round(360+Math.random()*540)}deg)`,opacity:.9}],{duration:2600+Math.random()*2200,delay:Math.random()*900,easing:'cubic-bezier(.3,.1,.6,1)',fill:'both'});
        }
      }
      try{navigator.vibrate&&navigator.vibrate(monthly?[80,50,80,50,200]:[60,40,120]);}catch{}
      let blocked=false,elapsed=0,closed=false,timer=null;const t0=Date.now(),STEP=200;
      function finish(){
        if(closed)return;closed=true;clearInterval(timer);
        const done=()=>{anims.forEach(a=>{try{a.cancel();}catch{}});root.remove();resolve();};
        if(fx){const a=root.animate([{opacity:1},{opacity:0}],{duration:300,easing:'ease-in',fill:'forwards'});a.onfinish=done;a.oncancel=done;setTimeout(done,450);}else done();
      }
      root.addEventListener('click',()=>{
        if(Date.now()-t0<800)return; // an accidental tap in the first moment does nothing
        if(blocked){blocked=false;hint.textContent='TAP TO CLOSE';playSound(ev.type);return;} // first tap = unlock the sound
        finish();
      });
      timer=setInterval(()=>{ // counts only while the page is visible, so the whole card is really seen
        if(document.hidden)return;
        elapsed+=STEP;if(bar)bar.style.transform=`scaleX(${Math.max(0,1-elapsed/SHOW_MS)})`;
        if(elapsed>=SHOW_MS)finish();
      },STEP);
      playSound(ev.type).then(r=>{if(r==='blocked'&&!closed){blocked=true;hint.textContent='TAP FOR SOUND';}});
      try{ev.onShow&&ev.onShow();}catch{}
    });
  }
  let chain=Promise.resolve(),waiting=false;
  function enqueue(ev){
    chain=chain.then(function run(){
      if(document.hidden){return new Promise(r=>{if(waiting)return r();waiting=true;const w=()=>{if(!document.hidden){document.removeEventListener('visibilitychange',w);waiting=false;r();}};document.addEventListener('visibilitychange',w);}).then(run);}
      return showChampion(ev).catch(()=>{}).then(()=>new Promise(r=>setTimeout(r,350)));
    });
  }

  /* ---- finding new champions ---- */
  async function fetchAwards(){
    const st=await readRpc('get_gvg_hof_settings');if(!st||st.error)return null;
    const s=Array.isArray(st.data)?st.data[0]:st.data,year=Number(s&&s.season_year)||new Date().getFullYear();
    const types=['weekly','monthly'];
    const res=await Promise.all(types.map(t=>readRpc('get_gvg_hall_of_fame',{p_award_type:t,p_award_year:year})));
    if(res.some(r=>!r||r.error))return null;
    return res.flatMap((r,i)=>(Array.isArray(r.data)?r.data:[]).map(a=>({...a,award_type:a.award_type||types[i]}))).filter(a=>a&&a.guild_name);
  }
  let busy=false,lastKey='',lastAt=0;
  async function check(){
    const v=vid();if(!v||busy||document.hidden)return;
    busy=true;lastAt=Date.now();
    try{
      const rows=await fetchAwards();if(!rows||v!==vid())return;
      const rec=load(v);
      if(!rec){save(v,{k:rows.map(keyOf)});return;} // first visit on this phone: silent baseline
      const seen=new Set(rec.k),fresh=rows.filter(a=>!seen.has(keyOf(a))&&!pending.has(keyOf(a)));
      if(!fresh.length)return;
      fresh.sort((a,b)=>(Number(b.award_year)-Number(a.award_year))||((b.award_type==='monthly')-(a.award_type==='monthly'))||(Number(b.period_number)-Number(a.period_number)));
      fresh.slice(MAX_CARDS).forEach(a=>seen.add(keyOf(a)));
      save(v,{k:[...seen]});
      fresh.slice(0,MAX_CARDS).forEach(a=>{
        const key=keyOf(a);pending.add(key);
        enqueue({type:a.award_type,period:Number(a.period_number)||String(a.period_key||'').replace(/\D/g,''),year:a.award_year,name:a.guild_name,
          trophy:(a.trophy_label&&!(typeof isDefaultHofLabel==='function'&&isDefaultHofLabel(a.trophy_label)))?a.trophy_label:'',
          mine:normalizeGuild(a.guild_name_normalized||a.guild_name)===myNorm(),
          onShow:()=>{pending.delete(key);const r=load(v)||{k:[]};if(!r.k.includes(key)){r.k.push(key);save(v,r);}}});
      });
    }catch(error){console.warn('Champion check failed:',error);}
    finally{busy=false;}
  }
  setInterval(()=>{ // cheap tick (no network): start right after login, then re-check every 3 minutes while the page is visible
    const k=vid();
    if(k!==lastKey){lastKey=k;if(k)setTimeout(check,1500);}
    else if(k&&!document.hidden&&Date.now()-lastAt>POLL_MS)check();
  },2500);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden&&vid()&&Date.now()-lastAt>60000)check();});

  /* ---- phone test: open  <site>#preview-champion  or  <site>#preview-champion-monthly  (shows a sample, saves nothing) ---- */
  function preview(){
    const m=String(location.hash||'').match(/preview-champion(-monthly)?/i);if(!m)return;
    enqueue({type:m[1]?'monthly':'weekly',period:m[1]?new Date().getMonth()+1:1,year:new Date().getFullYear(),name:(state.guild&&state.guild.guild_name)||'7TH UNIVERSE',trophy:'',mine:true});
  }
  setTimeout(preview,2800);
  window.addEventListener('hashchange',()=>setTimeout(preview,200));
})();

/* ===== v47/v48: INSTALL APP + PHONE ALERTS + ALERTS & SOUNDS MENU (OneSignal web push, free plan) =====
   SETTINGS > ALERTS & SOUNDS opens one menu: ALL ON / ALL OFF, three phone-alert switches (challenge, approved result, result posted for your match),
   weekly/monthly champion alerts (always on) and one switch for every sound. SETTINGS > INSTALL APP installs the site as an app.
   The OneSignal script is loaded only on phones that turned alerts on, so everybody else downloads nothing extra.
   Each phone is described to OneSignal with small tags: m=1 (a player is logged in), g=player name, ch=1/0, rs=1/0.
   The database sends the alerts (26_PUSH_ALERTS.sql). The OneSignal App ID is public and lives in config.js. */
(function(){
  'use strict';
  const el=id=>document.getElementById(id);
  const RAW=String((window.APP_CONFIG&&window.APP_CONFIG.ONESIGNAL_APP_ID)||'').trim();
  const APP_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(RAW)?RAW:'';
  const SDK_URL='https://cdn.onesignal.com/sdks/web/v16/OneSignalSDK.page.js';
  const K_CH='gvg-push-ch-v1',K_RS='gvg-push-rs-v1',K_TAG='gvg-push-tagged-v1',K_NUDGE='gvg-push-nudge-v1',SK='gvg-snd-v2';
  const ua=navigator.userAgent||'';
  const isIOS=/iPhone|iPad|iPod/i.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  const isAndroid=/Android/i.test(ua);
  const standalone=()=>{try{return matchMedia('(display-mode: standalone)').matches||matchMedia('(display-mode: fullscreen)').matches||navigator.standalone===true||String(document.referrer).startsWith('android-app://');}catch{return false;}};
  const supported=('Notification' in window)&&('serviceWorker' in navigator)&&('PushManager' in window);
  const get=k=>{try{return localStorage.getItem(k);}catch{return null;}};
  const put=(k,v)=>{try{if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v);}catch{}};
  const K_SB='gvg-push-sb-v1';
  let chOn=get(K_CH)!=='off',rsOn=get(K_RS)!=='off',sbOn=get(K_SB)!=='off',conn='idle',connMsg='',sdkPromise=null,lastLeader='',deferred=null;
  const leader=()=>(state.user&&state.guild&&state.guild.approval_status==='approved')?normalizeGuild(state.guild.guild_name_normalized||state.guild.guild_name):'';


  if(!el('ap-css')){
    const st=document.createElement('style');st.id='ap-css';
    st.textContent=`.ap-note,.am-note{font-size:13px;line-height:1.55;color:#bfe8c6}.am-note{padding:13px 14px;border:1px solid rgba(77,255,91,.22);border-radius:12px;background:rgba(255,255,255,.04)}
.am-body{display:flex;flex-direction:column;gap:10px;padding-top:8px}.am-quick{display:flex;gap:10px}.am-quick .btn{flex:1}.am-enable{width:100%}
.am-group{margin-top:10px;font:800 12px/1 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;letter-spacing:.24em;color:#e9c46a}
.am-row{display:flex;align-items:center;gap:12px;width:100%;padding:14px;border-radius:16px;border:1px solid rgba(233,196,106,.35);background:linear-gradient(180deg,#10261a,#08150e);color:#fff;text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent}
.am-txt{flex:1;display:flex;flex-direction:column;gap:4px}.am-txt b{font:700 16px/1.2 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif}.am-txt small{font:500 13px/1.4 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;color:#9db5a3}
.am-sw{flex:0 0 auto;position:relative;width:56px;height:32px;border-radius:16px;background:#3a403b}.am-sw::after{content:'';position:absolute;top:4px;left:4px;width:24px;height:24px;border-radius:50%;background:#fff}
.am-row[aria-checked=true] .am-sw{background:#12a533}.am-row[aria-checked=true] .am-sw::after{left:28px}.am-locked{opacity:.7;cursor:default}
.ap-nudge{position:fixed;left:10px;right:10px;bottom:12px;z-index:2147481000;display:flex;align-items:center;gap:8px;padding:10px 12px;border-radius:14px;background:#04200d;border:1px solid #19e328;color:#e9ffe9;font:600 13px/1.35 system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;box-shadow:0 10px 30px rgba(0,0,0,.6)}
.ap-nudge span{flex:1}.ap-nudge button{min-height:36px;padding:0 12px;border-radius:10px;border:1px solid #4dff5b;background:#0d7d15;color:#fff;font:800 11px system-ui,sans-serif;letter-spacing:.06em}.ap-nudge button[data-a=no]{background:transparent;color:#c2ffc6}
.inst-steps{margin:14px 0;padding-left:22px;line-height:1.7}.inst-more{margin-top:10px}`;
    document.head.appendChild(st);
  }

  /* ---------- INSTALL APP ---------- */
  window.addEventListener('beforeinstallprompt',e=>{e.preventDefault();deferred=e;paint();});
  window.addEventListener('appinstalled',()=>{deferred=null;paint();});
  const stepsFor=k=>k==='ios'?['Open this site in <b>Safari</b>.','Tap the <b>Share</b> button (square with an arrow).','Choose <b>Add to Home Screen</b>, then tap <b>Add</b>.']
    :k==='android'?['Tap the <b>&#8942;</b> menu at the top right of Chrome.','Tap <b>Install app</b> (or <b>Add to Home screen</b>).','Tap <b>Install</b>. The app appears on your home screen.']
    :['Look for the <b>install icon</b> at the right end of the address bar, or open the browser menu.','Choose <b>Install 7TH UNIVERSE</b>.','Confirm. The app opens in its own window.'];
  function howTo(){
    if(deferred){const d=deferred;deferred=null;try{d.prompt();Promise.resolve(d.userChoice).catch(()=>{}).then(paint);}catch{paint();}return;}
    const kind=isIOS?'ios':(isAndroid?'android':'desktop'),li=a=>a.map(s=>`<li>${s}</li>`).join('');
    openModal(`<div class="modal-head"><div><div class="kicker">Free &bull; no store needed</div><h3>INSTALL APP</h3></div><button class="close-btn" type="button" data-action="close-modal" aria-label="Back">&#8592; BACK</button></div>
      <ol class="inst-steps">${li(stepsFor(kind))}</ol>
      <div class="ap-note">&#9889; Opens full screen &nbsp; &#128276; Alerts like a real app</div>
      ${kind==='ios'?'<div class="ap-note" style="margin-top:8px">iPhone alerts work only after the app is added to the Home Screen (iOS 16.4 or newer).</div>':''}
      ${kind!=='android'?'<details class="inst-more"><summary>Android phone?</summary><ol class="inst-steps">'+li(stepsFor('android'))+'</ol></details>':''}
      ${kind!=='ios'?'<details class="inst-more"><summary>iPhone?</summary><ol class="inst-steps">'+li(stepsFor('ios'))+'</ol></details>':''}`);
  }
  try{if('serviceWorker' in navigator&&location.protocol==='https:'){const reg=()=>{navigator.serviceWorker.register('OneSignalSDKWorker.js').catch(()=>{});};if(document.readyState==='complete')reg();else window.addEventListener('load',reg,{once:true});}}catch{}

  /* ---------- PHONE ALERTS ---------- */
  function loadSdk(){
    if(sdkPromise)return sdkPromise;
    sdkPromise=new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(new Error('OneSignal did not start in time')),20000);
      window.OneSignalDeferred=window.OneSignalDeferred||[];
      window.OneSignalDeferred.push(async OneSignal=>{
        try{
          await OneSignal.init({appId:APP_ID,serviceWorkerPath:'OneSignalSDKWorker.js',notifyButton:{enable:false},welcomeNotification:{disable:true}});
          try{OneSignal.Notifications.addEventListener('foregroundWillDisplay',ev=>{try{const d=ev&&ev.notification&&ev.notification.additionalData;if(d&&d.k==='sb'&&window.gvgPlayTone)window.gvgPlayTone('against','sb');}catch{}});}catch{} // site open: the alert also plays its own sound
          clearTimeout(timer);resolve(OneSignal);
        }catch(error){clearTimeout(timer);reject(error);}
      });
      let cspHit='';const onCsp=e=>{if(/onesignal/i.test(e.blockedURI||''))cspHit=e.violatedDirective||'csp';};
      document.addEventListener('securitypolicyviolation',onCsp);
      const s=document.createElement('script');s.src=SDK_URL;s.defer=true;
      s.onerror=()=>{clearTimeout(timer);reject(new Error(cspHit?'blocked by the site security policy ('+cspHit+')':'blocked on this phone (ad-blocker, Private DNS or data saver)'));};
      document.head.appendChild(s);
    }).catch(error=>{sdkPromise=null;throw error;});
    return sdkPromise;
  }
  function setTags(OS,on){
    const g=leader();
    if(on&&g){OS.User.addTags({m:'1',g,u:String((state.user&&state.user.id)||''),ch:chOn?'1':'0',rs:rsOn?'1':'0',sb:sbOn?'1':'0'});put(K_TAG,'1');}
    else{OS.User.addTags({m:'0'});put(K_TAG,null);}
  }
  function checkConn(OS){try{const sub=OS.User.PushSubscription;conn=(sub.id&&sub.optedIn)?'ok':'wait';}catch{conn='wait';}paint();}
  async function activate(){
    conn='connecting';paint();
    try{
      const OS=await loadSdk();
      try{if(Notification.permission==='granted'&&!OS.User.PushSubscription.optedIn)await OS.User.PushSubscription.optIn();}catch{}
      try{if(state.user&&state.user.id)await OS.login(String(state.user.id));}catch(error){console.warn('Alert service could not link this phone to the account:',error);}
      setTags(OS,true);
      setTimeout(()=>checkConn(OS),4000);setTimeout(()=>checkConn(OS),12000);
    }catch(error){conn='fail';connMsg=String((error&&error.message)||error||'unknown').slice(0,120);paint();throw error;}
  }
  async function deactivate(){ // logout: this phone stops getting this player's alerts
    try{const OS=await loadSdk();setTags(OS,false);try{OS.logout();}catch{}}catch{}
    conn='idle';paint();
  }
  async function enable(){
    if(!APP_ID||!supported)return;
    let p=Notification.permission;
    if(p==='default'){try{p=await Notification.requestPermission();}catch{}} // asked first, straight from the tap
    paint();
    if(p==='granted'){lastLeader=leader();try{await activate();}catch(error){console.warn('Phone alerts could not start:',error);}}
  }
  function setAlerts(o){ // {ch:true,rs:false,sb:true}
    if('ch' in o){chOn=!!o.ch;put(K_CH,chOn?'on':'off');}
    if('rs' in o){rsOn=!!o.rs;put(K_RS,rsOn?'on':'off');}
    if('sb' in o){sbOn=!!o.sb;put(K_SB,sbOn?'on':'off');}
    if(supported&&Notification.permission==='granted'&&leader())loadSdk().then(OS=>setTags(OS,true)).catch(error=>console.warn('Alert switch could not be saved:',error));
  }
  const perm=()=>supported?Notification.permission:'unsupported';
  window.gvgPushApi={perm,get:k=>k==='ch'?chOn:(k==='rs'?rsOn:sbOn),set:setAlerts,enable};
  window.gvgAlertOn=k=>k==='ch'?chOn:(k==='rs'?rsOn:(k==='sb'?sbOn:true)); // used by the in-page alert sounds
  function noteText(){
    const p=perm();
    if(!APP_ID)return 'Phone alerts are not switched on yet. The Admin is setting them up.';
    if(p==='unsupported')return isIOS?'On iPhone, first install the app (Share > Add to Home Screen), open it from the Home Screen, then turn alerts on here.':'This browser cannot show phone alerts. Please use Chrome on Android.';
    if(p==='denied')return 'Chrome says alerts are BLOCKED for this address ('+location.host+(standalone()?', installed app':', browser')+'). Open Chrome menu > Settings > Site settings > Notifications, allow this address (or tap the lock icon by the address bar > Permissions), then tap CHECK AGAIN.';
    if(p==='granted'){
      return conn==='ok'?'\u2705 Connected. Alerts will reach this phone.'
        :conn==='connecting'?'Connecting to the alert service...'
        :conn==='wait'?'Allowed, but this phone is not registered yet. Close the site, open it again and wait a minute.'
        :conn==='fail'?`Could not connect (${connMsg}). `+(/security policy/.test(connMsg)?'The site headers must allow cdn.onesignal.com.':'Turn off the ad-blocker, Private DNS or data saver for this site.')
        :'';
    }
    return 'Phone alerts are not allowed on this phone yet.';
  }

  /* ---------- ALERTS & SOUNDS MENU ---------- */
  const PUSH_ROWS=[['ch','Challenge alerts','A new challenge posted by another player.'],['rs','Approved result alerts','A result of your match was approved by the Admin.'],['sb','Result posted for your match','The other player posted a result for a match with you.']];
  const SOUND_ROWS=[['challenge','New challenge','Two quick dings'],['result','New approved result','Happy four-note climb'],['against','Result posted for your match','Alarm beeps'],['sentChallenge','Your challenge is posted','Da-da-DAA'],['sentResult','Your result is sent','Stamp chime'],['error','Error while posting','Low buzzer'],['champion','New champion','Fanfare']];
  const readSnd=()=>{try{const o=JSON.parse(localStorage.getItem(SK)||'{}');return o&&typeof o==='object'?o:{};}catch{return {};}};
  const writeSnd=o=>{try{localStorage.setItem(SK,JSON.stringify(o));}catch{}};
  window.gvgSoundKindOn=kind=>readSnd()[kind]!==0; // used by gvgPlayTone and the champion screen
  const masterOn=()=>{const b=el('sound-toggle');return !b||b.getAttribute('aria-pressed')!=='false';};
  const row=(key,title,hint,on,locked)=>`<button type="button" class="am-row${locked?' am-locked':''}" role="switch" aria-checked="${on?'true':'false'}" data-am-key="${key}"${locked?' disabled':''}><span class="am-txt"><b>${title}</b><small>${hint}</small></span><i class="am-sw" aria-hidden="true"></i></button>`;
  function menuHtml(){
    const p=perm(),snd=readSnd();
    let h='<div class="am-quick"><button class="btn btn-gold btn-small" type="button" data-am="all-on">ALL ON</button><button class="btn btn-ghost btn-small" type="button" data-am="all-off">ALL OFF</button></div><div class="am-group">PHONE ALERTS</div>';
    const n=noteText();
    if(p==='granted'){
      if(n)h+='<div class="am-note">'+n+'</div>';
      PUSH_ROWS.forEach(([k,t,s])=>{h+=row('push:'+k,t,s,window.gvgPushApi.get(k));});
      h+=row('lock:champ','Weekly &amp; monthly champion','Always on for every player.',true,true);
    }else{
      h+='<div class="am-note">'+n+'</div>';
      if(p==='default'&&APP_ID&&leader())h+='<button class="btn btn-gold btn-small am-enable" type="button" data-am="enable">&#128276; ENABLE PHONE ALERTS</button>';
      if(p==='denied')h+='<button class="btn btn-ghost btn-small am-enable" type="button" data-am="recheck">CHECK AGAIN</button>';
    }
    h+='<div class="am-group">SOUNDS</div>'+row('snd:all','All sounds','Master switch: taps and every alert sound.',masterOn());
    SOUND_ROWS.forEach(([k,t,s])=>{h+=row('snd:'+k,t,s,snd[k]!==0);});
    return h;
  }
  function updateSummary(){
    const s=el('alerts-summary');if(s){const p=perm(),a=p==='granted'?'Phone alerts ON':p==='default'?'Phone alerts OFF':p==='denied'?'Phone alerts blocked':'Phone alerts not available';const t=a+' \u00b7 Sound '+(masterOn()?'ON':'OFF');if(s.textContent!==t)s.textContent=t;}
    const i=el('install-summary');if(i)i.textContent=deferred?'Tap to install in one step':'Tap to see how to install';
    const c=el('install-card');if(c)c.hidden=standalone();
  }
  const render=()=>{const b=el('am-body');if(b)b.innerHTML=menuHtml();updateSummary();};
  function paint(){render();}
  function openMenu(){
    openModal('<div class="modal-head"><div><div class="kicker">This device</div><h3>ALERTS &amp; SOUNDS</h3></div><button class="close-btn" type="button" data-action="close-modal" aria-label="Back">&#8592; BACK</button></div><div id="am-body" class="am-body"></div>');
    render();
  }
  function setSound(kind,on){const o=readSnd();if(on)delete o[kind];else o[kind]=0;writeSnd(o);}
  const HEADS={'#alerts-card>.panel-head':openMenu,'#install-card>.panel-head':howTo};
  Object.keys(HEADS).forEach(sel=>{const h=document.querySelector(sel);if(h){h.removeAttribute('aria-expanded');h.setAttribute('aria-haspopup','dialog');}});
  function headHit(e){for(const sel of Object.keys(HEADS)){if(e.target&&e.target.closest&&e.target.closest(sel))return HEADS[sel];}return null;}
  document.addEventListener('click',e=>{const f=headHit(e);if(f){e.preventDefault();e.stopImmediatePropagation();f();}},true); // caught before the Settings accordion
  document.addEventListener('keydown',e=>{if(e.key!=='Enter'&&e.key!==' ')return;const f=headHit(e);if(f){e.preventDefault();e.stopImmediatePropagation();f();}},true);
  document.addEventListener('click',e=>{
    const t=e.target;if(!t||!t.closest)return;
    const r=t.closest('#modal [data-am-key]');
    if(r&&!r.disabled){
      const [type,k]=String(r.dataset.amKey).split(':'),on=r.getAttribute('aria-checked')!=='true';
      if(type==='push')setAlerts({[k]:on});
      else if(type==='snd'&&k==='all'){const b=el('sound-toggle');if(b)b.click();}
      else if(type==='snd'){setSound(k,on);if(on&&window.gvgPlayTone)setTimeout(()=>window.gvgPlayTone(k),40);} // switching a sound ON plays it once as a preview
      render();return;
    }
    const act=t.closest('#modal [data-am]');if(!act)return;
    const a=act.dataset.am;
    if(a==='enable'){act.disabled=true;Promise.resolve(enable()).catch(()=>{}).then(render);return;}
    if(a==='recheck'){recheck();return;}
    if(a==='all-on'||a==='all-off'){
      const on=a==='all-on';
      if(perm()==='granted')setAlerts({ch:on,rs:on,sb:on});
      const o={};if(!on)SOUND_ROWS.forEach(([k])=>{o[k]=0;});writeSnd(o);
      if(masterOn()!==on){const b=el('sound-toggle');if(b)b.click();}
      render();
    }
  });
  function nudge(){ // one small bar per phone, only until the player makes a choice
    if(!APP_ID||!supported||Notification.permission!=='default'||get(K_NUDGE)||!leader()||el('ap-nudge'))return;
    const b=document.createElement('div');b.id='ap-nudge';b.className='ap-nudge';
    b.innerHTML='<span>\u{1F514} Get challenge &amp; result alerts on this phone</span><button type="button" data-a="on">TURN ON</button><button type="button" data-a="no">LATER</button>';
    document.body.appendChild(b);
    b.addEventListener('click',e=>{const a=e.target&&e.target.dataset&&e.target.dataset.a;if(!a)return;put(K_NUDGE,'1');b.remove();if(a==='on')enable();});
    setTimeout(()=>b.remove(),15000);
  }
  try{matchMedia('(display-mode: standalone)').addEventListener('change',updateSummary);}catch{}
  function recheck(){ // the player may have changed the permission in Chrome settings: read it again and, if allowed now, connect this phone
    render();
    if(supported&&APP_ID&&Notification.permission==='granted'&&leader()&&conn==='idle'){lastLeader=leader();activate().catch(()=>{});}
  }
  try{navigator.permissions.query({name:'notifications'}).then(ps=>{ps.onchange=recheck;}).catch(()=>{});}catch{}
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)recheck();});
  window.addEventListener('focus',recheck);
  setInterval(()=>{ // cheap check (no network): login / logout
    const g=leader();if(g===lastLeader)return;
    const prev=lastLeader;lastLeader=g;updateSummary();
    if(!supported||!APP_ID)return;
    if(g&&Notification.permission==='granted')activate().catch(()=>{});
    else if(!g&&prev&&get(K_TAG)==='1')deactivate();
    if(g)setTimeout(nudge,6000);
  },2500);
  setInterval(()=>{if(!document.hidden)updateSummary();},3000);
  setTimeout(updateSummary,1500);
})();

/* ===== v40.0: ACCEPT CHALLENGE + ROOM ID/PASSWORD + optional UID/logo at registration + WhatsApp challenge link ===== */
const OVO_ROOM_ID_RE=/^[A-Za-z0-9]{3,20}$/;
const OVO_ROOM_PASS_RE=/^[^\s<>"'`\\]{1,20}$/;
const OVO_PROFILE_KEY='7th-universe-pending-profile-v1';
const OVO_LINK_KEY='7th-universe-open-challenge-v1';
const OVO_MISSING_FN=/could not find the function|does not exist|PGRST202|42883/i;

/* ---- who accepted which challenge + the private room data (the database only returns the room to the two players) ---- */
function accessEnabled(){return !window.__ovoNoAccessRpc;}
function challengeAccess(c){return (state.access&&c)?(state.access.get(String(c.id))||null):null;}
async function attachChallengeAccess(){
  state.access=new Map();
  if(!state.user||window.__ovoNoAccessRpc)return;
  try{
    const r=await db.rpc('ovo_challenge_access_list');
    if(r.error){if(OVO_MISSING_FN.test(String(r.error.message||r.error.code||r.error)))window.__ovoNoAccessRpc=true;return;}
    (Array.isArray(r.data)?r.data:[]).forEach(x=>{if(x&&x.challenge_id!=null)state.access.set(String(x.challenge_id),x);});
  }catch{}
}
function canSubmitResultFor(c){
  if(!accessEnabled())return true; // database update (STEP 28) not run yet: keep the old behaviour
  const acc=challengeAccess(c);
  if(!acc||!acc.accepted_by)return false;
  return isMyGuildName(c.guild_name)||Boolean(acc.is_acceptor);
}
function challengeWrongRoomText(c,acc){
  return `Hello ${c.guild_name||''}! I accepted your challenge ${c.challenge_code||''} on 7TH UNIVERSE 1V1, but the Free Fire room ID / password is not working. Please send the correct room details.`;
}

/* ---- room box (ROOM ID + PASSWORD with COPY buttons) ---- */
function roomBoxHtml(acc,{editId='',viewer='player'}={}){
  const edit=editId?`<button type="button" class="room-edit" data-action="edit-room" data-id="${escapeHtml(editId)}">${acc&&acc.room_id?'EDIT':'SET ROOM'}</button>`:'';
  if(!acc||!acc.room_id){
    const msg=viewer==='owner'?'ROOM ID &amp; PASSWORD NOT ADDED YET':'THE CHALLENGER HAS NOT ADDED THE ROOM YET &bull; CONTACT THEM ON WHATSAPP';
    return `<div class="room-box room-missing"><div class="room-title"><span>FREE FIRE ROOM</span>${edit}</div><div class="room-missing-text">${msg}</div></div>`;
  }
  const row=(label,value)=>`<div class="room-row"><small>${label}</small><strong>${escapeHtml(value)}</strong><button type="button" class="room-copy" data-action="copy-text" data-text="${escapeHtml(value)}">COPY</button></div>`;
  return `<div class="room-box"><div class="room-title"><span>FREE FIRE ROOM</span>${edit}</div>${row('ROOM ID',acc.room_id)}${row('PASSWORD',acc.room_password||'')}</div>`;
}
function accepterBoxHtml(c,acc){
  if(!acc||!acc.accepted_by||acc.is_acceptor)return '';
  const url=acc.accepter_contact?waLink(acc.accepter_contact,`Hello ${acc.accepted_by}! You accepted my challenge ${c.challenge_code||''} on 7TH UNIVERSE 1V1. Are you coming to play? Please join the room at the match time.`):'';
  const uid=acc.accepter_uid?`<span class="accepter-uid">FF UID <b>${escapeHtml(acc.accepter_uid)}</b></span>`:'';
  const wa=url?`<a class="wa-btn" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="Contact ${escapeHtml(acc.accepted_by)} on WhatsApp">${WA_ICON}<span class="wa-txt"><b>CONTACT PLAYER</b><small>${escapeHtml(formatContact(acc.accepter_contact))}</small></span></a>`:'<span class="accepter-none">WHATSAPP NUMBER NOT SAVED FOR THIS PLAYER</span>';
  return `<div class="accepter-box"><small>ACCEPTED BY &bull; FREE FIRE NAME</small><strong>${escapeHtml(acc.accepted_by)}</strong>${uid}${wa}</div>`;
}
function challengeRoomSectionHtml(c,{open,mine}){
  if(!accessEnabled())return '';
  const acc=challengeAccess(c);
  if(mine)return roomBoxHtml(acc,{editId:open?c.id:'',viewer:'owner'})+accepterBoxHtml(c,acc);
  if(acc&&acc.is_acceptor)return roomBoxHtml(acc,{viewer:'player'});
  return '';
}
function challengeActionsHtml(c,{status,open,mine}){
  const acc=challengeAccess(c),accepted=Boolean(acc&&acc.accepted_by),iAccepted=Boolean(acc&&acc.is_acceptor);
  let actions='';
  if(mine)actions+=`<span class="ch-note">YOUR CHALLENGE &bull; ${accepted?'ACCEPTED':'WAITING FOR A PLAYER TO ACCEPT'}</span>`;
  else if(open&&!accepted)actions+=`<button class="btn btn-primary btn-small ch-accept" type="button" data-action="open-accept" data-id="${escapeHtml(c.id)}">ACCEPT CHALLENGE</button>`;
  if(accepted)actions+=`<span class="ch-accepted${iAccepted?' is-me':''}">ACCEPTED BY <b>${escapeHtml(iAccepted?'YOU':acc.accepted_by)}</b></span>`;
  if(iAccepted&&open){
    const url=waLink(acc.contact,challengeWrongRoomText(c,acc));
    if(url)actions+=`<a class="wa-btn" href="${url}" target="_blank" rel="noopener noreferrer" aria-label="Contact ${escapeHtml(c.guild_name)} on WhatsApp">${WA_ICON}<span class="wa-txt"><b>CONTACT CHALLENGER</b><small>${escapeHtml(formatContact(acc.contact))}</small></span></a>`;
  }
  if(open&&canSubmitResultFor(c))actions+=`<button class="btn btn-ghost btn-small" type="button" data-action="result-from-challenge" data-id="${escapeHtml(c.id)}">SUBMIT RESULT</button>`;
  else if(!open)actions+=`<span class="ch-note">${status==='result_pending'?'RESULT UNDER ADMIN REVIEW':'RESULT COMPLETED'}</span>`;
  return actions;
}

/* ---- copy to clipboard ---- */
async function copyTextToClipboard(text,btn){
  let done=false;
  try{await navigator.clipboard.writeText(text);done=true;}catch{}
  if(!done){
    try{const ta=document.createElement('textarea');ta.value=text;ta.setAttribute('readonly','');ta.style.cssText='position:fixed;left:-9999px;top:0;opacity:0';document.body.appendChild(ta);ta.select();done=document.execCommand('copy');ta.remove();}catch{}
  }
  if(btn){const old=btn.textContent;btn.textContent=done?'COPIED':'SELECT & COPY';setTimeout(()=>{btn.textContent=old;},1400);}
}

/* ---- the ACCEPT CHALLENGE window (opened by the ACCEPT button AND by the link in the WhatsApp group) ---- */
function findChallengeByRef(ref){
  const r=String(ref||'').trim().toUpperCase();
  if(!r)return null;
  return state.challenges.find(c=>String(c.id).toUpperCase()===r||String(c.challenge_code||'').toUpperCase()===r)||null;
}
function acceptShell(kicker,title,body){
  return `<div class="modal-head"><div><div class="kicker">${kicker}</div><h3>${title}</h3></div><button class="close-btn" type="button" data-action="close-modal" aria-label="Back">&#8592; BACK</button></div><div class="accept-body">${body}</div>`;
}
function challengeSummaryHtml(c){
  const weapons=c.weapons||[],skills=c.active_skills||[],hasPc=typeof c.pc_allowed==='boolean';
  return `<div class="accept-vs"><small>CHALLENGER</small><strong>${escapeHtml(c.guild_name)}</strong></div>
  <dl class="ch-rules accept-rules">
    <div class="ch-rule"><dt>MATCH TIME</dt><dd class="ch-time">${escapeHtml(formatTime(c.match_time))}</dd></div>
    ${hasPc?`<div class="ch-rule"><dt>PC MODE</dt><dd><span class="pc-chip ${c.pc_allowed?'is-allowed':'is-blocked'}">${c.pc_allowed?'PC ALLOWED':'PC NOT ALLOWED'}</span></dd></div>`:''}
    ${c.limit_type?`<div class="ch-rule"><dt>TYPE</dt><dd><span class="pc-chip ${c.limit_type==='unlimited'?'is-allowed':'is-blocked'}">${c.limit_type==='unlimited'?'UNLIMITED':'LIMITED'}</span></dd></div>`:''}
    ${c.hp_amount?`<div class="ch-rule"><dt>HP</dt><dd><span class="pc-chip is-allowed">${escapeHtml(c.hp_amount)} HP</span></dd></div>`:''}
    <div class="ch-rule ch-rule-wide"><dt>WEAPONS ALLOWED</dt><dd class="pill-wrap">${weapons.length?weapons.map(x=>`<span class="pill">${escapeHtml(x)}</span>`).join(''):'<span class="pill pill-muted">ANY</span>'}</dd></div>
    <div class="ch-rule ch-rule-wide"><dt>ACTIVE SKILLS</dt><dd class="pill-wrap">${skills.length?skills.map(x=>`<span class="pill pill-skill">${escapeHtml(x)}</span>`).join(''):'<span class="pill pill-muted">NO ACTIVE SKILLS</span>'}</dd></div>
  </dl>`;
}
function acceptModalHtml(c){
  if(!c)return acceptShell('Challenge','NOT AVAILABLE',`<div class="accept-msg is-bad"><b>THIS CHALLENGE IS NOT AVAILABLE</b><span>Challenges are deleted every day at 10:00 AM, or the challenge was cancelled. Open LIVE CHALLENGES to see the current ones.</span></div>`);
  const code=escapeHtml(c.challenge_code||'CHALLENGE');
  const status=String(c.status||'open'),open=status==='open',mine=isMyGuildName(c.guild_name);
  const acc=challengeAccess(c),accepted=Boolean(acc&&acc.accepted_by),iAccepted=Boolean(acc&&acc.is_acceptor);
  const summary=challengeSummaryHtml(c);
  if(mine){
    return acceptShell(code,'YOUR CHALLENGE',`${summary}<div class="accept-msg ${accepted?'is-ok':''}"><b>${accepted?`ACCEPTED BY ${escapeHtml(acc.accepted_by)}`:'WAITING FOR A PLAYER TO ACCEPT'}</b><span>${accepted?'Only this player can see your room ID and password.':'The room ID and password are shown only to the player who accepts.'}</span></div>${roomBoxHtml(acc,{editId:open?c.id:'',viewer:'owner'})}${accepterBoxHtml(c,acc)}`);
  }
  if(iAccepted){
    const url=waLink(acc.contact,challengeWrongRoomText(c,acc));
    const wa=url?`<a class="wa-btn wa-block" href="${url}" target="_blank" rel="noopener noreferrer">${WA_ICON}<span class="wa-txt"><b>CONTACT CHALLENGER ON WHATSAPP</b><small>${escapeHtml(formatContact(acc.contact))}</small></span></a>`:'';
    return acceptShell(code,'YOU ACCEPTED THIS CHALLENGE',`${summary}<div class="accept-msg is-ok"><b>CHALLENGE ACCEPTED</b><span>Join this Free Fire room at the match time. Only you can see these details.</span></div>${roomBoxHtml(acc,{viewer:'player'})}<div class="accept-wa-note">ROOM ID OR PASSWORD NOT WORKING? CONTACT THE CHALLENGER:</div>${wa}`);
  }
  if(accepted){
    return acceptShell(code,'ALREADY ACCEPTED',`${summary}<div class="accept-msg is-bad"><b>ACCEPTED BY ${escapeHtml(acc.accepted_by)}</b><span>This challenge now belongs to ${escapeHtml(acc.accepted_by)}. Only that player gets the room ID and password and can submit its result. Pick another open challenge.</span></div>`);
  }
  if(!open){
    return acceptShell(code,'CHALLENGE CLOSED',`${summary}<div class="accept-msg is-bad"><b>${status==='result_pending'?'RESULT UNDER ADMIN REVIEW':'THIS CHALLENGE IS CLOSED'}</b><span>It cannot be accepted any more.</span></div>`);
  }
  if(!state.user||!guildApproved()){
    return acceptShell(code,'ACCEPT CHALLENGE',`${summary}<div class="accept-msg is-bad"><b>YOUR PLAYER CANNOT ACCEPT YET</b><span>Only an approved, not banned player can accept challenges.</span></div>`);
  }
  return acceptShell(code,'ACCEPT CHALLENGE',`${summary}<div class="accept-msg"><b>READY TO PLAY?</b><span>Tap ACCEPT. You will get the Free Fire room ID, password and the challenger's WhatsApp number. Everybody else will only see that you accepted, and only you can submit the result.</span></div><div class="center-actions"><button type="button" class="btn btn-primary accept-go" data-action="do-accept" data-id="${escapeHtml(c.id)}">ACCEPT CHALLENGE</button></div><div id="accept-status" class="status"></div>`);
}
async function openAcceptModal(ref){
  let c=findChallengeByRef(ref);
  if(!c){await loadLiveChallenges();c=findChallengeByRef(ref);}
  openModal(acceptModalHtml(c));
}
async function acceptChallengeAction(id,btn){
  try{
    if(btn){btn.disabled=true;btn.textContent='PLEASE WAIT…';}
    const {data,error}=await db.rpc('ovo_accept_challenge',{p_ref:String(id)});
    if(error)throw error;
    state.access=state.access||new Map();
    state.access.set(String(id),{challenge_id:String(id),accepted_by:data?.accepted_by||state.guild?.guild_name||'',is_acceptor:true,is_owner:false,room_id:data?.room_id||null,room_password:data?.room_password||null,contact:data?.contact||null,has_room:Boolean(data?.room_id)});
    window.gvgPlayTone?.('sentChallenge');
    clearSectionCache('member:challenges');
    renderChallenges();fillResultChallenges();
    openModal(acceptModalHtml(findChallengeByRef(id)));
    loadLiveChallenges().then(()=>{const fresh=findChallengeByRef(id);if(fresh&&$('modal')?.querySelector('.accept-body'))openModal(acceptModalHtml(fresh));}).catch(()=>{});
  }catch(error){
    const msg=humanizeError(error);
    if(/already accepted/i.test(msg)){
      const before=findChallengeByRef(id);
      await loadLiveChallenges();
      state.access=state.access||new Map();
      if(!state.access.get(String(id))?.accepted_by){const who=(/accepted by\s+(.+?)\.?\s*$/i.exec(msg)||[])[1]||'another player';state.access.set(String(id),{challenge_id:String(id),accepted_by:who,is_acceptor:false,is_owner:false});}
      const cNow=findChallengeByRef(id)||before;
      if(cNow&&!state.challenges.includes(cNow))state.challenges.push(cNow);
      renderChallenges();
      openModal(acceptModalHtml(cNow));
      return;
    }
    if(btn){btn.disabled=false;btn.textContent='ACCEPT CHALLENGE';}
    if($('accept-status'))showStatus('accept-status','error',msg);
    window.gvgPlayTone?.('error');
  }
}

/* ---- the challenge owner sets / edits the room id + password ---- */
function openRoomEditor(id){
  const c=state.challenges.find(x=>String(x.id)===String(id));
  if(!c)return;
  const acc=challengeAccess(c)||{};
  openModal(acceptShell(escapeHtml(c.challenge_code||'CHALLENGE'),'FREE FIRE ROOM',`<form id="room-form" novalidate data-id="${escapeHtml(c.id)}"><div class="field-grid"><label>ROOM ID<input id="room-form-id" type="text" inputmode="numeric" maxlength="20" autocomplete="off" value="${escapeHtml(acc.room_id||'')}" placeholder="Room ID" required /></label><label>ROOM PASSWORD<input id="room-form-pass" type="text" maxlength="20" autocomplete="off" value="${escapeHtml(acc.room_password||'')}" placeholder="Room password" required /></label></div><div class="hint">Only the player who accepts your challenge can see these. They are never sent to the WhatsApp group.</div><div class="center-actions"><button id="room-form-save" class="btn btn-primary" type="submit">SAVE ROOM</button></div><div id="room-form-status" class="status"></div></form>`));
}
async function saveRoomForm(){
  const form=$('room-form');if(!form)return;
  const id=form.dataset.id,roomId=($('room-form-id')?.value||'').trim(),roomPass=($('room-form-pass')?.value||'').trim();
  if(!OVO_ROOM_ID_RE.test(roomId))return showStatus('room-form-status','error','Room ID must be 3 to 20 letters or numbers, with no spaces.');
  if(!OVO_ROOM_PASS_RE.test(roomPass))return showStatus('room-form-status','error','Room password must be 1 to 20 characters, with no spaces.');
  try{
    setBusy('room-form-save',true);
    const {error}=await db.rpc('ovo_set_challenge_room',{p_ref:String(id),p_room_id:roomId,p_room_password:roomPass});
    if(error)throw error;
    clearSectionCache('member:challenges');
    await loadLiveChallenges();
    closeModal();
  }catch(error){
    showStatus('room-form-status','error',humanizeError(error));
    setBusy('room-form-save',false,'SAVE ROOM');
  }
}
async function saveRoomAfterPost(data,roomId,roomPass){
  try{
    const ref=data?.id||data?.challenge_code;
    if(!ref)return ' Room NOT saved (challenge id missing). Open MY CHALLENGE and tap SET ROOM.';
    const {error}=await db.rpc('ovo_set_challenge_room',{p_ref:String(ref),p_room_id:roomId,p_room_password:roomPass});
    if(error){
      if(OVO_MISSING_FN.test(String(error.message||error.code||error))){window.__ovoNoAccessRpc=true;return ' (Room feature is not switched on yet - database update pending.)';}
      return ` Room NOT saved: ${humanizeError(error)} Open MY CHALLENGE and tap SET ROOM.`;
    }
    return ' Room ID & password saved.';
  }catch{return ' Room NOT saved. Open MY CHALLENGE and tap SET ROOM.';}
}

/* ---- optional Player UID + logo typed at registration (saved as soon as the player row exists) ---- */
function readPendingProfile(){try{return JSON.parse(localStorage.getItem(OVO_PROFILE_KEY)||'null');}catch{return null;}}
function savePendingProfile(p){try{localStorage.setItem(OVO_PROFILE_KEY,JSON.stringify(p));return true;}catch{return false;}}
function clearPendingProfile(){try{localStorage.removeItem(OVO_PROFILE_KEY);}catch{}}
function readRegisterOptionalFields(){
  const uid=String($('register-uid')?.value||'').replace(/\s+/g,'');
  if(uid&&!/^\d{5,20}$/.test(uid))throw new Error('Player UID must be 5 to 20 digits, or leave it empty.');
  const file=$('register-logo')?.files?.[0]||null;
  if(file){
    if(file.size>2*1024*1024)throw new Error('Player logo must be 2 MB or smaller, or leave it empty.');
    if(!['image/jpeg','image/png','image/webp'].includes(file.type))throw new Error('Use a JPG, PNG or WEBP image for the player logo, or leave it empty.');
  }
  return {uid,file};
}
function ovoBlobToDataUrl(blob){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(String(r.result||''));r.onerror=()=>reject(r.error||new Error('Could not read the logo.'));r.readAsDataURL(blob);});}
function ovoDataUrlToBlob(dataUrl){
  const m=/^data:([^;,]+)?(;base64)?,([\s\S]*)$/.exec(String(dataUrl||''));
  if(!m||!m[2])throw new Error('Saved logo is not readable.');
  const bin=atob(m[3]),bytes=new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++)bytes[i]=bin.charCodeAt(i);
  return new Blob([bytes],{type:m[1]||'image/webp'});
}
async function stashPendingProfile({email,uid,file}){
  if(!uid&&!file){clearPendingProfile();return;}
  const p={email:String(email||'').trim().toLowerCase(),uid:uid||'',logoDataUrl:'',logoUrl:'',at:Date.now()};
  if(file){
    try{
      const optimized=await compressImageForStorage(file,{maxDimension:640,targetBytes:320*1024,qualities:[0.86,0.80,0.74]});
      p.logoDataUrl=await ovoBlobToDataUrl(optimized);
    }catch(error){console.warn('Logo could not be prepared:',error);}
  }
  if(!savePendingProfile(p)){p.logoDataUrl='';savePendingProfile(p);} // browser storage full: keep at least the UID
}
async function applyPendingProfile(){
  const p=readPendingProfile();
  if(!p||!state.user||!state.guild||window.__ovoApplyingProfile)return;
  if(String(p.email||'').toLowerCase()!==String(state.user.email||'').trim().toLowerCase())return;
  if(Date.now()-Number(p.at||0)>14*24*3600*1000){clearPendingProfile();return;}
  window.__ovoApplyingProfile=true;
  try{
    let logoUrl=p.logoUrl||null;
    if(!logoUrl&&p.logoDataUrl){
      try{
        logoUrl=await uploadGuildLogo(ovoDataUrlToBlob(p.logoDataUrl));
        p.logoUrl=logoUrl;savePendingProfile(p);
      }catch(error){console.warn('Optional logo upload failed:',error?.message||error);}
    }
    if(!p.uid&&!logoUrl){clearPendingProfile();return;}
    const {error}=await db.rpc('save_gvg_guild_profile',{p_guild_uid:p.uid||null,p_logo_url:logoUrl});
    if(error)throw error;
    clearPendingProfile();
    clearSectionCache('member:guild-profiles');
    try{await loadMyGuild();}catch{}
  }catch(error){
    // normally: the player is not approved yet. It is tried again automatically after approval.
    console.info('Optional UID/logo will be saved after approval:',error?.message||error);
  }finally{window.__ovoApplyingProfile=false;}
}

/* ---- link from the WhatsApp group:  https://your-site/?c=CHALLENGE-CODE ---- */
function readPendingChallengeLink(){
  try{
    const o=JSON.parse(localStorage.getItem(OVO_LINK_KEY)||'null');
    if(!o||!o.ref||Date.now()-Number(o.at||0)>18*3600*1000){localStorage.removeItem(OVO_LINK_KEY);return '';}
    return String(o.ref);
  }catch{return '';}
}
function clearPendingChallengeLink(){try{localStorage.removeItem(OVO_LINK_KEY);}catch{}}
(function captureChallengeLink(){
  try{
    const url=new URL(location.href),ref=url.searchParams.get('c');
    if(ref===null)return;
    if(/^[A-Za-z0-9_-]{1,64}$/.test(ref))localStorage.setItem(OVO_LINK_KEY,JSON.stringify({ref,at:Date.now()}));
    url.searchParams.delete('c');
    history.replaceState(history.state,'',url.pathname+url.search+url.hash);
  }catch{}
})();
function showChallengeLinkHint(){
  const ref=readPendingChallengeLink();
  if(ref)showStatus('login-status','info',`You opened challenge ${ref}. Login (or create your player account) to accept it and get the room ID and password.`);
}
async function openPendingChallengeLink(){
  const ref=readPendingChallengeLink();
  if(!ref||!state.user||!memberDashboardAllowed())return; // not approved yet: the link is kept and opens after approval
  clearPendingChallengeLink();
  openMemberSection('challenges');
  await loadLiveChallenges();
  openModal(acceptModalHtml(findChallengeByRef(ref)));
}

document.addEventListener('click',e=>{
  const el=e.target.closest?.('[data-action]');if(!el)return;
  const a=el.dataset.action;
  if(a==='open-accept'){e.preventDefault();openAcceptModal(el.dataset.id);}
  else if(a==='do-accept'){e.preventDefault();acceptChallengeAction(el.dataset.id,el);}
  else if(a==='edit-room'){e.preventDefault();openRoomEditor(el.dataset.id);}
  else if(a==='copy-text'){e.preventDefault();copyTextToClipboard(el.dataset.text||'',el);}
});
document.addEventListener('submit',e=>{if(e.target?.id==='room-form'){e.preventDefault();saveRoomForm();}});

/* ===== v53.1: PLAYER REPORTS (text only) =====
   Member: REPORT page = form (name, WhatsApp, 500 chars) + MY REPORTS (with the staff message after COMPLETE)
           + REPORTS AGAINST ME (who reported you; tap a name to read the complaint). Red dot on REPORT for new items.
   Admin / Moderator: REPORTS section with the reporter's WhatsApp number. COMPLETE asks for an optional message.
   The approval block itself lives in the database (STEP 26 v2 trigger); here APPROVE is only greyed out. */
state.adminReports=[];
state.moderatorReports=[];

function reportCountUpdate(){
  const t=$('report-message'),c=$('report-count');
  if(t&&c)c.textContent=`${t.value.length} / 500`;
}
async function reportEnsureRegistry(){
  if(state.registeredGuildsLoaded&&(state.registeredGuilds||[]).length)return;
  try{
    const {data,error}=await db.rpc('get_gvg_registered_guilds');
    if(!error&&Array.isArray(data)){state.registeredGuilds=data;state.registeredGuildsLoaded=true;}
  }catch{}
}
/* names that START with the typed letters first, then names with a word that starts with them. Own name is never offered. */
function reportNameMatches(query){
  const needle=normalizeGuild(query);
  if(needle.length<2)return [];
  const me=normalizeGuild(state.guild?.guild_name||'');
  const seen=new Map();
  (state.registeredGuilds||[]).forEach(g=>{const n=String(g.guild_name||'').trim();const k=normalizeGuild(n);if(n&&k&&k!==me&&!seen.has(k))seen.set(k,n);});
  const starts=[],words=[];
  seen.forEach((name,k)=>{if(k.startsWith(needle))starts.push(name);else if(k.split(' ').some(w=>w.startsWith(needle)))words.push(name);});
  const az=(a,b)=>a.localeCompare(b);
  return [...starts.sort(az),...words.sort(az)].slice(0,8);
}
function setupReportAutocomplete(){
  const input=$('report-player'),list=$('report-player-suggestions');
  if(!input||!list||input.dataset.rpReady==='1')return;
  input.dataset.rpReady='1';
  const run=()=>{
    const names=reportNameMatches(input.value);
    if(!names.length){list.classList.remove('open');list.innerHTML='';return;}
    paintGuildSuggestions(list,names);
  };
  input.addEventListener('input',run);
  input.addEventListener('focus',run);
  list.addEventListener('pointerdown',e=>{
    const item=e.target.closest('[data-suggestion-value]');if(!item)return;
    e.preventDefault();
    input.value=item.dataset.suggestionValue||'';
    list.classList.remove('open');list.innerHTML='';
  });
  document.addEventListener('pointerdown',e=>{if(!input.parentElement.contains(e.target))list.classList.remove('open');});
}
function reportFormInit(){
  const g=state.guild||{};
  const nameEl=$('report-my-name');if(nameEl)nameEl.value=g.guild_name||'';
  const wa=$('report-whatsapp');if(wa&&!wa.value&&g.contact)wa.value=formatContact(g.contact);
  setupReportAutocomplete();
  reportCountUpdate();
}
function openReportSection(){
  reportFormInit();
  reportEnsureRegistry();
  loadSectionCached('member:my-reports',loadReportLists,10000);
}
async function loadReportLists(){await Promise.all([loadMyReports(),loadReportsAgainstMe()]);}

const rpPill=status=>`<span class="status-pill ${status==='open'?'status-pending':'status-approved'}">${status==='open'?'OPEN':'COMPLETED'}</span>`;

async function loadMyReports(){
  const box=$('my-report-list');
  if(!box||!state.user)return;
  try{
    const {data,error}=await db.rpc('get_my_player_reports');
    if(error)throw error;
    const rows=data||[];
    const cnt=$('my-report-count');if(cnt)cnt.textContent=String(rows.length);
    box.innerHTML=rows.length?rows.map(r=>{
      const open=r.status==='open';
      const staff=open?'':`<div class="rp-staff"><b>STAFF MESSAGE</b><p>${escapeHtml(r.staff_message||'Your report was checked and completed by staff.')}</p></div>`;
      return `<details class="rp-item${open?'':' is-done'}"><summary><span class="rp-who"><small>AGAINST</small><b>${escapeHtml(r.reported_name)}</b></span>${rpPill(r.status)}</summary><p class="report-msg">${escapeHtml(r.message)}</p>${staff}<div class="subtle">${escapeHtml(formatDateTime(r.created_at))}</div>${open?'<div class="hint">Results between you and this player stay on hold until staff completes this report.</div>':''}</details>`;
    }).join(''):'<div class="empty">You have not sent any report.</div>';
  }catch(error){
    box.innerHTML=`<div class="empty">${escapeHtml(humanizeError(error))}</div>`;
  }
}
async function loadReportsAgainstMe(){
  const box=$('against-report-list');
  if(!box||!state.user)return;
  try{
    const {data,error}=await db.rpc('get_reports_against_me');
    if(error)throw error;
    const rows=data||[];
    const cnt=$('against-report-count');if(cnt)cnt.textContent=String(rows.length);
    box.innerHTML=rows.length?rows.map(r=>`<details class="rp-item against${r.status==='open'?'':' is-done'}"><summary><span class="rp-who"><small>REPORTED BY</small><b>${escapeHtml(r.reporter_name)}</b></span>${rpPill(r.status)}</summary><p class="report-msg">${escapeHtml(r.message)}</p><div class="subtle">${escapeHtml(formatDateTime(r.created_at))}</div></details>`).join(''):'<div class="empty">No one has reported you.</div>';
  }catch(error){
    box.innerHTML=`<div class="empty">${escapeHtml(humanizeError(error))}</div>`;
  }
}

async function handleReportSubmit(e){
  e.preventDefault();clearStatus('report-status');
  if(!guildApproved())return showStatus('report-status','error','Your player is not approved or is currently banned.');
  const target=$('report-player').value.trim().replace(/\s+/g,' ');
  const wa=$('report-whatsapp').value.trim();
  const msg=$('report-message').value.trim();
  if(!target)return showStatus('report-status','error','Type the name of the player you are reporting and pick it from the list.');
  if(normalizeGuild(target)===normalizeGuild(state.guild?.guild_name))return showStatus('report-status','error','You cannot report yourself.');
  if(!/^\d{10,15}$/.test(normalizeContact(wa)))return showStatus('report-status','error','Enter a valid WhatsApp number, for example 03XX XXXXXXX.');
  if(msg.length<5)return showStatus('report-status','error','Write what happened (at least 5 characters).');
  if(msg.length>500)return showStatus('report-status','error','The complaint can be 500 characters at most.');
  try{
    setBusy('report-submit',true);
    const {error}=await db.rpc('submit_player_report',{p_reported_name:target,p_whatsapp:wa,p_message:msg});
    if(error)throw error;
    window.gvgPlayTone?.('sentResult');
    $('report-player').value='';$('report-message').value='';reportCountUpdate();
    showStatus('report-status','ok',`Report sent. Results between you and ${target} stay on hold until Admin or Moderator completes it.`);
    clearSectionCache('member:my-reports');
    await loadReportLists();
    markSectionLoaded('member:my-reports');
  }catch(error){
    showStatus('report-status','error',humanizeError(error));
  }finally{
    setBusy('report-submit',false);
  }
}

/* ---------- Admin / Moderator ---------- */
function staffReportCardHtml(mode,r){
  const open=r.status==='open';
  const wa=waLink(r.reporter_whatsapp);
  const phone=escapeHtml(formatContact(r.reporter_whatsapp)||r.reporter_whatsapp||'');
  const contact=wa?`<a href="${escapeHtml(wa)}" target="_blank" rel="noopener noreferrer"><b>${phone}</b></a>`:`<b>${phone}</b>`;
  let actions='';
  if(open)actions=`<div class="moderator-actions"><button class="btn btn-green btn-small" type="button" data-report-action="complete" data-mode="${mode}" data-id="${escapeHtml(r.id)}">&#10003; COMPLETE</button></div>`;
  else if(mode==='admin')actions=`<div class="moderator-actions"><button class="btn btn-red btn-small" type="button" data-report-action="delete" data-mode="admin" data-id="${escapeHtml(r.id)}">&#10005; DELETE</button></div>`;
  const done=open?'':`<div class="rp-staff"><b>${escapeHtml((r.completed_by||'staff').toUpperCase())} MESSAGE</b><p>${escapeHtml(r.staff_message||'Completed without a message.')}</p></div><div class="subtle">Completed ${escapeHtml(formatDateTime(r.completed_at))}</div>`;
  return `<div class="challenge-card report-item"><div class="meta-row"><div><div class="name report-pair"><span>${escapeHtml(r.reporter_name)}</span><i>REPORTED</i><span>${escapeHtml(r.reported_name)}</span></div><div class="subtle">${escapeHtml(formatDateTime(r.created_at))} &middot; PAKISTAN TIME</div></div>${rpPill(r.status)}</div><p class="report-msg">${escapeHtml(r.message)}</p><div class="contact-line"><span class="muted">Reporter WhatsApp</span>${contact}</div>${done}${actions}</div>`;
}

async function loadStaffReports(mode){
  const cli=mode==='admin'?adminDb:moderatorDb;
  const box=$(mode==='admin'?'admin-report-list':'moderator-report-list');
  const statusId=mode==='admin'?'admin-reports-status':'moderator-reports-status';
  if(!box)return;
  try{
    const {data,error}=await cli.rpc(mode==='admin'?'admin_get_player_reports':'moderator_get_player_reports');
    if(error)throw error;
    const rows=(data||[]).slice().sort((a,b)=>{
      if(a.status!==b.status)return a.status==='open'?-1:1;
      const ta=Date.parse(a.created_at)||0,tb=Date.parse(b.created_at)||0;
      return a.status==='open'?ta-tb:tb-ta; // open: oldest first (waiting longest), completed: newest first
    });
    state[mode==='admin'?'adminReports':'moderatorReports']=rows;
    window.gvgStaffRecount?.('reports');
    box.innerHTML=rows.length?rows.map(r=>staffReportCardHtml(mode,r)).join(''):'<div class="empty">No reports.</div>';
  }catch(error){
    showStatus(statusId,'error',humanizeError(error));
  }
}

async function completeStaffReport(mode,id){
  const cli=mode==='admin'?adminDb:moderatorDb;
  const statusId=mode==='admin'?'admin-reports-status':'moderator-reports-status';
  const rows=mode==='admin'?state.adminReports:state.moderatorReports;
  const r=rows.find(x=>String(x.id)===String(id));
  if(!r)return;
  const msg=await appPrompt(`${r.reporter_name} reported ${r.reported_name}.\n\nWrite a short message for the reporter (optional). It appears under MY REPORTS together with COMPLETED. Results between these two players can be approved again.`,'',{title:'Complete report',confirmText:'COMPLETE REPORT',placeholder:'Example: We checked it and warned the player. Thank you.'});
  if(msg===null||msg===undefined)return; // cancelled
  const text=String(msg).trim().slice(0,300);
  try{
    const {error}=await cli.rpc(mode==='admin'?'admin_complete_player_report':'moderator_complete_player_report',{p_report_id:id,p_message:text||null});
    if(error)throw error;
    clearSectionCache('admin:results');clearSectionCache('moderator:results');
    showStatus(statusId,'ok','Report completed. Approval between the two players is allowed again.');
    await loadStaffReports(mode);
    markSectionLoaded(`${mode}:reports`);
  }catch(error){
    showStatus(statusId,'error',humanizeError(error));
  }
}

async function deleteStaffReport(id){
  if(!await appConfirm('Delete this completed report from the list?',{title:'Delete report',confirmText:'DELETE',danger:true}))return;
  try{
    const {error}=await adminDb.rpc('admin_delete_player_report',{p_report_id:id});
    if(error)throw error;
    await loadStaffReports('admin');
    markSectionLoaded('admin:reports');
  }catch(error){
    showStatus('admin-reports-status','error',humanizeError(error));
  }
}

/* grey out APPROVE for results whose two players have an open report */
async function applyReportHolds(mode){
  const tb=$(mode==='admin'?'admin-result-table':'moderator-result-table');
  const rows=mode==='admin'?state.results:state.moderatorResults;
  if(!tb||!Array.isArray(rows)||!rows.length)return;
  let pairs=[];
  try{
    const {data,error}=await (mode==='admin'?adminDb:moderatorDb).rpc('staff_open_report_pairs');
    if(!error&&Array.isArray(data))pairs=data;
  }catch{}
  if(!pairs.length)return;
  const key=(a,b)=>`${normalizeGuild(a)}|${normalizeGuild(b)}`;
  const held=new Set();
  pairs.forEach(p=>{held.add(key(p.reporter_name,p.reported_name));held.add(key(p.reported_name,p.reporter_name));});
  const action=mode==='admin'?'approve-result':'mod-approve-result';
  const holdIds=new Set(rows.filter(r=>String(r.status||'').toLowerCase()==='pending'&&held.has(key(r.winner_guild,r.loser_guild))).map(r=>String(r.id)));
  if(!holdIds.size)return;
  tb.querySelectorAll(`[data-action="${action}"]`).forEach(btn=>{
    if(!holdIds.has(String(btn.dataset.id)))return;
    btn.disabled=true;btn.classList.add('is-held');btn.textContent='ON HOLD';
    const cell=btn.closest('td');
    if(cell&&!cell.querySelector('.report-hold'))cell.insertAdjacentHTML('beforeend','<div class="report-hold">&#128681; REPORT OPEN &mdash; complete the report before approving.</div>');
  });
}
(function(){
  const adminLoad=loadAdminResults,modLoad=loadModeratorResults;
  loadAdminResults=async function(){await adminLoad.apply(this,arguments);await applyReportHolds('admin');};
  loadModeratorResults=async function(){await modLoad.apply(this,arguments);await applyReportHolds('moderator');};
})();

/* ---------- wiring ---------- */
$('report-form')?.addEventListener('submit',handleReportSubmit);
$('report-message')?.addEventListener('input',reportCountUpdate);
$('admin-reports-refresh')?.addEventListener('click',()=>{clearSectionCache('admin:reports');loadSectionCached('admin:reports',()=>loadStaffReports('admin'),0);});
$('moderator-reports-refresh')?.addEventListener('click',()=>{clearSectionCache('moderator:reports');loadSectionCached('moderator:reports',()=>loadStaffReports('moderator'),0);});
document.addEventListener('click',e=>{
  const b=e.target.closest?.('[data-report-action]');if(!b)return;
  e.preventDefault();
  if(b.dataset.reportAction==='complete')completeStaffReport(b.dataset.mode,b.dataset.id);
  else if(b.dataset.reportAction==='delete')deleteStaffReport(b.dataset.id);
});

/* ===== v53.0: ARENA FX switches =====
   Animations in style.css are transform/opacity only. Here we only decide WHEN they may run:
   fx-lite   = weak phone (<=2 GB RAM / <=2 cores), Data Saver, or the player turned effects off  -> everything static
   fx-paused = tab hidden, or the page is being scrolled (so scrolling stays smooth) */
(function(){
  const root=document.documentElement;
  let off=false;try{off=localStorage.getItem('ovo-fx')==='off';}catch{}
  const weak=(navigator.deviceMemory&&navigator.deviceMemory<=2)||(navigator.hardwareConcurrency&&navigator.hardwareConcurrency<=2)||(navigator.connection&&navigator.connection.saveData);
  if(off||weak)root.classList.add('fx-lite');
  document.addEventListener('visibilitychange',()=>root.classList.toggle('fx-paused',document.hidden));
  let t=null;
  window.addEventListener('scroll',()=>{root.classList.add('fx-paused');clearTimeout(t);t=setTimeout(()=>{if(!document.hidden)root.classList.remove('fx-paused');},140);},{passive:true});
  window.gvgSetEffects=function(on){try{localStorage.setItem('ovo-fx',on?'on':'off');}catch{}root.classList.toggle('fx-lite',!on);};
})();

(async function boot(){
  renderRules();renderWeaponSkillChoices();
  const {data:{session}}=await db.auth.getSession();
  if(session){state.user=session.user;clearSectionCache('member:');await loadMyGuild();await completePendingRegistration();await enterMember({skipGuildReload:true});syncRegisterNav();}
  else{state.user=null;state.guild=null;syncRegisterNav();openView('public');await restoreGuest();showChallengeLinkHint();}
  await restoreAdmin();
  if(window.gvgSplashHide) window.gvgSplashHide();
})();
