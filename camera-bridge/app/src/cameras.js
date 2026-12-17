// Keeps the motion state of each configured camera and tells listeners when it changes.
// The HomeKit side subscribes to "motion" events (camera, active).
//
// Cameras' alarms flicker (on, off, on, off), and a recording per flicker is useless, so the raw
// signal is smoothed before it becomes HomeKit motion:
//   hold  - motion stays on this long after the last "on" (merges flicker into one event)
//   min   - once motion starts it stays on at least this long
//   max   - one motion event is cut after this long (a lost "stop" can never leave it stuck on)
import { EventEmitter } from "node:events";

export const DEFAULT_SMOOTHING = { hold: 0, min: 0, max: 120 }; // seconds; the app passes its own defaults

export class CameraRegistry extends EventEmitter {
  constructor(cameras, log, defaults = DEFAULT_SMOOTHING) {
    super();
    this.log = log;
    this.defaults = defaults;
    this.cameras = [];
    this.unknown = new Map(); // alarm id -> { id, from, count, last }
    cameras.forEach((c) => this.add(c));
  }

  add(cam) {
    this.cameras.push({ ...cam, motion: false, lastAlarm: null, onSince: 0, offTimer: null, maxTimer: null, latched: false });
  }

  remove(name) {
    const i = this.cameras.findIndex((c) => c.name === name);
    if (i < 0) return;
    clearTimeout(this.cameras[i].offTimer);
    clearTimeout(this.cameras[i].maxTimer);
    this.cameras.splice(i, 1);
  }

  update(name, cam) {
    const c = this.cameras.find((x) => x.name === name);
    if (!c) return;
    for (const k of ["alarm_id", "ha_entity", "rtsp_url", "live_url", "pin", "hold_seconds", "min_seconds", "max_seconds", "video_motion", "fast_start", "motion_sensitivity", "ha_name"]) delete c[k];
    Object.assign(c, cam);
  }

  /** Settings in effect for one camera, in milliseconds. */
  smoothing(cam) {
    const pick = (own, dflt) => (Number.isFinite(own) ? own : dflt) * 1000;
    return {
      hold: pick(cam.hold_seconds, this.defaults.hold),
      min: pick(cam.min_seconds, this.defaults.min),
      max: pick(cam.max_seconds, this.defaults.max),
    };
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

  /**
   * Feed the raw on/off signal for a camera. `level: true` means the source reports its state over and
   * over (like a polled sensor) rather than sending events, so after a forced cut it waits for "off".
   */
  setMotion(name, raw, reason = "", { level = false } = {}) {
    const cam = this.cameras.find((c) => c.name === name);
    if (!cam) return;
    const s = this.smoothing(cam);

    if (raw) {
      clearTimeout(cam.offTimer); // flicker: cancel the pending "off"
      cam.offTimer = null;
      if (cam.latched || cam.motion) return;
      cam.onSince = Date.now();
      this.#set(cam, true, reason);
      if (s.max > 0) {
        cam.maxTimer = setTimeout(() => {
          cam.latched = level;
          this.#set(cam, false, `cut after ${s.max / 1000} s`);
        }, s.max);
        cam.maxTimer.unref?.();
      }
      return;
    }

    cam.latched = false;
    if (!cam.motion) return;
    if (cam.offTimer) return; // already counting down: a repeated "off" must not restart the hold
    const wait = Math.max(s.hold, s.min - (Date.now() - cam.onSince), 0);
    if (wait <= 0) return this.#set(cam, false, reason);
    cam.offTimer = setTimeout(() => this.#set(cam, false, reason), wait);
    cam.offTimer.unref?.();
  }

  #set(cam, active, reason) {
    clearTimeout(cam.offTimer);
    cam.offTimer = null;
    if (!active) {
      clearTimeout(cam.maxTimer);
      cam.maxTimer = null;
    }
    if (cam.motion === active) return;
    cam.motion = active;
    this.log("info", `${cam.name}: motion ${active ? "START" : "stop"}${reason ? ` (${reason})` : ""}`);
    this.emit("motion", cam, active);
  }
}
