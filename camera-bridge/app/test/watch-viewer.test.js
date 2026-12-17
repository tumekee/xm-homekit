import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PAGE } from "../src/page.js";
import { createWebServer } from "../src/web.js";

const FFMPEG = process.env.FFMPEG_PATH || "ffmpeg";
const haveFfmpeg = spawnSync(FFMPEG, ["-version"]).status === 0;

// The very function the settings page runs in the browser, taken out of the page text.
const src = PAGE.match(/\/\/ takeFrames START\n([\s\S]*?)\/\/ takeFrames END/)[1];
const takeFrames = new Function(`${src}\nreturn takeFrames;`)();

const jpegLike = (n, fill) => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(n, fill), Buffer.from([0xff, 0xd9])]);
const part = (jpeg) => Buffer.concat([Buffer.from(`--frame\r\nContent-type: image/jpeg\r\nContent-length: ${jpeg.length}\r\n\r\n`), jpeg, Buffer.from("\r\n")]);

test("takeFrames: splits parts by Content-Length, whatever the chunking, and keeps partial data", () => {
  const a = jpegLike(300, 1), b = jpegLike(5000, 2), c = jpegLike(70, 3);
  const all = Buffer.concat([part(a), part(b), part(c)]);
  // one go
  let r = takeFrames(new Uint8Array(all));
  assert.deepEqual(r.frames.map((f) => f.length), [a.length, b.length, c.length]);
  assert.deepEqual(Buffer.from(r.frames[1]), b);
  // every possible split point gives the same frames in total
  for (let cut = 1; cut < all.length; cut += 97) {
    const first = takeFrames(new Uint8Array(all.subarray(0, cut)));
    const rest = new Uint8Array(first.rest.length + all.length - cut);
    rest.set(first.rest); rest.set(all.subarray(cut), first.rest.length);
    const second = takeFrames(rest);
    const sizes = [...first.frames, ...second.frames].map((f) => f.length);
    assert.deepEqual(sizes, [a.length, b.length, c.length], `cut at ${cut}`);
  }
  // headers without a length are skipped, not fatal
  r = takeFrames(new Uint8Array(Buffer.concat([Buffer.from("--frame\r\nContent-type: text/plain\r\n\r\n"), part(a)])));
  assert.equal(r.frames.length, 1);
});

// Home Assistant's proxy forwards the bytes but keeps only the bare content type. Simulate exactly that.
function proxyLikeHomeAssistant(targetPort) {
  return http.createServer((req, res) => {
    const up = http.request({ host: "127.0.0.1", port: targetPort, path: req.url, method: req.method, headers: { ...req.headers, host: `127.0.0.1:${targetPort}` } }, (r) => {
      const type = String(r.headers["content-type"] ?? "application/octet-stream").split(";")[0].trim(); // boundary lost
      const headers = { ...r.headers, "content-type": type };
      delete headers["content-length"];
      delete headers["transfer-encoding"];
      res.writeHead(r.statusCode, headers);
      r.on("data", (d) => res.write(d));
      r.on("end", () => res.end());
    });
    res.on("close", () => up.destroy());
    up.end();
  });
}

test("real ffmpeg through a proxy that drops the boundary: the raw stream still yields whole JPEG frames", { skip: !haveFfmpeg && "ffmpeg not available" }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "watch-"));
  const video = join(dir, "t.mp4");
  assert.equal(spawnSync(FFMPEG, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=10", "-t", "4", "-pix_fmt", "yuv420p", "-c:v", "libx264", video]).status, 0);
  const logs = [];
  const server = createWebServer({ manager: { viewUrl: () => video, state: () => ({ cameras: [] }) }, port: 0, info: () => ({}), logs: () => [], log: (l, m) => logs.push(m), ffmpegPath: FFMPEG });
  await new Promise((r) => server.on("listening", r));
  const proxy = proxyLikeHomeAssistant(server.address().port);
  await new Promise((r) => proxy.listen(0, "127.0.0.1", r));

  const ctl = new AbortController();
  const res = await fetch(`http://127.0.0.1:${proxy.address().port}/api/cameras/Front/stream.raw`, { signal: ctl.signal });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "image/jpeg");
  assert.match(res.headers.get("cache-control"), /no-transform/);
  const reader = res.body.getReader();
  let buf = new Uint8Array(0);
  const frames = [];
  while (frames.length < 5) {
    const got = await reader.read();
    if (got.done) break;
    const joined = new Uint8Array(buf.length + got.value.length);
    joined.set(buf); joined.set(got.value, buf.length);
    const t = takeFrames(joined);
    buf = t.rest;
    frames.push(...t.frames);
  }
  ctl.abort();
  assert.ok(frames.length >= 5, `got ${frames.length} frames`);
  for (const f of frames) {
    assert.deepEqual([f[0], f[1]], [0xff, 0xd8], "starts like a JPEG");
    assert.deepEqual([f[f.length - 2], f[f.length - 1]], [0xff, 0xd9], "ends like a JPEG");
  }
  proxy.close();
  server.close();
});
