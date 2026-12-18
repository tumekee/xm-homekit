"""Setup and options screens: the listening port and the switch-off time."""

from __future__ import annotations

from typing import Any

import voluptuous as vol

from homeassistant.config_entries import ConfigEntry, ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.core import callback
from homeassistant.helpers import selector

from .const import CONF_AUTO_OFF, CONF_PORT, DEFAULT_AUTO_OFF, DEFAULT_PORT, DOMAIN


def _schema(port: int, auto_off: int) -> vol.Schema:
    box = selector.NumberSelectorMode.BOX
    return vol.Schema(
        {
            vol.Required(CONF_PORT, default=port): selector.NumberSelector(selector.NumberSelectorConfig(min=1, max=65535, step=1, mode=box)),
            vol.Required(CONF_AUTO_OFF, default=auto_off): selector.NumberSelector(
                selector.NumberSelectorConfig(min=0, max=3600, step=1, mode=box, unit_of_measurement="s")
            ),
        }
    )


def _clean(user_input: dict[str, Any]) -> dict[str, int]:
    return {CONF_PORT: int(user_input[CONF_PORT]), CONF_AUTO_OFF: int(user_input[CONF_AUTO_OFF])}


class AlarmConfigFlow(ConfigFlow, domain=DOMAIN):
    """Add the integration (once per listening port)."""

    VERSION = 1

    async def async_step_user(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            data = _clean(user_input)
            for entry in self._async_current_entries():
                if int(entry.options.get(CONF_PORT, entry.data.get(CONF_PORT, DEFAULT_PORT))) == data[CONF_PORT]:
                    return self.async_abort(reason="already_configured")
            return self.async_create_entry(title=f"Camera alarms (port {data[CONF_PORT]})", data=data)
        return self.async_show_form(step_id="user", data_schema=_schema(DEFAULT_PORT, DEFAULT_AUTO_OFF))

    @staticmethod
    @callback
    def async_get_options_flow(config_entry: ConfigEntry) -> OptionsFlow:
        return AlarmOptionsFlow()


class AlarmOptionsFlow(OptionsFlow):
    """Change the port or the switch-off time later (Configure button)."""

    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        entry = self.config_entry
        current = {**entry.data, **entry.options}
        errors: dict[str, str] = {}
        if user_input is not None:
            data = _clean(user_input)
            taken = any(
                other.entry_id != entry.entry_id and int(other.options.get(CONF_PORT, other.data.get(CONF_PORT, DEFAULT_PORT))) == data[CONF_PORT]
                for other in self.hass.config_entries.async_entries(DOMAIN)
            )
            if taken:
                errors[CONF_PORT] = "port_used"
            else:
                self.hass.config_entries.async_update_entry(entry, title=f"Camera alarms (port {data[CONF_PORT]})")
                return self.async_create_entry(data=data)
        return self.async_show_form(
            step_id="init",
            data_schema=_schema(int(current.get(CONF_PORT, DEFAULT_PORT)), int(current.get(CONF_AUTO_OFF, DEFAULT_AUTO_OFF))),
            errors=errors,
        )
