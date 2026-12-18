import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CameraStore, validateCamera, maskUrl } from "../src/store.js";
import { CameraRegistry } from "../src/cameras.js";
import { CameraManager } from "../src/manager.js";
import { createWebServer } from "../src/web.js";

const URL1 = "rtsp://10.0.0.5:554/user=admin_password=SECRET99_channel=0_stream=0&onvif=0.sdp?real_stream";

function setup(seed = []) {
  const dir = mkdtempSync(join(tmpdir(), "cb-"));
  const events = [];
  const makeHomeKit = (cam) => ({
    publish: () => events.push(["publish", cam.name]),
    setMotion: (a) => events.push(["motion", cam.name, a]),
    shutdown: async () => events.push(["shutdown", cam.name]),
    destroy: async () => events.push(["destroy", cam.name]),
    status: () => ({ paired: true, recording: true, liveViews: 0 }),
  });
  const registry = new CameraRegistry([], () => {});
  const manager = new CameraManager({ store: new CameraStore(dir), registry, makeHomeKit, log: () => {}, seed });
  manager.start();
  return { dir, events, registry, manager };
}

test("validation", () => {
  assert.throws(() => validateCamera({ name: "", rtsp_url: URL1 }), /Name/);
  assert.throws(() => validateCamera({ name: "A", rtsp_url: "http://x" }), /rtsp/);
  assert.throws(() => validateCamera({ name: "A", rtsp_url: URL1, pin: "111-11-111" }), /Pairing/);
  assert.throws(() => validateCamera({ name: "a", rtsp_url: URL1 }, ["A"]), /already/);
  assert.deepEqual(validateCamera({ name: " A ", rtsp_url: URL1, alarm_id: "", motion_triggers: "" }), { name: "A", rtsp_url: URL1 });
});

test("urls are masked in what the page sees", () => {
  assert.ok(!maskUrl(URL1).includes("SECRET99"));
  assert.ok(!maskUrl("rtsp://admin:hunter2@10.0.0.5/x").includes("hunter2"));
});

test("add, motion, edit, remove: HomeKit follows and everything is saved", async () => {
  const { dir, events, registry, manager } = setup();
  manager.add({ name: "Front", motion_triggers: ["binary_sensor.aaa"], rtsp_url: URL1 });
  assert.deepEqual(events.at(-1), ["publish", "Front"]);
  assert.throws(() => manager.add({ name: "front", rtsp_url: URL1 }), /already/);

  registry.setMotion("Front", true, "x");
  assert.deepEqual(events.at(-1), ["motion", "Front", true]);
  assert.equal(manager.state().cameras[0].motion, true);
  assert.ok(!JSON.stringify(manager.state()).includes("SECRET99"));

  await manager.update("Front", { motion_triggers: "binary_sensor.bbb, binary_sensor.ccc", rtsp_url: "", pin: "" });
  assert.deepEqual(events.slice(-2), [["shutdown", "Front"], ["publish", "Front"]]);
  assert.deepEqual(manager.state().cameras[0].motion_triggers, ["binary_sensor.bbb", "binary_sensor.ccc"]);
  assert.deepEqual(registry.cameras[0].motion_triggers, ["binary_sensor.bbb", "binary_sensor.ccc"]);
  await manager.update("Front", { motion_triggers: [] });
  assert.ok(!("motion_triggers" in manager.cameras[0]), "an empty list removes the triggers");
  assert.equal(manager.cameras[0].rtsp_url, URL1, "blank address keeps the old one");

  assert.ok(existsSync(join(dir, "cameras.json")));
  const again = setup(); // fresh dir: nothing saved, seed used
  assert.equal(again.manager.cameras.length, 0);

  await manager.remove("Front");
  assert.deepEqual(events.at(-1), ["destroy", "Front"]);
  assert.equal(manager.state().cameras.length, 0);
  assert.equal(registry.cameras.length, 0);
});

test("saved cameras come back after a restart", () => {
  const { dir } = setup();
  const store = new CameraStore(dir);
  store.save([{ name: "Back", rtsp_url: URL1 }]);
  const registry = new CameraRegistry([], () => {});
  const events = [];
  const m = new CameraManager({ store, registry, log: () => {}, makeHomeKit: (c) => ({ publish: () => events.push(c.name), setMotion() {}, shutdown: async () => {}, destroy: async () => {} }) });
  m.start();
  assert.deepEqual(events, ["Back"]);
});

test("web API: only accepts JSON changes, only from allowed addresses", async () => {
  const { manager } = setup();
  const server = createWebServer({ manager, port: 0, info: () => ({}), logs: () => ["x"], log: () => {} });
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const json = { "Content-Type": "application/json" };

  assert.equal((await fetch(base + "/")).status, 200);
  assert.match(await (await fetch(base + "/")).text(), /Cameras in Apple Home/);
  assert.equal((await fetch(base + "/api/cameras", { method: "POST", body: "{}" })).status, 415);
  let r = await fetch(base + "/api/cameras", { method: "POST", headers: json, body: JSON.stringify({ name: "Web", rtsp_url: URL1 }) });
  assert.equal(r.status, 201);
  r = await fetch(base + "/api/cameras", { method: "POST", headers: json, body: JSON.stringify({ name: "Web", rtsp_url: URL1 }) });
  assert.equal(r.status, 400);
  assert.match((await r.json()).error, /already/);
  const state = await (await fetch(base + "/api/state")).json();
  assert.equal(state.cameras[0].name, "Web");
  assert.equal((await fetch(base + "/api/cameras/Web", { method: "DELETE", headers: json })).status, 200);
  assert.equal((await fetch(base + "/api/cameras/Nope", { method: "DELETE", headers: json })).status, 400);
  server.close();

  const locked = createWebServer({ manager, port: 0, allow: ["172.30.32.2"], info: () => ({}), logs: () => [], log: () => {} });
  await new Promise((r) => locked.once("listening", r));
  assert.equal((await fetch(`http://127.0.0.1:${locked.address().port}/api/state`)).status, 403);
  locked.close();
});
