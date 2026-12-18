import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CameraRegistry } from "../src/cameras.js";
import { CameraStore, parseTriggers, validateCamera } from "../src/store.js";
import { CameraManager } from "../src/manager.js";
import { watchHaMotion } from "../src/ha-motion.js";
import { createWebServer } from "../src/web.js";
import { PAGE } from "../src/page.js";

const OFF = { hold: 0, min: 0, max: 120 };

/** A stand-in for Home Assistant's websocket: the test plays the server side. */
function fakeHa() {
  const sockets = [];
  class WS {
    constructor(url) {
      this.url = url;
      this.sent = [];
      this.closed = false;
      sockets.push(this);
    }
    send(text) {
      this.sent.push(JSON.parse(text));
    }
    close() {
      this.closed = true;
    }
    say(msg) {
      this.onmessage?.({ data: JSON.stringify(msg) });
    }
    /** Log in and hand over the first list of states. */
    open(states) {
      this.say({ type: "auth_required" });
      this.say({ type: "auth_ok" });
      this.say({ id: 2, type: "result", success: true, result: states });
    }
    change(entity_id, state, attributes = {}) {
      this.say({ type: "event", event: { event_type: "state_changed", data: { entity_id, new_state: state === null ? null : { entity_id, state, attributes } } } });
    }
  }
  return { WS, sockets };
}
const st = (entity_id, state, attributes = {}) => ({ entity_id, state, attributes });

function setup(cams) {
  const reg = new CameraRegistry(cams, () => {}, OFF);
  const seen = [];
  reg.on("motion", (c, a) => seen.push([c.name, a]));
  const ha = fakeHa();
  const logs = [];
  const adopted = [];
  const w = watchHaMotion({ registry: reg, token: "TOKEN", log: (l, m) => logs.push(m), WS: ha.WS, url: "ws://ha/x", intervalMs: 1e9, retryMs: 1e9, onAlarmSensors: (n, ids) => adopted.push([n, ids]) });
  return { reg, seen, ha, logs, adopted, w };
}

test("trigger lists: text or list, tidy, validated", () => {
  const err = (m) => { throw new Error(m); };
  assert.deepEqual(parseTriggers(" Binary_Sensor.A,\nbinary_sensor.b  binary_sensor.a ", err), ["binary_sensor.a", "binary_sensor.b"]);
  assert.deepEqual(parseTriggers(["input_boolean.x", "", null], err), ["input_boolean.x"]);
  assert.throws(() => parseTriggers("front motion", err), /must look like/);
  assert.throws(() => parseTriggers("binary_sensor.a/../b", err), /must look like/);
  assert.throws(() => parseTriggers(Array.from({ length: 17 }, (_, i) => `binary_sensor.s${i}`), err), /At most 16/);
  const cam = validateCamera({ name: "A", rtsp_url: "rtsp://x/1", motion_triggers: "binary_sensor.a", ha_entity: "binary_sensor.old", alarm_id: "SER" });
  assert.deepEqual(cam.motion_triggers, ["binary_sensor.a", "binary_sensor.old"]);
  assert.ok(!("ha_entity" in cam));
  assert.equal(cam.alarm_id, "SER", "an old Alarm ID is kept until its sensor is found");
});

test("logs in, subscribes before asking for states, and motion follows any trigger at once", () => {
  const { seen, ha, w } = setup([{ name: "Yard", motion_triggers: ["binary_sensor.a", "binary_sensor.b"] }, { name: "Other", motion_triggers: ["binary_sensor.z"] }]);
  const s = ha.sockets[0];
  assert.equal(s.url, "ws://ha/x");
  s.say({ type: "auth_required" });
  assert.deepEqual(s.sent[0], { type: "auth", access_token: "TOKEN" });
  s.say({ type: "auth_ok" });
  assert.deepEqual(s.sent.slice(1).map((m) => m.type), ["subscribe_events", "get_states"]);
  assert.equal(w.connected(), false);
  s.say({ id: 2, type: "result", success: true, result: [st("binary_sensor.a", "off"), st("binary_sensor.b", "off"), st("binary_sensor.z", "off")] });
  assert.equal(w.connected(), true);
  assert.deepEqual(seen, []);

  s.change("binary_sensor.a", "on");
  assert.deepEqual(seen, [["Yard", true]], "no waiting for a poll");
  s.change("binary_sensor.b", "Detected");
  s.change("binary_sensor.a", "off");
  assert.deepEqual(seen, [["Yard", true]], "still on: the other trigger is on");
  s.change("binary_sensor.b", "unavailable");
  assert.deepEqual(seen, [["Yard", true], ["Yard", false]], "an unavailable sensor counts as off");
  s.change("binary_sensor.unrelated", "on");
  assert.deepEqual(seen.length, 2);
  w.stop();
  assert.equal(s.closed, true);
});

test("a sensor that is already on when the app starts triggers motion", () => {
  const { seen, ha, w } = setup([{ name: "Yard", motion_triggers: ["binary_sensor.a"] }]);
  ha.sockets[0].open([st("binary_sensor.a", "on")]);
  assert.deepEqual(seen, [["Yard", true]]);
  w.stop();
});

test("losing Home Assistant turns the triggers off, and it reconnects", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const reg = new CameraRegistry([{ name: "Yard", motion_triggers: ["binary_sensor.a"] }], () => {}, OFF);
  const seen = [];
  reg.on("motion", (c, a) => seen.push(a));
  const ha = fakeHa();
  const logs = [];
  const w = watchHaMotion({ registry: reg, token: "T", log: (l, m) => logs.push(m), WS: ha.WS, retryMs: 5000, intervalMs: 1e9 });
  ha.sockets[0].open([st("binary_sensor.a", "on")]);
  assert.deepEqual(seen, [true]);
  ha.sockets[0].onclose();
  assert.deepEqual(seen, [true, false]);
  assert.equal(w.connected(), false);
  assert.equal(logs.filter((m) => m.includes("lost the link")).length, 1);
  t.mock.timers.tick(5000);
  assert.equal(ha.sockets.length, 2, "tried again");
  ha.sockets[1].open([st("binary_sensor.a", "on")]);
  assert.deepEqual(seen, [true, false, true]);
  // A refused connection, over and over, is only logged once.
  ha.sockets[1].onerror(); t.mock.timers.tick(5000);
  ha.sockets[2].onerror(); t.mock.timers.tick(5000);
  ha.sockets[3].onerror();
  assert.equal(logs.filter((m) => m.includes("cannot reach")).length, 1);
  w.stop();
});

test("no token: says so once and never connects", () => {
  const reg = new CameraRegistry([], () => {}, OFF);
  const ha = fakeHa();
  const logs = [];
  const w = watchHaMotion({ registry: reg, token: "", log: (l, m) => logs.push(m), WS: ha.WS });
  assert.equal(ha.sockets.length, 0);
  assert.match(logs[0], /no Home Assistant access token/);
  w.stop();
});

test("sensors and the picture are separate sources: motion ends only when both are off", () => {
  const { reg, seen, ha, w } = setup([{ name: "Yard", motion_triggers: ["binary_sensor.a"] }]);
  const s = ha.sockets[0];
  s.open([st("binary_sensor.a", "off")]);
  const picture = (on) => reg.setMotion("Yard", on, "picture", { level: true, source: "picture" });
  picture(true);
  s.change("binary_sensor.a", "on");
  picture(false);
  assert.deepEqual(seen, [["Yard", true]], "the sensor still holds it on");
  w.apply(); // the periodic re-check must not disturb anything
  s.change("binary_sensor.a", "off");
  assert.deepEqual(seen, [["Yard", true], ["Yard", false]]);
  picture(true); w.apply();
  assert.deepEqual(seen.at(-1), ["Yard", true], "the sensors being off does not cancel picture motion");
  w.stop();
});

test("removing a trigger from a camera releases its motion at the next check", () => {
  const { reg, seen, ha, w } = setup([{ name: "Yard", motion_triggers: ["binary_sensor.a"] }]);
  ha.sockets[0].open([st("binary_sensor.a", "on")]);
  reg.update("Yard", { name: "Yard" }); // edited: no triggers any more
  w.apply();
  assert.deepEqual(seen, [["Yard", true], ["Yard", false]]);
  w.stop();
});

test("sensor list for the form: camera alarms first, then motion sensors, only binary sensors", () => {
  const { ha, w } = setup([]);
  ha.sockets[0].open([
    st("binary_sensor.door", "off", { friendly_name: "Door", device_class: "door" }),
    st("binary_sensor.hall_motion", "on", { friendly_name: "Hall", device_class: "motion" }),
    st("binary_sensor.camera_alarm_abc_channel_0", "off", { friendly_name: "Camera alarm abc channel 0", device_class: "motion", alarm_id: "abc#0", device_id: "abc" }),
    st("light.kitchen", "on"),
  ]);
  assert.deepEqual(w.sensors().map((s) => s.id), ["binary_sensor.camera_alarm_abc_channel_0", "binary_sensor.hall_motion", "binary_sensor.door"]);
  assert.deepEqual(w.sensors()[0], { id: "binary_sensor.camera_alarm_abc_channel_0", name: "Camera alarm abc channel 0", state: "off", alarm: true });
  assert.deepEqual(w.info("binary_sensor.hall_motion"), { name: "Hall", state: "on" });
  assert.equal(w.info("binary_sensor.nope"), null);
  ha.sockets[0].change("binary_sensor.door", null); // removed from Home Assistant
  assert.equal(w.sensors().length, 2);
  w.stop();
});

test("upgrade: old Alarm IDs and the old single sensor become triggers, saved, without restarting HomeKit", () => {
  const dir = mkdtempSync(join(tmpdir(), "trig-"));
  const store = new CameraStore(dir);
  store.save([
    { name: "Front", rtsp_url: "rtsp://x/1", alarm_id: "SERIAL1" }, // a camera: matches its device id, whatever the channel
    { name: "Coop", rtsp_url: "rtsp://x/2", alarm_id: "NVR1#2" }, // one channel of a recorder
    { name: "Axis", rtsp_url: "rtsp://x/3", ha_entity: "binary_sensor.m3116" },
    { name: "Waiting", rtsp_url: "rtsp://x/4", alarm_id: "NEVERSEEN" },
  ]);
  const registry = new CameraRegistry([], () => {}, OFF);
  const events = [];
  const ha = fakeHa();
  let w = null;
  const manager = new CameraManager({
    store, registry, log: () => {}, triggerInfo: (id) => w?.info(id) ?? null,
    makeHomeKit: (c) => ({ publish: () => events.push(["publish", c.name]), setMotion: (a) => events.push(["motion", c.name, a]), shutdown: async () => events.push(["shutdown", c.name]), destroy: async () => {} }),
  });
  manager.start();
  assert.deepEqual(JSON.parse(readFileSync(join(dir, "cameras.json"), "utf8"))[2], { name: "Axis", rtsp_url: "rtsp://x/3", motion_triggers: ["binary_sensor.m3116"] });

  w = watchHaMotion({ registry, token: "T", log: () => {}, WS: ha.WS, intervalMs: 1e9, onAlarmSensors: (n, ids) => manager.adoptAlarmSensors(n, ids) });
  const s = ha.sockets[0];
  s.open([st("binary_sensor.m3116", "off"), st("binary_sensor.fake", "on", { alarm_id: 5, device_id: null })]);
  assert.equal(manager.cameras[0].alarm_id, "SERIAL1", "nothing to adopt yet");
  assert.match(manager.state().cameras[0].alarm_id, /SERIAL1/);

  // The integration creates the sensors at each camera's first alarm; that alarm must already count.
  s.change("binary_sensor.camera_alarm_serial1_channel_0", "on", { alarm_id: "SERIAL1#0", device_id: "SERIAL1" });
  s.change("binary_sensor.camera_alarm_nvr1_channel_3", "on", { alarm_id: "NVR1#3", device_id: "NVR1" });
  s.change("binary_sensor.camera_alarm_nvr1_channel_2", "off", { alarm_id: "NVR1#2", device_id: "NVR1" });
  const saved = JSON.parse(readFileSync(join(dir, "cameras.json"), "utf8"));
  assert.deepEqual(saved[0], { name: "Front", rtsp_url: "rtsp://x/1", motion_triggers: ["binary_sensor.camera_alarm_serial1_channel_0"] });
  assert.deepEqual(saved[1], { name: "Coop", rtsp_url: "rtsp://x/2", motion_triggers: ["binary_sensor.camera_alarm_nvr1_channel_2"] }, "another channel of the recorder is not ours");
  assert.equal(saved[3].alarm_id, "NEVERSEEN");
  assert.deepEqual(events.filter((e) => e[0] !== "publish"), [["motion", "Front", true]], "motion started, and no HomeKit restart");
  const view = manager.state().cameras;
  assert.deepEqual(view[0].triggers, [{ id: "binary_sensor.camera_alarm_serial1_channel_0", name: "", state: "on" }]);
  assert.equal(view[0].alarm_id, "");
  assert.equal(view[3].alarm_id, "NEVERSEEN");
  assert.ok(!("unknownAlarms" in manager.state()));
  w.stop();
});

test("web: the form's sensor list, and triggers travel through add and edit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "trigweb-"));
  const manager = new CameraManager({ store: new CameraStore(dir), registry: new CameraRegistry([], () => {}), log: () => {}, makeHomeKit: () => ({ publish() {}, setMotion() {}, shutdown: async () => {}, destroy: async () => {} }) });
  const server = createWebServer({ manager, port: 0, info: () => ({}), logs: () => [], log: () => {}, sensors: () => [{ id: "binary_sensor.a", name: "A", state: "off", alarm: false }] });
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const json = { "Content-Type": "application/json" };
  assert.deepEqual(await (await fetch(base + "/api/sensors")).json(), { sensors: [{ id: "binary_sensor.a", name: "A", state: "off", alarm: false }] });
  let r = await fetch(base + "/api/cameras", { method: "POST", headers: json, body: JSON.stringify({ name: "Web", rtsp_url: "rtsp://x/1", motion_triggers: ["binary_sensor.a", "binary_sensor.b"] }) });
  assert.deepEqual((await r.json()).motion_triggers, ["binary_sensor.a", "binary_sensor.b"]);
  r = await fetch(base + "/api/cameras", { method: "POST", headers: json, body: JSON.stringify({ name: "Bad", rtsp_url: "rtsp://x/1", motion_triggers: ["<script>"] }) });
  assert.equal(r.status, 400);
  r = await fetch(base + "/api/cameras/Web", { method: "PUT", headers: json, body: JSON.stringify({ motion_triggers: ["binary_sensor.b"] }) });
  assert.deepEqual((await r.json()).motion_triggers, ["binary_sensor.b"]);
  server.close();
});

test("the page's script still parses and has the trigger controls, not the old alarm fields", () => {
  const script = PAGE.match(/<script>([\s\S]*)<\/script>/)[1];
  assert.doesNotThrow(() => new vm.Script(script));
  for (const id of ["trigList", "f_trigger", "trigAdd", "sensorList", "h_alarm"]) assert.ok(PAGE.includes(`id="${id}"`), id);
  for (const old of ["f_alarm_id", "f_ha_entity", "unknownAlarms", "Unrecognised alarms"]) assert.ok(!PAGE.includes(old), old);
});
