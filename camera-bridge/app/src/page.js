// The settings page itself (HTML + a little script). Built with DOM calls, never innerHTML,
// so camera names and log lines can't inject markup.
export const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Cameras</title>
<style>
  :root { color-scheme: light dark; --bg:#f4f5f7; --card:#fff; --text:#1c1e21; --muted:#6b7280; --line:#e2e5ea; --accent:#2563eb; --ok:#15803d; --warn:#b45309; --bad:#b91c1c; }
  @media (prefers-color-scheme: dark) { :root { --bg:#14161a; --card:#1e2127; --text:#e8eaed; --muted:#9aa3b2; --line:#303540; --accent:#60a5fa; --ok:#4ade80; --warn:#fbbf24; --bad:#f87171; } }
  * { box-sizing: border-box; }
  body { margin:0; font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,sans-serif; background:var(--bg); color:var(--text); }
  main { max-width: 880px; margin: 0 auto; padding: 20px 16px 60px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 16px; margin: 28px 0 10px; }
  .sub { color: var(--muted); margin: 0 0 18px; }
  .card { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 14px 16px; margin-bottom: 12px; }
  .row { display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
  .grow { flex: 1; }
  .name { font-weight: 600; font-size: 16px; }
  .badge { font-size: 12px; padding: 2px 9px; border-radius: 99px; border: 1px solid var(--line); color: var(--muted); }
  .badge.ok { color: var(--ok); border-color: var(--ok); } .badge.warn { color: var(--warn); border-color: var(--warn); } .badge.bad { color: var(--bad); border-color: var(--bad); }
  .meta { color: var(--muted); font-size: 13px; margin-top: 6px; word-break: break-all; }
  button { font: inherit; padding: 6px 12px; border-radius: 8px; border: 1px solid var(--line); background: var(--card); color: var(--text); cursor: pointer; }
  button:hover { border-color: var(--accent); } button.primary { background: var(--accent); border-color: var(--accent); color: #fff; } button.danger:hover { border-color: var(--bad); color: var(--bad); }
  table { width:100%; border-collapse: collapse; font-size: 14px; } td, th { text-align:left; padding: 6px 4px; border-bottom: 1px solid var(--line); }
  dl { display:grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0; font-size: 14px; } dt { color: var(--muted); } dd { margin: 0; word-break: break-all; }
  pre { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: 12px; max-height: 320px; overflow: auto; font-size: 12px; white-space: pre-wrap; margin: 0; }
  dialog { border: 1px solid var(--line); border-radius: 14px; background: var(--card); color: var(--text); width: min(520px, 94vw); padding: 18px; }
  dialog::backdrop { background: rgba(0,0,0,.45); }
  label { display:block; font-size: 13px; color: var(--muted); margin: 12px 0 4px; }
  input, select { width: 100%; font: inherit; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--text); }
  .hint { font-size: 12px; color: var(--muted); margin-top: 3px; }
  label.check { display: flex; gap: 8px; align-items: flex-start; font-weight: normal; margin-top: 6px; }
  label.check input { width: auto; margin-top: 3px; }
  .err { color: var(--bad); margin-top: 10px; min-height: 1.3em; font-size: 14px; }
  .qrbox { margin-top: 10px; align-items: flex-start; } .qrbox img { background: #fff; padding: 6px; border-radius: 8px; }
  .empty { color: var(--muted); padding: 18px; text-align: center; }
  .pad { display: grid; grid-template-columns: repeat(3, 52px); gap: 4px; }
  .pad button { height: 52px; padding: 0; touch-action: none; user-select: none; }
  #vPtz button { touch-action: none; user-select: none; }
</style></head>
<body><main>
  <div class="row"><div class="grow"><h1>Cameras in Apple Home</h1><p class="sub" id="sub">Loading…</p></div>
  <button class="primary" id="add">Add camera</button></div>
  <div id="cameras"></div>
  <h2>Settings</h2><div class="card"><dl id="info"></dl>
    <p class="hint">Log level and the default motion smoothing are changed in the add-on's Configuration tab. The camera alarm port is set in the Chinese Camera Alarms integration.</p></div>
  <h2>Log</h2><pre id="log"></pre>
</main>
<dialog id="viewer" style="width:min(1000px,96vw)">
  <div class="row"><div class="name grow" id="vTitle"></div><button id="vClose">Close</button></div>
  <img id="vImg" alt="Live video" style="width:100%;margin-top:10px;border-radius:8px;background:#000;min-height:200px">
  <div class="hint" id="vMsg"></div>
  <div class="hint">Live view for checking the camera. Video is lower quality than in the Home app, and stops when you close this.</div>
  <div id="vPtz" style="display:none;margin-top:12px">
    <div class="row" style="align-items:flex-start;gap:22px">
      <div class="pad"><span></span><button id="pUp" title="Tilt up">&#9650;</button><span></span><button id="pLeft" title="Pan left">&#9664;</button><span></span><button id="pRight" title="Pan right">&#9654;</button><span></span><button id="pDown" title="Tilt down">&#9660;</button><span></span></div>
      <div class="row" style="flex-direction:column;align-items:stretch"><button id="pIn" title="Zoom in">Zoom +</button><button id="pOut" title="Zoom out">Zoom &minus;</button></div>
      <div class="grow"><div class="row" id="pPresets"></div><div class="row" style="margin-top:8px"><button id="pSave">Save where it points as a preset…</button></div></div>
    </div>
    <div class="hint" id="vPtzMsg">Hold a button to move; let go to stop.</div>
  </div>
</dialog>
<dialog id="feedDlg" style="width:min(720px,96vw)">
  <div class="row"><div class="name grow" id="fTitle"></div><button id="fClose">Close</button></div>
  <div class="row" style="margin-top:10px"><button class="primary" id="fAdd">Add to Home Assistant</button><span class="hint grow" id="fMsg">Adds this camera for you. Or do it by hand with the steps below.</span></div>
  <label>Live picture address (MJPEG)</label><input id="fMjpg" readonly>
  <label>Still picture address</label><input id="fJpg" readonly>
  <div class="hint">Keep these private: anyone who has them can see this camera. They only work from the Home Assistant machine itself.</div>
  <ol class="hint" style="padding-left:18px;line-height:1.6">
    <li>In Home Assistant: Settings, Devices and services, Add integration, choose <b>MJPEG IP Camera</b>.</li>
    <li>Paste the live address as <b>MJPEG URL</b> and the still address as <b>Still Image URL</b>. Leave the username and password empty.</li>
    <li>Then add a <b>Picture entity</b> card (or Picture glance) to your dashboard and pick that camera.</li>
  </ol>
</dialog>
<dialog id="dlg"><form method="dialog" id="form">
  <div class="name" id="dlgTitle"></div>
  <label>Name (shown in the Home app)</label><input id="f_name" maxlength="60" required>
  <label>Motion triggers (Home Assistant sensors)</label>
  <div id="trigList"></div>
  <select id="f_pick" style="margin-top:6px"><option value="">Add a sensor from Home Assistant…</option></select>
  <div class="hint" id="h_pick">Choosing one adds it. Motion is on while any trigger is on. A Chinese camera's own alarm is listed under Camera alarms once the camera has sent one (or after you add it by hand in the Chinese Camera Alarms integration).</div>
  <div class="row" style="margin-top:6px"><div class="grow"><input id="f_trigger" placeholder="Not in the list? Type its entity ID, e.g. input_boolean.record" autocomplete="off"></div><button type="button" id="trigAdd">Add</button></div>
  <div class="hint" id="h_alarm"></div>
  <label>Main stream address (recording)</label><input id="f_rtsp_url" placeholder="rtsp://…">
  <div class="hint" id="h_rtsp"></div>
  <label>Live view stream address (optional, lighter)</label><input id="f_live_url" placeholder="rtsp://…">
  <label>Motion smoothing (optional, seconds; blank = app default <span id="dflt"></span>)</label>
  <div class="row">
    <div class="grow"><input id="f_hold_seconds" type="number" min="0" max="600" placeholder="Hold"><div class="hint">Hold: stay on this long after the triggers go off (joins flicker)</div></div>
    <div class="grow"><input id="f_min_seconds" type="number" min="0" max="600" placeholder="Minimum"><div class="hint">Minimum: shortest motion event</div></div>
    <div class="grow"><input id="f_max_seconds" type="number" min="0" max="3600" placeholder="Maximum"><div class="hint">Maximum: cut one event after this long</div></div>
  </div>
  <label>Picture options (optional)</label>
  <label class="check"><input type="checkbox" id="f_fast_start"> Fast start: keep a connection open so live view and the Home app picture appear at once (video only, no sound)</label>
  <label class="check"><input type="checkbox" id="f_video_motion"> Motion from the picture: built-in monitor for cameras with no motion sensor (watches the video for movement)</label>
  <div class="row"><div class="grow"><input id="f_motion_sensitivity" type="number" min="1" max="10" placeholder="Sensitivity 1-10 (default 5)"><div class="hint">Picture motion sensitivity: higher notices smaller movement, and false alarms rise too</div></div></div>
  <label>Name on the Home Assistant dashboard (optional; blank = the camera name)</label><input id="f_ha_name" maxlength="60" placeholder="e.g. Cat feeder">
  <label>Pan / tilt / zoom (optional, for a camera that moves)</label>
  <div class="hint">Behind the NVR: its address (e.g. 10.1.1.90) and the camera's channel number there (the first channel is 0). Or the camera's own address with channel 0. It only logs in when you use it.</div>
  <div class="row"><div class="grow"><input id="f_ptz_host" placeholder="Address, e.g. 10.1.1.90"></div><div style="width:110px"><input id="f_ptz_channel" type="number" min="0" max="31" placeholder="Channel"></div></div>
  <div class="row" style="margin-top:6px"><div class="grow"><input id="f_ptz_user" placeholder="User name" autocomplete="off"></div><div class="grow"><input id="f_ptz_password" type="password" placeholder="Password" autocomplete="new-password"></div></div>
  <div class="hint" id="h_ptz_pw"></div>
  <input id="f_ptz_presets" style="margin-top:6px" placeholder="Presets, e.g. Gate=1, Coop=2 (name = the camera's preset number)">
  <label class="check"><input type="checkbox" id="f_ptz_buttons"> Show the presets, Look left / right / up / down and Zoom as buttons in the Home app</label>
  <label class="check"><input type="checkbox" id="f_ptz_tilt"> Also try HomeKit's tilt-angle control (experimental: the Home app may ignore it)</label>
  <label>Pairing code (optional)</label><input id="f_pin" placeholder="031-45-154">
  <div class="err" id="err"></div>
  <div class="row" style="margin-top:8px"><span class="grow"></span><button type="button" id="cancel">Cancel</button><button class="primary" id="save" type="submit">Save</button></div>
</form></dialog>
<script>
const base = location.pathname.endsWith("/") ? location.pathname : location.pathname + "/";
const $ = (id) => document.getElementById(id);
const h = (tag, attrs, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) k === "class" ? (e.className = v) : k.startsWith("on") ? e.addEventListener(k.slice(2), v) : e.setAttribute(k, v);
  for (const k of kids.flat()) if (k != null) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};
async function api(method, path, body) {
  const r = await fetch(base + path, { method, headers: { "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || r.statusText);
  return j;
}
const ago = (t) => { if (!t) return "never"; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? s + " s ago" : s < 3600 ? Math.round(s / 60) + " min ago" : s < 86400 ? Math.round(s / 3600) + " h ago" : Math.round(s / 86400) + " days ago"; };
const badge = (text, cls) => h("span", { class: "badge " + (cls || "") }, text);

let editing = null; // camera name being edited, or null when adding
let cameras = [];
let lastInfo = {};

function render(s) {
  cameras = s.cameras;
  lastInfo = s.info;
  $("sub").textContent = s.cameras.length ? s.cameras.length + " camera" + (s.cameras.length > 1 ? "s" : "") + " published to HomeKit" : "No cameras yet";
  const box = $("cameras"); box.replaceChildren();
  if (!s.cameras.length) box.append(h("div", { class: "card empty" }, "No cameras yet. Press “Add camera”."));
  for (const c of s.cameras) {
    box.append(h("div", { class: "card" },
      h("div", { class: "row" }, h("span", { class: "name grow" }, c.name),
        c.motion ? badge("Motion", "warn") : null,
        badge(c.paired ? "In Home app" : "Not added to Home yet", c.paired ? "ok" : "warn"),
        badge(c.recording ? "Recording on" : "Recording off", c.recording ? "ok" : ""),
        c.liveViews ? badge(c.liveViews + " watching", "ok") : null),
      h("div", { class: "meta" }, "Motion triggers: " + (c.triggers.length ? c.triggers.map((t) => (t.name || t.id) + " (" + t.state + ")").join(", ") : c.video_motion ? "the picture only" : "none") + "  ·  Last motion: " + ago(c.lastAlarm)),
      c.alarm_id ? h("div", { class: "meta" }, "Waiting for the Chinese Camera Alarms integration to create a sensor for alarm ID " + c.alarm_id + " (it appears at the camera's next alarm).") : null,
      c.fast_start || c.video_motion ? h("div", { class: "meta" }, "Picture source: " + (c.source ? "connected" : "not connected") + (c.fast_start ? "  ·  fast start" : "") + (c.video_motion ? "  ·  motion from picture (sensitivity " + (c.motion_sensitivity || 5) + ")" : "")) : null,
      c.smoothing ? h("div", { class: "meta" }, "Motion smoothing: hold " + c.smoothing.hold + " s, minimum " + c.smoothing.min + " s, maximum " + c.smoothing.max + " s") : null,
      h("div", { class: "meta" }, "Stream: " + c.rtsp_url + (c.live_url ? "  ·  Live: " + c.live_url : "")),
      c.paired ? null : h("div", { class: "row qrbox" },
        h("img", { src: base + "api/cameras/" + encodeURIComponent(c.name) + "/qr.svg", alt: "HomeKit pairing QR code", width: "150", height: "150" }),
        h("div", { class: "meta grow" }, "To add it to Apple Home: open the Home app, tap + then Add Accessory, and scan this code. Or choose More options and enter " + c.pin + ".")),
      h("div", { class: "row", style: "margin-top:10px" },
        h("button", { class: "primary", onclick: () => watch(c) }, "Watch"),
        h("button", { onclick: () => act(() => api("POST", "api/cameras/" + encodeURIComponent(c.name) + "/test-motion")) }, "Test motion"),
        h("button", { onclick: () => showFeed(c) }, "Dashboard"),
        h("button", { onclick: () => openForm(c) }, "Edit"),
        h("button", { class: "danger", onclick: () => remove(c) }, "Remove"))));
  }
  const i = s.info, dl = $("info"); dl.replaceChildren();
  for (const [k, v] of [["Version", i.version], ["Motion smoothing (default)", i.smoothing ? "hold " + i.smoothing.hold + " s, minimum " + i.smoothing.min + " s, maximum " + i.smoothing.max + " s" : "-"], ["Home Assistant sensors", i.haConnected ? "connected" : "not connected (motion triggers are off)"], ["Log level", i.logLevel], ["ffmpeg", i.ffmpeg], ["Data folder", i.dataDir], ["Running for", Math.round(i.uptime / 60) + " min"]]) dl.append(h("dt", {}, k), h("dd", {}, String(v)));
  const log = $("log"), atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 20;
  log.textContent = s.logs.join("\\n"); if (atEnd) log.scrollTop = log.scrollHeight;
}

async function refresh() { try { render(await api("GET", "api/state")); } catch (e) { $("sub").textContent = "Cannot reach the add-on: " + e.message; } }
async function act(fn) { try { await fn(); } catch (e) { alert(e.message); } refresh(); }
function remove(c) {
  if (confirm("Remove “" + c.name + "”?\\n\\nIt will also need removing from the Home app, and its HomeKit pairing is forgotten.")) act(() => api("DELETE", "api/cameras/" + encodeURIComponent(c.name)));
}

let triggers = []; // the motion triggers in the form being edited
function renderTriggers() {
  const box = $("trigList"); box.replaceChildren();
  if (!triggers.length) box.append(h("div", { class: "hint" }, "None yet."));
  triggers.forEach((id, i) => box.append(h("div", { class: "row", style: "margin:4px 0" },
    h("span", { class: "grow" }, (sensorNames[id] ? sensorNames[id] + "  ·  " : "") + id),
    h("button", { type: "button", onclick: () => { triggers.splice(i, 1); renderTriggers(); } }, "Remove"))));
  renderPicker();
}
let sensorNames = {};
let sensors = []; // Home Assistant's binary sensors, for the dropdown
function renderPicker() {
  const pick = $("f_pick");
  pick.replaceChildren(h("option", { value: "" }, sensors.length ? "Add a sensor from Home Assistant…" : "No sensors found in Home Assistant"));
  const left = sensors.filter((s) => !triggers.includes(s.id)); // ones already added are not offered again
  for (const [label, list] of [["Camera alarms", left.filter((s) => s.alarm)], ["Other sensors", left.filter((s) => !s.alarm)]]) {
    if (!list.length) continue;
    const group = h("optgroup", { label });
    for (const s of list) group.append(h("option", { value: s.id }, (s.name || s.id) + "  ·  " + s.id + "  (" + s.state + ")"));
    pick.append(group);
  }
  pick.value = "";
}
function addTrigger() {
  const id = $("f_trigger").value.trim().toLowerCase();
  if (!id) return true;
  if (!/^[a-z0-9_]+[.][a-z0-9_]+$/.test(id)) { $("err").textContent = "A motion trigger must look like binary_sensor.front_motion"; return false; }
  if (!triggers.includes(id)) triggers.push(id);
  $("f_trigger").value = ""; $("err").textContent = ""; renderTriggers();
  return true;
}
async function loadSensors() {
  try {
    const r = await api("GET", "api/sensors");
    sensors = r.sensors;
    sensorNames = {};
    for (const s of sensors) sensorNames[s.id] = s.name;
    renderTriggers();
  } catch (e) { sensors = []; renderPicker(); $("h_pick").textContent = "Could not load the sensor list from Home Assistant (" + e.message + "). Type the entity ID below instead."; }
}

function openForm(cam) {
  editing = cam ? cam.name : null;
  $("dlgTitle").textContent = cam ? "Edit " + cam.name : "Add camera";
  $("f_name").value = cam ? cam.name : ""; $("f_name").readOnly = !!cam;
  triggers = cam ? cam.motion_triggers.slice() : [];
  $("f_trigger").value = ""; renderTriggers(); loadSensors();
  $("h_alarm").textContent = cam && cam.alarm_id ? "This camera still has the old alarm ID " + cam.alarm_id + ". Its sensor is added here by itself once the Chinese Camera Alarms integration has seen an alarm from it." : "";
  for (const k of ["hold", "min", "max"]) $("f_" + k + "_seconds").value = cam ? cam[k + "_seconds"] : "";
  $("f_ha_name").value = cam ? cam.ha_name : "";
  $("f_fast_start").checked = !!(cam && cam.fast_start);
  $("f_video_motion").checked = !!(cam && cam.video_motion);
  $("f_motion_sensitivity").value = cam ? cam.motion_sensitivity : "";
  const d = lastInfo.smoothing; $("dflt").textContent = d ? "(hold " + d.hold + ", min " + d.min + ", max " + d.max + ")" : "";
  const pz = cam && cam.ptz;
  $("f_ptz_host").value = pz ? pz.host : ""; $("f_ptz_channel").value = pz ? pz.channel : "";
  $("f_ptz_user").value = pz ? pz.user : ""; $("f_ptz_password").value = "";
  $("f_ptz_presets").value = pz ? pz.presetText : "";
  $("f_ptz_buttons").checked = pz ? pz.buttons : true; $("f_ptz_tilt").checked = pz ? pz.tilt : true;
  $("h_ptz_pw").textContent = pz && pz.hasPassword ? "Password is saved. Leave the box empty to keep it. Clear the address to remove PTZ." : "";
  $("f_rtsp_url").value = ""; $("f_live_url").value = ""; $("f_pin").value = cam ? cam.pin : "";
  $("f_rtsp_url").required = !cam;
  $("h_rtsp").textContent = cam ? "Currently " + cam.rtsp_url + ". Leave blank to keep it." : "";
  $("err").textContent = "";
  $("dlg").showModal();
}
let ptzCam = null; // camera the pad controls, while the viewer is open
let ptzChain = Promise.resolve(); // commands go out one after another, so "stop" can never overtake "move"
function ptzCall(body) {
  const name = ptzCam;
  if (!name) return ptzChain;
  ptzChain = ptzChain.then(() => api("POST", "api/cameras/" + encodeURIComponent(name) + "/ptz", body)).then(() => { $("vPtzMsg").textContent = "Hold a button to move; let go to stop."; }, (e) => { $("vPtzMsg").textContent = e.message; });
  return ptzChain;
}
function holdToMove(id, dir) {
  const b = $(id); let down = false;
  const end = () => { if (down) { down = false; ptzCall({ action: "stop" }); } };
  b.addEventListener("pointerdown", (ev) => { ev.preventDefault(); try { b.setPointerCapture(ev.pointerId); } catch (e) {} down = true; ptzCall({ action: "move", direction: dir }); });
  for (const t of ["pointerup", "pointercancel", "lostpointercapture"]) b.addEventListener(t, end);
}
for (const [id, dir] of [["pUp", "up"], ["pDown", "down"], ["pLeft", "left"], ["pRight", "right"], ["pIn", "zoomin"], ["pOut", "zoomout"]]) holdToMove(id, dir);
$("pSave").onclick = () => {
  const n = prompt("Save where the camera is pointing now as preset number (1 to 255).\\nThis replaces whatever that preset held before.");
  if (n && /^\\d+$/.test(n.trim())) ptzCall({ action: "save-preset", number: Number(n.trim()) }).then(() => { if ($("vPtzMsg").textContent.indexOf("Hold") === 0) $("vPtzMsg").textContent = "Saved as preset " + n.trim() + "."; });
};
// --- live video: read the stream ourselves. Home Assistant's proxy drops the "boundary" part of the
// multipart content type, so an <img src> pointing at the stream shows nothing when opened from the sidebar. ---
// takeFrames START
function takeFrames(buf) {
  const frames = [];
  for (;;) {
    let end = -1;
    for (let i = 0; i + 3 < buf.length; i++) {
      if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) { end = i; break; }
    }
    if (end < 0) break;
    const m = /content-length:\\s*(\\d+)/i.exec(new TextDecoder().decode(buf.subarray(0, end)));
    if (!m) { buf = buf.subarray(end + 4); continue; }
    const start = end + 4, len = Number(m[1]);
    if (buf.length < start + len) break;
    frames.push(buf.slice(start, start + len));
    buf = buf.subarray(start + len);
  }
  return { frames: frames, rest: buf };
}
// takeFrames END
let viewerCtl = null;
function stopViewer() {
  if (viewerCtl) { viewerCtl.abort(); viewerCtl = null; } // closing the request stops ffmpeg on the add-on
  const old = $("vImg").src;
  $("vImg").removeAttribute("src");
  if (old && old.indexOf("blob:") === 0) URL.revokeObjectURL(old);
}
async function startViewer(name) {
  stopViewer();
  const ctl = new AbortController(); viewerCtl = ctl;
  $("vMsg").textContent = "Connecting to the camera…";
  try {
    const r = await fetch(base + "api/cameras/" + encodeURIComponent(name) + "/stream.raw", { signal: ctl.signal });
    if (!r.ok) throw new Error((await r.text()) || r.statusText);
    const reader = r.body.getReader();
    let buf = new Uint8Array(0);
    for (;;) {
      const got = await reader.read();
      if (got.done) break;
      const joined = new Uint8Array(buf.length + got.value.length);
      joined.set(buf); joined.set(got.value, buf.length);
      const t = takeFrames(joined);
      buf = t.rest.length > 8000000 ? new Uint8Array(0) : t.rest; // never let a bad stream grow without limit
      if (t.frames.length && viewerCtl === ctl) {
        const url = URL.createObjectURL(new Blob([t.frames[t.frames.length - 1]], { type: "image/jpeg" }));
        const old = $("vImg").src;
        $("vImg").src = url;
        if (old && old.indexOf("blob:") === 0) URL.revokeObjectURL(old);
        $("vMsg").textContent = "";
      }
    }
    if (viewerCtl === ctl) $("vMsg").textContent = "The video stopped. Close this window and open it again.";
  } catch (e) {
    if (!ctl.signal.aborted) $("vMsg").textContent = "No video: " + e.message;
  }
}
function watch(c) {
  $("vTitle").textContent = c.name;
  ptzCam = c.ptz ? c.name : null;
  $("vPtz").style.display = c.ptz ? "" : "none";
  const pr = $("pPresets"); pr.replaceChildren();
  if (c.ptz) for (const p of c.ptz.presets) pr.append(h("button", { onclick: () => ptzCall({ action: "preset", number: p.number }) }, p.name));
  $("viewer").showModal();
  startViewer(c.name);
}
function showFeed(c) {
  const f = lastInfo.feed;
  if (!f) return alert("Dashboard pictures are not available.");
  const url = (ext) => "http://127.0.0.1:" + f.port + "/cam/" + encodeURIComponent(c.name) + "." + ext + "?token=" + f.token;
  $("fTitle").textContent = c.name + " on a Home Assistant dashboard";
  $("fMjpg").value = url("mjpg"); $("fJpg").value = url("jpg");
  $("fMsg").textContent = "Adds this camera for you. Or do it by hand with the steps below.";
  $("fAdd").disabled = false;
  $("fAdd").onclick = async () => {
    $("fAdd").disabled = true; $("fMsg").textContent = "Adding…";
    try {
      const r = await api("POST", "api/cameras/" + encodeURIComponent(c.name) + "/add-to-home-assistant");
      $("fMsg").textContent = (r.already ? "Already in Home Assistant as " : "Added to Home Assistant as ") + r.entity_id + ". Now add it to a dashboard (Picture entity card), or look in the Overview.";
    } catch (e) { $("fMsg").textContent = e.message; $("fAdd").disabled = false; }
  };
  $("feedDlg").showModal();
}
for (const id of ["fMjpg", "fJpg"]) $(id).addEventListener("focus", (e) => e.target.select());
$("fClose").onclick = () => $("feedDlg").close();
function stopWatching() { ptzCall({ action: "stop" }); ptzCam = null; stopViewer(); $("viewer").close(); }
$("vClose").onclick = stopWatching;
$("viewer").addEventListener("cancel", () => { ptzCall({ action: "stop" }); ptzCam = null; stopViewer(); });
$("add").onclick = () => openForm(null);
$("cancel").onclick = () => $("dlg").close();
$("trigAdd").onclick = addTrigger;
$("f_pick").addEventListener("change", () => { const id = $("f_pick").value; if (id && !triggers.includes(id)) triggers.push(id); $("err").textContent = ""; renderTriggers(); });
$("f_trigger").addEventListener("keydown", (ev) => { if (ev.key === "Enter") { ev.preventDefault(); addTrigger(); } });
$("form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  if (!addTrigger()) return; // an entity ID typed but not yet added still counts
  const body = { name: $("f_name").value, motion_triggers: triggers, hold_seconds: $("f_hold_seconds").value, min_seconds: $("f_min_seconds").value, max_seconds: $("f_max_seconds").value, ha_name: $("f_ha_name").value, fast_start: $("f_fast_start").checked, video_motion: $("f_video_motion").checked, motion_sensitivity: $("f_motion_sensitivity").value, rtsp_url: $("f_rtsp_url").value, live_url: $("f_live_url").value, pin: $("f_pin").value,
    ptz: $("f_ptz_host").value.trim() ? { host: $("f_ptz_host").value, channel: $("f_ptz_channel").value, user: $("f_ptz_user").value, password: $("f_ptz_password").value, presets: $("f_ptz_presets").value, buttons: $("f_ptz_buttons").checked, tilt: $("f_ptz_tilt").checked } : null };
  $("save").disabled = true;
  try {
    if (editing) await api("PUT", "api/cameras/" + encodeURIComponent(editing), body); else await api("POST", "api/cameras", body);
    $("dlg").close(); refresh();
  } catch (e) { $("err").textContent = e.message; }
  $("save").disabled = false;
});

refresh(); setInterval(() => { if (!$("dlg").open) refresh(); }, 3000);
</script></body></html>`;
