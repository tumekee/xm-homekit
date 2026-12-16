# Camera HomeKit Bridge

Puts IP cameras into Apple Home with live view and **HomeKit Secure Video** recording.
Motion comes straight from the camera's own alarm push, so Node-RED, MQTT and Scrypted are not needed.

## How it works

- The camera sends an alarm (JSON over TCP) to this add-on on port `alarm_port`.
- The add-on turns that into the HomeKit motion sensor. Your Home hub then records a clip to iCloud.
- Live view and recording use ffmpeg. Video is passed through without re-encoding, so CPU use stays low.
- Recording only runs while "Stream & Allow Recording" is switched on in the Home app.

## Options

| Option | Meaning |
| --- | --- |
| `alarm_port` | TCP port the cameras push alarms to (default 15002). |
| `log_level` | `debug`, `info` or `warning`. |
| `cameras` | List of cameras, below. |

Each camera:

| Key | Meaning |
| --- | --- |
| `name` | Name shown in the Home app. |
| `alarm_id` | The ID the camera reports in its alarm (serial, IP or device name). Alarms from unknown IDs are logged with the ID to copy here. |
| `rtsp_url` | Main stream, used for recording. |
| `live_url` | Optional lighter stream for live view. |
| `pin` | Optional pairing code, format `123-45-678` (default `031-45-154`). |
| `ha_entity` | Reserved for cameras without an alarm push (not implemented yet). |

Example:

```yaml
alarm_port: 15002
log_level: info
cameras:
  - name: Chokens
    alarm_id: "your-camera-serial"
    rtsp_url: "rtsp://camera-address/main-stream"
    live_url: "rtsp://camera-address/sub-stream"
```

## Setting up

1. Make sure nothing else is listening on the alarm port (stop Node-RED's alarm flow first).
2. Start the add-on and open the log. Trigger motion at the camera: the log names the `alarm_id`.
3. Put that `alarm_id` in the camera's entry and restart.
4. In the Home app: **Add Accessory → More options**, pick the camera, enter the pin.
5. Open the camera's settings and turn on **Stream & Allow Recording**. This needs a Home hub and an iCloud+ plan.

HomeKit pairing keys are stored in the add-on's data folder and survive restarts and updates.
Uninstalling the add-on removes them, and the camera then has to be added again.

## Notes

- The stream addresses contain camera credentials. They are kept in the add-on's options, not in this repository.
- HomeKit has no pan/tilt/zoom for cameras, so PTZ stays outside this add-on.
