import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CameraRegistry } from "../src/cameras.js";
import { CameraStore } from "../src/store.js";
import { CameraManager } from "../src/manager.js";
import { qrSvg } from "../src/qr.js";
import { createWebServer } from "../src/web.js";

test("QR code is an SVG, and the web page serves it per camera", async () => {
  assert.match(qrSvg("X-HM://0023ISX7K"), /^<svg/);
  const dir = mkdtempSync(join(tmpdir(), "qr-"));
  const manager = new CameraManager({
    store: new CameraStore(dir), registry: new CameraRegistry([], () => {}), log: () => {},
    makeHomeKit: () => ({ publish() {}, setMotion() {}, shutdown: async () => {}, destroy: async () => {}, setupURI: () => "X-HM://0023ISX7K" }),
  });
  manager.add({ name: "Cam", rtsp_url: "rtsp://x/1", ha_entity: "binary_sensor.motion" });
  assert.deepEqual(manager.state().cameras[0].motion_triggers, ["binary_sensor.motion"], "the old single-sensor field becomes a trigger");
  const server = createWebServer({ manager, port: 0, info: () => ({}), logs: () => [], log: () => {} });
  await new Promise((r) => server.once("listening", r));
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/cameras/Cam/qr.svg`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type").split(";")[0], "image/svg+xml");
  assert.match(await r.text(), /^<svg/);
  server.close();
});
