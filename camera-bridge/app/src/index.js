import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { createFeedServer } from "./feed.js";
import { addMjpegCamera, removeMjpegCamera } from "./ha-camera.js";
import hap from "hap-nodejs";
import { CameraRegistry } from "./cameras.js";
import { CameraManager } from "./manager.js";
import { CameraStore } from "./store.js";
import { importCameras } from "./import.js";
import { watchHaMotion } from "./ha-motion.js";
import { createHomeKitCamera } from "./homekit.js";
import { CameraSource } from "./source.js";
import { XmPtz } from "./ptz.js";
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
let haWatch = null; // link to Home Assistant's sensors (set below, after the manager exists)
let haSyncReady = false; // set once the dashboard feed exists (cameras imported at startup are synced then)
const manager = new CameraManager({
  onAdded: (name) => haSyncReady && queueHa(`${name}: could not add to Home Assistant automatically`, () => addToHa(name)),
  onUpdated: (name) => haSyncReady && queueHa(`${name}: could not update in Home Assistant`, () => addToHa(name)),
  onRemoved: (name) => haSyncReady && queueHa(`${name}: could not remove from Home Assistant`, () => removeFromHa(name)),
  store: new CameraStore(dataDir),
  registry,
  triggerInfo: (id) => haWatch?.info(id) ?? null,
  makeHomeKit: (cam, source, ptz) => createHomeKitCamera({ camera: cam, ffmpegPath, log, source, ptz }),
  // Pan / tilt / zoom, for cameras that have a PTZ address saved (logs in only when first used).
  makePtz: (cam) =>
    cam.ptz
      ? new XmPtz({ host: cam.ptz.host, port: cam.ptz.port, user: cam.ptz.user, password: cam.ptz.password, channel: cam.ptz.channel, log: (l, m) => log(l, `${cam.name}: PTZ: ${m}`) })
      : null,
  // One always-on connection for cameras that use fast start and/or picture motion.
  makeSource: (cam) =>
    cam.fast_start || cam.video_motion
      ? new CameraSource({
          name: cam.name,
          url: cam.live_url || cam.rtsp_url,
          fast: cam.fast_start,
          motion: cam.video_motion,
          sensitivity: cam.motion_sensitivity,
          onMotion: (on) => registry.setMotion(cam.name, on, "picture", { level: true, source: "picture" }),
          ffmpegPath,
          log,
        })
      : null,
  log,
  seed,
});
manager.start();
if (process.env.CONFIG_DIR) importCameras(manager, process.env.CONFIG_DIR, log);
log("info", `${manager.cameras.length} camera(s) configured`);

// Motion triggers: Home Assistant sensors, including the camera alarms the "Chinese Camera Alarms" integration receives.
haWatch = watchHaMotion({
  registry,
  token: process.env.SUPERVISOR_TOKEN,
  url: process.env.HA_WEBSOCKET || undefined,
  log,
  onAlarmSensors: (name, ids) => manager.adoptAlarmSensors(name, ids),
});

// Dashboard pictures: a loopback-only server whose addresses carry this secret token (made once, then kept).
const feedPort = Number(process.env.FEED_PORT || 8100);
const tokenFile = join(dataDir, "feed-token");
let feedToken;
try {
  feedToken = readFileSync(tokenFile, "utf8").trim();
} catch {
  feedToken = "";
}
if (!/^[0-9a-f]{48}$/.test(feedToken)) {
  feedToken = randomBytes(24).toString("hex");
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(tokenFile, feedToken, { mode: 0o600 });
}
const feedServer = createFeedServer({ manager, token: feedToken, port: feedPort, host: process.env.FEED_HOST || "127.0.0.1", ffmpegPath, log });

// Every camera also appears in Home Assistant (MJPEG IP Camera integration), added and removed automatically.
const autoAddToHa = process.env.DASHBOARD_AUTO_ADD !== "false";
const feedAddr = (name, ext) => `http://127.0.0.1:${feedPort}/cam/${encodeURIComponent(name)}.${ext}?token=${feedToken}`;
// Which Home Assistant entry belongs to which camera (so a custom dashboard name can be found again).
const entriesFile = join(dataDir, "ha-entries.json");
let haEntries = {};
try {
  haEntries = JSON.parse(readFileSync(entriesFile, "utf8"));
} catch {
  haEntries = {};
}
const saveHaEntries = () => {
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(entriesFile, JSON.stringify(haEntries, null, 2), { mode: 0o600 });
};
async function addToHa(name) {
  const displayName = manager.displayName(name); // throws if there is no such camera
  try {
    const r = await addMjpegCamera({ name, displayName, knownEntryId: haEntries[name], mjpegUrl: feedAddr(name, "mjpg"), stillUrl: feedAddr(name, "jpg"), token: process.env.SUPERVISOR_TOKEN });
    if (r.entry_id && haEntries[name] !== r.entry_id) {
      haEntries[name] = r.entry_id;
      saveHaEntries();
    }
    log("info", `${name}: ${r.already ? "already in Home Assistant" : "added to Home Assistant"} as ${r.entity_id}`);
    if (r.note) log("warning", `${name}: ${r.note}`);
    return r;
  } catch (e) {
    log("warning", `${name}: not added to Home Assistant: ${e.message}`);
    throw e;
  }
}
async function removeFromHa(name) {
  const removed = await removeMjpegCamera({ name, knownEntryId: haEntries[name], mjpegUrl: feedAddr(name, "mjpg"), token: process.env.SUPERVISOR_TOKEN });
  delete haEntries[name];
  saveHaEntries();
  if (removed) log("info", `${name}: removed from Home Assistant`);
}
let haChain = Promise.resolve(); // one Home Assistant change at a time
function queueHa(what, fn) {
  if (!autoAddToHa) return;
  haChain = haChain.then(fn).catch((e) => log("warning", `${what}: ${e.message}`));
}
haSyncReady = true;
if (autoAddToHa) {
  // Home Assistant may still be starting: wait a little, then make sure every camera is there.
  const t = setTimeout(() => manager.cameras.forEach((c) => queueHa(`${c.name}: could not add to Home Assistant automatically`, () => addToHa(c.name))), 20_000);
  t.unref?.();
}

const started = Date.now();
const webServer = createWebServer({
  manager,
  port: Number(process.env.WEB_PORT || 8099),
  host: process.env.WEB_HOST || "127.0.0.1",
  allow: process.env.INGRESS_ALLOW ? process.env.INGRESS_ALLOW.split(",") : null,
  info: () => ({ version: VERSION, smoothing, feed: { port: feedPort, token: feedToken }, haConnected: haWatch.connected(), logLevel: process.env.LOG_LEVEL || "info", ffmpeg: ffmpegPath, dataDir, uptime: (Date.now() - started) / 1000 }),
  logs: () => recent,
  log,
  ffmpegPath,
  addToHomeAssistant: addToHa,
  sensors: () => haWatch.sensors(),
});

let closing = false;
for (const sig of ["SIGTERM", "SIGINT"]) {
  process.on(sig, async () => {
    if (closing) return;
    closing = true;
    log("info", `${sig}: shutting down`);
    haWatch.stop();
    webServer.close();
    feedServer.close();
    manager.sources.forEach((s) => s.stop());
    await Promise.allSettled([...manager.ptzs.values()].map((p) => p.close())); // stop any move, log out
    await Promise.allSettled([...manager.hk.values()].map((h) => h.shutdown()));
    process.exit(0);
  });
}
