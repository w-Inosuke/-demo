const API_METHODS = new Map([
  ["/api/status", "GET"],
  ["/api/preview", "POST"],
  ["/api/restore", "POST"],
]);
const MAX_UPLOAD_BYTES = 32 * 1024 * 1024;
const RESPONSE_HEADERS = [
  "Content-Type", "X-Image-Width", "X-Image-Height", "X-Inference-Seconds",
];

function error(status, message, headers = {}) {
  return Response.json({ error: message }, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  });
}

function getOrigin(value, pageOrigin) {
  try {
    const origin = new URL(value);
    if (
      origin.protocol === "https:" && origin.origin !== pageOrigin &&
      origin.pathname === "/" && !origin.username && !origin.password &&
      !origin.search && !origin.hash
    ) return origin;
  } catch {
    return null;
  }
  return null;
}

export default {
  async fetch(request, env) {
    const password = env.PIXCAC_DEMO_PASSWORD;
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(password ?? "")) {
      return error(503, "请先在 Cloudflare 配置演示口令。");
    }
    const credential = "Basic " + btoa("pixcac:" + password);
    const encoder = new TextEncoder();
    const received = encoder.encode(request.headers.get("Authorization") ?? "");
    const expected = encoder.encode(credential);
    if (received.length !== expected.length || !crypto.subtle.timingSafeEqual(received, expected)) {
      return error(401, "请输入 PixCAC 演示口令。", {
        "WWW-Authenticate": 'Basic realm="PixCAC Demo", charset="UTF-8"',
      });
    }

    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) {
      const asset = await env.ASSETS.fetch(request);
      const headers = new Headers(asset.headers);
      headers.set("Cache-Control", "private, no-store");
      return new Response(asset.body, { status: asset.status, headers });
    }
    const method = API_METHODS.get(url.pathname);
    if (!method) return error(404, "接口不存在。");
    if (method !== request.method) return error(405, "请求方式不正确。", { Allow: method });

    const origin = getOrigin(env.PIXCAC_ORIGIN, url.origin);
    if (!origin) return error(503, "请先配置可访问的 PixCAC HTTPS 后端地址。");

    const headers = new Headers({ Authorization: credential });
    let body;
    if (method === "POST") {
      const sourceName = request.headers.get("X-Image-Name");
      const rawLength = request.headers.get("Content-Length") ?? "";
      if (!sourceName) return error(400, "请选择一张图片。");
      if (!/^\d+$/.test(rawLength)) return error(411, "无法读取图片文件大小，请重新选择。");
      const length = Number(rawLength);
      if (!length || length > MAX_UPLOAD_BYTES) {
        return error(413, "请选择大小在 32 MB 以内的非空图片。");
      }
      headers.set("X-Image-Name", sourceName);
      headers.set("Content-Type", request.headers.get("Content-Type") ?? "application/octet-stream");
      // A fixed-size body lets Workers set Content-Length for the Python server.
      body = await request.arrayBuffer();
      if (body.byteLength !== length) return error(400, "图片传输不完整，请重试。");
    }

    try {
      const upstream = await fetch(new URL(url.pathname, origin), {
        method, headers, body, redirect: "manual",
      });
      const contentType = upstream.headers.get("Content-Type") ?? "";
      const isExpected = contentType.startsWith("application/json") ||
        (method === "POST" && contentType.startsWith("image/png"));
      if (!isExpected || upstream.status === 401 || upstream.status === 403) {
        await upstream.body?.cancel();
        return error(502, "本机 GPU 服务不可用，请检查隧道地址和演示口令。");
      }
      const forwarded = new Headers({ "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" });
      for (const name of RESPONSE_HEADERS) {
        const value = upstream.headers.get(name);
        if (value !== null) forwarded.set(name, value);
      }
      return new Response(upstream.body, { status: upstream.status, headers: forwarded });
    } catch {
      return error(502, "无法连接本机 GPU，请检查电脑和隧道是否在运行。");
    }
  },
};
