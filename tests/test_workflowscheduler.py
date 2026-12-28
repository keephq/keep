from unittest.mock import Mock, patch

import pytest

from keep.workflowmanager.workflowscheduler import WorkflowScheduler


@pytest.mark.parametrize(
    "failing_phase",
    ["_handle_interval_workflows", "_handle_event_workflows", "_timeout_workflows"],
)
def test_scheduler_isolates_phase_failures(failing_phase):
    scheduler = Mock(spec=WorkflowScheduler)
    scheduler.logger = Mock()
    scheduler.futures = set()
    scheduler._stop = False

    # Fail once when all three phases are due, then let the next iteration run.
    def fail_on_timeout_tick():
        if scheduler._handle_interval_workflows.call_count == 100:
            raise RuntimeError("phase failed")

    getattr(scheduler, failing_phase).side_effect = fail_on_timeout_tick

    def tick(_):
        scheduler._stop = scheduler._handle_interval_workflows.call_count >= 101

    with patch("keep.workflowmanager.workflowscheduler.time") as clock:
        clock.sleep.side_effect = tick
        WorkflowScheduler._start(scheduler)

    assert scheduler._handle_interval_workflows.call_count == 101
    assert scheduler._handle_event_workflows.call_count == 101
    scheduler._timeout_workflows.assert_called_once_with()
