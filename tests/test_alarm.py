"""Tests for the alarm parser and listener (no Home Assistant needed).

Run from the repository root:  python -m unittest discover tests
"""

import asyncio
import importlib.util
import socket
from pathlib import Path
import sys
import unittest

_path = Path(__file__).resolve().parent.parent / "custom_components" / "xm_camera_alarm" / "alarm.py"
_spec = importlib.util.spec_from_file_location("xm_alarm", _path)
alarm = importlib.util.module_from_spec(_spec)
sys.modules["xm_alarm"] = alarm
_spec.loader.exec_module(alarm)


def free_port():
    """A port nothing is using (port 0 would give IPv4 and IPv6 different numbers)."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class ParseTests(unittest.TestCase):
    def test_json_after_binary_header(self):
        got = alarm.parse_alarms('\x00\x01junk{"SerialID":"abc123","Status":"Start","Event":"VideoMotion"}\n', "10.0.0.9")
        self.assertEqual(got, [alarm.Alarm("abc123", None, True, "VideoMotion", "10.0.0.9")])
        self.assertEqual(got[0].key, "abc123")

    def test_status_forms_and_id_fallbacks(self):
        self.assertTrue(alarm.parse_alarms('{"IP":"10.1.1.96","Status":1}')[0].active)
        self.assertFalse(alarm.parse_alarms('{"DeviceName":"cam","Status":0}')[0].active)
        self.assertTrue(alarm.parse_alarms('{"SerialID":"a","Status":true}')[0].active)
        self.assertFalse(alarm.parse_alarms('{"SerialID":"a","Status":" STOP "}')[0].active)
        self.assertEqual(alarm.parse_alarms('{"SerialID":"a","Status":"Start","Type":"Alarm"}')[0].event, "Alarm")

    def test_unusable_alarms_are_dropped(self):
        for text in ('{"Status":"Start"}', '{"SerialID":"a","Status":"weird"}', "no json here", '{"SerialID":"a"}',
                     '{"SerialID":{"x":1},"Status":"Start"}', '{"SerialID":"a#1","Status":"Start"}', '{"SerialID":"' + "x" * 101 + '","Status":"Start"}',
                     "{not json}", '{"SerialID":true,"Status":"Start"}'):
            self.assertEqual(alarm.parse_alarms(text), [], text)

    def test_channel_makes_its_own_key(self):
        a = alarm.parse_alarms('{"SerialID":"NVR1","Channel":2,"Status":"Start","Event":"HumanDetect"}')[0]
        self.assertEqual((a.channel, a.key), (2, "NVR1#2"))
        self.assertIsNone(alarm.parse_alarms('{"SerialID":"NVR1","Channel":"2","Status":"Start"}')[0].channel)
        self.assertIsNone(alarm.parse_alarms('{"SerialID":"NVR1","Channel":true,"Status":"Start"}')[0].channel)
        self.assertIsNone(alarm.parse_alarms('{"SerialID":"NVR1","Channel":-1,"Status":"Start"}')[0].channel)

    def test_control_characters_cannot_reach_names(self):
        a = alarm.parse_alarms('{"SerialID":"ab\\ncd","Status":"Start","Event":"x\\u0000y"}')[0]
        self.assertEqual((a.device_id, a.event), ("abcd", "xy"))

    def test_two_in_one_chunk_and_braces_in_strings(self):
        got = alarm.parse_alarms('{"SerialID":"a","Status":"Start","Note":"x}y"}{"SerialID":"a","Status":"Stop"}')
        self.assertEqual([a.active for a in got], [True, False])

    def test_split_object_is_kept(self):
        objects, rest = alarm.extract_json_objects('hdr{"SerialID":"a","Sta')
        self.assertEqual(objects, [])
        objects, rest = alarm.extract_json_objects(rest + 'tus":"Start"}trailing junk')
        self.assertEqual(len(objects), 1)
        self.assertEqual(rest, "")


class MatchTests(unittest.TestCase):
    def test_exact_channel_wins_then_the_whole_device(self):
        a = alarm.Alarm("CAM", 0, True, "x")
        self.assertEqual(alarm.match_source(a, {"CAM", "CAM#0"}), "CAM#0")
        self.assertEqual(alarm.match_source(a, {"CAM"}), "CAM", "added by hand with only its ID: any channel")
        self.assertIsNone(alarm.match_source(a, {"CAM#1", "OTHER"}))
        self.assertEqual(alarm.match_source(alarm.Alarm("CAM", None, True, "x"), {"CAM"}), "CAM")
        self.assertIsNone(alarm.match_source(alarm.Alarm("CAM", None, True, "x"), {"CAM#0"}))

    def test_typed_ids_are_tidied_like_received_ones(self):
        self.assertEqual(alarm.clean_device_id("  623a270d\n"), "623a270d")
        for bad in ("", None, "a#1", "x" * 101, "   "):
            self.assertIsNone(alarm.clean_device_id(bad), bad)
        self.assertEqual(alarm.source_key("N", 2), alarm.Alarm("N", 2, True, "x").key)
        self.assertEqual(alarm.source_key("N", None), "N")


class ServerTests(unittest.IsolatedAsyncioTestCase):
    async def test_real_socket_split_writes_and_bad_bytes(self):
        got, ignored = [], []
        server = alarm.AlarmServer(free_port(), got.append, lambda a, t: ignored.append(t))
        await server.bind()
        await server.start()
        _, w = await asyncio.open_connection("127.0.0.1", server.port)
        w.write(b'\xff\x00\x00\x00junk{"SerialID":"abc","Channel":0,"Status":"Start","Event":"HumanDetect"}')
        w.write(b'{"SerialID":"abc","Channel":0,"Sta')
        await w.drain()
        await asyncio.sleep(0.05)
        w.write(b'tus":"Stop"}{"hello":1}')
        await w.drain()
        w.close()
        await asyncio.sleep(0.1)
        self.assertEqual([(a.key, a.active, a.address) for a in got], [("abc#0", True, "127.0.0.1"), ("abc#0", False, "127.0.0.1")])
        self.assertEqual(ignored, ['{"hello":1}'])
        await server.stop()

    async def test_port_in_use_raises_and_stop_drops_open_connections(self):
        first = alarm.AlarmServer(free_port(), lambda a: None)
        await first.bind()
        await first.start()
        second = alarm.AlarmServer(first.port, lambda a: None)
        with self.assertRaises(OSError):
            await second.bind()
        r, w = await asyncio.open_connection("127.0.0.1", first.port)  # a camera that never hangs up
        await asyncio.sleep(0.05)
        await asyncio.wait_for(first.stop(), 3)
        self.assertEqual(await asyncio.wait_for(r.read(), 3), b"")
        w.close()
        third = alarm.AlarmServer(first.port, lambda a: None)  # the port is free again
        await third.bind()
        await third.stop()

    async def test_nothing_is_accepted_before_start(self):
        got = []
        server = alarm.AlarmServer(free_port(), got.append)
        await server.bind()  # the port is taken, but not listening yet
        with self.assertRaises(OSError):
            await asyncio.wait_for(asyncio.open_connection("127.0.0.1", server.port), 5)
        await server.start()
        _, w = await asyncio.open_connection("127.0.0.1", server.port)
        w.write(b'{"SerialID":"abc","Status":"Start"}')
        await w.drain()
        await asyncio.sleep(0.1)
        self.assertEqual(len(got), 1)
        w.close()
        await server.stop()


if __name__ == "__main__":
    unittest.main()
