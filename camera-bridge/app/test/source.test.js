import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { H264Tail } from "../src/h264.js";
import { MotionDetector, FRAME_W, FRAME_H } from "../src/motion.js";
import { CameraSource, sourceArgs } from "../src/source.js";
import { CameraManager } from "../src/manager.js";
import { CameraRegistry } from "../src/cameras.js";
import { validateCamera } from "../src/store.js";

// ---- H264Tail: keeps only the newest keyframe-to-now ----
const SC = Buffer.from([0, 0, 0, 1]);
const nal = (type, fill, len = 8) => Buffer.concat([SC, Buffer.from([0x60 | type]), Buffer.alloc(len, fill)]);
const sps = (f) => nal(7, f, 4);
const pps = (f) => nal(8, f, 2);
const idr = (f) => nal(5, f, 20);
const pframe = (f) => nal(1, f, 12);

test("tail starts at the newest keyframe's headers, even when bytes arrive in odd pieces", () => {
  const gop1 = [sps(0x11), pps(0x12), idr(0x13), pframe(0x14), pframe(0x15)];
  const gop2 = [sps(0x21), pps(0x22), idr(0x23), pframe(0x24)];
  const all = Buffer.concat([...gop1, ...gop2]);
  for (const piece of [1, 3, 7, 1000]) {
    const t = new H264Tail();
    for (let i = 0; i < all.length; i += piece) t.push(all.subarray(i, i + piece));
    // The saved picture starts at the 3-byte form of the start code; the spare leading zero is dropped.
    assert.deepEqual(t.snapshot(), Buffer.concat(gop2).subarray(1), `piece size ${piece}`);
  }
});

test("tail has nothing until a keyframe has been seen", () => {
  const t = new H264Tail();
  t.push(Buffer.concat([pframe(1), pframe(2)]));
  assert.equal(t.snapshot(), null);
  t.push(Buffer.concat([sps(3), pps(3), idr(3)]));
  assert.ok(t.snapshot());
});

test("a keyframe made of several slices is one keyframe", () => {
  const t = new H264Tail();
  t.push(Buffer.concat([sps(1), pps(1), idr(1), idr(2), idr(3), pframe(4)]));
  assert.equal(t.snapshot().length, Buffer.concat([sps(1), pps(1), idr(1), idr(2), idr(3), pframe(4)]).length - 1);
});

test("old pictures are dropped as new keyframes arrive (memory stays small)", () => {
  const t = new H264Tail();
  for (let g = 0; g < 200; g++) t.push(Buffer.concat([sps(g), pps(g), idr(g), pframe(g), pframe(g)]));
  assert.ok(t.chunks.length <= 2, `chunks kept: ${t.chunks.length}`);
});

// ---- MotionDetector ----
const SIZE = FRAME_W * FRAME_H;
const grey = (v) => Buffer.alloc(SIZE, v);
function withBlock(base, share, v) {
  const f = Buffer.from(base);
  f.fill(v, 0, Math.floor(SIZE * share));
  return f;
}
function run(frames, sensitivity = 5, chunk = SIZE) {
  const out = [];
  const d = new MotionDetector({ sensitivity, onSample: (on) => out.push(on) });
  const all = Buffer.concat(frames);
  for (let i = 0; i < all.length; i += chunk) d.push(all.subarray(i, i + chunk));
  return out;
}

test("a still picture is never motion", () => {
  assert.ok(run(Array.from({ length: 20 }, () => grey(100))).every((x) => !x));
});

test("movement must show in two samples in a row", () => {
  const a = grey(50), b = withBlock(a, 0.05, 200);
  const out = run([a, b, a, b, b, a]); // samples: b-a, a-b(change), ...
  assert.deepEqual(out.slice(0, 2), [false, true], "first change is not enough, second one is");
});

test("a single noisy sample is ignored", () => {
  const a = grey(50), b = withBlock(a, 0.05, 200);
  const out = run([a, a, b, b, b]); // a->a none, a->b change, b->b none
  assert.ok(out.every((x) => !x), JSON.stringify(out));
});

test("a whole-picture jump (lights / IR switch) is not movement", () => {
  const out = run([grey(40), grey(200), grey(40), grey(200), grey(40)]);
  assert.ok(out.every((x) => !x));
});

test("higher sensitivity catches smaller movement", () => {
  const a = grey(50), small = withBlock(a, 0.004, 220);
  const frames = [a, small, a, small, a, small];
  assert.ok(!run(frames, 3).some(Boolean), "low sensitivity ignores a tiny change");
  assert.ok(run(frames, 9).some(Boolean), "high sensitivity notices it");
});

test("frames split across arbitrary chunks give the same answer", () => {
  const a = grey(50), b = withBlock(a, 0.1, 220);
  const frames = [a, b, a, b, a];
  assert.deepEqual(run(frames, 5, 777), run(frames, 5, SIZE));
});

// ---- validation and manager wiring ----
test("camera options are validated and stored", () => {
  const c = validateCamera({ name: "A", rtsp_url: "rtsp://x/1", fast_start: true, video_motion: "true", motion_sensitivity: "7" });
  assert.equal(c.fast_start, true);
  assert.equal(c.video_motion, true);
  assert.equal(c.motion_sensitivity, 7);
  const off = validateCamera({ name: "A", rtsp_url: "rtsp://x/1", fast_start: false, motion_sensitivity: "" });
  assert.ok(!("fast_start" in off) && !("motion_sensitivity" in off));
  assert.throws(() => validateCamera({ name: "A", rtsp_url: "rtsp://x/1", motion_sensitivity: 11 }), /1 to 10/);
});

test("manager starts a source for the camera and stops it on edit and remove", async () => {
  const made = [];
  const hkNames = [];
  const store = { load: () => [], save: () => {} };
  const mgr = new CameraManager({
    store,
    registry: new CameraRegistry([], () => {}),
    makeSource: (cam) => {
      if (!cam.fast_start && !cam.video_motion) return null;
      const s = { cam, started: 0, stopped: 0, start() { this.started++; }, stop() { this.stopped++; } };
      made.push(s);
      return s;
    },
    makeHomeKit: (cam, source) => {
      hkNames.push([cam.name, !!source]);
      return { publish() {}, setMotion() {}, shutdown: async () => {}, destroy: async () => {}, status: () => ({}) };
    },
    log: () => {},
  });
  mgr.add({ name: "Plain", rtsp_url: "rtsp://x/1" });
  mgr.add({ name: "Feeder", rtsp_url: "rtsp://x/2", fast_start: true });
  assert.equal(made.length, 1);
  assert.deepEqual(hkNames, [["Plain", false], ["Feeder", true]]);
  await mgr.update("Feeder", { video_motion: true });
  assert.equal(made[0].stopped, 1, "old source stopped when settings changed");
  assert.equal(made.length, 2);
  assert.equal(made[1].started, 1);
  await mgr.update("Feeder", { fast_start: false, video_motion: false });
  assert.equal(made[1].stopped, 1);
  assert.equal(mgr.sources.size, 0, "no source when both options are off");
  await mgr.remove("Feeder");
});

test("ffmpeg arguments: one input, a copy output for fast start, grey frames for motion", () => {
  const a = sourceArgs("rtsp://cam/x", { fast: true, motion: true }).join(" ");
  assert.equal(a.split("-i ").length - 1, 1);
  assert.match(a, /-c:v copy .* -f h264 pipe:1/);
  assert.match(a, /format=gray -f rawvideo pipe:3/);
  assert.ok(!sourceArgs("rtsp://cam/x", { fast: false, motion: true }).join(" ").includes("pipe:1"));
});

// ---- real ffmpeg: a moving picture is motion, a still one is not, and the stored picture starts at a keyframe ----
const { FFMPEG_PATH } = process.env;
const haveFfmpeg = !!(FFMPEG_PATH && existsSync(FFMPEG_PATH));

function makeClip(dir, name, lavfi) {
  const file = join(dir, name);
  const r = spawnSync(FFMPEG_PATH, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", lavfi, "-t", "8", "-c:v", "libx264", "-g", "10", "-pix_fmt", "yuv420p", "-y", file]);
  assert.equal(r.status, 0, String(r.stderr));
  return file;
}

async function watch(file) {
  const samples = [];
  const src = new CameraSource({
    name: "t", url: file, fast: true, motion: true, sensitivity: 5, ffmpegPath: FFMPEG_PATH, log: () => {},
    onMotion: (on) => samples.push(on),
  });
  src.inputArgs = ["-re", "-stream_loop", "-1"];
  src.start();
  const t0 = Date.now();
  while (!src.ready() && Date.now() - t0 < 15_000) await new Promise((r) => setTimeout(r, 100));
  const ready = src.ready();
  await new Promise((r) => setTimeout(r, 4000));
  const attached = src.attach(() => {});
  src.stop();
  return { ready, samples, attached };
}

test("real ffmpeg: moving picture = motion; stored picture begins with SPS then keyframe", { skip: !haveFfmpeg }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "src-"));
  const moving = await watch(makeClip(dir, "moving.mp4", "testsrc2=s=320x240:r=10"));
  assert.ok(moving.ready, "stored picture became ready");
  assert.ok(moving.samples.some(Boolean), "movement was noticed");
  const head = moving.attached.backlog;
  const at = head.indexOf(Buffer.from([0, 0, 1]));
  assert.ok(at >= 0 && at <= 1, "starts at a start code");
  assert.equal(head[at + 3] & 0x1f, 7, "first NAL is an SPS");
});

test("real ffmpeg: a still picture is never motion", { skip: !haveFfmpeg }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "src-"));
  const still = await watch(makeClip(dir, "still.mp4", "color=c=0x336699:s=320x240:r=10"));
  assert.ok(still.ready);
  assert.ok(still.samples.length > 2, "got samples");
  assert.ok(!still.samples.some(Boolean), "no false motion");
});

test("manager tells the app when a camera is added or removed", async () => {
  const events = [];
  const mgr = new CameraManager({
    store: { load: () => [], save: () => {} },
    registry: new CameraRegistry([], () => {}),
    makeHomeKit: () => ({ publish() {}, setMotion() {}, shutdown: async () => {}, destroy: async () => {}, status: () => ({}) }),
    log: () => {},
    onAdded: (n) => events.push(["added", n]),
    onRemoved: (n) => events.push(["removed", n]),
  });
  mgr.add({ name: "A", rtsp_url: "rtsp://x/1" });
  await mgr.remove("A");
  assert.deepEqual(events, [["added", "A"], ["removed", "A"]]);
});

test("dashboard name: optional, trimmed, falls back to the camera name, and edits notify the app", async () => {
  const events = [];
  const mgr = new CameraManager({
    store: { load: () => [], save: () => {} },
    registry: new CameraRegistry([], () => {}),
    makeHomeKit: () => ({ publish() {}, setMotion() {}, shutdown: async () => {}, destroy: async () => {}, status: () => ({}) }),
    log: () => {},
    onUpdated: (n) => events.push(["updated", n]),
  });
  mgr.add({ name: "Cat feeder", rtsp_url: "rtsp://x/1" });
  assert.equal(mgr.displayName("Cat feeder"), "Cat feeder");
  await mgr.update("Cat feeder", { ha_name: "  Cat bowl  " });
  assert.equal(mgr.displayName("Cat feeder"), "Cat bowl");
  await mgr.update("Cat feeder", { ha_name: "" });
  assert.equal(mgr.displayName("Cat feeder"), "Cat feeder");
  assert.deepEqual(events, [["updated", "Cat feeder"], ["updated", "Cat feeder"]]);
  assert.throws(() => validateCamera({ name: "A", rtsp_url: "rtsp://x/1", ha_name: "x".repeat(61) }), /Dashboard name/);
});
