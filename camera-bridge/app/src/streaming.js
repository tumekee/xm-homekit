// HomeKit live view and snapshots. ffmpeg reads the camera and sends encrypted RTP straight to
// the iPhone/Apple TV. Video is copied (no re-encoding) so it costs almost no CPU.
import { spawn } from "node:child_process";
import dgram from "node:dgram";
import hap from "hap-nodejs";
import { eachLine, scrub } from "./util.js";

const { CameraController, StreamRequestTypes } = hap;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = dgram.createSocket("udp4");
    s.once("error", reject);
    s.bind(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const srtpParams = (key, salt) => Buffer.concat([key, salt]).toString("base64");

export class StreamingDelegate {
  constructor({ name, liveUrl, snapshotUrl, ffmpegPath, log, source = null }) {
    this.source = source; // optional CameraSource: lets a live view start from the stored keyframe
    this.name = name;
    this.liveUrl = liveUrl;
    this.snapshotUrl = snapshotUrl;
    this.ffmpegPath = ffmpegPath;
    this.log = log;
    this.pending = new Map(); // sessionID -> negotiated details
    this.running = new Map(); // sessionID -> ffmpeg process
  }

  /** Snapshot decoded from the stored video (newest frame), or false when none is stored. */
  #snapshotFromSource(request, callback) {
    const backlog = this.source?.ready() ? this.source.tail.snapshot() : null;
    if (!backlog) return false;
    const args = [
      "-hide_banner", "-loglevel", "error", "-probesize", "65536", "-analyzeduration", "0",
      "-f", "h264", "-i", "pipe:0",
      "-vf", `scale=${request.width}:${request.height}:force_original_aspect_ratio=decrease`,
      "-q:v", "5", "-f", "image2pipe", "-c:v", "mjpeg", "pipe:1",
    ];
    const p = spawn(this.ffmpegPath, args, { stdio: ["pipe", "pipe", "ignore"] });
    const chunks = [];
    let settled = false;
    const finish = (err, buf) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(err, buf);
    };
    const timer = setTimeout(() => {
      p.kill();
      finish(new Error("snapshot timed out"));
    }, 6_000);
    p.stdin.on("error", () => {});
    p.stdin.end(backlog);
    p.stdout.on("data", (c) => chunks.push(c));
    p.on("error", (e) => finish(e));
    p.on("close", () => {
      const all = Buffer.concat(chunks);
      const at = all.lastIndexOf(Buffer.from([0xff, 0xd8, 0xff])); // every frame is a JPEG; keep the newest
      if (at >= 0) finish(undefined, all.subarray(at));
      else finish(new Error("no picture in stored video"));
    });
    return true;
  }

  handleSnapshotRequest(request, callback) {
    if (this.#snapshotFromSource(request, callback)) return;
    const args = [
      "-hide_banner", "-loglevel", "error",
      "-rtsp_transport", "tcp",
      "-i", this.snapshotUrl,
      "-frames:v", "1",
      "-vf", `scale=${request.width}:${request.height}:force_original_aspect_ratio=decrease`,
      "-f", "image2", "-q:v", "5", "pipe:1",
    ];
    const p = spawn(this.ffmpegPath, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks = [];
    let settled = false;
    const finish = (err, buf) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(err, buf);
    };
    const timer = setTimeout(() => {
      p.kill();
      finish(new Error("snapshot timed out"));
    }, 10_000);
    p.stdout.on("data", (c) => chunks.push(c));
    p.on("error", (e) => finish(e));
    p.on("close", () => {
      const buf = Buffer.concat(chunks);
      if (buf.length) finish(undefined, buf);
      else finish(new Error("no snapshot from camera"));
    });
  }

  async prepareStream(request, callback) {
    try {
      const [videoReturn, audioReturn] = [await freePort(), await freePort()];
      const videoSsrc = CameraController.generateSynchronisationSource();
      const audioSsrc = CameraController.generateSynchronisationSource();
      this.pending.set(request.sessionID, { request, videoReturn, audioReturn, videoSsrc, audioSsrc });
      callback(undefined, {
        video: { port: videoReturn, ssrc: videoSsrc, srtp_key: request.video.srtp_key, srtp_salt: request.video.srtp_salt },
        audio: { port: audioReturn, ssrc: audioSsrc, srtp_key: request.audio.srtp_key, srtp_salt: request.audio.srtp_salt },
      });
    } catch (e) {
      callback(e);
    }
  }

  handleStreamRequest(request, callback) {
    const id = request.sessionID;
    if (request.type === StreamRequestTypes.START) {
      const p = this.pending.get(id);
      if (!p) return callback(new Error("unknown stream session"));
      this.pending.delete(id);
      this.#start(id, p, request, callback);
    } else if (request.type === StreamRequestTypes.STOP) {
      this.#stop(id);
      callback();
    } else {
      callback(); // reconfigure: we copy the camera's stream, so there is nothing to change
    }
  }

  #start(id, p, start, callback) {
    const prep = p.request;
    const v = start.video;
    const a = start.audio;
    const addr = prep.targetAddress;
    const videoOut = [
      "-map", "0:v:0", "-c:v", "copy", "-bsf:v", "dump_extra",
      "-payload_type", String(v.pt), "-ssrc", String(p.videoSsrc),
      "-f", "rtp",
      "-srtp_out_suite", "AES_CM_128_HMAC_SHA1_80",
      "-srtp_out_params", srtpParams(prep.video.srtp_key, prep.video.srtp_salt),
      `srtp://${addr}:${prep.video.port}?rtcpport=${prep.video.port}&pkt_size=${v.mtu - 28}`,
    ];

    // Fast start: begin from the keyframe the camera source has stored (video only, no sound).
    let proc;
    const att = this.source?.attach((buf) => {
      if (proc?.stdin.writable && proc.stdin.writableLength < 8_000_000) proc.stdin.write(buf);
    });
    if (att) {
      this.log("info", `${this.name}: live view started from stored picture (${v.width}x${v.height})`);
      proc = spawn(this.ffmpegPath, [
        "-hide_banner", "-loglevel", "error",
        "-use_wallclock_as_timestamps", "1", "-probesize", "65536", "-analyzeduration", "0",
        "-f", "h264", "-i", "pipe:0",
        ...videoOut,
      ], { stdio: ["pipe", "ignore", "pipe"] });
      proc.stdin.on("error", () => {});
      proc.stdin.write(att.backlog);
      proc.detach = att.detach;
      this.#track(id, proc);
      return callback();
    }

    const args = [
      "-hide_banner", "-loglevel", "error",
      "-rtsp_transport", "tcp",
      "-i", this.liveUrl,
      ...videoOut,
      "-map", "0:a:0?", "-c:a", "libopus", "-application", "lowdelay",
      "-frame_duration", String(a.packet_time),
      "-ar", `${a.sample_rate}k`, "-ac", String(a.channel), "-b:a", `${a.bit_rate}k`,
      "-payload_type", String(a.pt), "-ssrc", String(p.audioSsrc),
      "-f", "rtp",
      "-srtp_out_suite", "AES_CM_128_HMAC_SHA1_80",
      "-srtp_out_params", srtpParams(prep.audio.srtp_key, prep.audio.srtp_salt),
      `srtp://${addr}:${prep.audio.port}?rtcpport=${prep.audio.port}&pkt_size=1316`,
    ];
    this.log("info", `${this.name}: live view started (${v.width}x${v.height})`);
    proc = spawn(this.ffmpegPath, args, { stdio: ["ignore", "ignore", "pipe"] });
    this.#track(id, proc);
    callback();
  }

  #track(id, proc) {
    this.running.set(id, proc);
    eachLine(proc.stderr, (l) => this.log("warning", `${this.name} live ffmpeg: ${scrub(l).slice(0, 300)}`));
    proc.on("error", (e) => this.log("warning", `${this.name}: cannot run ffmpeg: ${e.message}`));
    proc.on("close", () => {
      proc.detach?.();
      this.running.delete(id);
    });
  }

  #stop(id) {
    this.pending.delete(id);
    const p = this.running.get(id);
    if (p) {
      this.log("info", `${this.name}: live view stopped`);
      p.detach?.();
      p.kill();
      this.running.delete(id);
    }
  }

  shutdown() {
    for (const id of [...this.running.keys()]) this.#stop(id);
  }
}
