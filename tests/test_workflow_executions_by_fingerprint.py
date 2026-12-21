from datetime import datetime, timedelta
from unittest.mock import MagicMock

from keep.api.core.db import get_last_workflow_workflow_to_alert_executions
from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.api.models.db.workflow import WorkflowExecution, WorkflowToAlertExecution
from keep.api.routes.workflows import get_workflow_executions_by_alert_fingerprint


def _create_workflow_execution(
    session,
    execution_id: str,
    execution_number: int,
    workflow_id: str,
    fingerprint: str,
    started: datetime,
    status: str = "success",
) -> WorkflowToAlertExecution:
    execution = WorkflowExecution(
        id=execution_id,
        workflow_id=workflow_id,
        tenant_id=SINGLE_TENANT_UUID,
        started=started,
        triggered_by="alert",
        status=status,
        execution_number=execution_number,
        results={},
    )
    session.add(execution)
    session.flush()

    link = WorkflowToAlertExecution(
        workflow_execution_id=execution.id,
        alert_fingerprint=fingerprint,
        event_id=f"event-{execution_id}",
    )
    session.add(link)
    session.commit()
    return link


def test_get_last_workflow_to_alert_executions_filters_by_fingerprint(db_session):
    now = datetime.now() - timedelta(minutes=5)

    _create_workflow_execution(
        db_session,
        execution_id="exec-target-old",
        execution_number=10,
        workflow_id="test-id-1",
        fingerprint="fp-target",
        started=now - timedelta(minutes=10),
    )
    expected = _create_workflow_execution(
        db_session,
        execution_id="exec-target-latest",
        execution_number=11,
        workflow_id="test-id-1",
        fingerprint="fp-target",
        started=now,
    )
    _create_workflow_execution(
        db_session,
        execution_id="exec-other",
        execution_number=12,
        workflow_id="test-id-2",
        fingerprint="fp-other",
        started=now,
    )

    all_results = get_last_workflow_workflow_to_alert_executions(
        session=db_session, tenant_id=SINGLE_TENANT_UUID
    )
    assert {"fp-target", "fp-other"}.issubset(
        {r.alert_fingerprint for r in all_results}
    )

    filtered_results = get_last_workflow_workflow_to_alert_executions(
        session=db_session,
        tenant_id=SINGLE_TENANT_UUID,
        alert_fingerprint="fp-target",
    )
    assert [r.workflow_execution_id for r in filtered_results] == [
        expected.workflow_execution_id
    ]
    assert [r.alert_fingerprint for r in filtered_results] == ["fp-target"]


def test_route_forwards_optional_alert_fingerprint_query_param(monkeypatch):
    captured = {}

    def fake_query(session, tenant_id, alert_fingerprint=None):
        captured["tenant_id"] = tenant_id
        captured["alert_fingerprint"] = alert_fingerprint
        return []

    monkeypatch.setattr(
        "keep.api.routes.workflows.get_last_workflow_workflow_to_alert_executions",
        fake_query,
    )
    entity = MagicMock(tenant_id="tenant-1")

    get_workflow_executions_by_alert_fingerprint(
        alert_fingerprint="fp-123",
        authenticated_entity=entity,
        session=MagicMock(),
    )
    assert captured == {"tenant_id": "tenant-1", "alert_fingerprint": "fp-123"}

    get_workflow_executions_by_alert_fingerprint(
        alert_fingerprint=None,
        authenticated_entity=entity,
        session=MagicMock(),
    )
    assert captured == {"tenant_id": "tenant-1", "alert_fingerprint": None}
