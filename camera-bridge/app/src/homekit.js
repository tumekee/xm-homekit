// One HomeKit camera accessory: live view, motion sensor, and HomeKit Secure Video recording.
import crypto from "node:crypto";
import hap from "hap-nodejs";
import { StreamingDelegate } from "./streaming.js";
import { RecordingDelegate } from "./recording.js";
import { addPtzServices } from "./ptz-homekit.js";

const {
  Accessory, Categories, CameraController, Characteristic, uuid,
  H264Profile, H264Level, VideoCodecType, SRTPCryptoSuites,
  AudioStreamingCodecType, AudioStreamingSamplerate,
  MediaContainerType, AudioRecordingCodecType, AudioRecordingSamplerate,
} = hap;

const PROFILES = [H264Profile.BASELINE, H264Profile.MAIN, H264Profile.HIGH];
const LEVELS = [H264Level.LEVEL3_1, H264Level.LEVEL3_2, H264Level.LEVEL4_0];

/** Stable "MAC address" for a camera, so it keeps its identity across restarts. */
export function usernameFor(name) {
  const h = crypto.createHash("sha256").update(`camera-bridge:${name}`).digest();
  const bytes = [...h.subarray(0, 6)];
  bytes[0] = (bytes[0] | 0x02) & 0xfe; // locally administered, unicast
  return bytes.map((b) => b.toString(16).padStart(2, "0").toUpperCase()).join(":");
}

export function createHomeKitCamera({ camera, ffmpegPath, log, source = null, ptz = null }) {
  const name = camera.name;
  const liveUrl = camera.live_url || camera.rtsp_url;

  const streaming = new StreamingDelegate({ name, liveUrl, snapshotUrl: liveUrl, ffmpegPath, log, source: camera.fast_start ? source : null });
  const recording = new RecordingDelegate({ name, rtspUrl: camera.rtsp_url, ffmpegPath, log });

  const controller = new CameraController({
    cameraStreamCount: 2,
    delegate: streaming,
    streamingOptions: {
      supportedCryptoSuites: [SRTPCryptoSuites.AES_CM_128_HMAC_SHA1_80],
      video: {
        codec: { profiles: PROFILES, levels: LEVELS },
        resolutions: [
          [1920, 1080, 30], [1280, 720, 30], [640, 360, 30], [480, 270, 30],
          [320, 180, 30], [1280, 960, 30], [640, 480, 30], [320, 240, 15],
        ],
      },
      audio: {
        twoWayAudio: false,
        codecs: [
          { type: AudioStreamingCodecType.OPUS, samplerate: AudioStreamingSamplerate.KHZ_24 },
          { type: AudioStreamingCodecType.OPUS, samplerate: AudioStreamingSamplerate.KHZ_16 },
        ],
      },
    },
    recording: {
      options: {
        prebufferLength: 4000,
        mediaContainerConfiguration: [{ type: MediaContainerType.FRAGMENTED_MP4, fragmentLength: 4000 }],
        video: {
          type: VideoCodecType.H264,
          parameters: { profiles: PROFILES, levels: LEVELS },
          resolutions: [
            [320, 180, 30], [480, 270, 30], [640, 360, 30], [1280, 720, 30], [1920, 1080, 30],
            [640, 480, 30], [1280, 960, 30],
          ],
        },
        audio: {
          codecs: [
            { type: AudioRecordingCodecType.AAC_LC, audioChannels: 1, samplerate: [
              AudioRecordingSamplerate.KHZ_16, AudioRecordingSamplerate.KHZ_24,
              AudioRecordingSamplerate.KHZ_32, AudioRecordingSamplerate.KHZ_48,
            ] },
          ],
        },
      },
      delegate: recording,
    },
    sensors: { motion: true },
  });

  const accessory = new Accessory(name, uuid.generate(`camera-bridge:${name}`));
  accessory.getService(hap.Service.AccessoryInformation)
    .setCharacteristic(Characteristic.Manufacturer, "Camera Bridge")
    .setCharacteristic(Characteristic.Model, "IP camera")
    .setCharacteristic(Characteristic.SerialNumber, usernameFor(name).replace(/:/g, ""));
  accessory.configureController(controller);
  if (ptz && camera.ptz) {
    const what = addPtzServices({ accessory, camera, ptz, log });
    if (what) log("info", `${name}: PTZ in HomeKit: ${what}`);
  }

  const pincode = camera.pin || "031-45-154";
  // Four letters/digits that, with the pairing code, go into the QR code. Stable, so the QR never changes.
  const setupID = crypto.createHash("sha256").update(`setup:${name}`).digest().subarray(0, 4)
    .reduce((s, b) => s + "ABCDEFGHJKLMNPQRSTUVWXYZ0123456789"[b % 34], "");
  return {
    name,
    pincode,
    publish() {
      accessory.publish({ username: usernameFor(name), pincode, setupID, category: Categories.IP_CAMERA });
      log("info", `${name}: published to HomeKit (pairing code ${pincode})`);
    },
    setMotion(active) {
      controller.motionService?.updateCharacteristic(Characteristic.MotionDetected, !!active);
    },
    /** The text inside the HomeKit pairing QR code (valid once published). */
    setupURI: () => accessory.setupURI(),
    status() {
      return {
        paired: !!accessory._accessoryInfo?.paired?.(),
        recording: recording.active,
        liveViews: streaming.running.size,
      };
    },
    /** Stop, but keep the HomeKit pairing (used on restart and when settings change). */
    async shutdown() {
      streaming.shutdown();
      recording.shutdown();
      await accessory.unpublish();
    },
    /** Stop and forget the pairing (used when a camera is removed). */
    async destroy() {
      streaming.shutdown();
      recording.shutdown();
      await accessory.destroy();
    },
  };
}
