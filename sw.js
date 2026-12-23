// Keeps a copy of the trip page on the phone so it opens without signal.
// C holds the page and changes with every deploy. S holds photos, icons, fonts, the map library and
// map tiles, and is kept across deploys so nothing has to be downloaded again.
const C = "j26-v162";
const S = "j26-static";
const SHELL = ["./icon.png", "./icon-192.png", "./icon-512.png", "./manifest.webmanifest"];
const WAIT = 4000; // on weak signal, show the saved copy after this long and update it in the background
// v108 safety net. K survives deploys: "./good.html" is the last page that started on this phone, "./bad" lists
// versions that failed to start here (forgotten after 12 hours). A page counts only if it ends with its version mark,
// so a cut-off download, an error page or a version that failed here never replaces the saved copy.
const K = "j26-keep";
const SELF = +C.slice(5);
const ver = t => { const m = /<!--j26-end:v(\d+)-->\s*<\/html>\s*$/.exec(t.slice(-300)); return m ? +m[1] : 0; };
const pg = (t, v) => new Response(t, {headers: {"content-type": "text/html; charset=utf-8", "x-j26-v": String(v)}});
async function badList() {
  const r = await (await caches.open(K)).match("./bad"); if (!r) return {};
  try { const o = await r.json(), now = Date.now(); for (const v in o) if (now - o[v] > 12 * 3600e3) delete o[v]; return o; } catch (_) { return {}; }
}
const isBad = async v => !!(await badList())[v];

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    // All or nothing: if the new page can't be downloaded whole, the install fails and the old copy stays.
    const res = await fetch("./index.html", {cache: "reload"});
    if (!res.ok) throw new Error("page " + res.status);
    // v108: the page must be whole and the same version as this worker (a half-finished deploy waits for the next try).
    const t = await res.text(), v = ver(t);
    if (v !== SELF) throw new Error("page is v" + v + ", worker is v" + SELF);
    if (await isBad(v)) throw new Error("v" + v + " failed to start on this phone");
    const c = await caches.open(C);
    await c.put("./index.html", pg(t, v));
    const s = await caches.open(S);
    await Promise.all(SHELL.map(u => fetch(u, {cache: "reload"}).then(r => r.ok ? s.put(u, r) : null).catch(() => null)));
    await self.skipWaiting();
  })());
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    const ks = await caches.keys();
    await Promise.all(ks.filter(k => k.startsWith("j26-v") && k !== C).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

const isStatic = url =>
  (url.origin === location.origin && (url.pathname.includes("/img/") || url.pathname.includes("/frames/") || /\/(icon(-\d+)?\.png|manifest\.webmanifest|og\.jpg)$/.test(url.pathname)))
  || url.hostname === "fonts.googleapis.com" || url.hostname === "fonts.gstatic.com"
  || url.hostname === "cdnjs.cloudflare.com" || url.hostname === "server.arcgisonline.com";

self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET") return;
  const url = new URL(r.url);
  const isPage = r.mode === "navigate" || (url.origin === location.origin && (url.pathname.endsWith("/") || url.pathname.endsWith(".html")));
  if (isPage) e.respondWith(page(e, r));
  else if (isStatic(url)) e.respondWith(saved(r));
});

async function page(e, r) {
  const c = await caches.open(C);
  // Only a whole page that has not failed on this phone replaces the saved one (v108); an error page never does.
  const net = fetch(r).then(async res => {
    if (!res.ok) return {res, use: false};
    const t = await res.text(), v = ver(t);
    if (!v || await isBad(v)) return {res: pg(t, v), use: false};
    await c.put("./index.html", pg(t, v));
    return {res: pg(t, v), use: true};
  });
  const first = await Promise.race([net.catch(() => null), new Promise(ok => setTimeout(ok, WAIT, null))]);
  if (first && first.use) return first.res;
  const kept = await c.match("./index.html");
  if (kept) { e.waitUntil(net.catch(() => null)); return kept; }
  if (first) return first.res;
  try { return (await net).res; } catch (_) { return Response.error(); }
}

async function saved(r) {
  const s = await caches.open(S);
  const hit = await s.match(r, {ignoreVary: true});
  if (hit) return hit;
  const res = await fetch(r);
  if (res.ok || res.type === "opaque") s.put(r, res.clone()).catch(() => {});
  return res;
}

// The page sends the list of every photo once it is open, so all of them are on the phone before the trip.
// v108: the page also says when it started ({good}) or failed to ({bad}).
self.addEventListener("message", e => {
  const d = e.data || {};
  if (Array.isArray(d.warm)) e.waitUntil(warm(d.warm));
  if (d.good) e.waitUntil(markGood(+d.good));
  if (d.bad) e.waitUntil(markBad(+d.bad, e.source));
});
async function markGood(v) {
  const k = await caches.open(K), g = await k.match("./good.html");
  if (g && +g.headers.get("x-j26-v") === v) return;
  const kept = await (await caches.open(C)).match("./index.html");
  if (!kept) return;
  const t = await kept.text();
  if (ver(t) === v) await k.put("./good.html", pg(t, v));
}
async function markBad(v, who) {
  const k = await caches.open(K), o = await badList(); o[v] = Date.now();
  await k.put("./bad", new Response(JSON.stringify(o), {headers: {"content-type": "application/json"}}));
  const g = await k.match("./good.html");
  if (!g || +g.headers.get("x-j26-v") === v) return;   // nothing older that started: leave it alone
  await (await caches.open(C)).put("./index.html", g);
  if (who) who.postMessage({rolledBack: v});
}
async function warm(list) {
  const s = await caches.open(S);
  for (const u of list) {
    if (await s.match(u)) continue;
    try { const res = await fetch(u); if (res.ok) await s.put(u, res); } catch (_) { return; }
  }
}

// Notifications (since v49). The Worker sends {title, body, url, tag}; tapping one opens the app at that page.
// v97: the message also carries the standard declarative form ({web_push: 8030, notification: {title, body, navigate}}).
// Newer iPhones show that form themselves and never call this. Everything else lands here, in either shape.
self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = {body: e.data ? e.data.text() : ""}; }
  const n = (d && d.notification) || e.notification || {};
  const title = d.title || n.title || "Japan", tag = d.tag || n.tag || "";
  const kodu = /^(Site update live|Kodu-senpai)/.test(title);   // v120: Kodu's notices carry Kodu's face where the phone shows a picture
  const bukku = /^Bukku-san/.test(title);   // v148: and Bukku's carry Bukku's
  const opt = {body: d.body || n.body || "", icon: kodu ? "./img/kodu/face-192.png" : bukku ? "./img/bukku/face-192.png" : /^Nihon-Sensei/.test(title) ? "./img/nihon/face-192.png" : "./icon-192.png", badge: "./icon-192.png", data: {url: d.url || n.navigate || "./"}};
  if (tag) { opt.tag = tag; opt.renotify = true; }   // a newer notification with the same tag alerts again
  e.waitUntil(self.registration.showNotification(title, opt).catch(() => self.registration.showNotification(title, {body: opt.body, data: opt.data})));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || "./", self.registration.scope);
  e.waitUntil((async () => {
    const open = await self.clients.matchAll({type: "window", includeUncontrolled: true});
    for (const c of open) {
      if ("focus" in c) { await c.focus(); c.postMessage({go: url.hash || "#home"}); return; }
    }
    if (self.clients.openWindow) await self.clients.openWindow(url.href);
  })());
});
