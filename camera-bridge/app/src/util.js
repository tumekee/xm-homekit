/** Call fn(line) for every complete line a stream emits (ffmpeg's stderr arrives in odd pieces). */
export function eachLine(stream, fn) {
  let pending = "";
  stream.on("data", (chunk) => {
    pending += chunk.toString();
    const lines = pending.split(/\r?\n|\r/);
    pending = lines.pop();
    for (const l of lines) if (l.trim()) fn(l.trim());
  });
  stream.on("end", () => {
    if (pending.trim()) fn(pending.trim());
  });
}

/** Hide camera passwords/hashes that appear inside RTSP addresses in log text. */
export const scrub = (text) => text.replace(/user=[^&\s_]+_password=[^&\s_]+/g, "user=***").replace(/\/\/[^/@\s]+@/g, "//***@");
