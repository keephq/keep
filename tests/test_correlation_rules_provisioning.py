"""Test YAML directory provisioning with the real database fixtures."""

import json
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from threading import Barrier
from unittest.mock import Mock

import pytest
import sqlalchemy as sa
from sqlalchemy.dialects import mssql, postgresql
from sqlmodel import Session, SQLModel, create_engine, select

import keep.api.core.db as db
from keep.api.bl.correlation_rules_provisioning import (
    CORRELATION_RULE_SOURCE_FILES,
    KEEP_CORRELATIONS_DIRECTORY_ENV_VAR,
    MAX_RULE_INTEGER,
    provision_correlation_rules_from_env,
)
from keep.api.core.dependencies import SINGLE_TENANT_UUID
from keep.api.models.db.alert import Alert
from keep.api.models.db.rule import Rule
from keep.api.models.db.tenant import Tenant
from keep.functions import cyaml
from tests.fixtures.client import client, setup_api_key, test_app  # noqa: F401

ENV_VAR = KEEP_CORRELATIONS_DIRECTORY_ENV_VAR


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


@pytest.fixture
def rules_dir(monkeypatch, tmp_path):
    directory = tmp_path / "correlation-rules"
    directory.mkdir()
    monkeypatch.setenv(ENV_VAR, str(directory))
    return directory


def _write_rules(directory, *specs):
    files = {directory / f"{index}.yaml": spec for index, spec in enumerate(specs)}
    for old in set(directory.glob("*.yaml")) - files.keys():
        old.unlink()
    for path, spec in files.items():
        path.write_text(cyaml.dump(spec), encoding="utf-8")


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


def test_creates_new_rule(rules_dir, db_session):
    """Empty DB + one YAML file -> rule created and marked provisioned."""
    _write_rules(rules_dir, _spec("critical-alerts-correlation"))
    db.write_tenant_config(SINGLE_TENANT_UUID, {"existing_setting": True})

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    rules = _provisioned_rules()
    assert len(rules) == 1
    rule = rules[0]
    assert rule.name == "critical-alerts-correlation"
    assert db.get_tenant_config(SINGLE_TENANT_UUID) == {
        "existing_setting": True,
        db.CORRELATION_RULE_OWNERSHIP: {rule.name: str(rule.id)},
        CORRELATION_RULE_SOURCE_FILES: {"0.yaml": str(rule.id)},
    }
    assert rule.definition_cel == 'severity == "critical"'
    assert rule.definition == {
        "sql": "severity = :severity",
        "params": {"severity": "critical"},
    }
    assert rule.timeframe == 600
    assert rule.created_by == "system"


def test_provisions_multiple_rules(rules_dir, db_session):
    _write_rules(rules_dir, _spec("rule-a"), _spec("rule-b"))

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    names = sorted(rule.name for rule in _provisioned_rules())
    assert names == ["rule-a", "rule-b"]


def test_is_idempotent(rules_dir, db_session):
    """Running provisioning twice does not create duplicates."""
    _write_rules(rules_dir, _spec("rule-a"), _spec("rule-b"))

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    first_ids = sorted(str(rule.id) for rule in _provisioned_rules())
    assert len(first_ids) == 2

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    second_ids = sorted(str(rule.id) for rule in _provisioned_rules())

    assert first_ids == second_ids


def test_updates_existing_provisioned_rule(rules_dir, db_session):
    """A previously-provisioned rule gets its content refreshed from its file, id preserved."""
    _write_rules(
        rules_dir,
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

    # Re-provision from the file -> timeframe reset to 600
    _write_rules(
        rules_dir, _spec("rule-a", timeframeInSeconds=600, groupDescription="Updated")
    )
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    refreshed = _provisioned_rules()
    assert len(refreshed) == 1
    assert refreshed[0].id == original_id
    assert refreshed[0].timeframe == 600
    assert refreshed[0].group_description == "Updated"


def test_reconciles_rule_renamed_and_deleted_by_legacy_api(rules_dir, db_session):
    _write_rules(rules_dir, _spec("managed"))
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


def test_conflicting_file_does_not_block_updates_or_retirement(rules_dir, db_session):
    _write_rules(rules_dir, _spec("managed"))
    removed = rules_dir / "removed.yml"
    removed.write_text(cyaml.dump(_spec("removed")), encoding="utf-8")
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    initial_ids = {row.name: row.id for row in _provisioned_rules()}

    duplicate_ids = {
        db.create_rule(
            tenant_id=SINGLE_TENANT_UUID,
            name="duplicate",
            timeframe=600,
            timeunit="seconds",
            definition={"sql": "N/A", "params": {}},
            definition_cel='severity == "critical"',
            created_by="operator",
        ).id
        for _ in range(2)
    }

    removed.unlink()
    _write_rules(
        rules_dir,
        _spec("managed", timeframeInSeconds=1200),
        _spec("duplicate", adoptExisting=True),
    )
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    (managed,) = _provisioned_rules()
    assert managed.id == initial_ids["managed"]
    assert managed.timeframe == 1200
    rules = {row.id: row for row in _all_rules()}
    assert rules[initial_ids["removed"]].is_deleted
    assert {
        row.id for row in rules.values() if row.name == "duplicate"
    } == duplicate_ids
    assert all(not rules[rule_id].is_deleted for rule_id in duplicate_ids)


def test_startup_keeps_rules_if_directory_cannot_be_read(
    monkeypatch, db_session, rules_dir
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

    _write_rules(rules_dir, _spec("existing"))
    startup.provision_resources()
    (existing_rule,) = _provisioned_rules()
    original_config = db.get_tenant_config(SINGLE_TENANT_UUID)

    monkeypatch.setenv(ENV_VAR, str(rules_dir / "missing"))
    startup.provision_resources()

    log_error.assert_called_once()
    assert "Cannot read correlation rules directory" in str(log_error.call_args.args[1])
    (stored_rule,) = _all_rules()
    assert stored_rule.model_dump() == existing_rule.model_dump()
    assert db.get_tenant_config(SINGLE_TENANT_UUID) == original_config


def test_deprovisions_rule_after_file_removal(rules_dir, db_session):
    _write_rules(rules_dir, _spec("rule-a"), _spec("rule-b"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    assert len(_provisioned_rules()) == 2

    _write_rules(rules_dir, _spec("rule-a"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    remaining = _provisioned_rules()
    assert len(remaining) == 1
    assert remaining[0].name == "rule-a"


def test_unset_leaves_provisioned_rules_alone(monkeypatch, db_session, rules_dir):
    _write_rules(rules_dir, _spec("rule-a"), _spec("rule-b"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    assert len(_provisioned_rules()) == 2

    monkeypatch.delenv(ENV_VAR)
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    assert len(_provisioned_rules()) == 2

    monkeypatch.setenv(ENV_VAR, str(rules_dir))
    _write_rules(rules_dir)
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    assert not _provisioned_rules()


def test_leaves_ui_rules_untouched(rules_dir, db_session):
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

    _write_rules(rules_dir, _spec("provisioned-rule"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    all_rules = _all_rules()
    assert len(all_rules) == 2
    ui = next(rule for rule in all_rules if rule.id == ui_rule_id)
    assert str(ui.id) not in db.get_managed_correlation_rule_ids(SINGLE_TENANT_UUID)
    assert ui.timeframe == 300


def test_adopts_an_existing_rule_only_when_requested(rules_dir, db_session):
    ui_rule = db.create_rule(
        tenant_id=SINGLE_TENANT_UUID,
        name="ui-rule",
        definition={"sql": "1=1", "params": {}},
        timeframe=300,
        timeunit="seconds",
        definition_cel='source == "grafana"',
        created_by="operator",
    )

    _write_rules(rules_dir, _spec("also-valid"), _spec("ui-rule"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    assert [rule.name for rule in _provisioned_rules()] == ["also-valid"]
    assert {rule.id for rule in _all_rules() if rule.name == "ui-rule"} == {ui_rule.id}

    _write_rules(
        rules_dir,
        _spec("also-valid"),
        _spec("ui-rule", adoptExisting=True, groupDescription="New"),
    )
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    adopted = next(rule for rule in _provisioned_rules() if rule.name == "ui-rule")
    assert adopted.id == ui_rule.id
    assert adopted.group_description == "New"


@pytest.mark.parametrize("test_app", ["NO_AUTH"], indirect=True)
def test_rules_api_respects_managed_ownership(client, db_session, rules_dir):
    setup_api_key(db_session, "test-rule-key")
    client.headers["x-api-key"] = "test-rule-key"
    _write_rules(rules_dir, _spec("managed"))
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


def test_concurrent_startup_creates_one_rule(monkeypatch, tmp_path, rules_dir):
    engine = create_engine(f"sqlite:///{tmp_path / 'keep.sqlite'}")
    monkeypatch.setattr(db, "engine", engine)
    SQLModel.metadata.create_all(engine)
    with Session(engine) as session:
        session.add(Tenant(id=SINGLE_TENANT_UUID, name="Test tenant"))
        session.commit()

    _write_rules(rules_dir, _spec("shared"))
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


def test_noop_when_env_unset_and_no_provisioned_rules(monkeypatch, db_session):
    monkeypatch.delenv(ENV_VAR, raising=False)
    assert len(_all_rules()) == 0

    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    assert len(_all_rules()) == 0


@pytest.mark.parametrize(
    "invalid",
    [
        "ruleName: [",
        'threshold: !!int ""',
        "threshold: !!timestamp bad",
        cyaml.dump(_spec("broken", threshold=0)) + "threshold: 3\n",
        cyaml.dump(_spec("broken", threshold=0)),
        cyaml.dump(_spec("broken", threshold=MAX_RULE_INTEGER + 1)),
        cyaml.dump(_spec("broken", timeframeInSeconds=MAX_RULE_INTEGER + 1)),
        cyaml.dump(_spec(True)),
        cyaml.dump(_spec("broken", threshold=True)),
        cyaml.dump(_spec("broken", cel_query="severity == ")),
        cyaml.dump(_spec("broken", cel_query='name.matches("^example")')),
        cyaml.dump(_spec("broken", groupingCriteria=[1])),
        cyaml.dump(_spec("broken", multiLevel=True)),
        cyaml.dump({"ruleNmae": "broken"}),
        cyaml.dump([_spec("broken")]),
        cyaml.dump(
            _spec(
                "broken",
                sqlQuery={"sql": "date = :date", "params": {"date": date(2026, 1, 1)}},
            )
        ),
    ],
    ids=[
        "invalid-yaml",
        "invalid-integer-tag",
        "invalid-timestamp-tag",
        "duplicate-yaml-key",
        "invalid-threshold",
        "threshold-out-of-range",
        "timeframe-out-of-range",
        "boolean-rule-name",
        "boolean-threshold",
        "invalid-cel",
        "unsupported-cel",
        "invalid-grouping",
        "missing-multi-level-property",
        "missing-rule-name",
        "multiple-rules",
        "non-json-sql-param",
    ],
)
def test_directory_skips_bad_file_but_updates_and_retires_other_rules(
    rules_dir, db_session, invalid
):
    broken = rules_dir / "broken.yaml"
    changed = rules_dir / "changed.yml"
    removed = rules_dir / "removed.yaml"
    broken.write_text(cyaml.dump(_spec("broken")))
    changed.write_text(cyaml.dump(_spec("changed")))
    removed.write_text(cyaml.dump(_spec("removed")))
    (rules_dir / "ignored.json").write_text(json.dumps(_spec("ignored")))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    before = {rule.name: rule for rule in _provisioned_rules()}
    assert set(before) == {"broken", "changed", "removed"}

    broken.write_text(invalid)
    changed.write_text(cyaml.dump(_spec("changed", groupDescription="Updated")))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    after_edit = {rule.name: rule for rule in _provisioned_rules()}
    assert after_edit["broken"].model_dump() == before["broken"].model_dump()
    assert after_edit["changed"].id == before["changed"].id
    assert after_edit["changed"].group_description == "Updated"

    removed.unlink()
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    after_removal = {rule.name: rule for rule in _all_rules()}
    assert after_removal["removed"].id == before["removed"].id
    assert after_removal["removed"].is_deleted
    for name in ("broken", "changed"):
        assert after_removal[name].model_dump() == after_edit[name].model_dump()
    assert {rule.name for rule in _provisioned_rules()} == {
        "broken",
        "changed",
    }


def test_directory_skips_duplicate_rule_names(rules_dir, db_session):
    _write_rules(rules_dir, _spec("duplicate"), _spec("DUPLICATE"), _spec("valid"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    assert [rule.name for rule in _provisioned_rules()] == ["valid"]


def test_directory_allows_yaml_merge_override(rules_dir, db_session):
    (rules_dir / "merged.yaml").write_text(
        cyaml.dump(_spec("merged")).replace(
            "sqlQuery:\n",
            'sqlQuery:\n  <<: {sql: "fallback"}\n',
        ),
        encoding="utf-8",
    )
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    (rule,) = _provisioned_rules()
    assert rule.definition["sql"] == "severity = :severity"


def test_invalid_bound_file_keeps_ownership_when_another_file_claims_its_rule(
    rules_dir, db_session
):
    path = rules_dir / "original.yaml"
    path.write_text(cyaml.dump(_spec("original")), encoding="utf-8")
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    (original,) = _provisioned_rules()
    original_configuration = db.get_tenant_config(SINGLE_TENANT_UUID)

    path.write_text(cyaml.dump(_spec("renamed")), encoding="utf-8")
    (rules_dir / "competing.yml").write_text(
        cyaml.dump(_spec("original", groupDescription="Wrong file")), encoding="utf-8"
    )
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    (preserved,) = _provisioned_rules()
    assert preserved.model_dump() == original.model_dump()
    assert db.get_tenant_config(SINGLE_TENANT_UUID) == original_configuration


def test_database_rejection_keeps_existing_rule_and_updates_sibling(
    rules_dir, db_session
):
    _write_rules(rules_dir, _spec("rejected"), _spec("sibling"))
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)
    initial = {rule.name: rule for rule in _provisioned_rules()}

    db_session.execute(
        sa.text(
            """
            CREATE TRIGGER reject_rule_update BEFORE UPDATE ON rule
            WHEN NEW.name = 'rejected' AND NEW.group_description = 'Rejected'
            BEGIN SELECT RAISE(ABORT, 'rule update rejected'); END
            """
        )
    )
    db_session.commit()

    _write_rules(
        rules_dir,
        _spec("rejected", groupDescription="Rejected"),
        _spec("sibling", groupDescription="Updated"),
    )
    provision_correlation_rules_from_env(SINGLE_TENANT_UUID)

    updated = {rule.name: rule for rule in _provisioned_rules()}
    assert updated["rejected"].model_dump() == initial["rejected"].model_dump()
    assert updated["sibling"].id == initial["sibling"].id
    assert updated["sibling"].group_description == "Updated"
