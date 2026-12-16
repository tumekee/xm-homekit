import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseAlarms } from "../src/alarm.js";
import { CameraRegistry } from "../src/cameras.js";
import { CameraStore } from "../src/store.js";
import { CameraManager } from "../src/manager.js";
import { watchHaMotion } from "../src/ha-motion.js";
import { qrSvg } from "../src/qr.js";
import { createWebServer } from "../src/web.js";

test("NVR alarms carry a channel; cameras can match the device or one channel", () => {
  assert.equal(parseAlarms('{"SerialID":"NVR1","Channel":2,"Status":"Start"}')[0].channel, 2);
  const reg = new CameraRegistry([{ name: "Ch2", alarm_id: "NVR1#2" }, { name: "Whole", alarm_id: "CAM9" }], () => {});
  const seen = [];
  reg.on("motion", (c, a) => seen.push([c.name, a]));
  reg.handleAlarm({ id: "NVR1", channel: 2, status: "Start", from: "x" });
  reg.handleAlarm({ id: "NVR1", channel: 3, status: "Start", from: "x" }); // another channel: not ours
  reg.handleAlarm({ id: "CAM9", channel: 0, status: "Start", from: "x" }); // device id matches any channel
  assert.deepEqual(seen, [["Ch2", true], ["Whole", true]]);
  assert.deepEqual([...reg.unknown.keys()], ["NVR1#3"]);
});

test("Home Assistant sensor drives motion; unavailable keeps the last state; errors logged once", async () => {
  const reg = new CameraRegistry([{ name: "Axis", ha_entity: "binary_sensor.m3116" }], () => {});
  const seen = [];
  reg.on("motion", (c, a) => seen.push(a));
  let state = "off", status = 200;
  const logs = [];
  const fetchFn = async (url, opts) => {
    assert.match(url, /states\/binary_sensor\.m3116$/);
    assert.equal(opts.headers.Authorization, "Bearer TOKEN");
    return { ok: status === 200, status, json: async () => ({ state }) };
  };
  const w = watchHaMotion({ registry: reg, token: "TOKEN", log: (l, m) => logs.push(m), fetchFn, intervalMs: 1e9 });
  const cam = reg.cameras[0];
  await w.check(cam); assert.deepEqual(seen, []);            // off, nothing changes
  state = "Detected"; await w.check(cam); assert.deepEqual(seen, [true]);
  state = "unavailable"; await w.check(cam); assert.deepEqual(seen, [true]);
  state = "off"; await w.check(cam); assert.deepEqual(seen, [true, false]);
  status = 404; await w.check(cam); await w.check(cam);
  assert.equal(logs.filter((m) => m.includes("cannot read")).length, 1);
  w.stop();
});

test("QR code is an SVG, and the web page serves it per camera", async () => {
  assert.match(qrSvg("X-HM://0023ISX7K"), /^<svg/);
  const dir = mkdtempSync(join(tmpdir(), "qr-"));
  const manager = new CameraManager({
    store: new CameraStore(dir), registry: new CameraRegistry([], () => {}), log: () => {},
    makeHomeKit: () => ({ publish() {}, setMotion() {}, shutdown: async () => {}, destroy: async () => {}, setupURI: () => "X-HM://0023ISX7K" }),
  });
  manager.add({ name: "Cam", rtsp_url: "rtsp://x/1", ha_entity: "binary_sensor.motion" });
  assert.equal(manager.state().cameras[0].ha_entity, "binary_sensor.motion");
  const server = createWebServer({ manager, port: 0, info: () => ({}), logs: () => [], log: () => {} });
  await new Promise((r) => server.once("listening", r));
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/cameras/Cam/qr.svg`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type").split(";")[0], "image/svg+xml");
  assert.match(await r.text(), /^<svg/);
  server.close();
});
