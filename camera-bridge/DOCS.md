# Camera HomeKit Bridge

Puts IP cameras into Apple Home with live view and **HomeKit Secure Video** recording.
Each camera is triggered by the Home Assistant sensors you choose, or by its own picture. Node-RED, MQTT and Scrypted are not needed.

## How it works

- Each camera has a list of **motion triggers**: Home Assistant sensors. Motion is on while any of them is on.
- A Chinese (Xiongmai-style) camera's own alarm push is received by the separate **Chinese Camera Alarms** integration
  (in this repository under `custom_components/xm_camera_alarm`), which turns it into an ordinary motion sensor.
  Pick that sensor as a trigger. This add-on no longer listens for alarms itself.
- Cameras with no sensor at all can use **Motion from the picture**, the built-in monitor (see below).
- The add-on smooths the result and passes it to the HomeKit motion sensor. Your Home hub then records a clip to iCloud.
- Live view and recording use ffmpeg. Video is passed through without re-encoding, so CPU use stays low.
- Recording only runs while "Stream & Allow Recording" is switched on in the Home app.

## The Cameras page

Open **Cameras** in the Home Assistant sidebar. From there you can:

- see each camera's status: added to the Home app, recording on, motion, people watching, last alarm
- **add, edit and remove** cameras without restarting
- **watch live video** of any camera with the Watch button (lower quality than the Home app, only runs while open)
- scan a **QR code** to add a camera to the Home app (shown until the camera has been added)
- **test motion** to check the whole chain without walking in front of the camera
- read the settings and the recent log

Stream addresses are shown with the camera's credentials hidden. When editing, leaving an address blank keeps the saved one.
Cameras are saved in the add-on's data folder, not in the Configuration tab.

## Options (Configuration tab)

| Option | Meaning |
| --- | --- |
| `log_level` | `debug`, `info` or `warning`. |
| `motion_hold` | Seconds motion stays on after the triggers go off (default 10). Joins a flickering camera's on-off-on-off into one event. |
| `motion_min` | Shortest motion event in seconds (default 5). |
| `motion_max` | One motion event is cut after this many seconds (default 120). A lost "stop" can never leave motion stuck on. |
| `dashboard_auto_add` | Default on. Adds each camera to Home Assistant for dashboards (see below). |

Each camera can override these three numbers on the Cameras page (Edit); leave a field blank to use the default. `0` turns that part off.

## Camera fields

| Field | Meaning |
| --- | --- |
| Name | Shown in the Home app. Cannot be changed later (it is the HomeKit identity). |
| Motion triggers | Any number of Home Assistant sensors (up to 16), such as `binary_sensor.front_motion`. Choose them from the dropdown (camera alarms are listed first), or type an entity ID that is not in the list. Motion is on while any of them is `on`. Changes arrive at once (no polling). A sensor that is unavailable counts as off. |
| Main stream address | `rtsp://…` used for recording. |
| Live view stream address | Optional lighter stream for live view. |
| Name on the Home Assistant dashboard | Optional. Blank = the camera's name. |
| Pairing code | Optional, format `123-45-678` (default `031-45-154`). |

### Fast start and motion from the picture

Two optional boxes under **Picture options** in the camera's Edit form. Both use one always-on connection to the camera's live stream.

- **Fast start** keeps the newest keyframe of the video. A live view in the Home app, and the picture on its tile, then start at once instead of waiting for the camera's next keyframe (this matters for cameras that send a keyframe only every few seconds). Live view started this way has **video only, no sound**. If the stored picture is missing or older than 4 seconds, the live view falls back to connecting to the camera directly.
- **Motion from the picture** is the built-in monitor: it watches the video for movement, for cameras that have no motion sensor at all. It can be combined with motion triggers; motion is then on while either sees something. **Sensitivity** 1 to 10 (default 5): higher notices smaller movement and gives more false alarms. A change of the whole picture (lights on, night vision switching) is ignored. The result goes through the same hold, minimum and maximum smoothing as any other motion.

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

1. For a Chinese camera: install the **Chinese Camera Alarms** integration, point the camera's alarm server at Home Assistant
   and the integration's port (default 15002), and trigger motion once so its sensor appears.
2. On the Cameras page, press **Add camera**.
3. Under **Motion triggers**, add the camera's sensor (and any others, such as a doorbell or a PIR). Or tick **Motion from the picture**.
4. In the Home app: **Add Accessory → More options**, pick the camera, enter the pairing code.
5. Open the camera's settings in the Home app and turn on **Stream & Allow Recording**. This needs a Home hub and an iCloud+ plan.

HomeKit pairing keys are stored in the add-on's data folder and survive restarts and updates.
Removing a camera forgets its pairing; remove it from the Home app too. Uninstalling the add-on removes everything.

## Notes

- Stream addresses contain camera credentials, so they are kept in the add-on's data folder, not in this repository.
- While Home Assistant is restarting, the app cannot see its sensors, so motion triggers are off for that time. Motion from the picture keeps working.

## Upgrading from 0.9

Version 0.10 moves the alarm listener out of this add-on and into the Chinese Camera Alarms integration.

1. Install the integration (see its README) and add it with the same port the cameras already send to (default 15002).
   While the old add-on version still holds the port, the integration shows "cannot listen" and keeps retrying.
2. Update this add-on. The port becomes free and the integration starts by itself within a minute or so.
3. Each camera that had an **Alarm ID** switches over on its own: at the camera's next alarm the integration creates its sensor,
   and the app adds that sensor to the camera's motion triggers (the Cameras page shows it waiting until then).
   A camera that used a **Home Assistant motion sensor** keeps it as its first trigger.
