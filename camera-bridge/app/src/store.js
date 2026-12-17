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

  const cam = { name, rtsp_url };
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
