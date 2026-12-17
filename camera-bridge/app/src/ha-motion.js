// Motion for cameras that send no alarm of their own (e.g. Axis): watch a Home Assistant sensor.
// Polls Home Assistant's API every couple of seconds; the sensor being "on" (or "Detected") means motion.
const ACTIVE = new Set(["on", "detected", "true"]);

export function watchHaMotion({ registry, token, log, fetchFn = fetch, intervalMs = 2000, base = "http://supervisor/core/api" }) {
  let warnedNoToken = false;
  const failing = new Set();

  async function check(cam) {
    try {
      const r = await fetchFn(`${base}/states/${cam.ha_entity}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) });
      if (!r.ok) throw new Error(`Home Assistant answered ${r.status}${r.status === 404 ? " (no such sensor)" : ""}`);
      const state = String((await r.json()).state ?? "").toLowerCase();
      if (failing.delete(cam.name)) log("info", `${cam.name}: Home Assistant sensor reachable again`);
      if (state === "unavailable" || state === "unknown") return; // keep the last known state
      registry.setMotion(cam.name, ACTIVE.has(state), "Home Assistant sensor", { level: true });
    } catch (e) {
      if (!failing.has(cam.name)) {
        failing.add(cam.name);
        log("warning", `${cam.name}: cannot read ${cam.ha_entity}: ${e.message}`);
      }
    }
  }

  const timer = setInterval(() => {
    const cams = registry.cameras.filter((c) => c.ha_entity);
    if (cams.length && !token) {
      if (!warnedNoToken) log("warning", "cameras use a Home Assistant sensor, but no Home Assistant access token is available");
      warnedNoToken = true;
      return;
    }
    cams.forEach(check);
  }, intervalMs);
  timer.unref?.();
  return { stop: () => clearInterval(timer), check };
}
