// Camera list: saved as JSON in the add-on's data folder, checked before anything is saved.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scrub } from "./util.js";

const BAD_PINS = new Set([
  "000-00-000", "111-11-111", "222-22-222", "333-33-333", "444-44-444",
  "555-55-555", "666-66-666", "777-77-777", "888-88-888", "999-99-999",
  "123-45-678", "876-54-321",
]);

/** Show an address without its credentials: rtsp://cam/user=***... */
export const maskUrl = (u) => (u ? scrub(u) : "");

/** Presets as "Gate=1, Coop=2" (the form) or [{name, number}] (saved). */
export function parsePresets(v, err) {
  const items = Array.isArray(v) ? v : String(v ?? "").split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  if (items.length > 12) err("At most 12 presets.");
  return items.map((it) => {
    let name, number;
    if (typeof it === "object" && it) ({ name, number } = it);
    else {
      const m = String(it).match(/^(.+?)\s*[=:]\s*(\d+)$/);
      if (!m) err(`Preset "${it}" must look like Gate=1 (a name, then its preset number).`);
      [name, number] = [m[1], m[2]];
    }
    name = String(name ?? "").trim();
    number = Number(number);
    if (!name || name.length > 30 || /[\u0000-\u001f=,]/.test(name)) err("Preset names are 1 to 30 characters, without = or commas.");
    if (!Number.isInteger(number) || number < 1 || number > 255) err(`Preset number for "${name}" must be a whole number from 1 to 255.`);
    return { name, number };
  });
}

/** Optional pan/tilt/zoom settings: how to log in to the camera or NVR, and what to show in the Home app. */
export function validatePtz(raw, err) {
  if (!raw || typeof raw !== "object") return null;
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  const host = str(raw.host);
  if (!host) return null; // no address = no PTZ
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(host)) err("PTZ address must be an IP address or name, like 10.1.1.90.");
  const user = str(raw.user);
  if (!user || user.length > 40 || /[\u0000-\u001f]/.test(user)) err("PTZ user name is required (up to 40 characters).");
  const password = typeof raw.password === "string" ? raw.password : "";
  if (!password || password.length > 100 || /[\u0000-\u001f]/.test(password)) err("PTZ password is required (up to 100 characters).");
  const whole = (v, d, lo, hi, label) => {
    if (v === undefined || v === null || String(v).trim() === "") return d;
    const n = Number(v);
    if (!Number.isInteger(n) || n < lo || n > hi) err(`${label} must be a whole number from ${lo} to ${hi}.`);
    return n;
  };
  const on = (v, d) => (v === undefined ? d : v === true || v === "true" || v === "on" || v === 1);
  const ptz = {
    host, user, password,
    channel: whole(raw.channel, 0, 0, 31, "PTZ channel"),
    presets: parsePresets(raw.presets, err),
    buttons: on(raw.buttons, true),
    tilt: on(raw.tilt, true),
  };
  const port = whole(raw.port, 80, 1, 65535, "PTZ port");
  if (port !== 80) ptz.port = port;
  return ptz;
}

/** Check and clean one camera. `existing` = the other cameras' names (to refuse duplicates). */
export function validateCamera(raw, existing = []) {
  const err = (m) => {
    throw new Error(m);
  };
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  const name = str(raw?.name);
  if (!name || name.length > 60 || /[\u0000-\u001f]/.test(name)) err("Name is required (1 to 60 characters).");
  if (existing.some((n) => n.toLowerCase() === name.toLowerCase())) err(`There is already a camera called "${name}".`);

  const rtsp_url = str(raw.rtsp_url);
  if (!/^rtsps?:\/\/\S+$/i.test(rtsp_url)) err("Main stream address must start with rtsp://");
  const live_url = str(raw.live_url);
  if (live_url && !/^rtsps?:\/\/\S+$/i.test(live_url)) err("Live stream address must start with rtsp://");

  const alarm_id = str(raw.alarm_id);
  if (alarm_id.length > 100) err("Alarm ID is too long.");

  const ha_entity = str(raw.ha_entity);
  if (ha_entity && !/^[a-z_]+\.[a-z0-9_]+$/.test(ha_entity)) err("Home Assistant sensor must look like binary_sensor.front_motion");

  // Optional per-camera motion smoothing, whole seconds. Blank = use the app's defaults.
  const secs = {};
  for (const [key, label, max] of [["hold_seconds", "Hold", 600], ["min_seconds", "Minimum", 600], ["max_seconds", "Maximum", 3600]]) {
    const v = raw[key];
    if (v === undefined || v === null || String(v).trim() === "") continue;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > max) err(`${label} must be a whole number of seconds from 0 to ${max}.`);
    secs[key] = n;
  }

  const on = (v) => v === true || v === "true" || v === "on" || v === 1;
  let sensitivity;
  if (raw.motion_sensitivity !== undefined && raw.motion_sensitivity !== null && String(raw.motion_sensitivity).trim() !== "") {
    sensitivity = Number(raw.motion_sensitivity);
    if (!Number.isInteger(sensitivity) || sensitivity < 1 || sensitivity > 10) err("Picture motion sensitivity must be a whole number from 1 to 10.");
  }

  const ha_name = str(raw.ha_name);
  if (ha_name.length > 60 || /[\u0000-\u001f]/.test(ha_name)) err("Dashboard name must be 1 to 60 characters.");

  const pin = str(raw.pin);
  if (pin && (!/^\d{3}-\d{2}-\d{3}$/.test(pin) || BAD_PINS.has(pin))) err("Pairing code must look like 031-45-154 (and not be a trivial code).");

  const ptz = validatePtz(raw.ptz, err);

  const cam = { name, rtsp_url };
  if (ptz) cam.ptz = ptz;
  if (alarm_id) cam.alarm_id = alarm_id;
  if (ha_entity) cam.ha_entity = ha_entity;
  Object.assign(cam, secs);
  if (ha_name) cam.ha_name = ha_name;
  if (on(raw.fast_start)) cam.fast_start = true;
  if (on(raw.video_motion)) cam.video_motion = true;
  if (sensitivity !== undefined) cam.motion_sensitivity = sensitivity;
  if (live_url) cam.live_url = live_url;
  if (pin) cam.pin = pin;
  return cam;
}

export class CameraStore {
  constructor(dir) {
    this.dir = dir;
    this.file = join(dir, "cameras.json");
  }

  /** Saved cameras, or `seed` the first time (nothing saved yet). */
  load(seed = []) {
    if (!existsSync(this.file)) return seed;
    return JSON.parse(readFileSync(this.file, "utf8"));
  }

  save(cameras) {
    mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, JSON.stringify(cameras, null, 2), { mode: 0o600 });
    renameSync(tmp, this.file); // never leaves a half-written file
  }
}
