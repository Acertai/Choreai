const assignmentIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function assignmentIdFrom(value) {
  return typeof value === 'string' && assignmentIdPattern.test(value) ? value : null;
}

self.addEventListener('push', (event) => {
  let payload;
  try {
    payload = event.data?.json();
  } catch {
    // Safari requires a visible notification for each push.
  }
  event.waitUntil(self.registration.showNotification(
    typeof payload?.title === 'string' ? payload.title : 'ChoreAI',
    {
      body: typeof payload?.body === 'string' ? payload.body : 'Open ChoreAI to check your chores.',
      icon: '/icon-192.png',
      data: { assignmentId: assignmentIdFrom(payload?.assignmentId) },
    },
  ));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const assignmentId = assignmentIdFrom(event.notification.data?.assignmentId);
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const app = windows.find((client) => new URL(client.url).origin === self.location.origin);
    if (app) {
      await app.focus();
      if (assignmentId) app.postMessage({ assignmentId });
    } else {
      await self.clients.openWindow(assignmentId ? '/?assignment=' + assignmentId : '/');
    }
  })());
});
