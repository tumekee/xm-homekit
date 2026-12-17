// Adds a camera to Home Assistant by running the "MJPEG IP Camera" integration's setup for the user,
// through Home Assistant's own setup interface (the same steps as clicking through Add integration).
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

export async function addMjpegCamera({ name, mjpegUrl, stillUrl, token, base = "http://supervisor/core/api", fetchFn = fetch }) {
  const call = makeCall({ token, base, fetchFn });

  const entity_id = `camera.${slug(name)}`;
  const existing = await call("GET", "/config/config_entries/entry");
  if (Array.isArray(existing) && existing.some((e) => e.domain === "mjpeg" && e.title === name)) return { entity_id, already: true };

  const flow = await call("POST", "/config/config_entries/flow", { handler: "mjpeg", show_advanced_options: false });
  if (flow?.type !== "form") throw new Error(`Home Assistant did not offer the setup form (${flow?.type ?? "no answer"}${flow?.reason ? `: ${flow.reason}` : ""}).`);

  // Fill only the fields this Home Assistant version asks for.
  const wanted = new Set((flow.data_schema ?? []).map((f) => f.name));
  const input = { mjpeg_url: mjpegUrl, still_image_url: stillUrl, username: "", password: "", verify_ssl: true, name };
  const data = Object.fromEntries(Object.entries(input).filter(([k]) => wanted.has(k)));
  if (!wanted.has("mjpeg_url")) {
    await call("DELETE", `/config/config_entries/flow/${flow.flow_id}`).catch(() => {});
    throw new Error("This Home Assistant's camera setup form looks different from expected. Add the camera by hand.");
  }

  const done = await call("POST", `/config/config_entries/flow/${flow.flow_id}`, data);
  if (done?.type === "create_entry") return { entity_id, already: false, title: done.title };
  await call("DELETE", `/config/config_entries/flow/${flow.flow_id}`).catch(() => {});
  const code = done?.errors?.base ?? done?.reason ?? "unknown";
  throw new Error(`${REASONS[code] ?? `Home Assistant refused it (${code})`}.`);
}

/** Remove the camera this app added (matched by integration and name). Returns true if one was removed. */
export async function removeMjpegCamera({ name, token, base = "http://supervisor/core/api", fetchFn = fetch }) {
  const call = makeCall({ token, base, fetchFn });
  const entries = await call("GET", "/config/config_entries/entry");
  const mine = (Array.isArray(entries) ? entries : []).filter((e) => e.domain === "mjpeg" && e.title === name);
  for (const e of mine) await call("DELETE", `/config/config_entries/entry/${e.entry_id}`);
  return mine.length > 0;
}
