// 骨組み（HTML、CSS、JS、oi-kit、アイコン）をキャッシュする。
// 骨組みを変えたら CACHE の番号を上げる。リレーとの通信（WebSocket）と、AIの会社との通信には触らない。
const CACHE = 'ghost-shell-v6'
// 512px のアイコンは、ホーム画面に入れるときに manifest から読むだけなので、入れない。
const SHELL = ['/manifest.webmanifest', '/icons/icon-192.png', '/icons/apple-touch-icon.png', '/icons/welcome.webp']
/** /assets/ のほかに、保存したものを先に出す場所。 */
const KEEP = ['/icons/', '/apps/']
/** 予定のファイル（/ics/）は、画面の移動でも触らない（骨組みの '/' を上書きしない）。 */
const LEAVE = ['/ics/']

/** 骨組みのほかに、残しておくキャッシュ。 */
const OTHERS = []

// ── 骨組みの出し方（共通部品 shell。もとは tami1A84/-twig の shared/cache/） ──
// HTML はネットワークを先に。SLOW_MS たっても届かなければ、保存した骨組みを出す（届いた HTML は、次のために残す）。
// 骨組みの HTML は、その中の JS・CSS がそろってから入れ替える。弱い電波で HTML だけが新しくなり、次に開けなくなるのを防ぐ。
// /assets/ のうち、いまの版でも1つ前の版でも使わないものは、入れ替えたときに消す（1つ前の版は、まだ開いているかもしれない）。
const PAGE = '/';
const SLOW_MS = 3000;
const kept = (path) => path.startsWith('/assets/') || KEEP.some((dir) => path.startsWith(dir));
const getting = new Map(); // いま取りに行っている JS・CSS。ページと骨組みの入れ替えで、2回取らない

/** 名前にハッシュの付いた JS・CSS とアイコン。保存したものを先に出し、なければ取って残す。 */
async function asset(url) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(url, { ignoreVary: true });
  if (hit) return hit;
  if (!getting.has(url)) {
    const work = (async () => {
      let response = await caches.match(url, { ignoreVary: true });
      response ??= await fetch(url);
      // 取れなければ、端末の HTTP キャッシュを通らずにもう一度だけ取る（デプロイの直後の失敗を残さない）
      if (!response.ok) response = await fetch(url, { cache: 'reload' });
      const saved = response.ok ? cache.put(url, response.clone()).catch(() => {}) : Promise.resolve();
      return { response, saved };
    })();
    getting.set(url, work);
    const done = () => getting.delete(url);
    work.then(({ saved }) => saved).then(done, done);
  }
  return (await getting.get(url)).response.clone();
}

/** この HTML から、たどって使う /assets/ のファイル（保存してあるものだけ）。名前は、使う側の JS・CSS の中に書いてある。 */
async function usedBy(html, cache, assets) {
  const used = new Set();
  const texts = [html];
  while (texts.length) {
    const text = texts.pop();
    for (const request of assets) {
      const name = new URL(request.url).pathname.split('/').pop();
      if (used.has(request.url) || !text.includes(name)) continue;
      used.add(request.url);
      if (/\.(js|css)$/.test(name)) texts.push((await (await cache.match(request))?.text()) ?? '');
    }
  }
  return used;
}

/** 届いた HTML を骨組みにする。中の JS・CSS がそろわなければ、前の骨組みのまま（false を返す）。 */
async function keepPage(response) {
  const html = await response.clone().text();
  const urls = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => new URL(m[1], self.location.href).href);
  const got = await Promise.all(urls.map((url) => asset(url).then((r) => r.ok, () => false)));
  if (got.includes(false)) return false;
  await Promise.all(urls.map((url) => getting.get(url)?.then(({ saved }) => saved)));
  const cache = await caches.open(CACHE);
  const before = (await (await cache.match(PAGE))?.text()) ?? '';
  await cache.put(PAGE, response);
  if (before && before !== html) {
    const assets = (await cache.keys()).filter((request) => new URL(request.url).pathname.startsWith('/assets/'));
    const now = await usedBy(html, cache, assets);
    const last = await usedBy(before, cache, assets);
    await Promise.all(assets.filter(({ url }) => !now.has(url) && !last.has(url)).map((request) => cache.delete(request)));
  }
  return true;
}

function openPage(event) {
  const fresh = fetch(event.request);
  // 骨組みとして残すのは、正しく届いたものだけ（エラーの画面を、オフラインのときに出さない）
  const copy = fresh.then((response) => (response.ok && response.type === 'basic' ? response.clone() : null));
  event.waitUntil(copy.then((response) => response && keepPage(response)).catch(() => {}));
  const answer = copy.then(() => fresh, () => null);
  const slow = new Promise((resolve) => setTimeout(() => resolve(null), SLOW_MS));
  event.respondWith(
    (async () => {
      const first = await Promise.race([answer, slow]);
      return first ?? (await (await caches.open(CACHE)).match(PAGE)) ?? fresh;
    })(),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(SHELL);
      const page = await fetch(PAGE);
      if (!page.ok || !(await keepPage(page))) throw new Error('骨組みがそろわない');
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE && !OTHERS.includes(key)).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || LEAVE.some((path) => url.pathname.startsWith(path))) return;
  if (request.mode === 'navigate') return openPage(event);
  if (!kept(url.pathname)) return event.respondWith(caches.match(request).then((hit) => hit || fetch(request)));
  const answer = asset(request.url);
  event.respondWith(answer);
  event.waitUntil(answer.then(() => getting.get(request.url)).then((work) => work?.saved).catch(() => {}));
});
