# Camera HomeKit Bridge

Puts IP cameras into Apple Home with live view and **HomeKit Secure Video** recording.
Motion comes straight from the camera's own alarm push, so Node-RED, MQTT and Scrypted are not needed.

## How it works

- The camera sends an alarm (JSON over TCP) to this add-on on port `alarm_port`.
- The add-on turns that into the HomeKit motion sensor. Your Home hub then records a clip to iCloud.
- Live view and recording use ffmpeg. Video is passed through without re-encoding, so CPU use stays low.
- Recording only runs while "Stream & Allow Recording" is switched on in the Home app.

## The Cameras page

Open **Cameras** in the Home Assistant sidebar. From there you can:

- see each camera's status: added to the Home app, recording on, motion, people watching, last alarm
- **add, edit and remove** cameras without restarting
- **watch live video** of any camera with the Watch button (lower quality than the Home app, only runs while open)
- scan a **QR code** to add a camera to the Home app (shown until the camera has been added)
- **test motion** to check the whole chain without walking in front of the camera
- see alarms from devices that aren't set up yet, with their ID, and use one for a new camera
- read the settings and the recent log

Stream addresses are shown with the camera's credentials hidden. When editing, leaving an address blank keeps the saved one.
Cameras are saved in the add-on's data folder, not in the Configuration tab.

## Options (Configuration tab)

| Option | Meaning |
| --- | --- |
| `alarm_port` | TCP port the cameras push alarms to (default 15002). |
| `log_level` | `debug`, `info` or `warning`. |
| `motion_hold` | Seconds motion stays on after the last alarm (default 10). Joins a flickering camera's on-off-on-off into one event. |
| `motion_min` | Shortest motion event in seconds (default 5). |
| `motion_max` | One motion event is cut after this many seconds (default 120). A lost "stop" can never leave motion stuck on. |

Each camera can override these three numbers on the Cameras page (Edit); leave a field blank to use the default. `0` turns that part off.

## Camera fields

| Field | Meaning |
| --- | --- |
| Name | Shown in the Home app. Cannot be changed later (it is the HomeKit identity). |
| Alarm ID | The ID the camera reports in its alarm (serial, IP or device name). For one channel of an NVR use `SERIAL#channel`. |
| Home Assistant motion sensor | For cameras that send no alarm (e.g. Axis): an entity such as `binary_sensor.front_motion`. Motion is on while it is `on` or `Detected`. |
| Main stream address | `rtsp://…` used for recording. |
| Live view stream address | Optional lighter stream for live view. |
| Pairing code | Optional, format `123-45-678` (default `031-45-154`). |

## Setting up a camera

1. Make sure nothing else is listening on the alarm port (stop Node-RED's alarm flow first).
2. Point the camera's alarm server at Home Assistant and the alarm port.
3. On the Cameras page, press **Add camera**. If you don't know the Alarm ID yet, leave it empty, trigger motion, then use the ID shown under "Unrecognised alarms".
4. In the Home app: **Add Accessory → More options**, pick the camera, enter the pairing code.
5. Open the camera's settings in the Home app and turn on **Stream & Allow Recording**. This needs a Home hub and an iCloud+ plan.

HomeKit pairing keys are stored in the add-on's data folder and survive restarts and updates.
Removing a camera forgets its pairing; remove it from the Home app too. Uninstalling the add-on removes everything.

## Notes

- Stream addresses contain camera credentials, so they are kept in the add-on's data folder, not in this repository.
- HomeKit has no pan/tilt/zoom for cameras, so PTZ stays outside this add-on.
