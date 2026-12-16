#!/usr/bin/with-contenv bashio

export ALARM_PORT="$(bashio::config 'alarm_port')"
export LOG_LEVEL="$(bashio::config 'log_level')"
export DATA_DIR=/data   # cameras and HomeKit pairing keys survive restarts and updates here
export CONFIG_DIR=/config   # app config folder: an import-cameras.json placed here is added at startup

# Settings page: only Home Assistant's ingress gateway may talk to it.
export WEB_HOST=0.0.0.0
export WEB_PORT=8099
export INGRESS_ALLOW=172.30.32.2

exec node /app/src/index.js
