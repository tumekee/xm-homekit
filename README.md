# Camera HomeKit add-ons for Home Assistant

## Install

In Home Assistant: **Settings → Add-ons → Add-on store → ⋮ → Repositories**, add this repository's URL,
then install **Camera HomeKit Bridge**.

## Add-ons

- **[Camera HomeKit Bridge](camera-bridge/DOCS.md)**: IP cameras in Apple Home with live view and HomeKit Secure Video,
  triggered by any Home Assistant motion sensors you choose, or by the picture itself.

## Integration

- **[Chinese Camera Alarms](custom_components/xm_camera_alarm/README.md)**: turns the alarm push of Xiongmai-style cameras and
  recorders into ordinary Home Assistant motion sensors, on a port you choose. Copy `custom_components/xm_camera_alarm`
  into Home Assistant's `custom_components` folder.

## Developing

Needs Node.js 20 or newer and ffmpeg. From `camera-bridge/app`:

```
npm install
npm test
```

The integration's alarm parser and listener are tested without Home Assistant, from the repository root:

```
python -m unittest discover tests
```
