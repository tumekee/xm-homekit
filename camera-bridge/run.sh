#!/usr/bin/with-contenv bashio

export ALARM_PORT="$(bashio::config 'alarm_port')"
export LOG_LEVEL="$(bashio::config 'log_level')"
export MOTION_HOLD="$(bashio::config 'motion_hold')"   # keep motion on this long after the last alarm (seconds)
export MOTION_MIN="$(bashio::config 'motion_min')"     # motion stays on at least this long
export MOTION_MAX="$(bashio::config 'motion_max')"     # one motion event is cut after this long
export DASHBOARD_AUTO_ADD="$(bashio::config 'dashboard_auto_add')"   # add each camera to Home Assistant automatically
export DATA_DIR=/data   # cameras and HomeKit pairing keys survive restarts and updates here
export CONFIG_DIR=/config   # app config folder: an import-cameras.json placed here is added at startup

# Settings page: only Home Assistant's ingress gateway may talk to it.
export WEB_HOST=0.0.0.0
export WEB_PORT=8099
export INGRESS_ALLOW=172.30.32.2

exec node /app/src/index.js
