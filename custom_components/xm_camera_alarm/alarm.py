"""Receives the "alarm push" that Xiongmai-style cameras and NVRs send over plain TCP.

Nothing in this file needs Home Assistant, so it can be tested on its own.
The device connects, sends a small binary header followed by JSON such as
{"SerialID": "623a…", "Channel": 0, "Event": "HumanDetect", "Status": "Start"}, and disconnects.
"""

from __future__ import annotations

import asyncio
import codecs
from collections.abc import Callable
from dataclasses import dataclass
import json
import re

MAX_PENDING = 65_536
IDLE_TIMEOUT = 30
_CONTROL = re.compile(r"[\x00-\x1f\x7f]")


@dataclass(frozen=True)
class Alarm:
    """One alarm message."""

    device_id: str
    channel: int | None
    active: bool
    event: str
    address: str = ""

    @property
    def key(self) -> str:
        """What identifies the source: the device, or one channel of it ("SERIAL#2")."""
        return self.device_id if self.channel is None else f"{self.device_id}#{self.channel}"


def extract_json_objects(text: str) -> tuple[list[str], str]:
    """Pull every complete top-level {...} out of the text; return them and the unfinished rest."""
    objects: list[str] = []
    depth = 0
    start = -1
    in_string = False
    escaped = False
    consumed = 0
    for i, ch in enumerate(text):
        if in_string:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == '"':
                in_string = False
            continue
        if ch == '"' and depth > 0:
            in_string = True
        elif ch == "{":
            if depth == 0:
                start = i
            depth += 1
        elif ch == "}" and depth > 0:
            depth -= 1
            if depth == 0:
                objects.append(text[start : i + 1])
                consumed = i + 1
                start = -1
    # Keep an unfinished object for the next chunk; junk before it is dropped.
    rest = text[start:] if depth > 0 and start >= 0 else ""
    return objects, rest


def normalize_alarm(obj: object, address: str = "") -> Alarm | None:
    """Turn one parsed JSON object into an Alarm, or None if it is not usable."""
    if not isinstance(obj, dict):
        return None
    raw_id = obj.get("SerialID") or obj.get("IP") or obj.get("DeviceName")
    if not isinstance(raw_id, (str, int)) or isinstance(raw_id, bool):
        return None
    device_id = _CONTROL.sub("", str(raw_id)).strip()
    if not device_id or len(device_id) > 100 or "#" in device_id:
        return None

    status = obj.get("Status")
    if isinstance(status, bool):
        active = status
    elif isinstance(status, str):
        word = status.strip().lower()
        if word in ("start", "on", "true", "1"):
            active = True
        elif word in ("stop", "off", "false", "0"):
            active = False
        else:
            return None
    elif isinstance(status, (int, float)):
        active = status == 1
    else:
        return None

    channel = obj.get("Channel")
    if isinstance(channel, bool) or not isinstance(channel, int) or not 0 <= channel <= 255:
        channel = None
    event = obj.get("Event") or obj.get("Type") or "Alarm"
    event = _CONTROL.sub("", str(event))[:60]
    return Alarm(device_id, channel, active, event, address)


def clean_device_id(text: object) -> str | None:
    """A device ID as typed by a person, tidied the same way as one from an alarm; None if unusable."""
    device_id = _CONTROL.sub("", str(text or "")).strip()
    if not device_id or len(device_id) > 100 or "#" in device_id:
        return None
    return device_id


def source_key(device_id: str, channel: int | None) -> str:
    """The key of a source: the device, or one channel of it."""
    return device_id if channel is None else f"{device_id}#{channel}"


def match_source(alarm: Alarm, known) -> str | None:
    """Which known source an alarm belongs to: its exact channel first, else the device as a whole.

    A camera added by hand with only its ID therefore takes that camera's alarms whatever channel they name.
    """
    if alarm.key in known:
        return alarm.key
    if alarm.channel is not None and alarm.device_id in known:
        return alarm.device_id
    return None


def parse_alarms(text: str, address: str = "") -> list[Alarm]:
    """Every usable alarm found in a piece of text."""
    out = []
    for raw in extract_json_objects(text)[0]:
        try:
            alarm = normalize_alarm(json.loads(raw), address)
        except ValueError:
            continue
        if alarm:
            out.append(alarm)
    return out


class AlarmServer:
    """TCP listener that calls on_alarm(Alarm) for each alarm received."""

    def __init__(self, port: int, on_alarm: Callable[[Alarm], None], on_ignored: Callable[[str, str], None] | None = None) -> None:
        self.port = port
        self._on_alarm = on_alarm
        self._on_ignored = on_ignored
        self._server: asyncio.Server | None = None
        self._writers: set[asyncio.StreamWriter] = set()

    async def bind(self) -> None:
        """Take the port (raises OSError if something else has it). Nothing is accepted until start()."""
        self._server = await asyncio.start_server(self._handle, port=self.port, start_serving=False)

    async def start(self) -> None:
        """Begin accepting connections."""
        assert self._server
        await self._server.start_serving()

    async def stop(self) -> None:
        """Stop listening and drop any open connections."""
        if not self._server:
            return
        self._server.close()
        for writer in list(self._writers):
            writer.close()
        try:
            await asyncio.wait_for(self._server.wait_closed(), 5)
        except TimeoutError:
            pass
        self._server = None

    async def _handle(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        self._writers.add(writer)
        peer = writer.get_extra_info("peername")
        address = str(peer[0]).removeprefix("::ffff:") if peer else ""
        decoder = codecs.getincrementaldecoder("utf-8")("replace")
        pending = ""
        try:
            while True:
                chunk = await asyncio.wait_for(reader.read(4096), IDLE_TIMEOUT)
                if not chunk:
                    break
                pending += decoder.decode(chunk)
                if len(pending) > MAX_PENDING:  # never grow without bound
                    pending = pending[-4096:]
                objects, pending = extract_json_objects(pending)
                for raw in objects:
                    try:
                        alarm = normalize_alarm(json.loads(raw), address)
                    except ValueError:
                        alarm = None
                    if alarm:
                        self._on_alarm(alarm)
                    elif self._on_ignored:
                        self._on_ignored(address, raw[:120])
        except (TimeoutError, OSError):
            pass
        finally:
            self._writers.discard(writer)
            writer.close()
