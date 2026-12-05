const shardCache = new Map();
const shardInflight = new Map();

async function getFullShardBuffer(cleanUrl) {
  if (shardCache.has(cleanUrl)) return shardCache.get(cleanUrl);
  if (shardInflight.has(cleanUrl)) return shardInflight.get(cleanUrl);

  const promise = (async () => {
    try {
      const bustUrl = cleanUrl + (cleanUrl.includes("?") ? "&" : "?") + "full=1";
      const res = await fetch(bustUrl, { method: "GET", cache: "force-cache" });
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${cleanUrl}`);
      const buf = await res.arrayBuffer();
      shardCache.set(cleanUrl, buf);
      return buf;
    } finally {
      shardInflight.delete(cleanUrl);
    }
  })();

  shardInflight.set(cleanUrl, promise);
  return promise;
}

function buildRangeResponse(fullBuf, rangeHeader) {
  const total = fullBuf.byteLength;
  const baseHeaders = {
    "Content-Type": "application/octet-stream",
    "Accept-Ranges": "bytes",
    "Cross-Origin-Embedder-Policy": "require-corp",
    "Cross-Origin-Opener-Policy": "same-origin"
  };

  if (!rangeHeader) {
    return new Response(fullBuf, {
      status: 200,
      statusText: "OK",
      headers: { ...baseHeaders, "Content-Length": String(total) }
    });
  }

  const m = String(rangeHeader).match(/bytes=(\d+)-(\d*)/i);
  if (!m) {
    return new Response(fullBuf, {
      status: 200,
      statusText: "OK",
      headers: { ...baseHeaders, "Content-Length": String(total) }
    });
  }

  const start = Math.min(parseInt(m[1], 10), total);
  const end = m[2] !== "" ? Math.min(parseInt(m[2], 10), Math.max(0, total - 1)) : Math.max(0, total - 1);
  const slice = end >= start ? fullBuf.slice(start, end + 1) : new ArrayBuffer(0);

  return new Response(slice, {
    status: 206,
    statusText: "Partial Content",
    headers: {
      ...baseHeaders,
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

  // Intercept all data/* shard reads from both main thread and Loading.AsyncRead Web Workers
  if (/\/data\/[^/]+$/i.test(url.pathname)) {
    const cleanUrl = url.origin + url.pathname;
    const rangeHeader = req.headers.get("range");
    event.respondWith(
      getFullShardBuffer(cleanUrl).then((fullBuf) => buildRangeResponse(fullBuf, rangeHeader))
    );
    return;
  }

  event.respondWith(
    fetch(req).then((response) => {
      if (response.status === 0) return response;
      const headers = new Headers(response.headers);
      headers.set("Cross-Origin-Embedder-Policy", "require-corp");
      headers.set("Cross-Origin-Opener-Policy", "same-origin");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers
      });
    })
  );
});
