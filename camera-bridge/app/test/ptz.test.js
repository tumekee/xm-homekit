import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { XmPtz, aesEncrypt, aesDecrypt, md5_8, rsaEncryptHex } from "../src/ptz.js";

// Values produced by the working Python script (xm_ptz.py) for the same inputs.
test("AES and hash match the working Python script", () => {
  const key = Buffer.from("0123456789ABCDEF");
  const text = '{"Name":"OPPTZControl","Salt":"abc","x":[1,2,3]}';
  assert.equal(aesEncrypt(text, key), "/b7eQA2B1L8MqRCrur8qP0rE+nA6foF2iiboTCiofEy7Ro9BvpH7vVMxJ2c9cr/b");
  assert.equal(aesDecrypt(aesEncrypt(text, key), key), text);
  assert.equal(md5_8("hello"), "YiFaosdX");
});

// A stand-in for the camera: does the real RSA / AES handshake and records every PTZ message.
async function fakeDevice({ user = "dhna", password = "pw", reject105Once = false } = {}) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 1024 });
  const jwk = privateKey.export({ format: "jwk" });
  const big = (b64) => BigInt("0x" + Buffer.from(b64, "base64url").toString("hex"));
  const N = big(jwk.n), D = big(jwk.d);
  const nHex = N.toString(16), eHex = big(jwk.e).toString(16);
  const modPow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; e >>= 1n; b = (b * b) % m; } return r; };
  const k = (N.toString(16).length + 1) >> 1;
  const rsaDecrypt = (hex) => { // PKCS#1 v1.5 type 2, done by hand (Node refuses PKCS1 private decryption)
    const m = modPow(BigInt("0x" + hex), D, N).toString(16).padStart(k * 2, "0");
    const bytes = Buffer.from(m, "hex");
    assert.equal(bytes[0], 0); assert.equal(bytes[1], 2);
    return bytes.subarray(bytes.indexOf(0, 2) + 1).toString("utf8");
  };
  const dev = { logins: 0, salts: 0, ptz: [], keepalives: 0, logouts: 0, key: null, session: null, sawPlainPtz: false };
  let sentExpired = false;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString();
      const reply = (o, enc) => {
        const j = JSON.stringify(o);
        res.end(enc ? aesEncrypt(j, dev.key) : j);
      };
      if (req.url === "/cgi-bin/login.cgi" && raw.startsWith("{")) {
        const b = JSON.parse(raw);
        if (b.Name === "GetSalt") {
          dev.salts++;
          return reply({ Ret: 100, Salt: "7654321", LoginEncryptionType: "RSA", DataEncryptionType: "AES", PublicKey: `${nHex},${eHex}` });
        }
        if (b.Name === "Login") {
          dev.logins++;
          const sign = rsaDecrypt(b.Sign), u = rsaDecrypt(b.User);
          rsaDecrypt(b.VERK);
          const aes = rsaDecrypt(b.DTAK);
          assert.equal(aes.length, 16);
          if (u !== user || sign !== "7654321" + crypto.createHash("md5").update(password).digest("hex")) return reply({ Ret: 203 });
          dev.key = Buffer.from(aes, "latin1");
          dev.session = `0x${dev.logins}`;
          return reply({ Ret: 100, SessionID: dev.session, AliveInterval: 21 });
        }
      }
      const body = JSON.parse(aesDecrypt(raw, dev.key));
      if (req.url === "/cgi-bin/login.cgi") {
        if (body.Name === "KeepAlive") dev.keepalives++;
        if (body.Name === "Logout") dev.logouts++;
        return reply({ Ret: 100 }, true);
      }
      if (req.url === "/cgi-bin/opptz.cgi") {
        if (reject105Once && !sentExpired) { sentExpired = true; return reply({ Ret: 105 }, true); }
        const p = body.OPPTZControl.Parameter;
        dev.ptz.push({ command: body.OPPTZControl.Command, preset: p.Preset, step: p.Step, channel: p.Channel, session: body.SessionID, salt: body.Salt });
        return reply({ Name: "OPPTZControl", Ret: 100 }, true);
      }
      res.statusCode = 404; res.end();
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  dev.port = server.address().port;
  dev.close = () => server.close();
  return dev;
}

const mk = (dev, extra = {}) => new XmPtz({ host: "127.0.0.1", port: dev.port, user: "dhna", password: "pw", channel: 2, intervalMs: 20, keepAliveMs: 10_000, ...extra });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test("RSA output decrypts to the original text", () => {
  const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 1024 });
  const jwk = privateKey.export({ format: "jwk" });
  const hex = (b64) => Buffer.from(b64, "base64url").toString("hex");
  const out = rsaEncryptHex("hello world", hex(jwk.n), hex(jwk.e));
  assert.match(out, /^[0-9a-f]+$/);
  assert.equal(out.length % 2, 0);
  const N = BigInt("0x" + hex(jwk.n)), D = BigInt("0x" + hex(jwk.d));
  let r = 1n, b = BigInt("0x" + out), e = D;
  while (e > 0n) { if (e & 1n) r = (r * b) % N; e >>= 1n; b = (b * b) % N; }
  const bytes = Buffer.from(r.toString(16).padStart(256, "0"), "hex");
  assert.equal(bytes.subarray(bytes.indexOf(0, 2) + 1).toString(), "hello world");
});

test("login, move (start repeated, then stop) on the right channel", async () => {
  const dev = await fakeDevice();
  const ptz = mk(dev);
  await ptz.start("left", 5);
  await wait(110);
  await ptz.stop();
  const last = dev.ptz.at(-1);
  assert.deepEqual([last.command, last.preset, last.step, last.channel], ["DirectionLeft", -1, 5, 2]);
  const starts = dev.ptz.filter((p) => p.preset === 65535);
  assert.ok(starts.length >= 3, `expected the start to repeat, got ${starts.length}`);
  assert.equal(dev.logins, 1);
  assert.equal(dev.ptz[0].session, "0x1");
  assert.equal(dev.ptz[0].salt, "7654321");
  await ptz.close();
  assert.equal(dev.logouts, 1);
  dev.close();
});

test("a move stops by itself after the safety limit", async () => {
  const dev = await fakeDevice();
  const ptz = mk(dev, { maxMoveMs: 80 });
  await ptz.start("up");
  await wait(250);
  assert.equal(dev.ptz.at(-1).preset, -1);
  const n = dev.ptz.length;
  await wait(80);
  assert.equal(dev.ptz.length, n, "nothing is sent after the stop");
  await ptz.close();
  dev.close();
});

test("changing direction stops the old move first; starting the same move again does not resend a start", async () => {
  const dev = await fakeDevice();
  const ptz = mk(dev, { intervalMs: 5000 });
  await ptz.start("left");
  await ptz.start("left");
  await ptz.start("right");
  await ptz.stop();
  assert.deepEqual(dev.ptz.map((p) => [p.command, p.preset]), [
    ["DirectionLeft", 65535], ["DirectionLeft", -1], ["DirectionRight", 65535], ["DirectionRight", -1],
  ]);
  await ptz.close();
  dev.close();
});

test("presets: goto and set", async () => {
  const dev = await fakeDevice();
  const ptz = mk(dev);
  await ptz.gotoPreset(3);
  await ptz.setPreset(4);
  assert.deepEqual(dev.ptz.map((p) => [p.command, p.preset]), [["GotoPreset", 3], ["SetPreset", 4]]);
  await assert.rejects(() => ptz.gotoPreset(0), /1 to 255/);
  await assert.rejects(() => ptz.start("sideways"), /Unknown move/);
  await ptz.close();
  dev.close();
});

test("nudge moves briefly then stops", async () => {
  const dev = await fakeDevice();
  const ptz = mk(dev);
  await ptz.nudge("zoomin", 60, 3);
  assert.deepEqual(dev.ptz.map((p) => [p.command, p.preset]).filter((x, i, a) => i === 0 || i === a.length - 1), [["ZoomTile", 65535], ["ZoomTile", -1]]);
  await ptz.close();
  dev.close();
});

test("a wrong password is tried exactly once, and not again until the settings are saved", async () => {
  const dev = await fakeDevice();
  const logs = [];
  const ptz = mk(dev, { password: "wrong", log: (l, m) => logs.push(m) });
  await assert.rejects(() => ptz.start("left"), /Ret=203/);
  await assert.rejects(() => ptz.gotoPreset(1), /Not trying again/);
  await assert.rejects(() => ptz.start("right"), /Not trying again/);
  assert.equal(dev.logins, 1, "one attempt only");
  assert.equal(dev.salts, 1);
  assert.ok(logs.some((m) => /Not trying again/.test(m)));
  dev.close();
});

test("a session that ran out is replaced with one new login", async () => {
  const dev = await fakeDevice({ reject105Once: true });
  const ptz = mk(dev);
  await ptz.gotoPreset(2);
  assert.equal(dev.logins, 2);
  assert.deepEqual(dev.ptz.map((p) => [p.command, p.preset]), [["GotoPreset", 2]]);
  await ptz.close();
  dev.close();
});

test("an unreachable camera gives a plain error and can be retried", async () => {
  const ptz = new XmPtz({ host: "127.0.0.1", port: 9, user: "a", password: "b", timeoutMs: 500 });
  await assert.rejects(() => ptz.start("up"), /cannot reach 127\.0\.0\.1:9/);
  await assert.rejects(() => ptz.start("up"), /cannot reach/); // not locked: a network error is not a refusal
});

test("keep-alive is sent while logged in", async () => {
  const dev = await fakeDevice();
  const ptz = mk(dev, { keepAliveMs: 30 });
  await ptz.gotoPreset(1);
  await wait(120);
  assert.ok(dev.keepalives >= 2);
  await ptz.close();
  dev.close();
});
