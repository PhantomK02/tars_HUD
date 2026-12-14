"""Background orders are reported to TARS once, when they end (server/reports.py)."""

import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "server"))

from reports import RESULT_MAX, FinishedReports, notice, prompt  # noqa: E402


def task(tid, status="running", background=True, **kw):
    return {"id": tid, "system": "case", "project": "billing-api", "task": "Explain invoices", "status": status,
            "background": background, **kw}


class Due(unittest.TestCase):
    def setUp(self):
        self.r = FinishedReports(Path(tempfile.mkdtemp()))

    def test_orders_already_ended_at_start_are_not_reported(self):
        self.assertEqual(self.r.due([task("a", "done"), task("b")]), [])
        self.assertEqual(self.r.due([task("a", "done"), task("b")]), [])

    def test_an_order_is_reported_once_when_it_ends(self):
        self.r.due([task("b")])
        self.assertEqual(self.r.due([task("b")]), [])
        self.assertEqual([t["id"] for t in self.r.due([task("b", "done", outcome="done")])], ["b"])
        self.assertEqual(self.r.due([task("b", "done", outcome="done")]), [])

    def test_failed_and_crashed_orders_are_reported(self):
        self.r.due([task("c"), task("d")])
        due = self.r.due([task("c", "failed", outcome="failed"), task("d", state="crashed")])
        self.assertEqual({t["id"] for t in due}, {"c", "d"})

    def test_new_order_that_ends_between_checks(self):
        self.r.due([])
        self.assertEqual(len(self.r.due([task("e", "done")])), 1)

    def test_foreground_orders_are_not_reported(self):
        # TARS already had their result in the same turn.
        self.r.due([task("f", background=False)])
        self.assertEqual(self.r.due([task("f", "done", background=False)]), [])


class Prompt(unittest.TestCase):
    def test_full_result_and_outcome(self):
        reg = Path(tempfile.mkdtemp())
        (reg / "g.json").write_text(json.dumps({"result": "Invoices go out daily." * 10}), encoding="utf-8")
        r = FinishedReports(reg)
        t = task("g", "done", outcome="done", verify={"result": "passed"})
        text = prompt([t], r.full_result)
        self.assertIn("Nobody typed this message", text)
        self.assertIn("Outcome: done · verified", text)
        self.assertIn("Invoices go out daily." * 10, text)
        self.assertIn("Explain invoices", text)
        self.assertNotIn("--status", text)
        self.assertEqual(notice([t]), "Order g (case · billing-api) ended: done")

    def test_long_result_points_to_status(self):
        text = prompt([task("h", "done")], lambda _: "x" * (RESULT_MAX + 50))
        self.assertIn("python scripts/delegate.py --status h", text)
        self.assertNotIn("x" * (RESULT_MAX + 1), text)

    def test_crashed(self):
        text = prompt([task("i", state="crashed")], lambda _: "")
        self.assertIn("crashed", text)
        self.assertIn("(no output)", text)

    def test_hub(self):
        self.assertIn("case · hub", notice([task("j", "done", hub=True, project=None, outcome="done")]))


if __name__ == "__main__":
    unittest.main()
