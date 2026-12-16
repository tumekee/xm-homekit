#!/usr/bin/with-contenv bashio

export ALARM_PORT="$(bashio::config 'alarm_port')"
export LOG_LEVEL="$(bashio::config 'log_level')"
export CAMERAS_JSON="$(bashio::config 'cameras')"
export DATA_DIR=/data   # HomeKit pairing keys survive restarts and updates here
# SUPERVISOR_TOKEN is already in the environment (homeassistant_api: true).

exec node /app/src/index.js
