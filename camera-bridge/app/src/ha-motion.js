// Motion from Home Assistant: each camera lists the sensors that trigger it ("motion triggers"), and
// motion is on while any of them is on. The camera's own alarm push arrives this way too, through the
// "Chinese Camera Alarms" integration's sensors.
//
// State changes come over Home Assistant's websocket as they happen (no polling delay, which matters
// for the start of a recording). If the link drops, every trigger counts as off until it is back.
const ACTIVE = new Set(["on", "detected", "true"]);
const MOTION_CLASSES = new Set(["motion", "occupancy", "moving", "presence", "sound", "vibration"]);

export function watchHaMotion({
  registry,
  token,
  log,
  WS = globalThis.WebSocket,
  url = "ws://supervisor/core/websocket",
  intervalMs = 2000,
  retryMs = 5000,
  onAlarmSensors = () => {}, // (cameraName, [entity ids]): sensors found for a camera's old Alarm ID
}) {
  const states = new Map(); // entity id -> { state, name, deviceClass, alarmId, deviceId }
  let ws = null;
  let connected = false;
  let stopped = false;
  let retryTimer = null;
  let warned = "";
  const warnOnce = (msg) => {
    if (warned !== msg) log("warning", msg);
    warned = msg;
  };

  const record = (s) => ({
    state: String(s.state ?? "").toLowerCase(),
    name: String(s.attributes?.friendly_name ?? ""),
    deviceClass: String(s.attributes?.device_class ?? ""),
    alarmId: typeof s.attributes?.alarm_id === "string" ? s.attributes.alarm_id : "",
    deviceId: typeof s.attributes?.device_id === "string" ? s.attributes.device_id : "",
  });

  /** Work out each camera's motion from its triggers and tell the registry (safe to call often). */
  function apply() {
    for (const cam of registry.cameras) {
      // A camera saved with the old Alarm ID: use the integration's sensor(s) for that ID once they exist.
      if (cam.alarm_id && connected) {
        const ids = [...states].filter(([, r]) => r.alarmId && (r.alarmId === cam.alarm_id || r.deviceId === cam.alarm_id)).map(([id]) => id);
        if (ids.length) {
          try {
            onAlarmSensors(cam.name, ids);
          } catch (e) {
            warnOnce(`${cam.name}: could not switch to the alarm sensor: ${e.message}`);
          }
        }
      }
    }
    for (const cam of registry.cameras) {
      const active = (cam.motion_triggers ?? []).find((id) => ACTIVE.has(states.get(id)?.state));
      registry.setMotion(cam.name, !!active, active ? `sensor ${active}` : "sensors off", { level: true, source: "ha" });
    }
  }

  function drop(reason) {
    if (ws) {
      ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      ws = null;
    }
    if (connected) log("warning", `lost the link to Home Assistant (${reason}); motion triggers are off until it is back`);
    else warnOnce(`cannot reach Home Assistant for motion triggers: ${reason}`);
    connected = false;
    states.clear();
    apply();
    if (!stopped) {
      clearTimeout(retryTimer);
      retryTimer = setTimeout(connect, retryMs);
      retryTimer.unref?.();
    }
  }

  function connect() {
    if (stopped) return;
    if (!token) return warnOnce("no Home Assistant access token is available, so motion triggers cannot work");
    if (!WS) return warnOnce("this Node version has no WebSocket support, so motion triggers cannot work");
    let sock;
    try {
      sock = new WS(url);
    } catch (e) {
      return drop(e.message);
    }
    ws = sock;
    const hello = setTimeout(() => ws === sock && !connected && drop("no answer"), 15_000);
    hello.unref?.();
    sock.onerror = () => ws === sock && drop("connection failed");
    sock.onclose = () => ws === sock && drop("connection closed");
    sock.onmessage = (ev) => {
      if (ws !== sock) return;
      let m;
      try {
        m = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (m.type === "auth_required") sock.send(JSON.stringify({ type: "auth", access_token: token }));
      else if (m.type === "auth_invalid") drop("Home Assistant refused the app's login");
      else if (m.type === "auth_ok") {
        // Subscribe first, then ask for everything, so no change can fall between the two.
        sock.send(JSON.stringify({ id: 1, type: "subscribe_events", event_type: "state_changed" }));
        sock.send(JSON.stringify({ id: 2, type: "get_states" }));
      } else if (m.type === "result" && m.id === 2) {
        if (!m.success || !Array.isArray(m.result)) return drop("Home Assistant would not list its sensors");
        states.clear();
        for (const s of m.result) if (s?.entity_id) states.set(s.entity_id, record(s));
        if (warned || !connected) log("info", "linked to Home Assistant for motion triggers");
        warned = "";
        connected = true;
        apply();
      } else if (m.type === "event" && m.event?.event_type === "state_changed") {
        const d = m.event.data ?? {};
        if (!d.entity_id) return;
        if (d.new_state) states.set(d.entity_id, record(d.new_state));
        else states.delete(d.entity_id);
        if (connected) apply();
      }
    };
  }

  // Also re-apply on a timer: cheap, and it picks up cameras whose trigger list was just edited.
  const timer = setInterval(apply, intervalMs);
  timer.unref?.();
  connect();

  return {
    apply,
    connected: () => connected,
    /** Name and state of one entity, for showing a camera's triggers. */
    info: (id) => {
      const r = states.get(id);
      return r ? { name: r.name, state: r.state } : null;
    },
    /** Sensors offered in the camera form: camera alarms first, then motion-like sensors, then the rest. */
    sensors: () =>
      [...states]
        .filter(([id]) => id.startsWith("binary_sensor."))
        .map(([id, r]) => ({ id, name: r.name, state: r.state, alarm: !!r.alarmId, rank: r.alarmId ? 0 : MOTION_CLASSES.has(r.deviceClass) ? 1 : 2 }))
        .sort((a, b) => a.rank - b.rank || a.id.localeCompare(b.id))
        .slice(0, 400)
        .map(({ rank, ...s }) => s),
    stop: () => {
      stopped = true;
      clearInterval(timer);
      clearTimeout(retryTimer);
      if (ws) {
        ws.onmessage = ws.onclose = ws.onerror = null;
        try {
          ws.close();
        } catch {
          /* already closed */
        }
      }
    },
  };
}
