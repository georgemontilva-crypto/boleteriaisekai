/** Guarda archivos en el mismo almacén que usa sw.js. En la primera visita la página carga antes que él, así que se los pasamos aquí. */
export async function keep(urls: (string | null)[]) {
  if (!('caches' in window)) return;
  const store = await caches.open('iw-assets-1');
  await Promise.all([...new Set(urls)].map(async (u) => { if (u && !(await store.match(u))) await store.add(u); }));
}
export function startOffline() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  addEventListener('load', async () => {
    try {
      await navigator.serviceWorker.register('/sw.js'); await navigator.serviceWorker.ready;
      await keep(performance.getEntriesByType('resource').map((e) => new URL(e.name)).filter((u) => u.origin === location.origin && u.pathname.startsWith('/assets/')).map((u) => u.pathname));
    } catch { /* sin espacio o en modo privado: la aplicación funciona igual, con conexión */ }
  });
}
