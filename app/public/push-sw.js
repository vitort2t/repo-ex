// Notificações push do LAR. (importado pelo service worker gerado pelo Workbox)
self.addEventListener('push', (event) => {
  let d = {}
  try { d = event.data ? event.data.json() : {} } catch { d = { title: 'LAR.', body: event.data ? event.data.text() : '' } }
  event.waitUntil(self.registration.showNotification(d.title || 'LAR.', {
    body: d.body || '', tag: d.tag, icon: '/pwa-192.png', badge: '/pwa-192.png', data: { link: d.link || '/notificacoes' },
  }))
})

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = new URL(event.notification.data?.link || '/', self.location.origin).href
  event.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const c of all) { if ('focus' in c) { await c.focus(); if ('navigate' in c) await c.navigate(url); return } }
    await self.clients.openWindow(url)
  })())
})
