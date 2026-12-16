// HomeKit Secure Video recording.
//
// While recording is switched on in the Home app, one ffmpeg process reads the camera and
// writes fragmented MP4 (video copied as-is, audio turned into AAC-LC). We keep the last few
// fragments as the "prebuffer". When the Home hub asks for a recording (after motion), it gets
// the init segment, the prebuffered fragments, then live fragments until it closes the stream.
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import hap from "hap-nodejs";
import { Fmp4Splitter } from "./mp4.js";
import { eachLine, scrub } from "./util.js";

const { AudioRecordingSamplerate } = hap;
const RATE_HZ = {
  [AudioRecordingSamplerate.KHZ_8]: 8000,
  [AudioRecordingSamplerate.KHZ_16]: 16000,
  [AudioRecordingSamplerate.KHZ_24]: 24000,
  [AudioRecordingSamplerate.KHZ_32]: 32000,
  [AudioRecordingSamplerate.KHZ_44_1]: 44100,
  [AudioRecordingSamplerate.KHZ_48]: 48000,
};
const MAX_RECORDING_MS = 5 * 60_000; // safety cap on one recording
const KEEP_FRAGMENTS = 2;
const FRAGMENT_MS = 4000; // HomeKit wants fragments of at least 4 s

/** Build the ffmpeg arguments for the continuous fMP4 process. */
export function recordingArgs(rtspUrl, config) {
  const audio = config?.audioCodec;
  const rate = RATE_HZ[audio?.samplerate] ?? 32000;
  const channels = audio?.audioChannels ?? 1;
  const kbps = audio?.bitrate ?? 64;
  return [
    "-hide_banner", "-loglevel", "error",
    "-rtsp_transport", "tcp",
    "-fflags", "+genpts+discardcorrupt",
    "-i", rtspUrl,
    "-map", "0:v:0", "-c:v", "copy",
    "-map", "0:a:0?", "-c:a", "aac", "-profile:a", "aac_low",
    "-ar", String(rate), "-ac", String(channels), "-b:a", `${kbps}k`,
    "-f", "mp4",
    "-movflags", "frag_keyframe+empty_moov+default_base_moof",
    "-min_frag_duration", String(FRAGMENT_MS * 1000),
    "pipe:1",
  ];
}

/** Runs the ffmpeg process (restarting it if it dies) and holds the prebuffer. */
export class RecordingBuffer extends EventEmitter {
  constructor({ ffmpegPath, name, log }) {
    super();
    this.ffmpegPath = ffmpegPath;
    this.name = name;
    this.log = log;
    this.setMaxListeners(20);
    this.proc = null;
    this.args = null;
    this.init = null;
    this.fragments = [];
    this.restartTimer = null;
    this.failures = 0;
  }

  start(args) {
    if (this.proc && JSON.stringify(args) === JSON.stringify(this.args)) return;
    this.stop();
    this.args = args;
    this.#spawn();
  }

  stop() {
    clearTimeout(this.restartTimer);
    this.restartTimer = null;
    this.args = null;
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      p.kill();
    }
    this.init = null;
    this.fragments = [];
  }

  #spawn() {
    const args = this.args;
    this.log("info", `${this.name}: recording buffer starting`);
    const proc = spawn(this.ffmpegPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    this.proc = proc;
    const splitter = new Fmp4Splitter();
    splitter.on("init", (b) => {
      this.init = b;
      this.fragments = [];
      this.failures = 0;
      this.emit("init", b);
    });
    splitter.on("fragment", (b) => {
      this.fragments.push(b);
      if (this.fragments.length > KEEP_FRAGMENTS) this.fragments.shift();
      this.emit("fragment", b);
    });
    splitter.on("error", (e) => this.log("warning", `${this.name}: ${e.message}`));
    proc.stdout.on("data", (c) => splitter.push(c));
    eachLine(proc.stderr, (l) => this.log("warning", `${this.name} ffmpeg: ${scrub(l).slice(0, 300)}`));
    proc.on("error", (e) => this.log("warning", `${this.name}: cannot run ffmpeg: ${e.message}`));
    proc.on("close", (code) => {
      if (this.proc !== proc) return; // we stopped it on purpose
      this.proc = null;
      this.init = null;
      this.fragments = [];
      this.failures++;
      const wait = Math.min(30_000, 2000 * this.failures);
      this.log("warning", `${this.name}: recording buffer ended (code ${code}); restarting in ${wait / 1000}s`);
      this.restartTimer = setTimeout(() => this.args && this.#spawn(), wait);
    });
  }

  waitForInit(ms, signal) {
    if (this.init) return Promise.resolve(this.init);
    return new Promise((resolve, reject) => {
      const done = (fn, v) => {
        clearTimeout(t);
        this.off("init", onInit);
        signal?.removeEventListener("abort", onAbort);
        fn(v);
      };
      const onInit = (b) => done(resolve, b);
      const onAbort = () => done(reject, new Error("aborted"));
      const t = setTimeout(() => done(reject, new Error("no video from the camera")), ms);
      this.on("init", onInit);
      signal?.addEventListener("abort", onAbort);
    });
  }
}

/** The object HAP-NodeJS calls when the Home hub wants to record. */
export class RecordingDelegate {
  constructor({ name, rtspUrl, ffmpegPath, log }) {
    this.name = name;
    this.rtspUrl = rtspUrl;
    this.log = log;
    this.active = false;
    this.config = undefined;
    this.streams = new Map();
    this.buffer = new RecordingBuffer({ ffmpegPath, name, log });
  }

  #sync() {
    if (this.active && this.config) this.buffer.start(recordingArgs(this.rtspUrl, this.config));
    else this.buffer.stop();
  }

  updateRecordingActive(active) {
    this.log("info", `${this.name}: HomeKit recording ${active ? "ON" : "off"}`);
    this.active = active;
    this.#sync();
  }

  updateRecordingConfiguration(config) {
    this.config = config;
    if (config) {
      const v = config.videoCodec.resolution;
      this.log("info", `${this.name}: hub selected ${v[0]}x${v[1]}@${v[2]}, prebuffer ${config.prebufferLength} ms`);
    }
    this.#sync();
  }

  async *handleRecordingStreamRequest(streamId, signal) {
    const ctl = new AbortController();
    this.streams.set(streamId, ctl);
    const stopped = () => signal?.aborted || ctl.signal.aborted;
    const queue = [];
    let wake = null;
    const onFragment = (b) => {
      queue.push(b);
      wake?.();
    };
    this.buffer.on("fragment", onFragment); // subscribe first, so nothing is missed
    this.log("info", `${this.name}: hub is recording (stream ${streamId})`);
    try {
      const init = await this.buffer.waitForInit(10_000, ctl.signal);
      yield { data: init, isLast: false };
      queue.unshift(...this.buffer.fragments.filter((f) => !queue.includes(f)));
      const started = Date.now();
      while (!stopped() && Date.now() - started < MAX_RECORDING_MS) {
        if (!queue.length) {
          // sleep until a fragment arrives, the stream is aborted, or one second passes
          await new Promise((resolve) => {
            const t = setTimeout(resolve, 1000);
            const done = () => {
              clearTimeout(t);
              wake = null;
              resolve();
            };
            wake = done;
            ctl.signal.addEventListener("abort", done, { once: true });
            signal?.addEventListener("abort", done, { once: true });
          });
          continue;
        }
        yield { data: queue.shift(), isLast: false };
      }
    } catch (e) {
      this.log("warning", `${this.name}: recording stream ${streamId} failed: ${e.message}`);
    } finally {
      this.buffer.off("fragment", onFragment);
      this.streams.delete(streamId);
      this.log("info", `${this.name}: recording stream ${streamId} finished`);
    }
  }

  closeRecordingStream(streamId, reason) {
    this.log("debug", `${this.name}: hub closed recording stream ${streamId} (reason ${reason})`);
    this.streams.get(streamId)?.abort();
  }

  shutdown() {
    for (const c of this.streams.values()) c.abort();
    this.buffer.stop();
  }
}
