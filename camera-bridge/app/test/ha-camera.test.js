import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { addMjpegCamera } from "../src/ha-camera.js";

// A tiny stand-in for Home Assistant's setup interface.
async function fakeHa({ entries = [], schema = ["mjpeg_url", "still_image_url", "username", "password", "verify_ssl", "name"], finish = { type: "create_entry", title: "Cat feeder" }, deny = 0 } = {}) {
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
      send(404, { message: "no" });
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return { server, seen, base: `http://127.0.0.1:${server.address().port}` };
}
const args = (base) => ({ name: "Cat feeder", mjpegUrl: "http://127.0.0.1:8100/cam/x.mjpg?token=t", stillUrl: "http://127.0.0.1:8100/cam/x.jpg?token=t", token: "T", base });

test("adds the camera through the setup flow and returns its entity id", async () => {
  const ha = await fakeHa();
  const r = await addMjpegCamera(args(ha.base));
  assert.deepEqual(r, { entity_id: "camera.cat_feeder", already: false, title: "Cat feeder" });
  const post = ha.seen.find((s) => s.url.endsWith("/flow/F1"));
  assert.equal(post.body.mjpeg_url, "http://127.0.0.1:8100/cam/x.mjpg?token=t");
  assert.equal(post.body.name, "Cat feeder");
  assert.ok(ha.seen.every((s) => s.auth === "Bearer T"));
  ha.server.close();
});

test("sends only the fields the form asks for", async () => {
  const ha = await fakeHa({ schema: ["mjpeg_url", "still_image_url"] });
  await addMjpegCamera(args(ha.base));
  const post = ha.seen.find((s) => s.url.endsWith("/flow/F1"));
  assert.deepEqual(Object.keys(post.body).sort(), ["mjpeg_url", "still_image_url"]);
  ha.server.close();
});

test("a camera already added is left alone", async () => {
  const ha = await fakeHa({ entries: [{ domain: "mjpeg", title: "Cat feeder" }] });
  const r = await addMjpegCamera(args(ha.base));
  assert.equal(r.already, true);
  assert.ok(!ha.seen.some((s) => s.method === "POST"));
  ha.server.close();
});

test("an unreachable picture address is explained and the half-made setup is cancelled", async () => {
  const ha = await fakeHa({ finish: { type: "form", errors: { base: "cannot_connect" } } });
  await assert.rejects(addMjpegCamera(args(ha.base)), /could not open the picture address/);
  assert.ok(ha.seen.some((s) => s.method === "DELETE"));
  ha.server.close();
});

test("a refusal by Home Assistant points to the manual steps", async () => {
  const ha = await fakeHa({ deny: 403 });
  await assert.rejects(addMjpegCamera(args(ha.base)), /by hand/);
  ha.server.close();
});

test("no token means a clear message", async () => {
  await assert.rejects(addMjpegCamera({ ...args("http://x"), token: "" }), /no Home Assistant access token/);
});

import { removeMjpegCamera } from "../src/ha-camera.js";

test("removing deletes only this app's matching camera entries", async () => {
  const deleted = [];
  const entries = [
    { entry_id: "a1", domain: "mjpeg", title: "Cat feeder" },
    { entry_id: "b2", domain: "mjpeg", title: "Other" },
    { entry_id: "c3", domain: "generic", title: "Cat feeder" },
  ];
  const fetchFn = async (url, opt) => {
    const path = new URL(url).pathname;
    if (opt.method === "DELETE") deleted.push(path);
    return { ok: true, status: 200, text: async () => (opt.method === "GET" ? JSON.stringify(entries) : "{}") };
  };
  assert.equal(await removeMjpegCamera({ name: "Cat feeder", token: "T", base: "http://x/api", fetchFn }), true);
  assert.deepEqual(deleted, ["/api/config/config_entries/entry/a1"]);
  assert.equal(await removeMjpegCamera({ name: "Nobody", token: "T", base: "http://x/api", fetchFn }), false);
});
