# Chinese Camera Alarms (Home Assistant integration)

Turns the **alarm push** of Xiongmai-style (XM, "Chinese") IP cameras and recorders into ordinary Home Assistant
**motion sensors**. No cloud, no Node-RED, no MQTT.

## What you get

- One `binary_sensor` (device class motion) per camera, and per recorder channel, created automatically the first
  time that source sends an alarm. Rename it like any other entity.
- Attributes: `alarm_id`, `device_id`, `channel`, `source_address`, `last_event` (for example `HumanDetect`), `last_alarm`.
- A sensor switches itself off after a while without a new alarm, so a lost "stop" cannot leave it on.

## Install

1. Copy the `xm_camera_alarm` folder into `/config/custom_components/` and restart Home Assistant.
2. **Settings → Devices & services → Add integration → Chinese Camera Alarms.**
3. Choose the port (default **15002**) and the switch-off time (default 120 s). Both can be changed later with **Configure**.

## Adding cameras: automatic or by hand

- **Automatic** (on by default): any camera that sends an alarm to the port gets a sensor at its first alarm.
- **By hand:** **Configure → Add a camera by hand**. Enter the ID the camera reports (usually its serial number, otherwise its
  IP address or device name), optionally a channel and a name. The sensor exists at once. With no channel it takes that
  camera's alarms whatever channel they name; with a channel it is one recorder channel only.
- To use only cameras you added yourself, switch **Add cameras automatically** off under **Configure → Port, timing and
  automatic adding**. Alarms from anything else are then ignored.
4. In each camera's alarm server settings, enter Home Assistant's address and that port.

Only one program can listen on a port. If the integration reports that the port is in use, stop whatever else has it
(Node-RED's alarm flow, or Camera HomeKit Bridge older than 0.10); Home Assistant then retries by itself.
To use more than one port, add the integration again with another port.

## Notes

- Deleting a device removes its sensor; it comes back if that camera sends another alarm.
- The alarm push has no password. Anything on your network can send one, so do not use these sensors alone to unlock or disarm anything.
