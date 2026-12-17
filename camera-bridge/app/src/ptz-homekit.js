// PTZ in HomeKit. Apple's Home app has no joystick for a camera, so this offers two things:
//  1. Buttons (HomeKit "switches") on the camera: one per preset, plus Look left / right / up / down and Zoom in / out.
//     Tapping one runs the move and the switch flips back by itself. They also work in automations and Siri.
//  2. EXPERIMENT: HomeKit's own "Camera Control" service with target horizontal / vertical tilt angles
//     (what Apple's HMCameraSettingsControl.targetHorizontalTilt maps to). The Home app may ignore it;
//     other HomeKit apps may show sliders. Writing an angle nudges the camera that way, then the slider returns to 0.
import hap from "hap-nodejs";

const { Service, Characteristic, HapStatusError, HAPStatus } = hap;

const NUDGE_MS = 600;
const BUTTONS = [
  ["Look left", "left", "left"], ["Look right", "right", "right"],
  ["Look up", "up", "up"], ["Look down", "down", "down"],
  ["Zoom in", "zoomin", "zoomin"], ["Zoom out", "zoomout", "zoomout"],
];

/** Adds the services to `accessory`. `camera.ptz` says which parts are wanted. Returns a short summary for the log. */
export function addPtzServices({ accessory, camera, ptz, log }) {
  const cfg = camera.ptz;
  const name = camera.name;
  const summary = [];
  const fail = (e) => {
    log("warning", `${name}: PTZ: ${e.message}`);
    throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
  };

  const momentary = (label, subtype, action) => {
    const svc = new Service.Switch(label, subtype);
    svc.getCharacteristic(Characteristic.On)
      .onGet(() => false)
      .onSet(async (on) => {
        if (!on) return;
        const t = setTimeout(() => svc.updateCharacteristic(Characteristic.On, false), 800);
        t.unref?.();
        try {
          await action();
        } catch (e) {
          fail(e);
        }
      });
    accessory.addService(svc);
  };

  if (cfg.buttons) {
    for (const p of cfg.presets) momentary(p.name, `ptz-preset-${p.number}`, () => ptz.gotoPreset(p.number));
    for (const [label, dir, sub] of BUTTONS) momentary(label, `ptz-${sub}`, () => ptz.nudge(dir, NUDGE_MS));
    summary.push(`${cfg.presets.length} preset button(s) and ${BUTTONS.length} move buttons`);
  }

  if (cfg.tilt) {
    const svc = new Service.CameraControl(`${name} PTZ`, "ptz-control");
    const on = svc.getCharacteristic(Characteristic.On);
    on.onGet(() => true).onSet(() => {
      const t = setTimeout(() => svc.updateCharacteristic(Characteristic.On, true), 200); // the camera stays on
      t.unref?.();
    });
    const axes = [
      { target: Characteristic.TargetHorizontalTiltAngle, current: Characteristic.CurrentHorizontalTiltAngle, dirs: ["left", "right"] },
      { target: Characteristic.TargetVerticalTiltAngle, current: Characteristic.CurrentVerticalTiltAngle, dirs: ["down", "up"] },
    ];
    for (const ax of axes) {
      svc.getCharacteristic(ax.current).onGet(() => 0);
      svc.getCharacteristic(ax.target)
        .onGet(() => 0)
        .onSet((angle) => {
          const v = Number(angle) || 0;
          if (Math.abs(v) < 5) return;
          const dir = ax.dirs[v > 0 ? 1 : 0];
          // Answer HomeKit at once; the move runs, then the slider returns to the middle.
          ptz.nudge(dir, Math.min(1500, Math.abs(v) * 15))
            .catch((e) => log("warning", `${name}: PTZ: ${e.message}`))
            .finally(() => {
              svc.updateCharacteristic(ax.target, 0);
              svc.updateCharacteristic(ax.current, 0);
            });
        });
    }
    accessory.addService(svc);
    summary.push("tilt-angle control (experimental)");
  }
  return summary.join(", ");
}
