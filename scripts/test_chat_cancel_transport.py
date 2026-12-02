"""합성 지연 호출을 작업 임대 해제 즉시 종료하는지 확인한다."""
import time
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from agent_worker import cancellable_chat


def _delayed_turn(sender, context, model, api_key):
    Path(context['started']).touch()
    time.sleep(1.5)
    Path(context['completed']).touch()
    sender.send((True, {'status': 'answered'}))


class CancelTransportTest(unittest.TestCase):
    def test_stop_terminates_an_inflight_turn(self):
        with TemporaryDirectory() as tmp:
            started, completed = Path(tmp) / 'started', Path(tmp) / 'completed'
            result = cancellable_chat({'started': str(started), 'completed': str(completed)}, 'synthetic',
                                      lambda: not started.exists(), read_turn=_delayed_turn, interval=.05)
            self.assertIsNone(result)
            self.assertTrue(started.is_file())
            self.assertFalse(completed.exists())
