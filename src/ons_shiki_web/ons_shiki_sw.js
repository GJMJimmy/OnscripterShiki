// OnscripterShiki offline cache service worker.
// 缓存拆两份：
//   shell  —— 页面/引擎/index.json/SW，随构建号更新，整删整换都很快
//   assets —— 游戏素材，与版本无关，升引擎版本不用重新下载
// 旧版单缓存 ons_shiki_<version> 只读兼容（已缓存的素材不用重下），新写入只进上面两份。
// Only HTTPS or localhost pages get a service worker.
var ONS_PARAMS = new URL(self.location.href).searchParams;
var ONS_VERSION = ONS_PARAMS.get("v") || "dev";
var ONS_BUILD = "20261224.29"; // 与页面 ONS_BUILD 同步，只用于确认 SW 是否最新
var ONS_SHELL_CACHE = "ons_shiki_shell_" + ONS_BUILD;
var ONS_ASSETS_CACHE = "ons_shiki_assets";
var ONS_LEGACY_CACHE = "ons_shiki_" + ONS_VERSION;
var ONS_CORE = {"index.html":1, "onsyuri_index.json":1, "onsyuri.js":1,
                "onsyuri.wasm":1, "ons_shiki_sw.js":1};

self.addEventListener("message", (event) => {
    if (event.data && event.data.type == "ons_build" && event.ports && event.ports[0])
        event.ports[0].postMessage({type: "ons_build", build: ONS_BUILD});
});

self.addEventListener("install", (event) => {
    self.skipWaiting();
});

self.addEventListener("activate", (event) => {
    event.waitUntil((async () => {
        // 只清旧 shell；assets 和旧版单缓存（里面有素材）保留
        var names = await caches.keys();
        await Promise.all(names
            .filter((n) => n.indexOf("ons_shiki_shell_") == 0 && n != ONS_SHELL_CACHE)
            .map((n) => caches.delete(n)));
        await self.clients.claim();
    })());
});

function is_core(url) {
    var name = url.pathname.substring(url.pathname.lastIndexOf("/") + 1);
    return !!ONS_CORE[name];
}

async function match_any(request) {
    // 用 cacheName 指定缓存，避免每请求 caches.open() 打开大缓存
    var hit = await caches.match(request, {cacheName: ONS_SHELL_CACHE, ignoreSearch: true});
    if (hit) return hit;
    hit = await caches.match(request, {cacheName: ONS_ASSETS_CACHE});
    if (hit) return hit;
    return caches.match(request, {cacheName: ONS_LEGACY_CACHE});
}

self.addEventListener("fetch", (event) => {
    var request = event.request;
    if (request.method != "GET") return;
    var url = new URL(request.url);
    if (url.origin != self.location.origin) return;
    if (url.pathname.indexOf("/save/") >= 0) return; // save-sync API, never cached
    // 页面侧预缓存（X-Ons-Precache）自己写 Cache Storage，这里不再重复缓存一遍
    if (request.headers.get("X-Ons-Precache")) return;
    if (request.mode == "navigate") {
        // 有缓存先秒开（离线不干等网络超时），后台更新 shell，下次打开生效
        event.respondWith((async () => {
            // shell 小可以 ignoreSearch；旧缓存有几万条，ignoreSearch 会逐条扫描，只能精确匹配
            var cached = await caches.match(request,
                {cacheName: ONS_SHELL_CACHE, ignoreSearch: true})
                || await caches.match(request, {cacheName: ONS_LEGACY_CACHE})
                || await caches.match(new URL("index.html", request.url).href,
                    {cacheName: ONS_LEGACY_CACHE});
            var network = fetch(request, {cache: "no-cache"}).then(async (fresh) => {
                if (fresh.status == 200) {
                    var cache = await caches.open(ONS_SHELL_CACHE);
                    cache.put(request, fresh.clone());
                }
                return fresh;
            });
            if (cached) {
                event.waitUntil(network.catch(() => {}));
                return cached;
            }
            return network;
        })());
        return;
    }
    // asset: cache-first, fill on miss（核心文件进 shell，素材进 assets）
    event.respondWith((async () => {
        var cached = await match_any(request);
        if (cached) return cached;
        // 离线且未缓存：立即失败，不等网络超时（启动时逐个探文件会叠加等待）
        if (!self.navigator.onLine)
            return new Response("", {status: 504, statusText: "offline cache miss"});
        var fresh = await fetch(request);
        if (fresh.status == 200) {
            var cache = await caches.open(is_core(url) ? ONS_SHELL_CACHE : ONS_ASSETS_CACHE);
            cache.put(request, fresh.clone());
        }
        return fresh;
    })());
});
