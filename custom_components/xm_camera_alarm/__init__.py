"""Chinese Camera Alarms: turns the alarm push of Xiongmai-style cameras and NVRs into motion sensors."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ConfigEntryNotReady
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers.storage import Store

from .alarm import source_key
from .const import CONF_AUTO_ADD, CONF_AUTO_OFF, CONF_MANUAL, CONF_PORT, DEFAULT_AUTO_OFF, DEFAULT_PORT, DOMAIN
from .hub import AlarmHub, storage_key

PLATFORMS = [Platform.BINARY_SENSOR]

type AlarmConfigEntry = ConfigEntry[AlarmHub]


def _setting(entry: ConfigEntry, key: str, default: int) -> int:
    """Options (changed later) win over the values given when the integration was added."""
    return int(entry.options.get(key, entry.data.get(key, default)))


async def async_setup_entry(hass: HomeAssistant, entry: AlarmConfigEntry) -> bool:
    """Start listening on the configured port."""
    port = _setting(entry, CONF_PORT, DEFAULT_PORT)
    hub = AlarmHub(
        hass,
        entry,
        port,
        _setting(entry, CONF_AUTO_OFF, DEFAULT_AUTO_OFF),
        auto_add=bool(entry.options.get(CONF_AUTO_ADD, entry.data.get(CONF_AUTO_ADD, True))),
        manual=list(entry.options.get(CONF_MANUAL, [])),
    )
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
    """Allow deleting a camera from the Devices page.

    With automatic adding on, it comes back if it sends another alarm.
    """
    keys = {key for domain, key in device.identifiers if domain == DOMAIN}
    for key in keys:
        entry.runtime_data.async_forget(key)
    manual = list(entry.options.get(CONF_MANUAL, []))
    kept = [cam for cam in manual if source_key(cam["device_id"], cam.get("channel")) not in keys]
    if len(kept) != len(manual):
        hass.config_entries.async_update_entry(entry, options={**entry.options, CONF_MANUAL: kept})
    return True
