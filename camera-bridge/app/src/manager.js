// Adds, edits and removes cameras while the app is running, and reports their status.
import { maskUrl, validateCamera } from "./store.js";
import { qrSvg } from "./qr.js";

export class CameraManager {
  /** makeHomeKit(camera) must return { publish, setMotion, shutdown, destroy, status } */
  constructor({ store, registry, makeHomeKit, log, seed = [] }) {
    this.store = store;
    this.registry = registry;
    this.make = makeHomeKit;
    this.log = log;
    this.cameras = store.load(seed);
    this.hk = new Map();
    registry.on("motion", (cam, active) => this.hk.get(cam.name)?.setMotion(active));
  }

  /** Publish every saved camera. Call once at startup. */
  start() {
    for (const cam of this.cameras) this.#up(cam);
  }

  #up(cam) {
    this.registry.add(cam);
    const hk = this.make(cam);
    hk.publish();
    this.hk.set(cam.name, hk);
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
    if (patch && "ha_entity" in patch && !patch.ha_entity) delete merged.ha_entity;
    for (const k of ["hold_seconds", "min_seconds", "max_seconds"]) {
      if (patch && k in patch && (patch[k] === "" || patch[k] === null)) delete merged[k]; // blank = back to the default
    }
    const cam = validateCamera(merged, this.cameras.filter((c) => c !== old).map((c) => c.name));
    await this.hk.get(name)?.shutdown(); // stops it, but keeps its pairing
    this.cameras[this.cameras.indexOf(old)] = cam;
    this.registry.update(name, cam);
    const hk = this.make(cam);
    hk.publish();
    this.hk.set(name, hk);
    this.store.save(this.cameras);
    this.log("info", `${name}: settings changed`);
    return this.#view(cam);
  }

  async remove(name) {
    const cam = this.#find(name);
    await this.hk.get(name)?.destroy(); // also forgets its HomeKit pairing
    this.hk.delete(name);
    this.registry.remove(name);
    this.cameras = this.cameras.filter((c) => c !== cam);
    this.store.save(this.cameras);
    this.log("info", `${name}: removed`);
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
      alarm_id: cam.alarm_id ?? "",
      ha_entity: cam.ha_entity ?? "",
      hold_seconds: cam.hold_seconds ?? "",
      min_seconds: cam.min_seconds ?? "",
      max_seconds: cam.max_seconds ?? "",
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
      unknownAlarms: [...this.registry.unknown.values()].sort((a, b) => b.last - a.last),
    };
  }
}
