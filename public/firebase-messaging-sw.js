importScripts("https://www.gstatic.com/firebasejs/10.12.0/firebase-app-compat.js");
importScripts("https://www.gstatic.com/firebasejs/10.12.0/firebase-messaging-compat.js");

firebase.initializeApp({
  apiKey: "AIzaSyBEQr7Fq77i_RtVI7cQNHixLWwLT3vJzkg",
  authDomain: "todo-app-7fc4b.firebaseapp.com",
  projectId: "todo-app-7fc4b",
  storageBucket: "todo-app-7fc4b.firebasestorage.app",
  messagingSenderId: "137954741396",
  appId: "1:137954741396:web:1405364dcc41d59759f881",
});

const messaging = firebase.messaging();

messaging.onBackgroundMessage((payload) => {
  const data = payload?.data || {};
  const title = String(data.title || "TaskFlow reminder").slice(0, 120);
  const body = String(data.body || "You have a task reminder.").slice(0, 240);
  const taskId = /^[A-Za-z0-9_-]{1,150}$/.test(data.taskId || "") ? data.taskId : "";
  const path = typeof data.url === "string" && data.url.startsWith("/") && !data.url.startsWith("//")
    ? data.url
    : taskId ? `/?taskId=${encodeURIComponent(taskId)}` : "/";

  return self.registration.showNotification(title, {
    body,
    icon: "/taskflow-icon.svg",
    badge: "/taskflow-icon.svg",
    tag: String(data.eventId || `taskflow-${Date.now()}`).slice(0, 160),
    renotify: false,
    requireInteraction: true,
    data: { taskId, path },
  });
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const path = typeof event.notification.data?.path === "string" && event.notification.data.path.startsWith("/") && !event.notification.data.path.startsWith("//")
    ? event.notification.data.path
    : "/";
  const target = new URL(path, self.location.origin).href;

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin === self.location.origin) {
        await client.focus();
        if ("navigate" in client) await client.navigate(target);
        return;
      }
    }
    await self.clients.openWindow(target);
  })());
});
