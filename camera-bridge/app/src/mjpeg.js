// Live video for the settings page: ffmpeg turns the camera's stream into a Motion-JPEG feed that a
// plain <img> tag can show. It only runs while someone is watching.
import { spawn } from "node:child_process";
import { eachLine, scrub } from "./util.js";

const MAX_VIEWERS = 12; // the settings page plus a dashboard full of camera cards
let viewers = 0;

export function mjpegArgs(url, { fps = 5, width = 960 } = {}) {
  return [
    "-hide_banner", "-loglevel", "error",
    ...(/^rtsps?:/i.test(url) ? ["-rtsp_transport", "tcp"] : []),
    "-i", url,
    "-an", "-vf", `fps=${fps},scale=${width}:-2`,
    "-q:v", "6", "-f", "mpjpeg", "-boundary_tag", "frame", "pipe:1",
  ];
}

/** Stream `url` to an HTTP response until the viewer goes away. */
// raw: the settings page reads the frames itself (by each part's Content-Length). Home Assistant's ingress
// proxy keeps only "multipart/x-mixed-replace" and drops "; boundary=frame", which breaks an <img> tag,
// so this variant is labelled as a plain (uncompressed) image stream instead.
export function serveMjpeg({ req, res, url, ffmpegPath, name, log, raw = false }) {
  if (viewers >= MAX_VIEWERS) {
    res.writeHead(429, { "Content-Type": "text/plain" });
    return res.end("Too many people are watching cameras right now.");
  }
  viewers++;
  const proc = spawn(ffmpegPath, mjpegArgs(url), { stdio: ["ignore", "pipe", "pipe"] });
  let started = false;
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    viewers--;
    proc.kill();
    log?.("debug", `${name}: web viewer left`);
  };
  proc.stdout.on("data", (chunk) => {
    if (!started) {
      started = true;
      res.writeHead(200, {
        "Content-Type": raw ? "image/jpeg" : "multipart/x-mixed-replace; boundary=frame",
        "Cache-Control": "no-store, no-transform",
        "X-Accel-Buffering": "no",
        "X-Content-Type-Options": "nosniff",
      });
    }
    res.write(chunk);
  });
  eachLine(proc.stderr, (l) => log?.("warning", `${name} viewer ffmpeg: ${scrub(l).slice(0, 300)}`));
  proc.on("error", (e) => {
    log?.("warning", `${name}: cannot run ffmpeg: ${e.message}`);
    if (!started) {
      res.writeHead(502, { "Content-Type": "text/plain" });
      res.end("ffmpeg is not available.");
    }
    finish();
  });
  proc.on("close", () => {
    if (!started && !res.headersSent) {
      res.writeHead(502, { "Content-Type": "text/plain" });
      res.end("No video from the camera.");
    } else res.end();
    finish();
  });
  req.on("close", finish);
  log?.("info", `${name}: web viewer started`);
}
