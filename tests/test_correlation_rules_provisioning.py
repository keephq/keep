"""Tests for keep.api.bl.correlation_rules_provisioning.provision_correlation_rules_from_env.

Mirrors tests/test_mapping_rules_provisioning.py by using the real in-memory SQLite
`db_session` fixture from tests/conftest.py rather than patching DB helpers, and
drives the provisioner through the KEEP_CORRELATION_RULES env var (a JSON array of
specs matching the POST /rules schema), the same way deduplication rules are
provisioned from env.
"""

import json
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier
from unittest.mock import Mock

import pytest
import sqlalchemy as sa
from sqlalchemy.dialects import mssql, postgresql
from sqlmodel import Session, SQLModel, create_engine, select

import keep.api.core.db as db
from keep.api.bl.correlation_rules_provisioning import (
    provision_correlation_rules_from_env,
)
from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.api.models.db.alert import Alert
from keep.api.models.db.rule import Rule, RuleProvisioningConflict
from keep.api.models.db.tenant import Tenant
from tests.fixtures.client import client, setup_api_key, test_app  # noqa: F401

ENV_VAR = "KEEP_CORRELATION_RULES"


def _spec(name, cel_query='severity == "critical"', **overrides):
    spec = {
        "ruleName": name,
        "celQuery": cel_query,
        "sqlQuery": {"sql": "severity = :severity", "params": {"severity": "critical"}},
        "timeframeInSeconds": 600,
        "timeUnit": "seconds",
        "groupingCriteria": [],
        "createOn": "any",
        "resolveOn": "never",
        "threshold": 1,
    }
    spec.update(overrides)
    return spec


def _set_env(monkeypatch, *specs):
    monkeypatch.setenv(ENV_VAR, json.dumps(list(specs)))


def _provisioned_rules():
    owned_ids = db.get_managed_correlation_rule_ids(SINGLE_TENANT_UUID)
    return [
        rule for rule in db.get_rules(SINGLE_TENANT_UUID) if str(rule.id) in owned_ids
    ]


def _all_rules():
    with Session(db.engine) as session:
        return session.exec(
            select(Rule).where(Rule.tenant_id == SINGLE_TENANT_UUID)
        ).all()


def test_creates_new_rule(monkeypatch, db_session):
    """Empty DB + one spec in env -> rule created and marked provisioned."""
    _set_env(monkeypatch, _spec("critical-alerts-correlation"))
    db.write_tenant_config(SINGLE_TENANT_UUID, {"existing_setting": True})

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    rules = _provisioned_rules()
    assert len(rules) == 1
    rule = rules[0]
    assert rule.name == "critical-alerts-correlation"
    assert db.get_tenant_config(SINGLE_TENANT_UUID) == {
        "existing_setting": True,
        db.CORRELATION_RULE_OWNERSHIP: {rule.name: str(rule.id)},
    }
    assert rule.definition_cel == 'severity == "critical"'
    assert rule.definition == {
        "sql": "severity = :severity",
        "params": {"severity": "critical"},
    }
    assert rule.timeframe == 600
    assert rule.created_by == "system"


def test_provisions_multiple_rules(monkeypatch, db_session):
    _set_env(monkeypatch, _spec("rule-a"), _spec("rule-b"))

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    names = sorted(rule.name for rule in _provisioned_rules())
    assert names == ["rule-a", "rule-b"]


def test_is_idempotent(monkeypatch, db_session):
    """Running provisioning twice does not create duplicates."""
    _set_env(monkeypatch, _spec("rule-a"), _spec("rule-b"))

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    first_ids = sorted(str(rule.id) for rule in _provisioned_rules())
    assert len(first_ids) == 2

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    second_ids = sorted(str(rule.id) for rule in _provisioned_rules())

    assert first_ids == second_ids


def test_updates_existing_provisioned_rule(monkeypatch, db_session):
    """A previously-provisioned rule gets its content refreshed from the env, id preserved."""
    _set_env(
        monkeypatch,
        _spec("rule-a", timeframeInSeconds=600, groupDescription="Original"),
    )
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    original = _provisioned_rules()[0]
    original_id = original.id

    # Simulate drift (someone edited the rule directly)
    with Session(db.engine) as session:
        rule = session.exec(select(Rule).where(Rule.id == original_id)).first()
        rule.timeframe = 42
        session.add(rule)
        session.commit()

    # Re-provision with the env value -> timeframe reset to 600
    _set_env(
        monkeypatch, _spec("rule-a", timeframeInSeconds=600, groupDescription="Updated")
    )
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    refreshed = _provisioned_rules()
    assert len(refreshed) == 1
    assert refreshed[0].id == original_id
    assert refreshed[0].timeframe == 600
    assert refreshed[0].group_description == "Updated"


def test_reconciles_rule_renamed_and_deleted_by_legacy_api(monkeypatch, db_session):
    _set_env(monkeypatch, _spec("managed"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    original = _provisioned_rules()[0]

    with Session(db.engine) as session:
        legacy_rule = session.get(Rule, original.id)
        legacy_rule.name = "renamed"
        legacy_rule.definition = {"sql": "N/A", "params": {}}
        legacy_rule.is_deleted = True
        session.commit()

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    (restored,) = _provisioned_rules()
    assert restored.id == original.id
    assert restored.name == original.name
    assert restored.definition == original.definition
    assert restored.created_by == original.created_by


def test_duplicate_name_rolls_back_full_reconciliation(monkeypatch, db_session):
    _set_env(monkeypatch, _spec("managed"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    original_config = db.get_tenant_config(SINGLE_TENANT_UUID)

    for _ in range(2):
        db.create_rule(
            tenant_id=SINGLE_TENANT_UUID,
            name="duplicate",
            timeframe=600,
            timeunit="seconds",
            definition={"sql": "N/A", "params": {}},
            definition_cel='severity == "critical"',
            created_by="operator",
        )

    _set_env(
        monkeypatch,
        _spec("managed", timeframeInSeconds=1200),
        _spec("duplicate", adoptExisting=True),
    )
    with pytest.raises(RuleProvisioningConflict, match="Conflicting active rules"):
        provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    (managed,) = _provisioned_rules()
    assert managed.timeframe == 600
    assert db.get_tenant_config(SINGLE_TENANT_UUID) == original_config
    assert len(_all_rules()) == 3


def test_startup_logs_name_conflicts_and_rejects_malformed_manifests(
    monkeypatch, db_session
):
    from keep.api import config as startup

    monkeypatch.setattr(startup, "PROVISION_RESOURCES", True)
    log_error = Mock()
    monkeypatch.setattr(startup.logger, "error", log_error)
    for target, name in (
        (startup.ProvidersService, "provision_providers"),
        (startup.WorkflowStore, "provision_workflows"),
        (startup, "provision_dashboards"),
        (startup, "provision_deduplication_rules_from_env"),
        (startup, "provision_mapping_rules_from_env"),
    ):
        monkeypatch.setattr(target, name, Mock())

    _set_env(monkeypatch, _spec("duplicate"), _spec("DUPLICATE"))
    startup.provision_resources()
    log_error.assert_called_once()
    assert "Duplicate rule name" in str(log_error.call_args.args[1])
    assert not _all_rules()

    _set_env(monkeypatch, _spec("invalid", cel_query="("))
    with pytest.raises(ValueError, match="invalid or unsupported CEL"):
        startup.provision_resources()


def test_deprovisions_rule_removed_from_env(monkeypatch, db_session):
    _set_env(monkeypatch, _spec("rule-a"), _spec("rule-b"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    assert len(_provisioned_rules()) == 2

    _set_env(monkeypatch, _spec("rule-a"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    remaining = _provisioned_rules()
    assert len(remaining) == 1
    assert remaining[0].name == "rule-a"


def test_unset_leaves_provisioned_rules_alone(monkeypatch, db_session):
    _set_env(monkeypatch, _spec("rule-a"), _spec("rule-b"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    assert len(_provisioned_rules()) == 2

    monkeypatch.delenv(ENV_VAR)
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    assert len(_provisioned_rules()) == 2

    _set_env(monkeypatch)
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    assert not _provisioned_rules()


def test_leaves_ui_rules_untouched(monkeypatch, db_session):
    """A UI-created rule (is_provisioned=False) is never deleted or modified."""
    ui_rule = db.create_rule(
        tenant_id=SINGLE_TENANT_UUID,
        name="ui-only-rule",
        definition={"sql": "1=1", "params": {}},
        timeframe=300,
        timeunit="seconds",
        definition_cel='source == "grafana"',
        created_by="ui-user@example.com",
    )
    ui_rule_id = ui_rule.id

    _set_env(monkeypatch, _spec("provisioned-rule"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    all_rules = _all_rules()
    assert len(all_rules) == 2
    ui = next(rule for rule in all_rules if rule.id == ui_rule_id)
    assert str(ui.id) not in db.get_managed_correlation_rule_ids(SINGLE_TENANT_UUID)
    assert ui.timeframe == 300


@pytest.mark.parametrize(
    "invalid",
    [
        _spec("broken", cel_query="severity == "),
        _spec("broken", cel_query='name.matches("^example")'),
        _spec("broken", threshold=0),
        _spec("broken", threshold=True),
        _spec("broken", groupingCriteria=[1]),
        _spec("broken", multiLevel=True),
        {"ruleNmae": "broken"},
        _spec("VALID"),
    ],
)
def test_invalid_manifest_preserves_all_existing_rules(
    monkeypatch, db_session, invalid
):
    _set_env(monkeypatch, _spec("existing"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    original_id = _provisioned_rules()[0].id

    _set_env(monkeypatch, _spec("valid"), invalid)
    with pytest.raises(ValueError):
        provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    assert [(rule.name, rule.id) for rule in _provisioned_rules()] == [
        ("existing", original_id)
    ]


def test_adopts_an_existing_rule_only_when_requested(monkeypatch, db_session):
    ui_rule = db.create_rule(
        tenant_id=SINGLE_TENANT_UUID,
        name="ui-rule",
        definition={"sql": "1=1", "params": {}},
        timeframe=300,
        timeunit="seconds",
        definition_cel='source == "grafana"',
        created_by="operator",
    )

    _set_env(monkeypatch, _spec("also-valid"), _spec("ui-rule"))
    with pytest.raises(ValueError, match="adoptExisting"):
        provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    assert [rule.id for rule in _all_rules()] == [ui_rule.id]
    assert not db.get_managed_correlation_rule_ids(SINGLE_TENANT_UUID)

    _set_env(monkeypatch, _spec("ui-rule", adoptExisting=True, groupDescription="New"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    adopted = _provisioned_rules()[0]
    assert adopted.id == ui_rule.id
    assert adopted.group_description == "New"


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_rules_api_respects_managed_ownership(client, db_session, monkeypatch):
    setup_api_key(db_session, "test-rule-key")
    client.headers["x-api-key"] = "test-rule-key"
    _set_env(monkeypatch, _spec("managed"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    managed_id = _provisioned_rules()[0].id

    assert client.post("/rules", json=_spec("MANAGED")).status_code == 409
    assert client.put(f"/rules/{managed_id}", json=_spec("renamed")).status_code == 409
    assert client.delete(f"/rules/{managed_id}").status_code == 409

    response = client.post("/rules", json=_spec("manual", groupDescription="Original"))
    assert response.status_code == 200
    assert response.json()["is_provisioned"] is False
    manual_id = response.json()["id"]
    assert client.put(f"/rules/{manual_id}", json=_spec("managed")).status_code == 409
    response = client.put(f"/rules/{manual_id}", json=_spec("manual", threshold=0))
    assert response.status_code == 400
    assert response.json()["detail"] == "threshold is required"

    response = client.put(
        f"/rules/{manual_id}", json=_spec("manual-edited", requireApprove=False)
    )
    assert response.status_code == 200
    assert response.json()["group_description"] == "Original"

    response = client.put(
        f"/rules/{manual_id}",
        json=_spec("manual-renamed", requireApprove=False, groupDescription="Updated"),
    )
    assert response.status_code == 200
    assert response.json()["name"] == "manual-renamed"
    assert response.json()["group_description"] == "Original"
    assert client.delete(f"/rules/{manual_id}").status_code == 200
    assert [rule.name for rule in db.get_rules(SINGLE_TENANT_UUID)] == ["managed"]


def test_concurrent_startup_creates_one_rule(monkeypatch, tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'keep.sqlite'}")
    monkeypatch.setattr(db, "engine", engine)
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        session.add(Tenant(id=SINGLE_TENANT_UUID, name="Test tenant"))
        session.commit()

    _set_env(monkeypatch, _spec("shared"))
    ready = Barrier(2)

    def start():
        ready.wait(timeout=5)
        provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    try:
        with ThreadPoolExecutor(max_workers=2) as workers:
            futures = [workers.submit(start) for _ in range(2)]
            for future in futures:
                future.result(timeout=10)
        assert [rule.name for rule in _provisioned_rules()] == ["shared"]
    finally:
        engine.dispose()


@pytest.mark.parametrize(
    ("dialect", "lock_clause"),
    [
        (mssql.dialect(), "WITH (UPDLOCK, HOLDLOCK)"),
        (postgresql.dialect(), "FOR NO KEY UPDATE"),
    ],
)
def test_tenant_lock_compiles_for_dialect(dialect, lock_clause):
    session = Mock()
    session.get_bind.return_value.dialect = dialect
    db._lock_correlation_rules(session, SINGLE_TENANT_UUID)
    query = session.exec.call_args.args[0]
    assert lock_clause in str(query.compile(dialect=dialect))


def test_create_rule_uses_callers_locked_transaction(db_session):
    with db.correlation_rule_session(SINGLE_TENANT_UUID) as session:
        rule = db.create_rule(
            tenant_id=SINGLE_TENANT_UUID,
            name="manual",
            definition={"sql": "1=1", "params": {}},
            timeframe=300,
            timeunit="seconds",
            definition_cel='source == "grafana"',
            created_by="operator",
            session=session,
        )
        session.flush()
        assert session.get(Rule, rule.id) is rule
        session.rollback()

    assert db.get_rules(SINGLE_TENANT_UUID) == []


@pytest.mark.integration
@pytest.mark.parametrize("db_session", [{"db": "mysql"}], indirect=True)
def test_mysql_rule_write_allows_alert_insert_for_same_tenant(db_session):
    with db.correlation_rule_session(SINGLE_TENANT_UUID) as rule_session:
        db.create_rule(
            tenant_id=SINGLE_TENANT_UUID,
            name="manual",
            definition={"sql": "1=1", "params": {}},
            timeframe=300,
            timeunit="seconds",
            definition_cel='source == "grafana"',
            created_by="operator",
            session=rule_session,
        )
        rule_session.flush()

        with db.engine.connect() as connection:
            timeout = connection.exec_driver_sql(
                "SELECT @@SESSION.innodb_lock_wait_timeout"
            ).scalar_one()
            connection.execute(sa.text("SET SESSION innodb_lock_wait_timeout = 1"))
            try:
                connection.execute(
                    sa.insert(Alert.__table__).values(
                        tenant_id=SINGLE_TENANT_UUID,
                        timestamp=sa.func.now(),
                        provider_type="grafana",
                        event={},
                        fingerprint="alert-during-rule-write",
                    )
                )
                connection.commit()
            finally:
                connection.execute(
                    sa.text("SET SESSION innodb_lock_wait_timeout = :timeout"),
                    {"timeout": timeout},
                )

        rule_session.commit()


@pytest.mark.integration
@pytest.mark.parametrize("db_session", [{"db": "mysql"}], indirect=True)
@pytest.mark.parametrize("commit", [True, False], ids=["commit", "rollback"])
def test_mysql_lock_release_failure_preserves_write_outcome(db_session, caplog, commit):
    lock_names = []
    discarded = []

    def fail_release(connection, cursor, statement, parameters, context, executemany):
        if "release_lock(" in statement.lower():
            lock_names.append(next(iter(parameters.values())))
            raise RuntimeError("injected RELEASE_LOCK failure")

    def record_invalidation(dbapi_connection, connection_record, exception):
        discarded.append(dbapi_connection)

    fields = {
        "tenant_id": SINGLE_TENANT_UUID,
        "name": "manual",
        "definition": {"sql": "1=1", "params": {}},
        "timeframe": 300,
        "timeunit": "seconds",
        "definition_cel": 'source == "grafana"',
        "created_by": "operator",
    }
    sa.event.listen(db.engine, "before_cursor_execute", fail_release)
    sa.event.listen(db.engine, "invalidate", record_invalidation)
    try:
        if commit:
            assert db.create_rule(**fields).name == "manual"
        else:
            write_error = ValueError("injected rule write failure")
            with pytest.raises(ValueError) as raised:
                with db.correlation_rule_session(SINGLE_TENANT_UUID) as session:
                    db.create_rule(**fields, session=session)
                    session.flush()
                    raise write_error
            assert raised.value is write_error
    finally:
        sa.event.remove(db.engine, "invalidate", record_invalidation)
        sa.event.remove(db.engine, "before_cursor_execute", fail_release)

    assert len(discarded) == 1
    assert "Failed to release MySQL correlation rule lock" in caplog.text
    (lock_name,) = lock_names
    with db.engine.connect() as connection:
        assert connection.scalar(select(sa.func.is_free_lock(lock_name))) == 1
    assert [rule.name for rule in db.get_rules(SINGLE_TENANT_UUID)] == (
        ["manual"] if commit else []
    )


def test_reads_from_json_file_path(monkeypatch, tmp_path, db_session):
    """KEEP_CORRELATION_RULES pointing at a .json file is loaded from disk."""
    path = tmp_path / "correlation_rules.json"
    path.write_text(json.dumps([_spec("from-file-rule")]))
    monkeypatch.setenv(ENV_VAR, str(path))

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    rules = _provisioned_rules()
    assert len(rules) == 1
    assert rules[0].name == "from-file-rule"


def test_noop_when_env_unset_and_no_provisioned_rules(monkeypatch, db_session):
    monkeypatch.delenv(ENV_VAR, raising=False)
    assert len(_all_rules()) == 0

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    assert len(_all_rules()) == 0
