// Go2 のサービスワーカー（scripts/stamp.mjs が版と先に保存するファイルの一覧を入れて dist/sw.js に書く）。
// - アプリ本体（index.html・組み立てた JS/CSS・アイコン）は入れるときに保存し、電波が無くても開けるようにする
// - 新しい版は「待ち」で止め、利用者が「更新する」を押したときだけ切り替える（走行中に勝手に入れ替えない）
// - 地図・道路網など（data/<版>/…）は、版ごとの保存場所に、取り寄せたときに保存する（中身が変わらない URL）。
//   画面の「この地域のデータを保存する」は同じ保存場所へ全部を入れる（X-Go2-Save の付いた要求はここを通さない）
// - data/current.json（今の版の一覧）は電波があれば取り寄せ、無ければ前に取った物を返す
// - 字体・記号の画像は使ったときに保存する（版が変わっても使い回す）
const VERSION = '__VERSION__';
const PRECACHE = "__PRECACHE__";
const SHELL = `go2-shell-${VERSION}`;
const STATIC = 'go2-static';
const META = 'go2-meta';
const DATA_PREFIX = 'go2-data-';
const BASE = new URL('./', self.location.href);

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await Promise.all(
        PRECACHE.map(async (rel) => {
          const url = new URL(rel, BASE).href;
          const res = await fetch(url, { cache: 'reload', credentials: 'same-origin' });
          if (!res.ok) throw new Error(`保存できません: ${rel} (${res.status})`);
          // 転送（redirect）された応答は画面の移動に使えないので、中身だけで作り直す
          const headers = new Headers(res.headers);
          headers.delete('content-encoding');
          headers.delete('content-length');
          await cache.put(url, new Response(await res.arrayBuffer(), { status: 200, headers }));
        }),
      );
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith('go2-shell-') && key !== SHELL) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  if (event.data?.type !== 'ACTIVATE_UPDATE') return;
  if (!event.source?.url || new URL(event.source.url).origin !== self.location.origin) return;
  event.waitUntil(self.skipWaiting());
});

async function cacheFirst(cacheName, request) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok && res.status === 200) await cache.put(request, res.clone());
  return res;
}

async function networkFirst(request, ms) {
  const cache = await caches.open(META);
  try {
    const res = await Promise.race([
      fetch(request, { cache: 'no-store' }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('時間切れ')), ms)),
    ]);
    if (res.ok) await cache.put(request, res.clone());
    return res;
  } catch {
    const hit = await cache.match(request);
    if (hit) return hit;
    // 電波が無く、前に取った物も無い。画面は「取れなかった」として扱う（誤りを投げると記録に残るだけ）
    return new Response('', { status: 504, statusText: 'offline' });
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(BASE.pathname)) return;
  if (req.headers.get('X-Go2-Save')) return; // 「保存する」が自分で保存する
  const rel = url.pathname.slice(BASE.pathname.length);
  if (rel === 'data/current.json') {
    event.respondWith(networkFirst(req, 5000));
    return;
  }
  const m = /^data\/([0-9a-f]{12})\//.exec(rel);
  if (m) {
    event.respondWith(cacheFirst(DATA_PREFIX + m[1], req));
    return;
  }
  if (rel.startsWith('basemaps-assets/')) {
    // 先に保存した物（アプリ本体の保存場所）→ 使ったときに保存した物 → 公開先
    event.respondWith(
      caches.open(SHELL).then(async (c) => (await c.match(req)) || cacheFirst(STATIC, req)),
    );
    return;
  }
  if (req.mode === 'navigate') {
    // 画面の移動（?sim=3 などの付いた URL も）は保存した index.html で開く
    event.respondWith(
      caches
        .open(SHELL)
        .then((c) => c.match(BASE.href))
        .then((hit) => hit || fetch(req)),
    );
    return;
  }
  event.respondWith(
    caches
      .open(SHELL)
      .then((c) => c.match(req, { ignoreSearch: true }))
      .then((hit) => hit || fetch(req)),
  );
});
