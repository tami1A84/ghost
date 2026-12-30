// 骨組み（HTML、CSS、JS、oi-kit、アイコン）をキャッシュする。
// 骨組みを変えたら CACHE の番号を上げる。リレーとの通信（WebSocket）と、AIの会社との通信には触らない。
const CACHE = 'ghost-shell-v5'
// 512px のアイコンは、ホーム画面に入れるときに manifest から読むだけなので、入れない。
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/apple-touch-icon.png', '/icons/welcome.webp']

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()))
})

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (e) => {
  const req = e.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return
  // 予定のファイル（/ics/）は、画面の移動でもキャッシュしない（骨組みの '/' を上書きしない）
  if (url.pathname.startsWith('/ics/')) return
  if (req.mode === 'navigate') {
    // HTML はネットワークを先に。届かなければ保存した骨組み。
    e.respondWith(
      fetch(req)
        .then((res) => {
          // 骨組みとして残すのは、正しく届いたものだけ（エラーの画面を、オフラインのときに出さない）
          if (res.ok && res.type === 'basic') {
            const copy = res.clone()
            void caches.open(CACHE).then((c) => c.put('/', copy))
          }
          return res
        })
        .catch(() => caches.match('/')),
    )
    return
  }
  // 名前にハッシュの付いた JS・CSS とアイコンは、キャッシュを先に。
  e.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok && (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/') || url.pathname.startsWith('/apps/'))) {
            const copy = res.clone()
            void caches.open(CACHE).then((c) => c.put(req, copy))
          }
          return res
        }),
    ),
  )
})
