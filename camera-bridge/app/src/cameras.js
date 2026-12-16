// Keeps the motion state of each configured camera and tells listeners when it changes.
// The HomeKit side will subscribe to "motion" events (camera, active).
import { EventEmitter } from "node:events";

const MAX_MOTION_MS = 120_000; // safety: clear motion if a "Stop" never arrives

export class CameraRegistry extends EventEmitter {
  constructor(cameras, log) {
    super();
    this.log = log;
    this.cameras = cameras.map((c) => ({ ...c, motion: false, timer: null }));
    this.unknownSeen = new Set();
  }

  /** Handle one alarm from the TCP listener. */
  handleAlarm({ id, status, event, from }) {
    const cam = this.cameras.find((c) => c.alarm_id && c.alarm_id === id);
    if (!cam) {
      if (!this.unknownSeen.has(id)) {
        this.unknownSeen.add(id);
        this.log("info", `alarm from unconfigured device "${id}" (${from}); add alarm_id: ${id} to a camera to use it`);
      }
      return;
    }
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
