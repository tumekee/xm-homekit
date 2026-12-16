// Keeps the motion state of each configured camera and tells listeners when it changes.
// The HomeKit side subscribes to "motion" events (camera, active).
import { EventEmitter } from "node:events";

const MAX_MOTION_MS = 120_000; // safety: clear motion if a "Stop" never arrives

export class CameraRegistry extends EventEmitter {
  constructor(cameras, log) {
    super();
    this.log = log;
    this.cameras = [];
    this.unknown = new Map(); // alarm id -> { id, from, count, last }
    cameras.forEach((c) => this.add(c));
  }

  add(cam) {
    this.cameras.push({ ...cam, motion: false, timer: null, lastAlarm: null });
  }

  remove(name) {
    const i = this.cameras.findIndex((c) => c.name === name);
    if (i < 0) return;
    clearTimeout(this.cameras[i].timer);
    this.cameras.splice(i, 1);
  }

  update(name, cam) {
    const c = this.cameras.find((x) => x.name === name);
    if (!c) return;
    for (const k of ["alarm_id", "ha_entity", "rtsp_url", "live_url", "pin"]) delete c[k];
    Object.assign(c, cam);
  }

  /** Handle one alarm from the TCP listener. */
  handleAlarm({ id, channel, status, event, from }) {
    // A camera's alarm_id is either the device ("SERIAL") or one NVR channel ("SERIAL#2").
    const key = channel === undefined ? id : `${id}#${channel}`;
    const cam = this.cameras.find((c) => c.alarm_id && (c.alarm_id === key || c.alarm_id === id));
    if (!cam) {
      const u = this.unknown.get(key);
      this.unknown.set(key, { id: key, from, count: (u?.count ?? 0) + 1, last: Date.now() });
      if (!u) this.log("info", `alarm from unconfigured device "${key}" (${from}); add alarm_id: ${key} to a camera to use it`);
      return;
    }
    cam.lastAlarm = Date.now();
    this.setMotion(cam.name, status === "Start", event);
  }

  setMotion(name, active, reason = "") {
    const cam = this.cameras.find((c) => c.name === name);
    if (!cam) return;
    clearTimeout(cam.timer);
    cam.timer = null;
    if (active) {
      cam.timer = setTimeout(() => this.setMotion(name, false, "timeout"), MAX_MOTION_MS);
      cam.timer.unref?.();
    }
    if (cam.motion === active) return; // repeated Start/Stop: nothing changed
    cam.motion = active;
    this.log("info", `${cam.name}: motion ${active ? "START" : "stop"}${reason ? ` (${reason})` : ""}`);
    this.emit("motion", cam, active);
  }
}
