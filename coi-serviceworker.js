const CACHE_NAME = "pvzrh-shards-v3";
const memCache = new Map();
const inflight = new Map();

async function getShardBuffer(cleanUrl) {
  if (memCache.has(cleanUrl)) return memCache.get(cleanUrl);
  if (inflight.has(cleanUrl)) return inflight.get(cleanUrl);

  const task = (async () => {
    try {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(cleanUrl);
      if (cached) {
        const buf = await cached.arrayBuffer();
        if (buf.byteLength > 0) {
          memCache.set(cleanUrl, buf);
          return buf;
        }
      }

      // Fetch full shard with no Range header so GitHub Pages CDN returns the complete binary
      const res = await fetch(cleanUrl + "?v=3", { method: "GET", cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${cleanUrl}`);
      const buf = await res.arrayBuffer();
      if (buf.byteLength === 0) throw new Error(`Empty 0-byte shard for ${cleanUrl}`);

      memCache.set(cleanUrl, buf);
      await cache.put(
        cleanUrl,
        new Response(buf, {
          status: 200,
          headers: { "Content-Type": "application/octet-stream", "Content-Length": String(buf.byteLength) }
        })
      );
      return buf;
    } finally {
      inflight.delete(cleanUrl);
    }
  })();

  inflight.set(cleanUrl, task);
  return task;
}

function buildRangeResponse(fullBuf, rangeHeader) {
  const total = fullBuf.byteLength;
  const headers = {
    "Content-Type": "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Opener-Policy": "same-origin"
  };

  if (!rangeHeader) {
    return new Response(fullBuf, {
      status: 200,
      statusText: "OK",
      headers: { ...headers, "Content-Length": String(total) }
    });
  }

  const m = String(rangeHeader).match(/bytes=(\d+)-(\d*)/i);
  if (!m) {
    return new Response(fullBuf, {
      status: 200,
      statusText: "OK",
      headers: { ...headers, "Content-Length": String(total) }
    });
  }

  const start = Math.min(parseInt(m[1], 10), total);
  const end = m[2] !== "" ? Math.min(parseInt(m[2], 10), Math.max(0, total - 1)) : Math.max(0, total - 1);
  const slice = end >= start ? fullBuf.slice(start, end + 1) : new ArrayBuffer(0);

  return new Response(slice, {
    status: 206,
    statusText: "Partial Content",
    headers: {
      ...headers,
      "Content-Length": String(slice.byteLength),
      "Content-Range": `bytes ${start}-${end}/${total}`
    }
  });
}

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.cache === "only-if-cached" && req.mode !== "same-origin") return;

  const url = new URL(req.url);

  // Intercept every data/* shard read from both main thread and Loading.AsyncRead Web Workers
  if (/\/data\/[^/]+$/i.test(url.pathname)) {
    const cleanUrl = url.origin + url.pathname;
    const rangeHeader = req.headers.get("range");
    event.respondWith(
      getShardBuffer(cleanUrl).then((fullBuf) => buildRangeResponse(fullBuf, rangeHeader))
    );
    return;
  }

  event.respondWith(
    fetch(req).then((response) => {
      if (response.status === 0) return response;
      const newHeaders = new Headers(response.headers);
      newHeaders.set("Cross-Origin-Embedder-Policy", "require-corp");
      newHeaders.set("Cross-Origin-Opener-Policy", "same-origin");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: newHeaders
      });
    })
  );
});
