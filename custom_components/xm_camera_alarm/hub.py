"""Keeps the list of alarm sources and passes each alarm to its sensor."""

from __future__ import annotations

from collections.abc import Callable
import logging
from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store

from .alarm import Alarm, AlarmServer, match_source, source_key
from .const import DOMAIN, MAX_SOURCES

_LOGGER = logging.getLogger(__name__)


def storage_key(entry_id: str) -> str:
    """Name of the file that remembers which cameras have been seen."""
    return f"{DOMAIN}.{entry_id}"


def signal_alarm(entry_id: str, key: str) -> str:
    """Dispatcher signal for one source's alarms."""
    return f"{DOMAIN}_{entry_id}_alarm_{key}"


class AlarmHub:
    """One listening port and the sources seen on it."""

    def __init__(self, hass: HomeAssistant, entry: ConfigEntry, port: int, auto_off: int, auto_add: bool = True, manual: list[dict[str, Any]] | None = None) -> None:
        self.hass = hass
        self.entry = entry
        self.auto_off = auto_off
        self.auto_add = auto_add
        self._manual = manual or []
        self.server = AlarmServer(port, self._async_alarm, self._ignored)
        # key -> {"device_id": str, "channel": int | None, "address": str, "name": str (only if added by hand)}
        self.sources: dict[str, dict[str, Any]] = {}
        self.async_add_source: Callable[[str], None] | None = None  # set by the sensor platform
        self._store: Store[dict[str, Any]] = Store(hass, 1, storage_key(entry.entry_id))
        self._warned_full = False

    async def async_load(self) -> None:
        """Bring back the sources seen before a restart, so their sensors exist straight away."""
        data = await self._store.async_load()
        if data and isinstance(data.get("sources"), dict):
            self.sources = data["sources"]
        # Cameras added by hand exist whether or not they have ever sent an alarm.
        for cam in self._manual:
            key = source_key(cam["device_id"], cam.get("channel"))
            source = self.sources.setdefault(key, {"device_id": cam["device_id"], "channel": cam.get("channel"), "address": ""})
            if cam.get("name"):
                source["name"] = cam["name"]

    def _save(self) -> None:
        self._store.async_delay_save(lambda: {"sources": self.sources}, 5)

    @callback
    def _ignored(self, address: str, text: str) -> None:
        _LOGGER.debug("Ignored a message from %s: %s", address, text)

    @callback
    def _async_alarm(self, alarm: Alarm) -> None:
        """Called for every alarm received."""
        key = match_source(alarm, self.sources)
        source = self.sources.get(key) if key else None
        if source is None:
            key = alarm.key
            if not self.auto_add:
                _LOGGER.debug("Alarm from %s (%s) ignored: not added, and automatic adding is off", key, alarm.address)
                return
            if len(self.sources) >= MAX_SOURCES:
                if not self._warned_full:
                    self._warned_full = True
                    _LOGGER.warning("Already %s alarm sources; ignoring new one %s from %s", MAX_SOURCES, key, alarm.address)
                return
            self.sources[key] = {"device_id": alarm.device_id, "channel": alarm.channel, "address": alarm.address}
            self._save()
            _LOGGER.info("New alarm source %s (from %s): motion sensor created", key, alarm.address)
            if self.async_add_source:
                self.async_add_source(key)
        elif alarm.address and source.get("address") != alarm.address:
            source["address"] = alarm.address
            self._save()
        async_dispatcher_send(self.hass, signal_alarm(self.entry.entry_id, key), alarm)

    @callback
    def async_forget(self, key: str) -> None:
        """Drop a source (its device was deleted by the user)."""
        if self.sources.pop(key, None) is not None:
            self._save()
