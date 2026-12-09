import json
import logging
from collections import defaultdict
from datetime import datetime
from pathlib import Path

from pydantic import Field, StrictBool, StrictStr, conint
from sqlalchemy import false
from sqlmodel import select

import keep.api.core.db as db
from keep.api.core.cel_to_sql.cel_ast_converter import CelToAstConverter
from keep.api.core.config import config
from keep.api.models.db.rule import CreateIncidentOn, ResolveOn, Rule
from keep.api.models.db.tenant import Tenant
from keep.api.models.rule import RuleCreateDto

logger = logging.getLogger(__name__)
KEEP_CORRELATION_RULES_ENV_VAR = "KEEP_CORRELATION_RULES"
SYSTEM_ACTOR = "system"


class ProvisionedRule(RuleCreateDto):
    timeframeInSeconds: conint(strict=True, gt=0)
    threshold: conint(strict=True, gt=0) = 1
    groupingCriteria: list[StrictStr] = Field(default_factory=list)
    adoptExisting: StrictBool = False

    class Config:
        extra = "forbid"


def _load_rules(value: str) -> dict[str, ProvisionedRule]:
    if not value.startswith(("[", "{")):
        value = Path(value).read_text(encoding="utf-8")
    specs = json.loads(value)
    if isinstance(specs, dict):
        specs = [specs]
    if not isinstance(specs, list):
        raise ValueError("Expected a JSON correlation rule or array of rules")

    rules = {}
    for spec in specs:
        if not isinstance(spec, dict):
            raise ValueError("Expected a JSON object for each correlation rule")
        rule = ProvisionedRule.parse_obj(spec)
        name = rule.ruleName.strip()
        key = name.casefold()
        if not name or name != rule.ruleName or key in rules:
            raise ValueError(
                f"Empty, untrimmed, or duplicate rule name: {rule.ruleName!r}"
            )
        sql = rule.sqlQuery.get("sql")
        if (
            not isinstance(sql, str)
            or not sql.strip()
            or not isinstance(rule.sqlQuery.get("params"), dict)
        ):
            raise ValueError(f"Rule {name!r} requires sqlQuery.sql and sqlQuery.params")
        if rule.timeUnit not in {"seconds", "minutes", "hours", "days"}:
            raise ValueError(f"Rule {name!r} has an invalid timeUnit")
        CreateIncidentOn(rule.createOn)
        ResolveOn(rule.resolveOn)
        if any(not field.strip() for field in rule.groupingCriteria):
            raise ValueError(f"Rule {name!r} has an empty grouping field")
        if rule.multiLevel and not (rule.multiLevelPropertyName or "").strip():
            raise ValueError(f"Rule {name!r} requires multiLevelPropertyName")
        if not rule.celQuery.strip():
            raise ValueError(f"Rule {name!r} requires celQuery")
        try:
            CelToAstConverter.convert_to_ast(rule.celQuery)
        except Exception as exc:
            raise ValueError(
                f"Rule {name!r} has invalid or unsupported CEL: {exc}"
            ) from exc
        rules[key] = rule
    return rules


def provision_correlation_rules_from_env(tenant_id: str) -> None:
    """Reconcile the configured rules in one transaction at backend startup."""
    value = config(key=KEEP_CORRELATION_RULES_ENV_VAR, default="")
    if not value.strip():
        return
    specs = _load_rules(value.strip())

    with db.correlation_rule_session(tenant_id) as session:
        if session.get(Tenant, tenant_id) is None:
            raise ValueError(f"Cannot provision rules for unknown tenant {tenant_id!r}")

        active_rules = defaultdict(list)
        for rule in session.exec(
            select(Rule).where(Rule.tenant_id == tenant_id, Rule.is_deleted == false())
        ):
            active_rules[rule.name.casefold()].append(rule)

        now = datetime.utcnow()
        for key, spec in specs.items():
            existing = active_rules.get(key, [])
            if len(existing) > 1:
                raise ValueError(f"Multiple active rules named {spec.ruleName!r}")
            fields = spec.rule_fields() | {"is_provisioned": True}
            if not existing:
                db.create_rule(
                    tenant_id=tenant_id,
                    created_by=SYSTEM_ACTOR,
                    session=session,
                    **fields,
                )
                continue

            rule = existing[0]
            if not rule.is_provisioned and not spec.adoptExisting:
                raise ValueError(
                    f"Rule {spec.ruleName!r} already exists. "
                    "Set adoptExisting to true to manage it."
                )
            if any(getattr(rule, field) != value for field, value in fields.items()):
                rule.sqlmodel_update(fields)
                rule.updated_by = SYSTEM_ACTOR
                rule.update_time = now

        for key, rules in active_rules.items():
            if key not in specs:
                for rule in rules:
                    if rule.is_provisioned:
                        rule.is_deleted = True
                        rule.updated_by = SYSTEM_ACTOR
                        rule.update_time = now

        session.commit()

    logger.info("Reconciled %d correlation rules for %s", len(specs), tenant_id)
