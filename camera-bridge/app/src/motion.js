// Motion from the picture itself, for cameras that send no alarm. ffmpeg hands over small grey frames
// (a few per second); a pixel counts as changed when it differs enough from the previous frame, and
// motion is "on" when enough of the picture changed in two samples in a row.
export const FRAME_W = 160;
export const FRAME_H = 90;

// sensitivity 1 (least) .. 10 (most) -> share of the picture that must change, in percent
const AREA = [6, 4, 3, 2, 1.5, 1, 0.7, 0.5, 0.3, 0.15];
const PIXEL_DELTA = 24; // grey levels (0-255) a pixel must change by to count
const WHOLE_PICTURE = 0.6; // more than this changed at once = a lighting/exposure jump, not movement

export class MotionDetector {
  constructor({ sensitivity = 5, onSample, log } = {}) {
    const s = Math.min(10, Math.max(1, Math.round(sensitivity)));
    this.threshold = AREA[s - 1] / 100;
    this.onSample = onSample;
    this.log = log;
    this.prev = null;
    this.hits = 0;
    this.pending = [];
    this.pendingLen = 0;
    this.lastShare = 0;
  }

  /** Feed raw bytes from ffmpeg (any chunking); whole frames are picked out. */
  push(chunk) {
    this.pending.push(chunk);
    this.pendingLen += chunk.length;
    const size = FRAME_W * FRAME_H;
    if (this.pendingLen < size) return;
    let all = Buffer.concat(this.pending);
    while (all.length >= size) {
      this.#frame(all.subarray(0, size));
      all = all.subarray(size);
    }
    this.pending = all.length ? [all] : [];
    this.pendingLen = all.length;
  }

  #frame(frame) {
    const cur = Buffer.from(frame); // keep our own copy as the next comparison
    const prev = this.prev;
    this.prev = cur;
    if (!prev) return;
    let changed = 0;
    for (let i = 0; i < cur.length; i++) if (Math.abs(cur[i] - prev[i]) > PIXEL_DELTA) changed++;
    const share = changed / cur.length;
    this.lastShare = share;
    if (share > WHOLE_PICTURE) {
      this.hits = 0;
      this.onSample?.(false);
      return;
    }
    this.hits = share >= this.threshold ? this.hits + 1 : 0;
    this.onSample?.(this.hits >= 2);
  }
}
