// Pictures for Home Assistant dashboards. Home Assistant's own camera integrations ("MJPEG IP Camera",
// "Generic Camera") need a plain web address, which the settings page (ingress only) does not offer.
// This server listens on the Home Assistant machine itself (127.0.0.1) and every address carries a
// secret token, so nothing else on the network can see the cameras through it.
import crypto from "node:crypto";
import http from "node:http";
import { spawn } from "node:child_process";
import { serveMjpeg } from "./mjpeg.js";
import { scrub } from "./util.js";

const SNAPSHOT_CACHE_MS = 2000;

export function snapshotArgs(url) {
  return [
    "-hide_banner", "-loglevel", "error",
    ...(/^rtsps?:/i.test(url) ? ["-rtsp_transport", "tcp"] : []),
    "-i", url, "-frames:v", "1", "-vf", "scale=1280:-2", "-q:v", "4", "-f", "image2", "pipe:1",
  ];
}

function takeSnapshot(url, ffmpegPath) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpegPath, snapshotArgs(url), { stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    const err = [];
    const timer = setTimeout(() => {
      p.kill();
      reject(new Error("The camera did not answer in time."));
    }, 10_000);
    p.stdout.on("data", (c) => out.push(c));
    p.stderr.on("data", (c) => err.push(c));
    p.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    p.on("close", () => {
      clearTimeout(timer);
      const buf = Buffer.concat(out);
      if (buf.length) resolve(buf);
      else reject(new Error(scrub(Buffer.concat(err).toString().trim().split("\n").pop() || "No picture from the camera.")));
    });
  });
}

export function createFeedServer({ manager, token, port, host = "127.0.0.1", ffmpegPath = "ffmpeg", log }) {
  const want = Buffer.from(token);
  const okToken = (given) => {
    const got = Buffer.from(String(given ?? ""));
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  };
  const cache = new Map(); // camera name -> { at, promise }

  const reply = (res, code, text) => {
    res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    res.end(text);
  };

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method !== "GET") return reply(res, 405, "GET only");
      const u = new URL(req.url, "http://x");
      const m = u.pathname.match(/^\/cam\/(.+)\.(mjpg|jpg)$/);
      // The same answer for a wrong token and an unknown camera, so addresses can't be guessed from the replies.
      if (!m || !okToken(u.searchParams.get("token"))) return reply(res, 404, "Not found");
      const name = decodeURIComponent(m[1]);
      let url;
      try {
        url = manager.viewUrl(name);
      } catch {
        return reply(res, 404, "Not found");
      }
      if (m[2] === "mjpg") return serveMjpeg({ req, res, url, ffmpegPath, name: `${name} (dashboard)`, log });

      let hit = cache.get(name);
      if (!hit || Date.now() - hit.at > SNAPSHOT_CACHE_MS) {
        hit = { at: Date.now(), promise: takeSnapshot(url, ffmpegPath) };
        cache.set(name, hit);
        hit.promise.catch(() => cache.delete(name));
      }
      const jpeg = await hit.promise;
      res.writeHead(200, { "Content-Type": "image/jpeg", "Content-Length": jpeg.length, "Cache-Control": "no-store" });
      res.end(jpeg);
    } catch (e) {
      if (!res.headersSent) reply(res, 502, e.message);
      else res.end();
    }
  });
  server.on("error", (e) => log?.("warning", `dashboard pictures: cannot listen on ${host}:${port}: ${e.message}`));
  server.listen(port, host, () => log?.("info", `dashboard pictures on http://${host}:${port}/cam/<name>.mjpg|.jpg (token required)`));
  return server;
}
