import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { extractJsonObjects, parseAlarms, createAlarmServer } from "../src/alarm.js";
import { CameraRegistry } from "../src/cameras.js";

test("finds JSON after a binary-ish header and normalizes Start/Stop", () => {
  const text = '\x00\x01junk{"SerialID":"abc123","Status":"Start","Event":"VideoMotion"}\n';
  assert.deepEqual(parseAlarms(text), [{ id: "abc123", status: "Start", event: "VideoMotion" }]);
});

test("numeric and boolean status, id fallbacks", () => {
  assert.equal(parseAlarms('{"IP":"10.1.1.96","Status":1}')[0].status, "Start");
  assert.equal(parseAlarms('{"DeviceName":"cam","Status":0}')[0].status, "Stop");
  assert.equal(parseAlarms('{"SerialID":"a","Status":true}')[0].status, "Start");
});

test("unusable alarms are dropped", () => {
  assert.deepEqual(parseAlarms('{"Status":"Start"}'), []); // no id
  assert.deepEqual(parseAlarms('{"SerialID":"a","Status":"weird"}'), []);
  assert.deepEqual(parseAlarms("no json here"), []);
});

test("two alarms in one chunk, and braces inside strings", () => {
  const t = '{"SerialID":"a","Status":"Start","Note":"x}y"}{"SerialID":"a","Status":"Stop"}';
  assert.deepEqual(parseAlarms(t).map((a) => a.status), ["Start", "Stop"]);
});

test("a split object is kept until the rest arrives", () => {
  const a = extractJsonObjects('hdr{"SerialID":"a","Sta');
  assert.equal(a.objects.length, 0);
  const b = extractJsonObjects(a.rest + 'tus":"Start"}');
  assert.equal(b.objects.length, 1);
});

test("registry: matches alarm_id, ignores repeats, logs unknown once", () => {
  const logs = [];
  const reg = new CameraRegistry([{ name: "Chokens", alarm_id: "abc" }], (l, m) => logs.push(m));
  const events = [];
  reg.on("motion", (cam, active) => events.push([cam.name, active]));
  reg.handleAlarm({ id: "abc", status: "Start", event: "x", from: "1.1.1.1" });
  reg.handleAlarm({ id: "abc", status: "Start", event: "x", from: "1.1.1.1" });
  reg.handleAlarm({ id: "abc", status: "Stop", event: "x", from: "1.1.1.1" });
  reg.handleAlarm({ id: "zzz", status: "Start", event: "x", from: "2.2.2.2" });
  reg.handleAlarm({ id: "zzz", status: "Start", event: "x", from: "2.2.2.2" });
  assert.deepEqual(events, [["Chokens", true], ["Chokens", false]]);
  assert.equal(logs.filter((m) => m.includes("unconfigured")).length, 1);
});

test("end to end over a real TCP socket", async () => {
  const got = [];
  const server = createAlarmServer({ port: 0, onAlarm: (a) => got.push(a), log: () => {} });
  await new Promise((r) => server.once("listening", r));
  const { port } = server.address();
  await new Promise((resolve) => {
    const s = net.connect(port, "127.0.0.1", () => {
      s.write('\x00junk{"SerialID":"abc","Status":"Start"}');
      s.write('{"SerialID":"abc","Sta');
      setTimeout(() => s.end('tus":"Stop"}'), 20);
    });
    s.on("close", resolve);
  });
  await new Promise((r) => setTimeout(r, 30));
  server.close();
  assert.deepEqual(got.map((a) => a.status), ["Start", "Stop"]);
});
