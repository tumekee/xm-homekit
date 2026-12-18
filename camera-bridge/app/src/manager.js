// Adds, edits and removes cameras while the app is running, and reports their status.
import { maskUrl, validateCamera } from "./store.js";
import { qrSvg } from "./qr.js";

export class CameraManager {
  /**
   * makeHomeKit(camera, source) must return { publish, setMotion, shutdown, destroy, status }.
   * makeSource(camera) may return a started-on-demand source (fast start / picture motion) or null.
   */
  constructor({ store, registry, makeHomeKit, makeSource = () => null, makePtz = () => null, triggerInfo = () => null, log, seed = [], onAdded = () => {}, onUpdated = () => {}, onRemoved = () => {} }) {
    this.makePtz = makePtz; // makePtz(camera) returns pan/tilt/zoom control (see ptz.js) or null
    this.ptzs = new Map();
    this.onUpdated = onUpdated;
    this.onAdded = onAdded; // called after a camera is added or removed while running (not at startup)
    this.onRemoved = onRemoved;
    this.store = store;
    this.registry = registry;
    this.make = makeHomeKit;
    this.makeSource = makeSource;
    this.sources = new Map();
    this.log = log;
    this.triggerInfo = triggerInfo; // triggerInfo(entity id) returns { name, state } or null (see ha-motion.js)
    this.cameras = store.load(seed);
    // Versions before 0.10 had one "Home Assistant motion sensor" per camera: it becomes a motion trigger.
    let converted = false;
    for (const cam of this.cameras) {
      if (!cam.ha_entity) continue;
      cam.motion_triggers = [...new Set([...(cam.motion_triggers ?? []), cam.ha_entity])];
      delete cam.ha_entity;
      converted = true;
    }
    if (converted) store.save(this.cameras);
    this.hk = new Map();
    registry.on("motion", (cam, active) => this.hk.get(cam.name)?.setMotion(active));
  }

  /** Publish every saved camera. Call once at startup. */
  start() {
    for (const cam of this.cameras) this.#up(cam);
  }

  #up(cam) {
    this.registry.add(cam);
    const source = this.makeSource(cam);
    if (source) {
      source.start();
      this.sources.set(cam.name, source);
    }
    const ptz = this.makePtz(cam);
    if (ptz) this.ptzs.set(cam.name, ptz);
    const hk = this.make(cam, source, ptz);
    hk.publish();
    this.hk.set(cam.name, hk);
  }

  #down(name) {
    this.sources.get(name)?.stop();
    this.sources.delete(name);
    this.ptzs.get(name)?.close().catch(() => {}); // stops any move and logs out
    this.ptzs.delete(name);
  }

  /** Pan / tilt / zoom a camera: { action: "move" | "stop" | "nudge" | "preset" | "save-preset", ... }. */
  async ptzCommand(name, body = {}) {
    this.#find(name);
    const ptz = this.ptzs.get(name);
    if (!ptz) throw new Error("This camera has no PTZ set up. Press Edit and fill in the PTZ section.");
    switch (body.action) {
      case "move": await ptz.start(body.direction, body.speed); break;
      case "stop": await ptz.stop(); break;
      case "nudge": await ptz.nudge(body.direction, Number(body.ms) || 500, body.speed); break;
      case "preset": await ptz.gotoPreset(body.number); break;
      case "save-preset": await ptz.setPreset(body.number); break;
      default: throw new Error("Unknown PTZ action.");
    }
    return { ok: true };
  }

  #find(name) {
    const cam = this.cameras.find((c) => c.name === name);
    if (!cam) throw new Error(`No camera called "${name}".`);
    return cam;
  }

  add(raw) {
    const cam = validateCamera(raw, this.cameras.map((c) => c.name));
    this.cameras.push(cam);
    this.store.save(this.cameras);
    this.#up(cam);
    this.log("info", `${cam.name}: added`);
    this.onAdded(cam.name);
    return this.#view(cam);
  }

  /** Edit a camera. The name cannot change (that would be a new HomeKit device). Blank addresses keep the old one. */
  async update(name, patch) {
    const old = this.#find(name);
    const merged = {
      ...old,
      ...Object.fromEntries(Object.entries(patch ?? {}).filter(([k, v]) => k !== "name" && !(["rtsp_url", "live_url"].includes(k) && !v))),
    };
    if (patch && "alarm_id" in patch && !patch.alarm_id) delete merged.alarm_id;
    if (patch && "pin" in patch && !patch.pin) delete merged.pin;
    if (patch && "motion_triggers" in patch && !String(patch.motion_triggers ?? "").trim()) delete merged.motion_triggers;
    if (patch && "ha_name" in patch && !patch.ha_name) delete merged.ha_name;
    for (const k of ["hold_seconds", "min_seconds", "max_seconds", "motion_sensitivity"]) {
      if (patch && k in patch && (patch[k] === "" || patch[k] === null)) delete merged[k]; // blank = back to the default
    }
    for (const k of ["fast_start", "video_motion"]) {
      if (patch && k in patch && !patch[k]) delete merged[k]; // unticked = off
    }
    if (patch && "ptz" in patch) {
      if (!patch.ptz?.host) delete merged.ptz; // blank address = no PTZ
      else if (!patch.ptz.password && old.ptz) merged.ptz = { ...patch.ptz, password: old.ptz.password }; // blank = keep the saved password
    }
    const cam = validateCamera(merged, this.cameras.filter((c) => c !== old).map((c) => c.name));
    await this.hk.get(name)?.shutdown(); // stops it, but keeps its pairing
    this.#down(name);
    this.cameras[this.cameras.indexOf(old)] = cam;
    this.registry.update(name, cam);
    const source = this.makeSource(cam);
    if (source) {
      source.start();
      this.sources.set(name, source);
    }
    const ptz = this.makePtz(cam);
    if (ptz) this.ptzs.set(name, ptz);
    const hk = this.make(cam, source, ptz);
    hk.publish();
    this.hk.set(name, hk);
    this.store.save(this.cameras);
    this.log("info", `${name}: settings changed`);
    this.onUpdated(name);
    return this.#view(cam);
  }

  async remove(name) {
    const cam = this.#find(name);
    await this.hk.get(name)?.destroy(); // also forgets its HomeKit pairing
    this.#down(name);
    this.hk.delete(name);
    this.registry.remove(name);
    this.cameras = this.cameras.filter((c) => c !== cam);
    this.store.save(this.cameras);
    this.log("info", `${name}: removed`);
    this.onRemoved(name);
  }

  /**
   * A camera saved with an old Alarm ID: the alarm integration now has sensor(s) for that ID, so they
   * become motion triggers and the Alarm ID is dropped. HomeKit is not restarted for this.
   */
  adoptAlarmSensors(name, entityIds) {
    const cam = this.#find(name);
    if (!cam.alarm_id) return;
    const was = cam.alarm_id;
    cam.motion_triggers = [...new Set([...(cam.motion_triggers ?? []), ...entityIds])].slice(0, 16);
    delete cam.alarm_id;
    this.store.save(this.cameras);
    this.registry.update(name, cam);
    this.log("info", `${name}: Alarm ID ${was} is now motion trigger ${entityIds.join(", ")}`);
  }

  /** The name a camera has on the Home Assistant dashboard: its own setting, else the camera's name. */
  displayName(name) {
    const cam = this.#find(name);
    return cam.ha_name || cam.name;
  }

  /** The stream address to show a camera on the web page (never sent to the browser). */
  viewUrl(name) {
    const cam = this.#find(name);
    return cam.live_url || cam.rtsp_url;
  }

  /** The HomeKit pairing QR code for a camera, as SVG. */
  qr(name) {
    this.#find(name);
    const uri = this.hk.get(name)?.setupURI?.();
    if (!uri) throw new Error("No pairing code available yet.");
    return qrSvg(uri);
  }

  /** Pretend the camera sent a motion alarm, to check the whole chain (Home app notification, recording). */
  testMotion(name, ms = 12_000) {
    this.#find(name);
    this.registry.setMotion(name, true, "test from web page");
    const t = setTimeout(() => this.registry.setMotion(name, false, "test from web page"), ms);
    t.unref?.();
  }

  #view(cam) {
    const live = this.registry.cameras.find((c) => c.name === cam.name);
    const st = this.hk.get(cam.name)?.status?.() ?? {};
    return {
      name: cam.name,
      alarm_id: cam.alarm_id ?? "", // only set while an old Alarm ID still waits for its sensor
      motion_triggers: cam.motion_triggers ?? [],
      triggers: (cam.motion_triggers ?? []).map((id) => ({ id, ...(this.triggerInfo(id) ?? { name: "", state: "not found" }) })),
      ha_name: cam.ha_name ?? "",
      hold_seconds: cam.hold_seconds ?? "",
      min_seconds: cam.min_seconds ?? "",
      max_seconds: cam.max_seconds ?? "",
      fast_start: !!cam.fast_start,
      video_motion: !!cam.video_motion,
      motion_sensitivity: cam.motion_sensitivity ?? "",
      source: this.sources.get(cam.name)?.connected ?? null,
      // Never includes the password: the form shows "saved" and a blank box keeps it.
      ptz: cam.ptz
        ? { host: cam.ptz.host, port: cam.ptz.port ?? "", user: cam.ptz.user, channel: cam.ptz.channel, presets: cam.ptz.presets, presetText: cam.ptz.presets.map((p) => `${p.name}=${p.number}`).join(", "), buttons: !!cam.ptz.buttons, tilt: !!cam.ptz.tilt, hasPassword: !!cam.ptz.password }
        : null,
      smoothing: live ? Object.fromEntries(Object.entries(this.registry.smoothing(live)).map(([k, v]) => [k, v / 1000])) : null,
      rtsp_url: maskUrl(cam.rtsp_url),
      live_url: maskUrl(cam.live_url),
      pin: cam.pin ?? "031-45-154",
      motion: !!live?.motion,
      lastAlarm: live?.lastAlarm ?? null,
      paired: !!st.paired,
      recording: !!st.recording,
      liveViews: st.liveViews ?? 0,
    };
  }

  state() {
    return {
      cameras: this.cameras.map((c) => this.#view(c)),
    };
  }
}
