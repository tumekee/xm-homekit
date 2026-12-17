import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { addMjpegCamera, removeMjpegCamera } from "../src/ha-camera.js";

const URL_TITLE = "127.0.0.1:8100/cam/Cat%20feeder.mjpg";

// A tiny stand-in for Home Assistant's setup interface.
async function fakeHa({ entries = [], schema = ["mjpeg_url", "still_image_url", "username", "password", "verify_ssl", "name"], finish = { type: "create_entry", title: URL_TITLE, result: { entry_id: "E1" } }, deny = 0 } = {}) {
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
      const send = (code, obj) => {
        res.writeHead(code, { "Content-Type": "application/json" });
        res.end(JSON.stringify(obj));
      };
      if (deny) return send(deny, { message: "Unauthorized" });
      if (req.method === "GET" && req.url === "/config/config_entries/entry") return send(200, entries);
      if (req.method === "POST" && req.url === "/config/config_entries/flow") return send(200, { type: "form", flow_id: "F1", step_id: "user", data_schema: schema.map((name) => ({ name })) });
      if (req.method === "POST" && req.url === "/config/config_entries/flow/F1") return send(200, finish);
      if (req.method === "DELETE" && req.url === "/config/config_entries/flow/F1") return send(200, {});
      if (req.method === "DELETE" && req.url.startsWith("/config/config_entries/entry/")) return send(200, {});
      send(404, { message: "no" });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, seen, base: `http://127.0.0.1:${server.address().port}` };
}

// A stand-in websocket client that "is" Home Assistant's websocket.
function fakeWS({ entities = [{ entity_id: "camera.127_0_0_1_8100_cam_cat_20feeder_mjpg", config_entry_id: "E1" }], takenIds = [], fail = null } = {}) {
  const sent = [];
  class WS {
    constructor() {
      setTimeout(() => this.onmessage({ data: JSON.stringify({ type: "auth_required" }) }), 0);
    }
    send(raw) {
      const m = JSON.parse(raw);
      const reply = (o) => setTimeout(() => this.onmessage({ data: JSON.stringify(o) }), 0);
      if (m.type === "auth") return reply({ type: fail === "auth" ? "auth_invalid" : "auth_ok" });
      sent.push(m);
      if (m.type === "config/entity_registry/list") return reply({ id: m.id, type: "result", success: true, result: entities });
      if (m.type === "config/entity_registry/update" && m.new_entity_id && takenIds.includes(m.new_entity_id)) return reply({ id: m.id, type: "result", success: false, error: { message: "taken" } });
      reply({ id: m.id, type: "result", success: true, result: {} });
    }
    close() {}
  }
  return { WS, sent };
}

const args = (base, WS, extra = {}) => ({
  name: "Cat feeder",
  mjpegUrl: "http://127.0.0.1:8100/cam/Cat%20feeder.mjpg?token=t",
  stillUrl: "http://127.0.0.1:8100/cam/Cat%20feeder.jpg?token=t",
  token: "T",
  base,
  WS,
  ...extra,
});

test("adds the camera, then renames it (display name and entity id)", async () => {
  const ha = await fakeHa();
  const ws = fakeWS();
  const r = await addMjpegCamera(args(ha.base, ws.WS));
  assert.equal(r.entity_id, "camera.cat_feeder");
  assert.equal(r.entry_id, "E1");
  assert.equal(r.already, false);
  assert.equal(r.note, undefined);
  const upd = ws.sent.find((m) => m.type === "config/entity_registry/update");
  assert.equal(upd.name, "Cat feeder");
  assert.equal(upd.new_entity_id, "camera.cat_feeder");
  const title = ws.sent.find((m) => m.type === "config_entries/update");
  assert.deepEqual([title.entry_id, title.title], ["E1", "Cat feeder"]);
  ha.server.close();
});

test("a custom dashboard name is used for the title and the entity id", async () => {
  const ha = await fakeHa();
  const ws = fakeWS();
  const r = await addMjpegCamera(args(ha.base, ws.WS, { displayName: "Cat bowl" }));
  assert.equal(r.entity_id, "camera.cat_bowl");
  assert.equal(ws.sent.find((m) => m.type === "config_entries/update").title, "Cat bowl");
  ha.server.close();
});

test("if the clean entity id is taken, the name is still set", async () => {
  const ha = await fakeHa();
  const ws = fakeWS({ takenIds: ["camera.cat_feeder"] });
  const r = await addMjpegCamera(args(ha.base, ws.WS));
  assert.equal(r.note, undefined);
  const updates = ws.sent.filter((m) => m.type === "config/entity_registry/update");
  assert.equal(updates.length, 2);
  assert.ok(!("new_entity_id" in updates[1]));
  ha.server.close();
});

test("a rename that fails is reported but the camera is still added", async () => {
  const ha = await fakeHa();
  const r = await addMjpegCamera(args(ha.base, fakeWS({ fail: "auth" }).WS));
  assert.equal(r.already, false);
  assert.match(r.note, /could not rename/);
  ha.server.close();
});

test("sends only the fields the form asks for", async () => {
  const ha = await fakeHa({ schema: ["mjpeg_url", "still_image_url"] });
  await addMjpegCamera(args(ha.base, fakeWS().WS));
  const post = ha.seen.find((s) => s.url.endsWith("/flow/F1"));
  assert.deepEqual(Object.keys(post.body).sort(), ["mjpeg_url", "still_image_url"]);
  assert.ok(ha.seen.every((s) => s.auth === "Bearer T"));
  ha.server.close();
});

test("one added earlier and still named by its address is found and renamed, not added twice", async () => {
  const ha = await fakeHa({ entries: [{ domain: "mjpeg", title: URL_TITLE, entry_id: "E9" }] });
  const ws = fakeWS({ entities: [{ entity_id: "camera.x", config_entry_id: "E9" }] });
  const r = await addMjpegCamera(args(ha.base, ws.WS));
  assert.equal(r.already, true);
  assert.equal(r.entry_id, "E9");
  assert.ok(!ha.seen.some((s) => s.method === "POST"), "no new setup");
  assert.equal(ws.sent.find((m) => m.type === "config_entries/update").entry_id, "E9");
  ha.server.close();
});

test("the remembered entry is found even after a custom name was set; a changed name renames it", async () => {
  const ha = await fakeHa({ entries: [{ domain: "mjpeg", title: "Old name", entry_id: "E5" }] });
  const ws = fakeWS({ entities: [{ entity_id: "camera.old_name", config_entry_id: "E5" }] });
  const r = await addMjpegCamera(args(ha.base, ws.WS, { displayName: "New name", knownEntryId: "E5" }));
  assert.equal(r.already, true);
  assert.equal(r.entry_id, "E5");
  assert.equal(ws.sent.find((m) => m.type === "config_entries/update").title, "New name");
  ha.server.close();
});

test("already named correctly: nothing to do", async () => {
  const ha = await fakeHa({ entries: [{ domain: "mjpeg", title: "Cat feeder", entry_id: "E1" }] });
  const ws = fakeWS();
  const r = await addMjpegCamera(args(ha.base, ws.WS, { knownEntryId: "E1" }));
  assert.equal(r.already, true);
  assert.equal(ws.sent.length, 0);
  ha.server.close();
});

test("an unreachable picture address is explained and the half-made setup is cancelled", async () => {
  const ha = await fakeHa({ finish: { type: "form", errors: { base: "cannot_connect" } } });
  await assert.rejects(addMjpegCamera(args(ha.base, fakeWS().WS)), /could not open the picture address/);
  assert.ok(ha.seen.some((s) => s.method === "DELETE"));
  ha.server.close();
});

test("a refusal by Home Assistant points to the manual steps", async () => {
  const ha = await fakeHa({ deny: 403 });
  await assert.rejects(addMjpegCamera(args(ha.base, fakeWS().WS)), /by hand/);
  ha.server.close();
});

test("no token means a clear message", async () => {
  await assert.rejects(addMjpegCamera({ ...args("http://x", fakeWS().WS), token: "" }), /no Home Assistant access token/);
});

// ---- removal ----
function removalFetch(entries) {
  const deleted = [];
  const fetchFn = async (url, opt) => {
    if (opt.method === "DELETE") deleted.push(new URL(url).pathname);
    return { ok: true, status: 200, text: async () => (opt.method === "GET" ? JSON.stringify(entries) : "{}") };
  };
  return { fetchFn, deleted };
}
const ENTRIES = [
  { entry_id: "a1", domain: "mjpeg", title: URL_TITLE },
  { entry_id: "b2", domain: "mjpeg", title: "Other" },
  { entry_id: "c3", domain: "generic", title: "Cat feeder" },
  { entry_id: "d4", domain: "mjpeg", title: "Cat bowl" },
];
const rm = (extra) => ({ name: "Cat feeder", mjpegUrl: "http://127.0.0.1:8100/cam/Cat%20feeder.mjpg?token=t", token: "T", base: "http://x/api", ...extra });

test("removing deletes only this app's camera: found by its address when nothing was remembered", async () => {
  const { fetchFn, deleted } = removalFetch(ENTRIES);
  assert.equal(await removeMjpegCamera(rm({ fetchFn })), true);
  assert.deepEqual(deleted, ["/api/config/config_entries/entry/a1"]);
});

test("removing uses the remembered entry (custom dashboard name)", async () => {
  const { fetchFn, deleted } = removalFetch(ENTRIES);
  assert.equal(await removeMjpegCamera(rm({ fetchFn, knownEntryId: "d4" })), true);
  assert.deepEqual(deleted, ["/api/config/config_entries/entry/d4"]);
});

test("removing something that is not there does nothing", async () => {
  const { fetchFn, deleted } = removalFetch(ENTRIES);
  assert.equal(await removeMjpegCamera(rm({ fetchFn, name: "Nobody", mjpegUrl: "http://127.0.0.1:8100/cam/Nobody.mjpg?token=t" })), false);
  assert.deepEqual(deleted, []);
});
