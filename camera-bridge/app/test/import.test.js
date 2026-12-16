import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CameraStore } from "../src/store.js";
import { CameraRegistry } from "../src/cameras.js";
import { CameraManager } from "../src/manager.js";
import { importCameras } from "../src/import.js";

const mk = () => {
  const dir = mkdtempSync(join(tmpdir(), "imp-"));
  const logs = [];
  const manager = new CameraManager({
    store: new CameraStore(dir), registry: new CameraRegistry([], () => {}), log: () => {},
    makeHomeKit: () => ({ publish() {}, setMotion() {}, shutdown: async () => {}, destroy: async () => {} }),
  });
  return { dir, logs, manager, log: (l, m) => logs.push(m) };
};

test("imports new cameras, skips bad or duplicate ones, deletes the file", () => {
  const { dir, manager, log, logs } = mk();
  writeFileSync(join(dir, "import-cameras.json"), JSON.stringify([
    { name: "A", rtsp_url: "rtsp://x/1" },
    { name: "a", rtsp_url: "rtsp://x/2" },
    { name: "B", rtsp_url: "http://nope" },
  ]));
  importCameras(manager, dir, log);
  assert.deepEqual(manager.cameras.map((c) => c.name), ["A"]);
  assert.equal(existsSync(join(dir, "import-cameras.json")), false);
  assert.ok(logs.some((m) => m.includes("1 of 3")));
});

test("no file: nothing happens; garbage file: ignored and kept", () => {
  const { dir, manager, log } = mk();
  importCameras(manager, dir, log);
  assert.equal(manager.cameras.length, 0);
  writeFileSync(join(dir, "import-cameras.json"), "not json");
  importCameras(manager, dir, log);
  assert.equal(existsSync(join(dir, "import-cameras.json")), true);
});
