import test from "node:test";
import assert from "node:assert/strict";
import { CameraRegistry } from "../src/cameras.js";
import { validateCamera } from "../src/store.js";

function setup(defaults, cam = {}) {
  const reg = new CameraRegistry([{ name: "C", alarm_id: "A", ...cam }], () => {}, defaults);
  const events = [];
  reg.on("motion", (_c, on) => events.push(on));
  const alarm = (status) => reg.handleAlarm({ id: "A", status, event: "VideoMotion", from: "x" });
  return { reg, events, alarm };
}

test("flicker is merged into one motion event (hold)", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { events, alarm } = setup({ hold: 10, min: 0, max: 120 });
  alarm("Start");                      // t=0
  t.mock.timers.tick(1000); alarm("Stop");
  t.mock.timers.tick(1000); alarm("Start");
  t.mock.timers.tick(1000); alarm("Stop");
  t.mock.timers.tick(1000); alarm("Start");
  t.mock.timers.tick(1000); alarm("Stop");
  assert.deepEqual(events, [true], "still on, only one START so far");
  t.mock.timers.tick(9_000);
  assert.deepEqual(events, [true], "9 s after the last stop: still held");
  t.mock.timers.tick(1_500);
  assert.deepEqual(events, [true, false], "off 10 s after the last stop");
});

test("minimum: a short blip still lasts at least min seconds", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { events, alarm } = setup({ hold: 0, min: 5, max: 120 });
  alarm("Start");
  t.mock.timers.tick(500); alarm("Stop");
  t.mock.timers.tick(4_000);
  assert.deepEqual(events, [true]);
  t.mock.timers.tick(600);
  assert.deepEqual(events, [true, false]);
});

test("maximum: a long event is cut; the next alarm starts a new one", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { events, alarm } = setup({ hold: 0, min: 0, max: 30 });
  alarm("Start");
  t.mock.timers.tick(29_000); alarm("Start"); // repeated alarms do not extend it
  t.mock.timers.tick(1_500);
  assert.deepEqual(events, [true, false], "cut at 30 s from the first start");
  alarm("Start");
  assert.deepEqual(events, [true, false, true], "an alarm event after the cut starts a new clip");
});

test("a polled sensor that stays on is not restarted after the cut until it goes off", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { reg, events } = setup({ hold: 0, min: 0, max: 10 });
  const poll = (on) => reg.setMotion("C", on, "sensor", { level: true });
  poll(true);
  for (let i = 0; i < 8; i++) { t.mock.timers.tick(2_000); poll(true); }
  assert.deepEqual(events, [true, false], "cut once, not flapping every 2 s");
  poll(false); poll(true);
  assert.deepEqual(events, [true, false, true], "re-armed after the sensor went off");
});

test("a source that repeats 'off' every 2 s still turns off after the hold", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { reg, events } = setup({ hold: 10, min: 0, max: 120 });
  const poll = (on) => reg.setMotion("C", on, "sensor", { level: true });
  poll(true);
  for (let i = 0; i < 4; i++) { t.mock.timers.tick(2_000); poll(false); } // 8 s of repeated "off"
  assert.deepEqual(events, [true]);
  for (let i = 0; i < 2; i++) { t.mock.timers.tick(2_000); poll(false); }
  assert.deepEqual(events, [true, false], "off 10 s after the first 'off', not pushed back by repeats");
});

test("per-camera values override the defaults; zero turns smoothing off", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const { reg, events, alarm } = setup({ hold: 10, min: 5, max: 120 }, { hold_seconds: 0, min_seconds: 0 });
  assert.equal(reg.smoothing(reg.cameras[0]).hold, 0);
  alarm("Start"); alarm("Stop");
  assert.deepEqual(events, [true, false], "off immediately");
});

test("validation of the three numbers", () => {
  const ok = validateCamera({ name: "A", rtsp_url: "rtsp://x/1", hold_seconds: "15", min_seconds: 0, max_seconds: "" });
  assert.equal(ok.hold_seconds, 15);
  assert.equal(ok.min_seconds, 0);
  assert.ok(!("max_seconds" in ok));
  assert.throws(() => validateCamera({ name: "A", rtsp_url: "rtsp://x/1", hold_seconds: -1 }), /Hold/);
  assert.throws(() => validateCamera({ name: "A", rtsp_url: "rtsp://x/1", max_seconds: 1.5 }), /Maximum/);
});
