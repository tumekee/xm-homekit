# Camera HomeKit add-ons for Home Assistant

## Install

In Home Assistant: **Settings → Add-ons → Add-on store → ⋮ → Repositories**, add this repository's URL,
then install **Camera HomeKit Bridge**.

## Add-ons

- **[Camera HomeKit Bridge](camera-bridge/DOCS.md)**: IP cameras in Apple Home with live view and HomeKit Secure Video,
  triggered directly by the camera's alarm push.

## Developing

Needs Node.js 20 or newer and ffmpeg. From `camera-bridge/app`:

```
npm install
npm test
```
