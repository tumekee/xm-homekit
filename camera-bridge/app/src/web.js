// The settings page: a tiny web server (no extra libraries) used through Home Assistant's sidebar.
// Home Assistant checks the user's login first ("ingress"), so this only accepts its gateway.
import http from "node:http";
import { PAGE } from "./page.js";
import { serveMjpeg } from "./mjpeg.js";

const MAX_BODY = 16 * 1024;

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("Request too large."));
        req.destroy();
      } else chunks.push(c);
    });
    req.on("end", () => {
      try {
        resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {});
      } catch {
        reject(new Error("Request was not valid JSON."));
      }
    });
    req.on("error", reject);
  });
}

export function createWebServer({ manager, port, host = "127.0.0.1", allow = null, info, logs, log, ffmpegPath = "ffmpeg", addToHomeAssistant = async () => { throw new Error("Not available."); }, sensors = () => [] }) {
  const warned = new Set();
  const send = (res, code, body, type = "application/json") => {
    res.writeHead(code, {
      "Content-Type": `${type}; charset=utf-8`,
      "Cache-Control": type === "image/svg+xml" ? "private, max-age=3600" : "no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'self'; img-src 'self' blob:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'self'",
    });
    res.end(type === "application/json" ? JSON.stringify(body) : body);
  };

  const server = http.createServer(async (req, res) => {
    const ip = (req.socket.remoteAddress ?? "").replace(/^::ffff:/, "");
    if (allow && !allow.includes(ip)) {
      if (!warned.has(ip)) {
        warned.add(ip);
        log?.("warning", `web page: refused a request from ${ip} (only ${allow.join(", ")} may connect)`);
      }
      return send(res, 403, { error: "Forbidden" });
    }
    const path = new URL(req.url, "http://x").pathname.replace(/\/{2,}/g, "/");
    try {
      if (req.method === "GET" && (path === "/" || path === "/index.html")) return send(res, 200, PAGE, "text/html");
      if (req.method === "GET" && path === "/api/state") {
        return send(res, 200, { ...manager.state(), info: info(), logs: logs() });
      }
      // Home Assistant sensors to offer as motion triggers in the camera form.
      if (req.method === "GET" && path === "/api/sensors") return send(res, 200, { sensors: sensors() });
      const watch = req.method === "GET" && path.match(/^\/api\/cameras\/([^/]+)\/stream\.mjpg$/);
      if (watch) {
        const name = decodeURIComponent(watch[1]);
        return serveMjpeg({ req, res, url: manager.viewUrl(name), ffmpegPath, name, log });
      }
      const watchRaw = req.method === "GET" && path.match(/^\/api\/cameras\/([^/]+)\/stream\.raw$/);
      if (watchRaw) {
        const name = decodeURIComponent(watchRaw[1]);
        return serveMjpeg({ req, res, url: manager.viewUrl(name), ffmpegPath, name, log, raw: true });
      }
      const qr = req.method === "GET" && path.match(/^\/api\/cameras\/([^/]+)\/qr\.svg$/);
      if (qr) return send(res, 200, manager.qr(decodeURIComponent(qr[1])), "image/svg+xml");
      // Changes must be JSON: a web page on another site cannot send that without our permission.
      if (!String(req.headers["content-type"] ?? "").startsWith("application/json")) {
        return send(res, 415, { error: "Expected JSON." });
      }
      const ha = req.method === "POST" && path.match(/^\/api\/cameras\/([^/]+)\/add-to-home-assistant$/);
      if (ha) return send(res, 200, await addToHomeAssistant(decodeURIComponent(ha[1])));
      const ptz = req.method === "POST" && path.match(/^\/api\/cameras\/([^/]+)\/ptz$/);
      if (ptz) return send(res, 200, await manager.ptzCommand(decodeURIComponent(ptz[1]), await readJson(req)));
      const m = path.match(/^\/api\/cameras(?:\/([^/]+))?(\/test-motion)?$/);
      if (m) {
        const name = m[1] ? decodeURIComponent(m[1]) : null;
        if (req.method === "POST" && !name) return send(res, 201, manager.add(await readJson(req)));
        if (req.method === "PUT" && name && !m[2]) return send(res, 200, await manager.update(name, await readJson(req)));
        if (req.method === "DELETE" && name && !m[2]) {
          await manager.remove(name);
          return send(res, 200, { ok: true });
        }
        if (req.method === "POST" && name && m[2]) {
          manager.testMotion(name);
          return send(res, 200, { ok: true });
        }
      }
      send(res, 404, { error: "Not found" });
    } catch (e) {
      send(res, 400, { error: e.message });
    }
  });
  server.listen(port, host, () => log?.("info", `settings page on http://${host}:${port}`));
  return server;
}
