import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync, mkdtempSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFeedServer, snapshotArgs } from "../src/feed.js";

const { FFMPEG_PATH } = process.env;
const haveFfmpeg = !!(FFMPEG_PATH && existsSync(FFMPEG_PATH));

const TOKEN = "a".repeat(48);

function get(port, path, { stopAfter = 0 } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path }, (res) => {
      const parts = [];
      res.on("data", (c) => {
        parts.push(c);
        if (stopAfter && Buffer.concat(parts).length >= stopAfter) {
          req.destroy();
          resolve({ status: res.statusCode, type: res.headers["content-type"], body: Buffer.concat(parts) });
        }
      });
      res.on("end", () => resolve({ status: res.statusCode, type: res.headers["content-type"], body: Buffer.concat(parts) }));
    });
    req.on("error", (e) => (e.code === "ECONNRESET" ? null : reject(e)));
    setTimeout(() => reject(new Error("timed out")), 25_000).unref();
  });
}

async function start(clip) {
  const manager = {
    viewUrl: (name) => {
      if (name !== "Front door") throw new Error("No such camera");
      return clip;
    },
  };
  const server = createFeedServer({ manager, token: TOKEN, port: 0, ffmpegPath: FFMPEG_PATH || "ffmpeg", log: () => {} });
  await new Promise((r) => server.once("listening", r));
  return { server, port: server.address().port };
}

test("ffmpeg arguments for a still picture", () => {
  const a = snapshotArgs("rtsp://cam/x");
  assert.ok(a.includes("-rtsp_transport"));
  assert.ok(a.join(" ").includes("-frames:v 1"));
});

test("wrong token, missing token, unknown camera and odd paths all look the same (404)", async () => {
  const { server, port } = await start("unused");
  for (const p of [
    "/cam/Front%20door.jpg",
    "/cam/Front%20door.jpg?token=nope",
    `/cam/Front%20door.jpg?token=${"b".repeat(48)}`,
    `/cam/Nobody.jpg?token=${TOKEN}`,
    `/cam/Nobody.mjpg?token=${TOKEN}`,
    `/other?token=${TOKEN}`,
    `/cam/..%2Fetc.jpg?token=${TOKEN}`,
  ]) {
    const r = await get(port, p);
    assert.equal(r.status, 404, p);
    assert.equal(r.body.toString(), "Not found", p);
  }
  server.close();
});

test("only GET is allowed", async () => {
  const { server, port } = await start("unused");
  const status = await new Promise((resolve) => {
    const req = http.request({ host: "127.0.0.1", port, method: "POST", path: `/cam/Front%20door.jpg?token=${TOKEN}` }, (res) => resolve(res.statusCode));
    req.end();
  });
  assert.equal(status, 405);
  server.close();
});

test("real ffmpeg: a still JPEG and a live MJPEG stream with the right token", { skip: !haveFfmpeg }, async () => {
  const clip = join(mkdtempSync(join(tmpdir(), "feed-")), "clip.mp4");
  const made = spawnSync(FFMPEG_PATH, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=s=320x240:r=10", "-t", "5", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-y", clip]);
  assert.equal(made.status, 0, String(made.stderr));
  const { server, port } = await start(clip);

  const still = await get(port, `/cam/Front%20door.jpg?token=${TOKEN}`);
  assert.equal(still.status, 200);
  assert.equal(still.type, "image/jpeg");
  assert.deepEqual([...still.body.subarray(0, 3)], [0xff, 0xd8, 0xff]);

  const live = await get(port, `/cam/Front%20door.mjpg?token=${TOKEN}`, { stopAfter: 15_000 });
  assert.equal(live.status, 200);
  assert.match(live.type, /multipart\/x-mixed-replace/);
  assert.ok(live.body.includes(Buffer.from([0xff, 0xd8, 0xff])));
  server.close();
});
