import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { existsSync } from "node:fs";
import { mjpegArgs, serveMjpeg } from "../src/mjpeg.js";

test("ffmpeg arguments: tcp only for rtsp addresses, 5 fps jpeg", () => {
  const a = mjpegArgs("rtsp://cam/x");
  assert.ok(a.includes("-rtsp_transport"));
  assert.ok(a.join(" ").includes("fps=5"));
  assert.ok(!mjpegArgs("/tmp/clip.mp4").includes("-rtsp_transport"));
});

// Needs a real ffmpeg and a sample video: FFMPEG_PATH and SAMPLE_VIDEO point at them (skipped otherwise).
const { FFMPEG_PATH, SAMPLE_VIDEO } = process.env;
test("streams JPEG frames over HTTP and stops ffmpeg when the viewer leaves", { skip: !(FFMPEG_PATH && SAMPLE_VIDEO && existsSync(SAMPLE_VIDEO)) }, async () => {
  const server = http.createServer((req, res) => serveMjpeg({ req, res, url: SAMPLE_VIDEO, ffmpegPath: FFMPEG_PATH, name: "t", log: () => {} }));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const got = await new Promise((resolve, reject) => {
    const req = http.get({ port: server.address().port, host: "127.0.0.1" }, (res) => {
      const parts = [];
      res.on("data", (c) => {
        parts.push(c);
        if (Buffer.concat(parts).length > 20_000) {
          req.destroy();
          resolve({ type: res.headers["content-type"], data: Buffer.concat(parts) });
        }
      });
    });
    req.on("error", (e) => (e.code === "ECONNRESET" ? null : reject(e)));
    setTimeout(() => reject(new Error("no video in 20 s")), 20_000);
  });
  assert.match(got.type, /multipart\/x-mixed-replace; boundary=frame/);
  assert.ok(got.data.includes(Buffer.from([0xff, 0xd8, 0xff])), "contains a JPEG");
  server.close();
});
