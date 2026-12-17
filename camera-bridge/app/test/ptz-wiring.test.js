import test from "node:test";
import assert from "node:assert/strict";
import hap from "hap-nodejs";
import http from "node:http";
import { validateCamera } from "../src/store.js";
import { CameraManager } from "../src/manager.js";
import { CameraRegistry } from "../src/cameras.js";
import { addPtzServices } from "../src/ptz-homekit.js";
import { createWebServer } from "../src/web.js";

const base = { name: "Front", rtsp_url: "rtsp://x/1" };
const P = { host: "10.1.1.90", user: "dhna", password: "secret", channel: 2 };

test("PTZ settings: validated, tidied, and absent when no address is given", () => {
  assert.equal(validateCamera({ ...base, ptz: { ...P, host: "" } }).ptz, undefined);
  assert.equal(validateCamera({ ...base, ptz: null }).ptz, undefined);
  const c = validateCamera({ ...base, ptz: { ...P, host: " 10.1.1.90 ", channel: "2", presets: "Gate=1, Coop = 2" } });
  assert.deepEqual(c.ptz, { host: "10.1.1.90", user: "dhna", password: "secret", channel: 2, presets: [{ name: "Gate", number: 1 }, { name: "Coop", number: 2 }], buttons: true, tilt: true });
  assert.equal(validateCamera({ ...base, ptz: { ...P, buttons: false, tilt: false, port: 8080 } }).ptz.port, 8080);
  // saved form (array) is accepted again
  assert.deepEqual(validateCamera({ ...base, ptz: c.ptz }).ptz.presets.length, 2);
  assert.throws(() => validateCamera({ ...base, ptz: { ...P, password: "" } }), /PTZ password/);
  assert.throws(() => validateCamera({ ...base, ptz: { ...P, user: "" } }), /PTZ user/);
  assert.throws(() => validateCamera({ ...base, ptz: { ...P, host: "bad host!" } }), /PTZ address/);
  assert.throws(() => validateCamera({ ...base, ptz: { ...P, channel: 99 } }), /channel/);
  assert.throws(() => validateCamera({ ...base, ptz: { ...P, presets: "Gate" } }), /Gate=1/);
  assert.throws(() => validateCamera({ ...base, ptz: { ...P, presets: "Gate=300" } }), /1 to 255/);
  assert.throws(() => validateCamera({ ...base, ptz: { ...P, presets: Array.from({ length: 13 }, (_, i) => `P${i}=${i + 1}`).join(",") } }), /At most 12/);
});

function managerWith() {
  const made = [];
  const fakePtz = (cam) => {
    const p = { cam, calls: [], closed: 0, async start(d, s) { this.calls.push(["start", d, s]); }, async stop() { this.calls.push(["stop"]); }, async nudge(d, ms) { this.calls.push(["nudge", d, ms]); }, async gotoPreset(n) { this.calls.push(["goto", n]); }, async setPreset(n) { this.calls.push(["set", n]); }, async close() { this.closed++; } };
    made.push(p);
    return p;
  };
  const seen = [];
  const mgr = new CameraManager({
    store: { load: () => [], save: () => {} },
    registry: new CameraRegistry([], () => {}),
    makePtz: (cam) => (cam.ptz ? fakePtz(cam) : null),
    makeHomeKit: (cam, source, ptz) => { seen.push([cam.name, !!ptz]); return { publish() {}, setMotion() {}, shutdown: async () => {}, destroy: async () => {}, status: () => ({}) }; },
    log: () => {},
  });
  return { mgr, made, seen };
}

test("manager: PTZ is created, passed to HomeKit, closed on change, and never shows the password", async () => {
  const { mgr, made, seen } = managerWith();
  mgr.add({ ...base, ptz: { ...P, presets: "Gate=1" } });
  mgr.add({ name: "Plain", rtsp_url: "rtsp://x/2" });
  assert.deepEqual(seen, [["Front", true], ["Plain", false]]);
  const view = mgr.state().cameras[0];
  assert.equal(JSON.stringify(view).includes("secret"), false);
  assert.deepEqual([view.ptz.host, view.ptz.user, view.ptz.channel, view.ptz.hasPassword, view.ptz.presetText], ["10.1.1.90", "dhna", 2, true, "Gate=1"]);
  assert.equal(mgr.state().cameras[1].ptz, null);

  // Edit with a blank password keeps the saved one; the old PTZ link is closed and replaced.
  await mgr.update("Front", { ptz: { host: "10.1.1.90", user: "dhna", password: "", channel: "2", presets: "Gate=1, Coop=2" } });
  assert.equal(made[0].closed, 1);
  assert.equal(made.length, 2);
  assert.equal(made[1].cam.ptz.password, "secret");
  assert.equal(made[1].cam.ptz.presets.length, 2);
  // A new password replaces it.
  await mgr.update("Front", { ptz: { host: "10.1.1.90", user: "dhna", password: "other", channel: "2" } });
  assert.equal(made[2].cam.ptz.password, "other");
  // Clearing the address removes PTZ.
  await mgr.update("Front", { ptz: null });
  assert.equal(made[2].closed, 1);
  assert.equal(mgr.state().cameras[0].ptz, null);
  await assert.rejects(() => mgr.ptzCommand("Front", { action: "stop" }), /no PTZ/);
  // An edit that does not mention PTZ leaves it alone.
  await mgr.update("Plain", { ha_name: "x" });
  assert.equal(made.length, 3);
});

test("manager: PTZ commands reach the camera, and removing the camera closes the link", async () => {
  const { mgr, made } = managerWith();
  mgr.add({ ...base, ptz: P });
  const p = made[0];
  await mgr.ptzCommand("Front", { action: "move", direction: "left", speed: 5 });
  await mgr.ptzCommand("Front", { action: "stop" });
  await mgr.ptzCommand("Front", { action: "nudge", direction: "up", ms: 300 });
  await mgr.ptzCommand("Front", { action: "preset", number: 3 });
  await mgr.ptzCommand("Front", { action: "save-preset", number: 4 });
  assert.deepEqual(p.calls, [["start", "left", 5], ["stop"], ["nudge", "up", 300], ["goto", 3], ["set", 4]]);
  await assert.rejects(() => mgr.ptzCommand("Front", { action: "dance" }), /Unknown PTZ action/);
  await assert.rejects(() => mgr.ptzCommand("Nope", { action: "stop" }), /No camera called/);
  await mgr.remove("Front");
  assert.equal(p.closed, 1);
});

test("HomeKit: preset and move buttons run the move and flip back; tilt angles nudge then return to zero", async () => {
  const { Characteristic } = hap;
  const services = [];
  const calls = [];
  const ptz = {
    async gotoPreset(n) { calls.push(["goto", n]); },
    async nudge(d, ms) { calls.push(["nudge", d, ms]); },
  };
  const logs = [];
  const what = addPtzServices({
    accessory: { addService: (s) => services.push(s) },
    camera: { name: "Front", ptz: { buttons: true, tilt: true, presets: [{ name: "Gate", number: 1 }, { name: "Coop", number: 2 }] } },
    ptz, log: (l, m) => logs.push([l, m]),
  });
  assert.match(what, /2 preset button\(s\) and 6 move buttons/);
  assert.match(what, /experimental/);
  const names = services.map((s) => s.displayName);
  assert.deepEqual(names, ["Gate", "Coop", "Look left", "Look right", "Look up", "Look down", "Zoom in", "Zoom out", "Front PTZ"]);
  const subtypes = new Set(services.map((s) => s.subtype));
  assert.equal(subtypes.size, services.length, "unique subtypes");

  await services[1].getCharacteristic(Characteristic.On).handleSetRequest(true);
  await services[2].getCharacteristic(Characteristic.On).handleSetRequest(true);
  await services[0].getCharacteristic(Characteristic.On).handleSetRequest(false); // switching "off" does nothing
  assert.deepEqual(calls, [["goto", 2], ["nudge", "left", 600]]);

  const tilt = services.at(-1);
  const target = tilt.getCharacteristic(Characteristic.TargetHorizontalTiltAngle);
  await target.handleSetRequest(40);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls.at(-1), ["nudge", "right", 600]);
  assert.equal(target.value, 0, "slider returns to the middle");
  await tilt.getCharacteristic(Characteristic.TargetVerticalTiltAngle).handleSetRequest(-30);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(calls.at(-1), ["nudge", "down", 450]);
  const n = calls.length;
  await target.handleSetRequest(2); // too small to count
  assert.equal(calls.length, n);
});

test("HomeKit: buttons can be turned off, and a failed move is reported to HomeKit", async () => {
  const { Characteristic } = hap;
  const services = [];
  const logs = [];
  const bad = { nudge: async () => { throw new Error("cannot reach 10.1.1.90:80"); }, gotoPreset: async () => {} };
  addPtzServices({ accessory: { addService: (s) => services.push(s) }, camera: { name: "Front", ptz: { buttons: true, tilt: false, presets: [] } }, ptz: bad, log: (l, m) => logs.push(m) });
  assert.equal(services.length, 6);
  await assert.rejects(() => services[0].getCharacteristic(Characteristic.On).handleSetRequest(true));
  assert.ok(logs.some((m) => /cannot reach/.test(m)));
  const none = [];
  assert.equal(addPtzServices({ accessory: { addService: (s) => none.push(s) }, camera: { name: "F", ptz: { buttons: false, tilt: false, presets: [] } }, ptz: bad, log: () => {} }), "");
  assert.equal(none.length, 0);
});

test("web: POST /ptz reaches the manager; the Add to Home Assistant route answers (route bug fixed)", async () => {
  const seen = [];
  const manager = { state: () => ({ cameras: [] }), ptzCommand: async (n, b) => { seen.push([n, b]); return { ok: true }; } };
  const server = createWebServer({ manager, port: 0, info: () => ({}), logs: () => [], log: () => {}, addToHomeAssistant: async (n) => ({ entity_id: `camera.${n}`, already: false }) });
  await new Promise((r) => server.on("listening", r));
  const port = server.address().port;
  const post = (path, body, type = "application/json") => new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method: "POST", headers: { "Content-Type": type } }, (res) => {
      let t = "";
      res.on("data", (c) => (t += c));
      res.on("end", () => resolve([res.statusCode, JSON.parse(t)]));
    });
    req.on("error", reject);
    req.end(JSON.stringify(body));
  });
  assert.deepEqual(await post("/api/cameras/Front/ptz", { action: "move", direction: "left" }), [200, { ok: true }]);
  assert.deepEqual(seen, [["Front", { action: "move", direction: "left" }]]);
  assert.equal((await post("/api/cameras/Front/ptz", {}, "text/plain"))[0], 415, "needs JSON");
  assert.deepEqual(await post("/api/cameras/Cat%20feeder/add-to-home-assistant", {}), [200, { entity_id: "camera.Cat feeder", already: false }]);
  server.close();
});
