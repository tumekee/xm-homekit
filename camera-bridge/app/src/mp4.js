// Splits ffmpeg's fragmented-MP4 output (read from a pipe) into what HomeKit Secure Video wants:
//   "init"     = ftyp + moov   (sent once, first)
//   "fragment" = moof + mdat   (one per fragment)
import { EventEmitter } from "node:events";

export class Fmp4Splitter extends EventEmitter {
  constructor() {
    super();
    this.buf = Buffer.alloc(0);
    this.initParts = [];
    this.initDone = false;
    this.moof = null;
  }

  push(chunk) {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    for (;;) {
      if (this.buf.length < 8) return;
      let size = this.buf.readUInt32BE(0);
      const type = this.buf.toString("latin1", 4, 8);
      if (size === 1) {
        if (this.buf.length < 16) return;
        size = Number(this.buf.readBigUInt64BE(8)); // 64-bit box size
      }
      if (size < 8) {
        this.emit("error", new Error(`bad MP4 box size ${size} for "${type}"`));
        this.buf = Buffer.alloc(0);
        return;
      }
      if (this.buf.length < size) return; // wait for the rest of this box
      const box = Buffer.from(this.buf.subarray(0, size));
      this.buf = this.buf.subarray(size);
      this.#box(type, box);
    }
  }

  #box(type, box) {
    if (!this.initDone) {
      if (type === "ftyp" || type === "moov") this.initParts.push(box);
      if (type === "moov") {
        this.initDone = true;
        this.emit("init", Buffer.concat(this.initParts));
      }
      return;
    }
    if (type === "moof") {
      this.moof = box;
    } else if (type === "mdat" && this.moof) {
      this.emit("fragment", Buffer.concat([this.moof, box]));
      this.moof = null;
    }
  }
}
