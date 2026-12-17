// Keeps the newest "group of pictures" of a raw H.264 byte stream (Annex B: 00 00 01 start codes):
// everything from the last keyframe (with its SPS/PPS headers) to now. A live view that starts from this
// can show a picture at once instead of waiting for the camera's next keyframe.
const MAX_BYTES = 24 * 1024 * 1024; // safety net for streams that never show a recognisable keyframe

export class H264Tail {
  constructor() {
    this.chunks = []; // { off, buf }
    this.total = 0; // absolute number of bytes seen
    this.gopStart = -1; // where the newest keyframe's access unit begins; -1 = no keyframe seen yet
    this.zeros = 0;
    this.wantHeader = false;
    this.nalStart = 0;
    this.headStart = -1; // start of the SPS/PPS/SEI/AUD run in front of the next slice
    this.lastSlice = 0;
  }

  push(buf) {
    this.chunks.push({ off: this.total, buf });
    for (let i = 0; i < buf.length; i++) {
      const b = buf[i];
      if (this.wantHeader) {
        this.wantHeader = false;
        this.#nal(b & 0x1f, this.nalStart);
        this.zeros = 0;
        continue;
      }
      if (b === 0) this.zeros++;
      else {
        if (b === 1 && this.zeros >= 2) {
          this.nalStart = this.total + i - 2;
          this.wantHeader = true;
        }
        this.zeros = 0;
      }
    }
    this.total += buf.length;
    if (this.gopStart >= 0 && this.total - this.gopStart > MAX_BYTES) this.gopStart = -1;
    this.#trim();
  }

  #nal(type, start) {
    if (type === 1 || type === 5) {
      // A keyframe picture starts at its headers (if any), unless this is just another slice of the same picture.
      if (type === 5 && (this.lastSlice !== 5 || this.headStart >= 0)) this.gopStart = this.headStart >= 0 ? this.headStart : start;
      this.lastSlice = type;
      this.headStart = -1;
    } else if (type >= 6 && type <= 9 && this.headStart < 0) {
      this.headStart = start;
    }
  }

  #trim() {
    const keepFrom = this.gopStart >= 0 ? this.gopStart : this.total - 1;
    while (this.chunks.length > 1 && this.chunks[0].off + this.chunks[0].buf.length <= keepFrom) this.chunks.shift();
  }

  /** Bytes from the newest keyframe to now, or null if no keyframe has been seen yet. */
  snapshot() {
    if (this.gopStart < 0) return null;
    const parts = this.chunks.map((c) => (c.off < this.gopStart ? c.buf.subarray(this.gopStart - c.off) : c.buf));
    return Buffer.concat(parts);
  }
}
