"""Constants for the Chinese Camera Alarms integration."""

DOMAIN = "xm_camera_alarm"

CONF_PORT = "port"
CONF_AUTO_OFF = "auto_off"
CONF_AUTO_ADD = "auto_add"  # create a sensor for any camera that sends an alarm
CONF_MANUAL = "manual"  # cameras added by hand: [{"device_id", "channel", "name"}]

DEFAULT_PORT = 15002
# Seconds without a new alarm before a sensor switches itself off (a lost "stop" can't leave it on). 0 = never.
DEFAULT_AUTO_OFF = 120

# A device on the network could invent endless IDs; never create more sensors than this.
MAX_SOURCES = 64
