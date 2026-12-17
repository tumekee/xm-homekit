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
| `dashboard_auto_add` | Default on. Adds each camera to Home Assistant for dashboards (see below). |

Each camera can override these three numbers on the Cameras page (Edit); leave a field blank to use the default. `0` turns that part off.

## Camera fields

| Field | Meaning |
| --- | --- |
| Name | Shown in the Home app. Cannot be changed later (it is the HomeKit identity). |
| Alarm ID | The ID the camera reports in its alarm (serial, IP or device name). For one channel of an NVR use `SERIAL#channel`. |
| Home Assistant motion sensor | For cameras that send no alarm (e.g. Axis): an entity such as `binary_sensor.front_motion`. Motion is on while it is `on` or `Detected`. |
| Main stream address | `rtsp://…` used for recording. |
| Live view stream address | Optional lighter stream for live view. |
| Name on the Home Assistant dashboard | Optional. Blank = the camera's name. |
| Pairing code | Optional, format `123-45-678` (default `031-45-154`). |

### Fast start and motion from the picture

Two optional boxes under **Picture options** in the camera's Edit form. Both use one always-on connection to the camera's live stream.

- **Fast start** keeps the newest keyframe of the video. A live view in the Home app, and the picture on its tile, then start at once instead of waiting for the camera's next keyframe (this matters for cameras that send a keyframe only every few seconds). Live view started this way has **video only, no sound**. If the stored picture is missing or older than 4 seconds, the live view falls back to connecting to the camera directly.
- **Motion from the picture** watches the video for movement, for cameras that send no alarm at all. **Sensitivity** 1 to 10 (default 5): higher notices smaller movement and gives more false alarms. A change of the whole picture (lights on, night vision switching) is ignored. The result goes through the same hold, minimum and maximum smoothing as any other motion.

The always-on connection decodes the video at a low rate; for cameras with a very large picture, point the **live view stream address** at a lighter stream.

### Pan, tilt and zoom (PTZ)

For a camera that moves, fill in **Pan / tilt / zoom** in its Edit form:

- **Address and channel.** Behind an NVR, the NVR's address (for example `10.1.1.90`) and the channel the camera is on there (the first channel is 0). Or the camera's own address with channel 0.
- **User name and password** of the NVR or camera. The password is stored with the other settings, never shown again (leave the box empty on later edits to keep it), and only used to log in when you press a PTZ button. If the device refuses the login, the app does **not** try again until you save the PTZ settings, so a wrong password cannot lock the account.
- **Presets**, optional: `Gate=1, Coop=2` (a name, then the preset number stored in the camera). In the Watch window, **Save where it points as a preset…** stores the current view under a number.

Then in **Watch**: arrows and Zoom buttons (hold to move, let go to stop; a move also stops by itself after 10 seconds) and one button per preset.

In the **Home app** the camera gets buttons: your presets and Look left / right / up / down and Zoom in / out. Tap one and it runs a short move. They also work in automations and with Siri. Apple's Home app has no joystick for cameras, so this is the way to move one from there. Tick **Also try HomeKit's tilt-angle control** (experimental) to add HomeKit's own Camera Control service with horizontal and vertical tilt angles; other HomeKit apps may show sliders for it, the Home app may ignore it. Changing which buttons exist may need the Home app reopened to show them.

## Cameras on a Home Assistant dashboard

Press **Dashboard** on a camera, then **Add to Home Assistant**: the app sets up Home Assistant's **MJPEG IP Camera** integration for it (a `camera.` entity). If Home Assistant refuses, the same window shows the two private addresses and the steps to do it by hand. Then show it with a Picture entity card, or find it in the auto-generated Overview.

This happens **automatically** (option `dashboard_auto_add`, on by default): about 20 seconds after the app starts, and whenever you add a camera, every camera is added to Home Assistant; removing a camera here removes it there too. The button is for retrying or turning the option back on after you switched it off. Failures are written to the app log.

In Home Assistant the camera is named after the camera here. To show a different name on the dashboard, fill in **Name on the Home Assistant dashboard** in the camera's Edit form; the camera is renamed in Home Assistant when you save (its entity id follows, for example `camera.cat_bowl`). The addresses only work from the Home Assistant machine itself (`127.0.0.1`, port 8100) and contain a secret token that is made once and kept in the data folder.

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
