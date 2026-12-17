// Adds a camera to Home Assistant by running the "MJPEG IP Camera" integration's setup for the user,
// through Home Assistant's own setup interface (the same steps as clicking through Add integration).
// Home Assistant names such a camera after its web address, so afterwards the camera is renamed
// (display name and entity id) over Home Assistant's websocket.
const slug = (s) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

const REASONS = {
  cannot_connect: "Home Assistant could not open the picture address (is the app's dashboard feed reachable from Home Assistant?)",
  invalid_auth: "The picture address was refused",
  unknown: "Home Assistant gave an unknown error",
};

function makeCall({ token, base, fetchFn }) {
  if (!token) throw new Error("This app has no Home Assistant access token, so it cannot add cameras itself.");
  return async (method, path, body) => {
    const r = await fetchFn(base + path, {
      method,
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    if (r.status === 401 || r.status === 403) throw new Error("Home Assistant did not allow this app to add integrations. Add the camera by hand with the steps in the Dashboard window.");
    if (!r.ok) throw new Error(`Home Assistant answered ${r.status}${json?.message ? `: ${json.message}` : ""}`);
    return json;
  };
}

/** How Home Assistant titles a camera it set up from this address: host and path, no query. */
function addressTitle(mjpegUrl) {
  const u = new URL(mjpegUrl);
  return `${u.host}${u.pathname}`;
}

/** Is this config entry the camera we set up for `name`? (named already, or still titled by its address) */
function isOurs(entry, name, mjpegUrl) {
  if (entry.domain !== "mjpeg") return false;
  const title = String(entry.title ?? "");
  if (title === name || title === addressTitle(mjpegUrl)) return true;
  try {
    return decodeURIComponent(title) === decodeURIComponent(addressTitle(mjpegUrl));
  } catch {
    return false;
  }
}

/** A small Home Assistant websocket session: send(type, fields) resolves with the result. */
async function wsOpen({ token, url, WS }) {
  if (!WS) throw new Error("this Node version has no WebSocket support");
  const ws = new WS(url);
  const pending = new Map();
  let nextId = 1;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Home Assistant's websocket did not answer")), 15_000);
    const fail = (m) => {
      clearTimeout(timer);
      reject(new Error(m));
    };
    ws.onerror = () => fail("cannot open Home Assistant's websocket");
    ws.onmessage = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: token }));
      else if (m.type === "auth_ok") {
        clearTimeout(timer);
        resolve();
      } else if (m.type === "auth_invalid") fail("Home Assistant refused the app's websocket login");
      else if (m.type === "result") {
        const p = pending.get(m.id);
        if (!p) return;
        pending.delete(m.id);
        if (m.success) p.resolve(m.result);
        else p.reject(new Error(m.error?.message ?? "request failed"));
      }
    };
  });
  return {
    send: (type, fields = {}) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, type, ...fields }));
        setTimeout(() => pending.delete(id) && reject(new Error("Home Assistant did not answer in time")), 15_000).unref?.();
      }),
    close: () => ws.close(),
  };
}

/** Give the camera its real name and a clean entity id. Returns an error message, or undefined on success. */
async function rename({ entryId, name, token, wsUrl, WS }) {
  let ws;
  try {
    ws = await wsOpen({ token, url: wsUrl, WS });
    const entities = await ws.send("config/entity_registry/list");
    for (const e of entities.filter((x) => x.config_entry_id === entryId)) {
      try {
        await ws.send("config/entity_registry/update", { entity_id: e.entity_id, name, new_entity_id: `camera.${slug(name)}` });
      } catch {
        await ws.send("config/entity_registry/update", { entity_id: e.entity_id, name }); // entity id taken: keep it, still set the name
      }
    }
    await ws.send("config_entries/update", { entry_id: entryId, title: name });
    return undefined;
  } catch (e) {
    return `added, but could not rename it: ${e.message}`;
  } finally {
    ws?.close();
  }
}

export async function addMjpegCamera({ name, displayName = name, knownEntryId, mjpegUrl, stillUrl, token, base = "http://supervisor/core/api", wsUrl = "ws://supervisor/core/websocket", WS = globalThis.WebSocket, fetchFn = fetch }) {
  const call = makeCall({ token, base, fetchFn });
  const entity_id = `camera.${slug(displayName)}`;
  const listAll = async () => {
    const all = await call("GET", "/config/config_entries/entry");
    return (Array.isArray(all) ? all : []).filter((e) => e.domain === "mjpeg");
  };
  // Our entry: the one we remembered, else (older ones) a title that is the camera's name or its address.
  const findOurs = async () => {
    const all = await listAll();
    return all.find((e) => e.entry_id === knownEntryId) ?? all.find((e) => isOurs(e, name, mjpegUrl) || e.title === displayName);
  };

  const existing = await findOurs();
  if (existing) {
    const note = existing.title !== displayName ? await rename({ entryId: existing.entry_id, name: displayName, token, wsUrl, WS }) : undefined;
    return { entity_id, already: true, entry_id: existing.entry_id, note };
  }

  const flow = await call("POST", "/config/config_entries/flow", { handler: "mjpeg", show_advanced_options: false });
  if (flow?.type !== "form") throw new Error(`Home Assistant did not offer the setup form (${flow?.type ?? "no answer"}${flow?.reason ? `: ${flow.reason}` : ""}).`);

  // Fill only the fields this Home Assistant version asks for.
  const wanted = new Set((flow.data_schema ?? []).map((f) => f.name));
  const input = { mjpeg_url: mjpegUrl, still_image_url: stillUrl, username: "", password: "", verify_ssl: true, name: displayName };
  const data = Object.fromEntries(Object.entries(input).filter(([k]) => wanted.has(k)));
  if (!wanted.has("mjpeg_url")) {
    await call("DELETE", `/config/config_entries/flow/${flow.flow_id}`).catch(() => {});
    throw new Error("This Home Assistant's camera setup form looks different from expected. Add the camera by hand.");
  }

  const done = await call("POST", `/config/config_entries/flow/${flow.flow_id}`, data);
  if (done?.type === "create_entry") {
    const entry_id = done.result?.entry_id ?? (await findOurs())?.entry_id;
    const note = entry_id && done.title !== displayName ? await rename({ entryId: entry_id, name: displayName, token, wsUrl, WS }) : entry_id ? undefined : "added, but could not find it to rename it";
    return { entity_id, already: false, entry_id, title: done.title, note };
  }
  await call("DELETE", `/config/config_entries/flow/${flow.flow_id}`).catch(() => {});
  if (done?.reason === "already_configured") return { entity_id, already: true, entry_id: (await findOurs())?.entry_id };
  const code = done?.errors?.base ?? done?.reason ?? "unknown";
  throw new Error(`${REASONS[code] ?? `Home Assistant refused it (${code})`}.`);
}

/** Remove the camera this app added (the remembered entry, else matched by name or address). True if one was removed. */
export async function removeMjpegCamera({ name, displayName = name, knownEntryId, mjpegUrl, token, base = "http://supervisor/core/api", fetchFn = fetch }) {
  const call = makeCall({ token, base, fetchFn });
  const entries = await call("GET", "/config/config_entries/entry");
  const mine = (Array.isArray(entries) ? entries : []).filter((e) => e.domain === "mjpeg" && (e.entry_id === knownEntryId || (!knownEntryId && (isOurs(e, name, mjpegUrl) || e.title === displayName))));
  for (const e of mine) await call("DELETE", `/config/config_entries/entry/${e.entry_id}`);
  return mine.length > 0;
}
