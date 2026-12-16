// Receives the "alarm push" that Xiongmai-style cameras and NVRs send over plain TCP.
// Same job as the Node-RED flow: find the JSON in the text, work out which device it
// is and whether motion started or stopped.
import net from "node:net";

/** Pull every complete top-level {...} object out of a text buffer.
 *  Returns the objects (as strings) and whatever incomplete text is left over. */
export function extractJsonObjects(text) {
  const objects = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;
  let consumed = 0;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"' && depth > 0) {
      inString = true;
    } else if (ch === "{") {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === "}" && depth > 0) {
      depth--;
      if (depth === 0) {
        objects.push(text.slice(start, i + 1));
        consumed = i + 1;
        start = -1;
      }
    }
  }
  // Keep an unfinished object for the next chunk; drop junk before it.
  const rest = depth > 0 && start >= 0 ? text.slice(start) : text.slice(consumed).replace(/^[^{]*$/, "");
  return { objects, rest };
}

/** Turn one parsed alarm object into { id, status, event } or null if unusable. */
export function normalizeAlarm(obj) {
  const id = obj.SerialID || obj.IP || obj.DeviceName;
  if (!id) return null;

  let status;
  const s = obj.Status;
  if (typeof s === "string") {
    const t = s.trim().toLowerCase();
    if (["start", "on", "true", "1"].includes(t)) status = "Start";
    else if (["stop", "off", "false", "0"].includes(t)) status = "Stop";
    else return null;
  } else if (typeof s === "number") {
    status = s === 1 ? "Start" : "Stop";
  } else if (typeof s === "boolean") {
    status = s ? "Start" : "Stop";
  } else {
    return null;
  }
  const alarm = { id: String(id), status, event: obj.Event || obj.Type || "Alarm" };
  // An NVR reports which of its channels raised the alarm.
  if (Number.isInteger(obj.Channel)) alarm.channel = obj.Channel;
  return alarm;
}

/** Parse a whole text chunk: every alarm found in it. */
export function parseAlarms(text) {
  const out = [];
  for (const s of extractJsonObjects(text).objects) {
    try {
      const a = normalizeAlarm(JSON.parse(s));
      if (a) out.push(a);
    } catch {
      /* not JSON after all, ignore */
    }
  }
  return out;
}

/** TCP server that calls onAlarm({id,status,event,from}) for each alarm received. */
export function createAlarmServer({ port, onAlarm, log }) {
  const server = net.createServer((socket) => {
    const from = socket.remoteAddress?.replace(/^::ffff:/, "") ?? "?";
    let pending = "";
    socket.setEncoding("utf8");
    socket.setTimeout(30_000, () => socket.destroy());
    socket.on("data", (chunk) => {
      pending += chunk;
      if (pending.length > 65_536) pending = pending.slice(-4096); // never grow without bound
      const { objects, rest } = extractJsonObjects(pending);
      pending = rest;
      for (const s of objects) {
        let alarm = null;
        try {
          alarm = normalizeAlarm(JSON.parse(s));
        } catch {
          log?.("warning", `bad alarm JSON from ${from}: ${s.slice(0, 120)}`);
        }
        if (alarm) onAlarm({ ...alarm, from });
        else log?.("debug", `ignored alarm from ${from}: ${s.slice(0, 120)}`);
      }
    });
    socket.on("error", () => {});
  });
  server.listen(port, () => log?.("info", `alarm listener on TCP ${port}`));
  return server;
}
