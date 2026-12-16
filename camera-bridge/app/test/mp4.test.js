import test from "node:test";
import assert from "node:assert/strict";
import { Fmp4Splitter } from "../src/mp4.js";
import { usernameFor } from "../src/homekit.js";
import { recordingArgs } from "../src/recording.js";

const box = (type, payloadLen) => {
  const b = Buffer.alloc(8 + payloadLen, 0x61);
  b.writeUInt32BE(b.length, 0);
  b.write(type, 4, "latin1");
  return b;
};

test("splits init (ftyp+moov) and moof+mdat fragments, even when fed in tiny pieces", () => {
  const stream = Buffer.concat([box("ftyp", 20), box("moov", 100), box("moof", 40), box("mdat", 500), box("moof", 40), box("mdat", 300)]);
  const s = new Fmp4Splitter();
  const got = [];
  s.on("init", (b) => got.push(["init", b.length]));
  s.on("fragment", (b) => got.push(["fragment", b.length]));
  for (let i = 0; i < stream.length; i += 7) s.push(stream.subarray(i, i + 7));
  assert.deepEqual(got, [["init", 28 + 108], ["fragment", 48 + 508], ["fragment", 48 + 308]]);
});

test("camera username is stable, valid and differs per camera", () => {
  const a = usernameFor("Chokens");
  assert.match(a, /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/);
  assert.equal(a, usernameFor("Chokens"));
  assert.notEqual(a, usernameFor("Axis"));
});

test("recording args copy video, make AAC audio at the hub's rate, and fragment at 4 s", () => {
  const a = recordingArgs("rtsp://x/y", { audioCodec: { samplerate: 3, audioChannels: 1, bitrate: 48 } });
  assert.ok(a.join(" ").includes("-c:v copy"));
  assert.equal(a[a.indexOf("-ar") + 1], "32000");
  assert.equal(a[a.indexOf("-b:a") + 1], "48k");
  assert.equal(a[a.indexOf("-min_frag_duration") + 1], "4000000");
});
