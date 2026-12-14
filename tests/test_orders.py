"""Order states (server/orders.py) from sample transcripts and records, and the process check (shared/procs.py)."""

from __future__ import annotations

import subprocess
import sys
import unittest
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "server"))
import orders  # noqa: E402
import procs  # noqa: E402  (shared/, added to the path by orders)

FIX = HERE / "fixtures"


def at(hhmmss: str) -> float:
    return datetime.fromisoformat(f"2026-12-14T{hhmmss}+00:00").timestamp()


def act(name: str) -> dict:
    return orders.activity((FIX / name).read_text(encoding="utf-8").splitlines())


RUNNING = {"id": "t1", "status": "running", "started": "2026-12-14T10:00:00+00:00"}


class Activity(unittest.TestCase):
    def test_open_tool(self):
        a = act("transcript_open_tool.jsonl")
        self.assertEqual((a["open_tool"]["name"], a["open_tool"]["detail"]), ("Bash", "npm test"))
        self.assertEqual(a["last"], at("10:01:00"))

    def test_background_command(self):
        a = act("transcript_background.jsonl")
        self.assertIsNone(a["open_tool"])
        self.assertEqual(a["background"]["detail"], "npm run e2e")

    def test_more_work_ends_the_background_wait(self):
        self.assertIsNone(act("transcript_background_then_work.jsonl")["background"])

    def test_file_time_does_not_hide_silence(self):
        lines = (FIX / "transcript_quiet.jsonl").read_text(encoding="utf-8").splitlines()
        self.assertEqual(orders.activity(lines, fallback=at("10:30:00"))["last"], at("10:02:00"))
        self.assertEqual(orders.activity(["{}"], fallback=at("10:30:00"))["last"], at("10:30:00"))

    def test_quiet(self):
        a = act("transcript_quiet.jsonl")
        self.assertIsNone(a["open_tool"])
        self.assertIsNone(a["background"])
        self.assertEqual(a["last"], at("10:02:00"))


class Classify(unittest.TestCase):
    def state(self, task: dict, now: str = "10:03:00", alive=True, transcript: str | None = None, age: float = 60) -> dict:
        return orders.classify(task, at(now), alive, act(transcript) if transcript else None, 5, age)

    def test_working(self):
        self.assertEqual(self.state(RUNNING, "10:03:00", transcript="transcript_quiet.jsonl")["key"], "working")

    def test_waiting_on_an_open_tool_is_not_an_alarm(self):
        s = self.state(RUNNING, "10:07:00", transcript="transcript_open_tool.jsonl")
        self.assertEqual((s["key"], s["tone"], s["label"]), ("waiting", "teal", "Waiting on npm test · 6 min"))
        # Even long after N minutes: the tool is still running.
        self.assertEqual(self.state(RUNNING, "10:40:00", transcript="transcript_open_tool.jsonl")["key"], "waiting")

    def test_quiet_after_n_minutes(self):
        s = self.state(RUNNING, "10:08:00", transcript="transcript_quiet.jsonl")
        self.assertEqual((s["key"], s["tone"], s["label"]), ("quiet", "amber", "No activity for 6 min"))

    def test_background_waits_up_to_three_times_n(self):
        self.assertEqual(self.state(RUNNING, "10:12:00", transcript="transcript_background.jsonl")["key"], "waiting")
        self.assertEqual(self.state(RUNNING, "10:17:00", transcript="transcript_background.jsonl")["key"], "quiet")

    def test_crashed_right_away_after_a_short_grace(self):
        s = self.state(RUNNING, alive=False, transcript="transcript_open_tool.jsonl", age=30)
        self.assertEqual((s["key"], s["tone"]), ("crashed", "red"))
        self.assertNotEqual(self.state(RUNNING, alive=False, age=3)["key"], "crashed")  # the runner is still writing
        self.assertNotEqual(self.state(RUNNING, alive=None, age=30)["key"], "crashed")  # no pid recorded: unknown

    def test_verifying(self):
        self.assertEqual(self.state({**RUNNING, "phase": "verifying"})["key"], "verifying")

    def test_finished(self):
        done = {"id": "t1", "status": "done", "started": "2026-12-14T10:00:00+00:00", "finished": "2026-12-14T10:05:00+00:00"}
        cases = [
            ({"outcome": "done"}, "done", "ok"),
            ({"outcome": "done", "verify": {"ok": True, "code": 0, "output": ""}}, "verified", "ok"),
            ({"outcome": "done", "verify": {"ok": False, "code": 1, "output": "1 failed"}}, "verify_failed", "red"),
            ({"outcome": "unconfirmed", "reason": "the answer has no STATUS line"}, "unconfirmed", "amber"),
            ({"outcome": "blocked", "reason": "no theme file"}, "blocked", "amber"),
            ({"outcome": "needs_confirmation", "reason": "push?"}, "needs_confirmation", "amber"),
            ({"outcome": "interrupted", "reason": "usage limit", "status": "failed"}, "interrupted", "red"),
            ({"outcome": "failed", "status": "failed"}, "failed", "red"),
            ({}, "done", "ok"),  # a record from before outcomes existed
        ]
        for extra, key, tone in cases:
            s = orders.classify({**done, **extra}, at("10:06:00"), None, None)
            self.assertEqual((s["key"], s["tone"]), (key, tone), extra)
        s = orders.classify({**done, "outcome": "interrupted", "reason": "usage limit"}, at("10:06:00"), None, None)
        self.assertEqual(s["label"], "Interrupted: usage limit")


class Processes(unittest.TestCase):
    def test_alive_dead_and_reused_pid(self):
        p = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(30)"])
        try:
            started = procs.start_time(p.pid)
            self.assertTrue(procs.alive(p.pid, started))
            if started:
                self.assertFalse(procs.alive(p.pid, started + 1))  # same pid, another process
        finally:
            p.kill()
            p.wait()
        self.assertFalse(procs.alive(p.pid, started))
        self.assertIsNone(procs.alive(None))


if __name__ == "__main__":
    unittest.main()
