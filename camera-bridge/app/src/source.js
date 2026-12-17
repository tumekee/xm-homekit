// One always-on connection to a camera, shared by two optional jobs:
//   fast start    - remember the newest keyframe-to-now of the video so a live view can begin at once
//   picture motion - watch small grey frames for movement (for cameras that send no alarm)
// A single ffmpeg process does both, so the camera only sees one extra connection.
import { spawn } from "node:child_process";
import { H264Tail } from "./h264.js";
import { MotionDetector, FRAME_W, FRAME_H } from "./motion.js";
import { eachLine, scrub } from "./util.js";

const STALE_MS = 4000; // a stored picture older than this is not shown

export function sourceArgs(url, { fast, motion, inputArgs = [] }) {
  const args = ["-hide_banner", "-loglevel", "error", ...(/^rtsps?:/i.test(url) ? ["-rtsp_transport", "tcp"] : []), ...inputArgs, "-i", url];
  if (fast) args.push("-map", "0:v:0", "-c:v", "copy", "-bsf:v", "h264_mp4toannexb,dump_extra", "-f", "h264", "pipe:1");
  if (motion) args.push("-map", "0:v:0", "-an", "-vf", `fps=2,scale=${FRAME_W}:${FRAME_H}:flags=area,format=gray`, "-f", "rawvideo", "pipe:3");
  return args;
}

export class CameraSource {
  constructor({ name, url, fast, motion, sensitivity, onMotion, ffmpegPath, log, retryMs = 5000 }) {
    this.name = name;
    this.url = url;
    this.fast = !!fast;
    this.motion = !!motion;
    this.sensitivity = sensitivity;
    this.onMotion = onMotion;
    this.ffmpegPath = ffmpegPath;
    this.log = log;
    this.retryMs = retryMs;
    this.tail = new H264Tail();
    this.listeners = new Set();
    this.lastData = 0;
    this.proc = null;
    this.timer = null;
    this.stopped = true;
    this.connected = false;
    this.failures = 0;
    this.inputArgs = []; // extra ffmpeg input options (tests use them to play a file like a live camera)
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    this.#spawn();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.timer);
    this.proc?.kill();
    this.proc = null;
    this.listeners.clear();
  }

  #spawn() {
    const detector = this.motion ? new MotionDetector({ sensitivity: this.sensitivity, onSample: (on) => this.onMotion?.(on), log: this.log }) : null;
    const proc = spawn(this.ffmpegPath, sourceArgs(this.url, { fast: this.fast, motion: this.motion, inputArgs: this.inputArgs }), {
      stdio: ["ignore", this.fast ? "pipe" : "ignore", "pipe", this.motion ? "pipe" : "ignore"],
    });
    this.proc = proc;
    const alive = () => {
      this.lastData = Date.now();
      if (!this.connected) {
        this.connected = true;
        this.failures = 0;
        this.log("info", `${this.name}: picture source connected${this.fast ? " (fast start)" : ""}${this.motion ? " (picture motion)" : ""}`);
      }
    };
    proc.stdio[1]?.on("data", (buf) => {
      alive();
      this.tail.push(buf);
      for (const fn of this.listeners) fn(buf);
    });
    proc.stdio[3]?.on("data", (buf) => {
      alive();
      detector.push(buf);
    });
    eachLine(proc.stderr, (l) => this.log("warning", `${this.name} source ffmpeg: ${scrub(l).slice(0, 300)}`));
    proc.on("error", (e) => this.log("warning", `${this.name}: cannot run ffmpeg: ${e.message}`));
    proc.on("close", () => {
      if (this.proc !== proc) return;
      this.proc = null;
      if (this.connected) this.log("warning", `${this.name}: picture source lost, retrying`);
      this.connected = false;
      this.tail = new H264Tail();
      if (this.motion) this.onMotion?.(false);
      if (this.stopped) return;
      this.failures++;
      const wait = Math.min(this.retryMs * 2 ** Math.min(this.failures - 1, 4), 60_000);
      this.timer = setTimeout(() => this.#spawn(), wait);
      this.timer.unref?.();
    });
  }

  /** True when a fresh stored picture is available. */
  ready() {
    return this.fast && Date.now() - this.lastData < STALE_MS && this.tail.gopStart >= 0;
  }

  /**
   * Begin following the video. Returns the stored bytes (starting at a keyframe) and `detach`; every
   * byte after those is passed to `onData`. Returns null when nothing usable is stored.
   */
  attach(onData) {
    if (!this.ready()) return null;
    const backlog = this.tail.snapshot();
    if (!backlog) return null;
    this.listeners.add(onData);
    return { backlog, detach: () => this.listeners.delete(onData) };
  }
}
