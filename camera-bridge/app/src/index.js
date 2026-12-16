import { readFileSync } from "node:fs";
import hap from "hap-nodejs";
import { createAlarmServer } from "./alarm.js";
import { CameraRegistry } from "./cameras.js";
import { createHomeKitCamera } from "./homekit.js";

const LEVELS = { debug: 0, info: 1, warning: 2 };
const minLevel = LEVELS[process.env.LOG_LEVEL] ?? LEVELS.info;
const log = (level, msg) => {
  if ((LEVELS[level] ?? 1) >= minLevel) console.log(`${new Date().toISOString()} [${level}] ${msg}`);
};

let cameras = [];
try {
  // CAMERAS_FILE is for testing on a PC; the add-on passes CAMERAS_JSON.
  const text = process.env.CAMERAS_FILE ? readFileSync(process.env.CAMERAS_FILE, "utf8") : process.env.CAMERAS_JSON;
  cameras = JSON.parse(text || "[]");
} catch (e) {
  log("warning", `could not read cameras config: ${e.message}`);
}
log("info", `${cameras.length} camera(s) configured`);

// HomeKit pairing keys live here: keep this folder, or every camera must be re-added in the Home app.
hap.HAPStorage.setCustomStoragePath(process.env.DATA_DIR || "./data");
const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";

const registry = new CameraRegistry(cameras, log);
const homekit = new Map();
for (const cam of cameras) {
  if (!cam.rtsp_url) {
    log("warning", `${cam.name}: no rtsp_url, skipping HomeKit`);
    continue;
  }
  const hk = createHomeKitCamera({ camera: cam, ffmpegPath, log });
  hk.publish();
  homekit.set(cam.name, hk);
}
registry.on("motion", (cam, active) => homekit.get(cam.name)?.setMotion(active));

const port = Number(process.env.ALARM_PORT || 15002);
const server = createAlarmServer({ port, onAlarm: (a) => registry.handleAlarm(a), log });

let closing = false;
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, async () => {
    if (closing) return;
    closing = true;
    log("info", `${sig}: shutting down`);
    server.close();
    await Promise.allSettled([...homekit.values()].map((h) => h.shutdown()));
    process.exit(0);
  });
}
