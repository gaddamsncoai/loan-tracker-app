// Keeps the app working with no internet. Caches only the app's own files; data never passes through here.
const CACHE = "loan-tracker-b218d4256b";
const FILES = ["./", "index.html", "local.js", "manifest.webmanifest", "icon-192.png", "icon-512.png"];
self.addEventListener("install", e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting())));
self.addEventListener("activate", e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())));
// Background reminder check (Android Chrome, installed app, when the phone allows it). Reads data on this phone only.
self.window = self;
try { importScripts("local.js"); } catch (e) {}
async function reminderCount() {
  const D = await self.LocalBackend._load();
  const data = self.LocalBackend._compute(D);
  const t = data.dashboard.as_on, due = Number(data.settings.due_alert_days || 7);
  let sn = {}; try { sn = JSON.parse(data.settings.snoozes || "{}"); } catch (e) {}
  const live = k => !(sn[k] > t);
  let pn = 0, int = 0;
  for (const l of data.loans) {
    if (l.closed) continue;
    if (["Renew pro-note", "Time-barred", "Pro-note date missing"].includes(l.pronote_status) && live(`pn:${l.id}:${l.limitation_expiry || "none"}`)) pn++;
    if (l.interest_status === "Overdue" && live(`io:${l.id}`)) int++;
    if (l.next_due && (Date.parse(l.next_due) - Date.parse(t)) / 864e5 <= due && live(`id:${l.id}:${l.next_due}`)) int++;
  }
  return { pn, int };
}
self.addEventListener("periodicsync", e => {
  if (e.tag !== "lt-reminders") return;
  e.waitUntil(reminderCount().then(c => {
    if (!c.pn && !c.int) return;
    const parts = [];
    if (c.pn) parts.push(c.pn + " pro-note renewal" + (c.pn > 1 ? "s" : ""));
    if (c.int) parts.push(c.int + " interest reminder" + (c.int > 1 ? "s" : ""));
    return self.registration.showNotification("Loan Tracker", { body: parts.join(", ") + ". Open the app to see details.", tag: "lt-reminders", icon: "icon-192.png" });
  }).catch(() => {}));
});
self.addEventListener("notificationclick", e => {
  e.notification.close();
  e.waitUntil(clients.matchAll({ type: "window" }).then(cs => cs.length ? cs[0].focus() : clients.openWindow("./")));
});
self.addEventListener("fetch", e => {
  if (e.request.method !== "GET" || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r || fetch(e.request)));
});
