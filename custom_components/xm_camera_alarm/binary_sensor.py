"""One motion sensor per camera (or per NVR channel) that has sent an alarm."""

from __future__ import annotations

from datetime import datetime
from typing import TYPE_CHECKING, Any

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.core import CALLBACK_TYPE, HomeAssistant, callback
from homeassistant.helpers.device_registry import DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.event import async_call_later
from homeassistant.util import dt as dt_util

from .alarm import Alarm
from .const import DOMAIN
from .hub import AlarmHub, signal_alarm

if TYPE_CHECKING:
    from homeassistant.helpers.entity_platform import AddEntitiesCallback

    from . import AlarmConfigEntry


async def async_setup_entry(hass: HomeAssistant, entry: AlarmConfigEntry, async_add_entities: AddEntitiesCallback) -> None:
    """Create sensors for the known sources, and for new ones as they appear."""
    hub = entry.runtime_data

    @callback
    def add(key: str) -> None:
        async_add_entities([AlarmMotionSensor(hub, key)])

    hub.async_add_source = add
    async_add_entities([AlarmMotionSensor(hub, key) for key in hub.sources])


class AlarmMotionSensor(BinarySensorEntity):
    """Motion as reported by a camera's alarm push."""

    _attr_device_class = BinarySensorDeviceClass.MOTION
    _attr_has_entity_name = True
    _attr_name = None  # the sensor is the device's main feature, so it takes the device's name
    _attr_should_poll = False

    def __init__(self, hub: AlarmHub, key: str) -> None:
        source = hub.sources[key]
        self._hub = hub
        self._key = key
        self._device_id: str = source["device_id"]
        self._channel: int | None = source.get("channel")
        self._last_event: str | None = None
        self._last_alarm: datetime | None = None
        self._cancel_off: CALLBACK_TYPE | None = None
        self._attr_is_on = False
        self._attr_unique_id = f"{DOMAIN}_{key}"
        name = source.get("name")
        if not name:
            name = f"Camera alarm {self._device_id}"
            if self._channel is not None:
                name += f" channel {self._channel}"
        self._attr_device_info = DeviceInfo(identifiers={(DOMAIN, key)}, name=name, model="Alarm push source")

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        """Details other apps can match on (the Camera HomeKit Bridge looks for alarm_id / device_id)."""
        return {
            "alarm_id": self._key,
            "device_id": self._device_id,
            "channel": self._channel,
            "source_address": self._hub.sources.get(self._key, {}).get("address"),
            "last_event": self._last_event,
            "last_alarm": self._last_alarm.isoformat() if self._last_alarm else None,
        }

    async def async_added_to_hass(self) -> None:
        """Start receiving this source's alarms."""
        self.async_on_remove(async_dispatcher_connect(self.hass, signal_alarm(self._hub.entry.entry_id, self._key), self._async_alarm))
        self.async_on_remove(self._cancel_timer)

    @callback
    def _cancel_timer(self) -> None:
        if self._cancel_off:
            self._cancel_off()
            self._cancel_off = None

    @callback
    def _async_alarm(self, alarm: Alarm) -> None:
        self._cancel_timer()
        self._last_event = alarm.event
        self._attr_is_on = alarm.active
        if alarm.active:
            self._last_alarm = dt_util.utcnow()
            if self._hub.auto_off > 0:
                self._cancel_off = async_call_later(self.hass, self._hub.auto_off, self._async_auto_off)
        self.async_write_ha_state()

    @callback
    def _async_auto_off(self, _now: datetime) -> None:
        """No "stop" and no new alarm for a while: assume it was lost."""
        self._cancel_off = None
        self._attr_is_on = False
        self.async_write_ha_state()
