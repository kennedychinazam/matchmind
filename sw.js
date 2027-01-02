// MatchMind PRO service worker — offline app shell + push notifications
const CACHE = 'matchmind-v405';
const SHELL = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png'];
/* ══ BUILD 371 FINAL — LOGOS ARE KEPT, IN THEIR OWN BOUNDED STORE ════════════════════════════════
   Owner (2026-12-08): logos restored within the API-Football approval, and "previously loaded logos
   must render immediately". The page renders only provider images of one exact form (BRAND_LOGO_RE in
   index.html); this store takes exactly the same form and nothing else.
   - Its own cache name, NOT versioned with the app: a release does not throw away 250 crests that
     have not changed. `activate` keeps it; the version sweep never touches it.
   - Cache first. A miss is fetched in CORS mode; if the provider sends no CORS header the fetch is
     repeated as an opaque image request, which is still cacheable.
   - Bounded: LOGO_MAX entries, oldest first. Nothing else is ever put here.
   Build 371 correction (Director review of d3f9258): an opaque response hides its status, so an
   opaque 404 or a broken body was stored and then served forever. Now:
   - A CORS response with an error status is never stored. It starts a backoff for that URL.
   - An opaque copy is trusted for LOGO_OPAQUE_TTL. After that it is still served at once and is
     refreshed once in the background. A CORS copy is a verified image and stays cache first.
   - The page reports a provider image that failed to render (exact allowlisted URL only). Its copy
     is deleted and the URL waits LOGO_BACKOFF before the network is asked again. A report made
     while the URL already waits, while a fetch is running, or after a network failure is ignored,
     so nothing loops and a lost connection never counts as a broken logo.
   - One network fetch per URL at a time. Retries happen only when the logo is next drawn.
   - Offline, any kept copy is served, however old. */
const LOGO_CACHE = 'matchmind-logos-v1';
const LOGO_RE = /^https:\/\/media\.api-sports\.io\/football\/(teams|leagues)\/[1-9][0-9]{0,8}\.png$/;
const LOGO_MAX = 400;
/* Build 371 final: the one cross-origin script the app needs to read anything, its Supabase client.
   Without it an offline reopen has no client and so cannot read its own saved editions. Network
   first, kept in the app cache, served from there only when the network fails. This exact URL only. */
const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.121.0/dist/umd/supabase.js';
const LOGO_META = 'matchmind-logos-meta-v1';    // one small JSON record per logo URL: {at, fails, next, bg}
const LOGO_OPAQUE_TTL = 24*3600*1000;
const LOGO_BACKOFF = [60e3, 300e3, 1800e3, 7200e3, 21600e3];   // 1 min, 5 min, 30 min, 2 h, then 6 h
const LOGO_BG_GRACE = 10e3;   // a report this soon after a background refresh concerns the copy it replaced
const logoInflight = new Map(), logoNetFail = new Map();
const logoMetaKey = url => new URL('__logo-meta/' + url.slice(url.indexOf('/football/') + 10), self.registration.scope).href;
async function logoMeta(url){
  try{ const r = await (await caches.open(LOGO_META)).match(logoMetaKey(url)); return r ? await r.json() : {}; }catch(_){ return {}; }
}
async function logoMetaPut(url, m){
  try{ await (await caches.open(LOGO_META)).put(logoMetaKey(url), new Response(JSON.stringify(m), { headers:{ 'content-type':'application/json' } })); }catch(_){}
}
function logoWait(m, now){
  const fails = (m.fails || 0) + 1;
  return { at: m.at || 0, fails, next: now + LOGO_BACKOFF[Math.min(fails, LOGO_BACKOFF.length) - 1] };
}
async function logoTrim(c){
  try{
    const keys = await c.keys(), meta = await caches.open(LOGO_META);
    for(let i = 0; i < keys.length - LOGO_MAX; i++){ await c.delete(keys[i]); await meta.delete(logoMetaKey(keys[i].url)); }
    const mk = await meta.keys(); for(let i = 0; i < mk.length - 2*LOGO_MAX; i++) await meta.delete(mk[i]);
  }catch(_){}
}
/* The one network path. Shared by every caller asking for the same URL at the same time. Resolves to a
   response, or null when the network itself failed (nothing is learnt then). */
function logoFetch(url, bg){
  let p = logoInflight.get(url);
  if(!p){
    p = (async()=>{
      const m = await logoMeta(url);
      let res;
      try{ res = await fetch(url, { mode:'cors', credentials:'omit' }); }
      catch(_){ try{ res = await fetch(url, { mode:'no-cors', credentials:'omit' }); }catch(__){ logoNetFail.set(url, Date.now()); return null; } }
      logoNetFail.delete(url);
      if(res.ok || res.type === 'opaque'){
        const c = await caches.open(LOGO_CACHE);
        try{ await c.put(url, res.clone()); await logoTrim(c); }catch(_){}
        await logoMetaPut(url, { at: Date.now(), fails: res.ok ? 0 : (m.fails || 0), bg: !!bg });
      }else{
        await logoMetaPut(url, logoWait(m, Date.now()));   // confirmed failure: not stored, wait
      }
      return res;
    })().finally(()=>logoInflight.delete(url));
    logoInflight.set(url, p);
  }
  return p.then(res=>res ? res.clone() : null);
}
async function logoResponse(url, ev){
  const c = await caches.open(LOGO_CACHE);
  const [hit, m] = await Promise.all([c.match(url), logoMeta(url)]);
  const now = Date.now(), waiting = !!m.next && now < m.next;
  if(hit){
    if(hit.type === 'opaque' && !waiting && !(now - (m.at || 0) < LOGO_OPAQUE_TTL)){
      const p = logoFetch(url, true).catch(()=>{});
      if(ev) ev.waitUntil(p);
    }
    return hit;
  }
  if(waiting) return Response.error();
  return (await logoFetch(url, false).catch(()=>null)) || Response.error();
}
/* The page drew this provider URL and the image failed. */
async function logoBroken(url){
  const now = Date.now(), m = await logoMeta(url);
  if((m.next && now < m.next) || logoInflight.has(url)) return;
  if(now - (logoNetFail.get(url) || 0) < 30e3) return;
  if(m.bg && now - (m.at || 0) < LOGO_BG_GRACE) return;
  try{ await (await caches.open(LOGO_CACHE)).delete(url); }catch(_){}
  await logoMetaPut(url, logoWait(m, now));
}

self.addEventListener('install', e=>{
  e.waitUntil(caches.open(CACHE).then(c=>c.addAll(SHELL))
    /* Build 371 final: the Supabase client is stored at install too, so the very first offline reopen
       can read its saved editions. Best effort: a failure here never blocks the install. */
    .then(()=>fetch(SUPABASE_JS, { mode:'cors', credentials:'omit' })
      .then(res=>res && res.ok ? caches.open(CACHE).then(c=>c.put(SUPABASE_JS, res)) : null).catch(()=>{}))
    .then(()=>self.skipWaiting()));
});
/* ══ BUILD 350 — THE UPDATE CHECK IS NEVER STORED, AND THE COPIES ARE SWEPT UP (WO-51) ══════════
   KEN'S RULE, and it is the whole of this change: **the file that asks "is there a new version?"
   must never be answered from the old version.**

   THE CAUSE, IN ONE SENTENCE: the `fetch` handler below put EVERY same-origin response into the
   cache, and a Cache Storage key is the whole URL INCLUDING its query string — so the app's version
   probe, `./sw.js?cb=<Date.now()>` in `mmVersionWatch`, which is unique by design and fires on boot
   and on every return to the foreground, wrote a brand-new entry on every single check.
   `{cache:'no-store'}` on that fetch never helped: it governs the HTTP cache, not this one.
   Measured on a real device on live 349: 946 entries, 941 of them `sw.js?cb=` copies and 5 real,
   having grown from 772 to 946 in a single session. */
const SW_PATH_RE = /(^|\/)sw\.js$/;     // the parsed path, never a substring of the whole URL

/* Sweep the copies already on a device. THE CACHE ITSELF IS NEVER DELETED — that would be one line
   and would cost every returning user their offline copy for one load, which is the risk WO-51
   names. Only keys whose PATH is `sw.js` are removed, so the five real entries (`./`,
   `index.html`, the manifest and the two icons) cannot be caught by it.
   On a phone holding 900 of them this is one `keys()` and 900 `delete`s against the device's own
   store with no network involved, and completes in well under a second. */
async function sweepVersionProbes(){
  try{
    const c = await caches.open(CACHE);
    let n = 0;
    for(const req of await c.keys()){
      let u; try{ u = new URL(req.url); }catch(_){ continue; }
      if(SW_PATH_RE.test(u.pathname) && (await c.delete(req))) n++;
    }
    return n;
  }catch(_){ return 0; }
}

/* Build 371 final: the page hands over the provider logos it drew before this worker controlled it. */
self.addEventListener('message', e=>{
  const d = e.data;
  if(d && d.mm === 'logo-broken' && typeof d.url === 'string' && LOGO_RE.test(d.url)){ e.waitUntil(logoBroken(d.url)); return; }
  if(!d || d.mm !== 'logos' || !Array.isArray(d.urls)) return;
  const urls = d.urls.filter(u=>typeof u === 'string' && LOGO_RE.test(u)).slice(0, 200);
  e.waitUntil((async()=>{ for(const u of urls){ try{ await logoResponse(u); }catch(_){} } })());
});

self.addEventListener('activate', e=>{
  e.waitUntil(caches.keys().then(keys=>Promise.all(
    keys.filter(k=>k!==CACHE && k!==LOGO_CACHE && k!==LOGO_META).map(k=>caches.delete(k))
  )).then(()=>sweepVersionProbes()).then(()=>self.clients.claim()));
});
self.addEventListener('fetch', e=>{
  const url = new URL(e.request.url);
  if(e.request.method === 'GET' && LOGO_RE.test(e.request.url)){ e.respondWith(logoResponse(e.request.url, e)); return; }
  if(e.request.method === 'GET' && e.request.url === SUPABASE_JS){
    e.respondWith(fetch(e.request).then(res=>{
      if(res && (res.ok || res.type === 'opaque')){ const copy = res.clone(); caches.open(CACHE).then(c=>c.put(SUPABASE_JS, copy)).catch(()=>{}); }
      return res;
    }).catch(()=>caches.match(SUPABASE_JS).then(hit=>hit || Response.error())));
    return;
  }
  if(url.origin !== location.origin) return;
  /* Fetched and dropped, never stored, and never served FROM the store either: answering the version
     probe out of the old version is exactly what Ken's rule forbids, and a stale answer here is
     worse than none — `mmVersionWatch` already treats a failed probe as "not a stale build", which
     is the right reading when the device is offline. `sw.js` was never in SHELL, so nothing the app
     needs offline is lost by not caching it. */
  if(SW_PATH_RE.test(url.pathname)){ e.respondWith(fetch(e.request)); return; }
  e.respondWith(
    fetch(e.request).then(res=>{
      const copy = res.clone();
      caches.open(CACHE).then(c=>c.put(e.request, copy));
      return res;
    }).catch(()=>caches.match(e.request))
  );
});

/* ── PUSH NOTIFICATIONS (build 90) ────────────────────────────────────────────
   The service worker is the only thing that can show a notification when the app is closed, which
   is the entire point — so this code runs with no page, no app state and no engine available.
   Everything shown must arrive inside the push payload.

   `tag` collapses repeats: if two pushes about the same fixture arrive, the second replaces the
   first instead of stacking. Without it, a phone that was offline for an hour dumps a pile of
   duplicate reminders the moment it reconnects. */
self.addEventListener('push', event=>{
  let d = {};
  try { d = event.data ? event.data.json() : {}; } catch(_) { d = { body: event.data && event.data.text() }; }

  const title = d.title || 'MatchMind';
  const opts = {
    body: d.body || '',
    icon: './icon-192.png',
    badge: './icon-192.png',
    tag: d.tag || 'matchmind',
    renotify: !!d.renotify,
    // a kick-off reminder is time-critical; a digest is not, so it must not buzz
    requireInteraction: false,
    silent: d.kind === 'digest',
    data: { url: d.url || './', fxid: d.fxid || null, kind: d.kind || null }
  };
  event.waitUntil(self.registration.showNotification(title, opts));
});

/* Tapping a notification should land on the thing it was about — and should re-use an already-open
   MatchMind rather than opening a second copy of the app. */
self.addEventListener('notificationclick', event=>{
  event.notification.close();
  const data = event.notification.data || {};
  let target;
  const home = self.registration.scope;   // build 405: the app's own folder, not the root of the site
  try { const _u = new URL(data.url || './', home); target = _u.href.startsWith(home) ? _u.href : home; }
  catch(_) { target = home; }

  event.waitUntil(
    self.clients.matchAll({ type:'window', includeUncontrolled:true }).then(list=>{
      for(const c of list){
        if(c.url.startsWith(home) && !/control\.html/.test(c.url)){
          // tell the running app which match to open; it listens for this in onMessage
          c.postMessage(data.kind === 'plan' ? { mm:'open-plans' } : { mm:'open-fixture', fxid: data.fxid || null });
          return c.focus();
        }
      }
      return self.clients.openWindow(target + (data.fxid ? ('#match='+data.fxid) : ''));
    })
  );
});

/* Push services expire subscriptions periodically. When that happens the browser fires this event
   and the old endpoint is already dead — so the app re-subscribes on next open (it checks on boot).
   Nothing useful can be done from here without the user's auth token, so this only logs. */
self.addEventListener('pushsubscriptionchange', ()=>{
  // handled on next app open by ensurePushFresh()
});
