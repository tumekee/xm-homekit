// Pan / tilt / zoom for Xiongmai (XM) cameras and NVRs. A port of the working xm_ptz.py (HTTP mode):
//   POST /cgi-bin/<name>.cgi with JSON. Login = GetSalt, then RSA-encrypt the user, a password hash,
//   a random session value and a random AES key with the device's public key. Every later request is
//   AES-128-CBC (zero IV, zero padding) in base64. The PTZ message is OPPTZControl, where "Preset"
//   65535 means "start moving" and -1 means "stop"; the start is re-sent every 400 ms while moving.
//
// Safety: one login attempt, and if the device refuses the user or password we do NOT try again until the
// settings are edited (a wrong password must not lock the account). Moves stop by themselves after 10 s.
import crypto from "node:crypto";

export const MOVES = {
  up: "DirectionUp", down: "DirectionDown", left: "DirectionLeft", right: "DirectionRight",
  leftup: "DirectionLeftUp", leftdown: "DirectionLeftDown", rightup: "DirectionRightUp", rightdown: "DirectionRightDown",
  zoomout: "ZoomWide", zoomin: "ZoomTile",
};
const REFUSED = new Set([106, 107, 203, 205, 206]); // bad user / password / locked: never retry on our own
const RET_TEXT = {
  101: "unknown error", 102: "unsupported version", 103: "illegal request", 104: "user already logged in",
  105: "user not logged in", 106: "bad username or password", 107: "no permission", 203: "wrong password",
  205: "user does not exist", 206: "account locked / too many attempts",
};

// ---- crypto (checked against xm_ptz.py in the tests) ----
const ZERO_IV = Buffer.alloc(16);

/** AES-128-CBC with zero padding (none if already a whole number of blocks), base64. */
export function aesEncrypt(text, key) {
  let data = Buffer.from(text, "utf8");
  if (data.length % 16) data = Buffer.concat([data, Buffer.alloc(16 - (data.length % 16))]);
  const c = crypto.createCipheriv("aes-128-cbc", key, ZERO_IV);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(data), c.final()]).toString("base64");
}

export function aesDecrypt(b64, key) {
  let data = Buffer.from(b64, "base64");
  data = data.subarray(0, data.length - (data.length % 16));
  const d = crypto.createDecipheriv("aes-128-cbc", key, ZERO_IV);
  d.setAutoPadding(false);
  let out = Buffer.concat([d.update(data), d.final()]);
  let end = out.length;
  while (end > 0 && out[end - 1] === 0) end--;
  return out.subarray(0, end).toString("utf8");
}

const evenHex = (h) => (h.length % 2 ? `0${h}` : h);

/** RSA with PKCS#1 v1.5 padding; hex out with leading zeros dropped, like the vendor's JavaScript. */
export function rsaEncryptHex(text, nHex, eHex) {
  const n = Buffer.from(evenHex(nHex), "hex");
  const e = Buffer.from(evenHex(eHex), "hex");
  const msg = Buffer.from(text, "utf8");
  const k = n.length;
  if (k < msg.length + 11) throw new Error(`RSA key too small (${k} bytes) for a ${msg.length}-byte message`);
  const key = crypto.createPublicKey({ key: { kty: "RSA", n: n.toString("base64url"), e: e.toString("base64url") }, format: "jwk" });
  const out = crypto.publicEncrypt({ key, padding: crypto.constants.RSA_PKCS1_PADDING }, msg).toString("hex");
  return evenHex(out.replace(/^0+/, ""));
}

/** Xiongmai's 8 character hash (older firmware): md5, add byte pairs, mod 62. */
export function md5_8(text) {
  const d = crypto.createHash("md5").update(text, "utf8").digest();
  const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  let s = "";
  for (let i = 0; i < 16; i += 2) s += chars[(d[i] + d[i + 1]) % 62];
  return s;
}

const md5hex = (t) => crypto.createHash("md5").update(t, "utf8").digest("hex");

function ptzBody(command, channel, step, preset) {
  return {
    Name: "OPPTZControl",
    OPPTZControl: {
      Command: command,
      Parameter: {
        AUX: { Number: 0, Status: "On" }, Channel: channel, MenuOpts: "Enter",
        POINT: { bottom: 0, left: 0, right: 0, top: 0 }, Pattern: "SetBegin", Preset: preset, Step: step, Tour: 0,
      },
    },
  };
}

export class XmPtz {
  #q = Promise.resolve();
  #session = null;
  #salt = null;
  #aesKey = null;
  #refused = null; // set when the device refused our login: stay quiet until the settings change
  #moving = null;
  #moveTimer = null;
  #keepTimer = null;
  #idleTimer = null;

  constructor({ host, port = 80, user, password, channel = 0, log = () => {}, intervalMs = 400, maxMoveMs = 10_000, keepAliveMs = 10_000, idleMs = 60_000, timeoutMs = 6000 }) {
    this.host = host;
    this.port = port;
    this.user = user;
    this.password = password;
    this.channel = channel;
    this.log = log;
    this.intervalMs = intervalMs;
    this.maxMoveMs = maxMoveMs;
    this.keepAliveMs = keepAliveMs;
    this.idleMs = idleMs;
    this.timeoutMs = timeoutMs;
  }

  // ---------------------------------------------------------------- HTTP ----
  async #post(name, body, encrypt = false) {
    let raw = JSON.stringify(body);
    let type = "application/json;charset=utf-8";
    if (encrypt) {
      raw = aesEncrypt(raw, this.#aesKey);
      type = "text/plain;charset=utf-8";
    }
    let res;
    try {
      res = await fetch(`http://${this.host}:${this.port}/cgi-bin/${name}.cgi`, {
        method: "POST", headers: { "Content-Type": type }, body: raw, signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      const why = e.name === "TimeoutError" ? "no answer in time" : e.cause?.code || e.cause?.errors?.[0]?.code || e.cause?.message || e.message;
      throw new Error(`cannot reach ${this.host}:${this.port} (${why})`);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${name}.cgi`);
    let text = (await res.text()).replace(/[\r\n]/g, "");
    if (encrypt) {
      try { // the device may answer in clear for odd replies
        const o = JSON.parse(text);
        if (o && typeof o === "object" && (o.Name || "Ret" in o)) return o;
        if (typeof o === "string") text = o;
      } catch { /* not JSON: it is the encrypted form */ }
      try {
        text = aesDecrypt(text, this.#aesKey);
      } catch {
        throw new Error(`undecryptable reply from ${name}.cgi`);
      }
    }
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`unreadable reply from ${name}.cgi`);
    }
  }

  async #login() {
    if (this.#refused) throw new Error(this.#refused);
    const a = await this.#post("login", { Name: "GetSalt" });
    if (a.Ret !== 100 || !a.Salt) throw new Error(`device would not start a login (Ret=${a.Ret})`);
    const body = { Name: "Login", Salt: a.Salt };
    let key = null;
    if (String(a.LoginEncryptionType ?? "").includes("RSA")) {
      const [n, e] = String(a.PublicKey).split(",");
      body.LoginEncryptionType = "RSA";
      body.Sign = rsaEncryptHex(a.Salt + md5hex(this.password), n, e);
      body.User = rsaEncryptHex(this.user, n, e);
      body.VERK = rsaEncryptHex(crypto.randomBytes(48).toString("hex"), n, e);
      if (a.DataEncryptionType === "AES") {
        key = Buffer.from(Array.from(crypto.randomBytes(16), (b) => 48 + (b % 43)));
        body.DTAK = rsaEncryptHex(key.toString("latin1"), n, e);
      }
    } else {
      body.LoginEncryptionType = "MD5_8";
      body.Sign = md5_8(a.Salt + md5_8(this.password));
      body.User = this.user;
    }
    const rsp = await this.#post("login", body);
    if (rsp.Ret !== 100) {
      const why = `login failed: Ret=${rsp.Ret} (${RET_TEXT[rsp.Ret] ?? "see device docs"})`;
      if (REFUSED.has(rsp.Ret)) {
        this.#refused = `${why}. Not trying again until the PTZ settings are saved.`;
        this.log("warning", this.#refused);
        throw new Error(this.#refused);
      }
      throw new Error(why);
    }
    this.#salt = a.Salt;
    this.#aesKey = key;
    this.#session = rsp.SessionID ?? null;
    this.log("info", `PTZ login ok on ${this.host}`);
    this.#keepTimer = setInterval(() => this.#keepAlive(), this.keepAliveMs);
    this.#keepTimer.unref?.();
  }

  #keepAlive() {
    this.#run(async () => {
      if (!this.#session) return;
      try {
        await this.#post("login", { Name: "KeepAlive", Salt: this.#salt, SessionID: this.#session }, !!this.#aesKey);
      } catch {
        this.#drop(); // the next command logs in again
      }
    }).catch(() => {});
  }

  #drop() {
    clearInterval(this.#keepTimer);
    clearTimeout(this.#idleTimer);
    this.#session = null;
    this.#aesKey = null;
  }

  #touch() {
    clearTimeout(this.#idleTimer);
    this.#idleTimer = setTimeout(() => this.#logout(), this.idleMs);
    this.#idleTimer.unref?.();
  }

  #logout() {
    this.#run(async () => {
      if (!this.#session) return;
      try {
        await this.#post("login", { Name: "Logout", Salt: this.#salt, SessionID: this.#session }, !!this.#aesKey);
      } catch { /* it times out by itself */ }
      this.#drop();
    }).catch(() => {});
  }

  /** One command at a time, in order. A failure reaches the caller but never blocks the next command. */
  #run(fn) {
    const p = this.#q.then(fn);
    this.#q = p.catch(() => {});
    return p;
  }

  async #call(command, step, preset) {
    const once = async () => {
      if (!this.#session) await this.#login();
      const body = ptzBody(command, this.channel, step, preset);
      body.SessionID = this.#session;
      body.Salt = this.#salt;
      return this.#post("opptz", body, !!this.#aesKey);
    };
    let r = await once();
    if (r?.Ret === 105) { // our session ran out: log in once more
      this.#drop();
      r = await once();
    }
    this.#touch();
    if (r?.Ret !== undefined && r.Ret !== 100) throw new Error(`device replied Ret=${r.Ret} (${RET_TEXT[r.Ret] ?? "see device docs"})`);
    return r;
  }

  // ----------------------------------------------------------- commands ----
  /** Start moving (or zooming) and keep going until stop() or 10 s. Calling again with the same move extends it. */
  async start(direction, speed = 4) {
    const command = MOVES[direction];
    if (!command) throw new Error(`Unknown move "${direction}".`);
    const step = Math.min(8, Math.max(1, Math.round(Number(speed) || 4)));
    if (this.#moving && this.#moving.command === command) {
      this.#moving.until = Date.now() + this.maxMoveMs;
      return;
    }
    if (this.#moving) await this.stop();
    this.#moving = { command, step, until: Date.now() + this.maxMoveMs, warned: false };
    try {
      await this.#run(() => this.#call(command, step, 65535));
    } catch (e) {
      this.#moving = null;
      throw e;
    }
    this.#moveTimer = setInterval(() => {
      const m = this.#moving;
      if (!m) return;
      if (Date.now() >= m.until) return void this.stop();
      this.#run(() => this.#call(m.command, m.step, 65535)).catch((e) => {
        if (!m.warned) {
          m.warned = true;
          this.log("warning", `PTZ: ${e.message}`);
        }
      });
    }, this.intervalMs);
    this.#moveTimer.unref?.();
  }

  async stop() {
    clearInterval(this.#moveTimer);
    const m = this.#moving;
    this.#moving = null;
    if (!m) return;
    try {
      await this.#run(() => this.#call(m.command, m.step, -1));
    } catch (e) {
      this.log("warning", `PTZ: stop not confirmed: ${e.message}`);
    }
  }

  /** A short move: start, wait, stop. */
  async nudge(direction, ms = 500, speed = 4) {
    await this.start(direction, speed);
    await new Promise((r) => setTimeout(r, Math.min(Math.max(ms, 50), this.maxMoveMs)));
    await this.stop();
  }

  async gotoPreset(number) {
    return this.#preset("GotoPreset", number);
  }

  /** Remember where the camera points now as this preset. */
  async setPreset(number) {
    return this.#preset("SetPreset", number);
  }

  async #preset(command, number) {
    const n = Number(number);
    if (!Number.isInteger(n) || n < 1 || n > 255) throw new Error("Preset must be a whole number from 1 to 255.");
    await this.stop();
    await this.#run(() => this.#call(command, 0, n));
  }

  /** Stop and log out (settings changed, camera removed, shutting down). */
  async close() {
    await this.stop();
    clearInterval(this.#moveTimer);
    if (this.#session) {
      try {
        await this.#run(() => this.#post("login", { Name: "Logout", Salt: this.#salt, SessionID: this.#session }, !!this.#aesKey));
      } catch { /* it times out by itself */ }
    }
    this.#drop();
  }
}
