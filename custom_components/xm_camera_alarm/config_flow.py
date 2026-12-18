"""Setup and options screens: the port, timing, automatic adding, and adding a camera by hand."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers import selector

from .alarm import clean_device_id, source_key
from .const import CONF_AUTO_ADD, CONF_AUTO_OFF, CONF_MANUAL, CONF_PORT, DEFAULT_AUTO_OFF, DEFAULT_PORT, DOMAIN, MAX_SOURCES

CONF_DEVICE_ID = "device_id"
CONF_CHANNEL = "channel"
CONF_NAME = "name"


def _schema(port: int, auto_off: int, auto_add: bool) -> vol.Schema:
    box = selector.NumberSelectorMode.BOX
    return vol.Schema(
        {
            vol.Required(CONF_PORT, default=port): selector.NumberSelector(selector.NumberSelectorConfig(min=1, max=65535, step=1, mode=box)),
            vol.Required(CONF_AUTO_OFF, default=auto_off): selector.NumberSelector(
                selector.NumberSelectorConfig(min=0, max=3600, step=1, mode=box, unit_of_measurement="s")
            ),
            vol.Required(CONF_AUTO_ADD, default=auto_add): selector.BooleanSelector(),
        }
    )


def _clean(user_input: dict[str, Any]) -> dict[str, Any]:
    return {
        CONF_PORT: int(user_input[CONF_PORT]),
        CONF_AUTO_OFF: int(user_input[CONF_AUTO_OFF]),
        CONF_AUTO_ADD: bool(user_input.get(CONF_AUTO_ADD, True)),
    }


def _port_of(entry: ConfigEntry) -> int:
    return int(entry.options.get(CONF_PORT, entry.data.get(CONF_PORT, DEFAULT_PORT)))


class AlarmConfigFlow(ConfigFlow, domain=DOMAIN):
    """Add the integration (once per listening port)."""

    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            data = _clean(user_input)
            if any(_port_of(entry) == data[CONF_PORT] for entry in self._async_current_entries()):
                return self.async_abort(reason="already_configured")
            return self.async_create_entry(title=f"Camera alarms (port {data[CONF_PORT]})", data=data)
        return self.async_show_form(step_id="user", data_schema=_schema(DEFAULT_PORT, DEFAULT_AUTO_OFF, True))

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return AlarmOptionsFlow()


class AlarmOptionsFlow(OptionsFlow):
    """The Configure button: change the settings, or add a camera by hand."""

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        return self.async_show_menu(step_id="init", menu_options=["add_camera", "settings"])

    async def async_step_settings(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        entry = self.config_entry
        current = {**entry.data, **entry.options}
        errors: dict[str, str] = {}
        if user_input is not None:
            data = _clean(user_input)
            taken = any(other.entry_id != entry.entry_id and _port_of(other) == data[CONF_PORT] for other in self.hass.config_entries.async_entries(DOMAIN))
            if taken:
                errors[CONF_PORT] = "port_used"
            else:
                self.hass.config_entries.async_update_entry(entry, title=f"Camera alarms (port {data[CONF_PORT]})")
                return self.async_create_entry(data={**entry.options, **data})
        return self.async_show_form(
            step_id="settings",
            data_schema=_schema(int(current.get(CONF_PORT, DEFAULT_PORT)), int(current.get(CONF_AUTO_OFF, DEFAULT_AUTO_OFF)), bool(current.get(CONF_AUTO_ADD, True))),
            errors=errors,
        )

    async def async_step_add_camera(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        entry = self.config_entry
        manual: list[dict[str, Any]] = list(entry.options.get(CONF_MANUAL, []))
        errors: dict[str, str] = {}
        if user_input is not None:
            device_id = clean_device_id(user_input.get(CONF_DEVICE_ID))
            channel = user_input.get(CONF_CHANNEL)
            channel = int(channel) if channel is not None else None
            name = " ".join(str(user_input.get(CONF_NAME) or "").split())[:60]
            hub = getattr(entry, "runtime_data", None)
            known = set(hub.sources) if hub else set()
            known |= {source_key(cam["device_id"], cam.get("channel")) for cam in manual}
            if device_id is None:
                errors[CONF_DEVICE_ID] = "invalid_id"
            elif source_key(device_id, channel) in known:
                errors[CONF_DEVICE_ID] = "already_exists"
            elif len(known) >= MAX_SOURCES:
                errors["base"] = "too_many"
            else:
                manual.append({CONF_DEVICE_ID: device_id, CONF_CHANNEL: channel, CONF_NAME: name})
                # Saving the options reloads the integration, which creates the new sensor.
                return self.async_create_entry(data={**entry.options, CONF_MANUAL: manual})
        schema = vol.Schema(
            {
                vol.Required(CONF_DEVICE_ID): selector.TextSelector(),
                vol.Optional(CONF_CHANNEL): selector.NumberSelector(selector.NumberSelectorConfig(min=0, max=255, step=1, mode=selector.NumberSelectorMode.BOX)),
                vol.Optional(CONF_NAME): selector.TextSelector(),
            }
        )
        return self.async_show_form(step_id="add_camera", data_schema=self.add_suggested_values_to_schema(schema, user_input or {}), errors=errors)
