"""Chinese Camera Alarms: turns the alarm push of Xiongmai-style cameras and NVRs into motion sensors."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryNotReady
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.storage import Store

from .const import CONF_AUTO_OFF, CONF_PORT, DEFAULT_AUTO_OFF, DEFAULT_PORT, DOMAIN
from .hub import AlarmHub, storage_key

PLATFORMS = [Platform.BINARY_SENSOR]

type AlarmConfigEntry = ConfigEntry[AlarmHub]


def _setting(entry: ConfigEntry, key: str, default: int) -> int:
    """Options (changed later) win over the values given when the integration was added."""
    return int(entry.options.get(key, entry.data.get(key, default)))


async def async_setup_entry(hass: HomeAssistant, entry: AlarmConfigEntry) -> bool:
    """Start listening on the configured port."""
    port = _setting(entry, CONF_PORT, DEFAULT_PORT)
    hub = AlarmHub(hass, entry, port, _setting(entry, CONF_AUTO_OFF, DEFAULT_AUTO_OFF))
    await hub.async_load()
    try:
        await hub.server.bind()
    except OSError as err:
        # Home Assistant tries again by itself, so this clears up once the port is free.
        raise ConfigEntryNotReady(
            f"Cannot listen on TCP port {port} ({err}). Is something else using it, such as Node-RED or an older Camera HomeKit Bridge?"
        ) from err

    entry.runtime_data = hub
    try:
        await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    except Exception:
        await hub.server.stop()
        raise
    await hub.server.start()  # only now, so no alarm arrives before its sensor can exist
    entry.async_on_unload(entry.add_update_listener(_async_reload))
    return True


async def _async_reload(hass: HomeAssistant, entry: AlarmConfigEntry) -> None:
    """Port or timeout changed: restart the listener."""
    await hass.config_entries.async_reload(entry.entry_id)


async def async_unload_entry(hass: HomeAssistant, entry: AlarmConfigEntry) -> bool:
    """Stop listening."""
    if not await hass.config_entries.async_unload_platforms(entry, PLATFORMS):
        return False
    await entry.runtime_data.server.stop()
    return True


async def async_remove_entry(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Forget the list of known cameras when the integration is removed."""
    await Store(hass, 1, storage_key(entry.entry_id)).async_remove()


async def async_remove_config_entry_device(hass: HomeAssistant, entry: AlarmConfigEntry, device: dr.DeviceEntry) -> bool:
    """Allow deleting a camera from the Devices page. It comes back if it sends another alarm."""
    for domain, key in device.identifiers:
        if domain == DOMAIN:
            entry.runtime_data.async_forget(key)
    return True
