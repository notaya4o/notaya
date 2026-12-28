// Makes the app itself open offline. It stores only the files listed here:
// never GitHub answers, notes or the token.
//
// Change VERSION whenever any app file changes, or people keep the old one.
const VERSION = "1.1.0";
const PREFIX = "notes-app-files-";
const CACHE = PREFIX + VERSION;
const FILES = [
  "./", "index.html", "manifest.webmanifest", "css/app.css", "css/fonts.css",
  "js/cards.js", "js/connect.js", "js/db.js", "js/dialogs.js", "js/dom.js", "js/editor.js", "js/export.js", "js/files.js",
  "js/format.js", "js/github.js", "js/i18n.js", "js/icons.js", "js/main.js", "js/notemenu.js", "js/session.js", "js/settings.js", "js/setup.js",
  "js/store.js", "js/sync.js", "js/toast.js", "js/viewer.js", "js/zip.js",
  "fonts/plex-arabic-arabic-400.woff2", "fonts/plex-arabic-arabic-500.woff2", "fonts/plex-arabic-arabic-600.woff2",
  "fonts/plex-arabic-latin-400.woff2", "fonts/plex-arabic-latin-500.woff2", "fonts/plex-arabic-latin-600.woff2",
  "fonts/plex-arabic-latin-ext-400.woff2", "fonts/plex-arabic-latin-ext-500.woff2", "fonts/plex-arabic-latin-ext-600.woff2",
  "icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png", "icons/icon-maskable-512.png",
];
const URLS = new Set(FILES.map((f) => new URL(f, self.registration.scope).href));
const HOME = new URL("./", self.registration.scope).href;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll([...URLS].map((url) => new Request(url, { cache: "reload" })))));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k.startsWith(PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener("message", (event) => { if (event.data === "activate") self.skipWaiting(); });

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  url.search = url.hash = "";
  const key = url.href === HOME + "index.html" ? HOME : url.href;
  if (!URLS.has(key)) return; // everything else, GitHub included, goes straight to the network
  event.respondWith(caches.open(CACHE).then(async (cache) => (await cache.match(key)) ?? fetch(request)));
});
