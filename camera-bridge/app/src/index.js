import { readFileSync } from "node:fs";
import hap from "hap-nodejs";
import { createAlarmServer } from "./alarm.js";
import { CameraRegistry } from "./cameras.js";
import { CameraManager } from "./manager.js";
import { CameraStore } from "./store.js";
import { importCameras } from "./import.js";
import { watchHaMotion } from "./ha-motion.js";
import { createHomeKitCamera } from "./homekit.js";
import { createWebServer } from "./web.js";
import { scrub } from "./util.js";

const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const LEVELS = { debug: 0, info: 1, warning: 2 };
const minLevel = LEVELS[process.env.LOG_LEVEL] ?? LEVELS.info;
const recent = []; // last log lines, shown on the settings page
const log = (level, msg) => {
  if ((LEVELS[level] ?? 1) < minLevel) return;
  const line = scrub(`${new Date().toISOString()} [${level}] ${msg}`);
  console.log(line);
  recent.push(line);
  if (recent.length > 200) recent.shift();
};

const dataDir = process.env.DATA_DIR || "./data";
const ffmpegPath = process.env.FFMPEG_PATH || "ffmpeg";
const alarmPort = Number(process.env.ALARM_PORT || 15002);

// HomeKit pairing keys live in this folder: keep it, or every camera must be re-added in the Home app.
hap.HAPStorage.setCustomStoragePath(dataDir);

// First start only: CAMERAS_FILE (used when testing on a PC) can supply the starting cameras.
let seed = [];
try {
  if (process.env.CAMERAS_FILE) seed = JSON.parse(readFileSync(process.env.CAMERAS_FILE, "utf8"));
} catch (e) {
  log("warning", `could not read CAMERAS_FILE: ${e.message}`);
}

// Motion smoothing defaults in seconds; each camera can override them on the Cameras page.
const num = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== "" ? Number(v) : d);
const smoothing = { hold: num(process.env.MOTION_HOLD, 10), min: num(process.env.MOTION_MIN, 5), max: num(process.env.MOTION_MAX, 120) };
const registry = new CameraRegistry([], log, smoothing);
const manager = new CameraManager({
  store: new CameraStore(dataDir),
  registry,
  makeHomeKit: (cam) => createHomeKitCamera({ camera: cam, ffmpegPath, log }),
  log,
  seed,
});
manager.start();
if (process.env.CONFIG_DIR) importCameras(manager, process.env.CONFIG_DIR, log);
log("info", `${manager.cameras.length} camera(s) configured`);

watchHaMotion({ registry, token: process.env.SUPERVISOR_TOKEN, log });

const alarmServer = createAlarmServer({ port: alarmPort, onAlarm: (a) => registry.handleAlarm(a), log });

const started = Date.now();
const webServer = createWebServer({
  manager,
  port: Number(process.env.WEB_PORT || 8099),
  host: process.env.WEB_HOST || "127.0.0.1",
  allow: process.env.INGRESS_ALLOW ? process.env.INGRESS_ALLOW.split(",") : null,
  info: () => ({ version: VERSION, smoothing, alarmPort, logLevel: process.env.LOG_LEVEL || "info", ffmpeg: ffmpegPath, dataDir, uptime: (Date.now() - started) / 1000 }),
  logs: () => recent,
  log,
  ffmpegPath,
});

let closing = false;
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, async () => {
    if (closing) return;
    closing = true;
    log("info", `${sig}: shutting down`);
    alarmServer.close();
    webServer.close();
    await Promise.allSettled([...manager.hk.values()].map((h) => h.shutdown()));
    process.exit(0);
  });
}
