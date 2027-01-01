import json
import logging
import os
from collections import Counter, defaultdict
from datetime import datetime
from pathlib import Path
from uuid import UUID

import yaml
from pydantic import Field, StrictBool, StrictStr, conint
from sqlalchemy import false, or_
from sqlalchemy.exc import DataError, IntegrityError
from sqlmodel import Session, select

import keep.api.core.db as db
from keep.api.core.cel_to_sql.cel_ast_converter import CelToAstConverter
from keep.api.models.db.rule import (
    CreateIncidentOn,
    ResolveOn,
    Rule,
    RuleProvisioningConflict,
)
from keep.api.models.db.tenant import Tenant
from keep.api.models.rule import RuleCreateDto
from keep.functions import cyaml

logger = logging.getLogger(__name__)
KEEP_CORRELATIONS_DIRECTORY_ENV_VAR = "KEEP_CORRELATIONS_DIRECTORY"
CORRELATION_RULE_SOURCE_FILES = "correlation_rule_source_files"
SYSTEM_ACTOR = "system"
MAX_RULE_INTEGER = 2_147_483_647  # MySQL and PostgreSQL use signed INTEGER columns.


class UnreadableCorrelationRulesDirectory(ValueError):
    """The configured directory could not be listed."""


class _CorrelationRuleLoader(cyaml.QuotePreservingLoader):
    def __init__(self, stream):
        super().__init__(stream)
        self._checked_mappings = set()

    def flatten_mapping(self, node):
        if node not in self._checked_mappings:
            self._checked_mappings.add(node)
            keys = set()
            merge_key = object()
            # Check explicit keys before PyYAML expands merges, which allow overrides.
            for key_node, _ in node.value:
                tag = key_node.tag
                if tag == "tag:yaml.org,2002:merge":
                    key = merge_key
                elif tag == "tag:yaml.org,2002:value":
                    key = key_node.value
                else:
                    key = self.construct_object(key_node)
                if key in keys:
                    raise ValueError(
                        f"Duplicate YAML key {key_node.value!r} on line "
                        f"{key_node.start_mark.line + 1}"
                    )
                keys.add(key)
        super().flatten_mapping(node)


class ProvisionedRule(RuleCreateDto):
    ruleName: StrictStr
    timeframeInSeconds: conint(strict=True, gt=0, le=MAX_RULE_INTEGER)
    threshold: conint(strict=True, gt=0, le=MAX_RULE_INTEGER) = 1
    groupingCriteria: list[StrictStr] = Field(default_factory=list)
    adoptExisting: StrictBool = False

    class Config:
        extra = "forbid"


def validate_correlation_rule(spec: object) -> ProvisionedRule:
    if not isinstance(spec, dict):
        raise ValueError("Expected one YAML mapping per file")

    rule = ProvisionedRule.parse_obj(spec)
    name = rule.ruleName.strip()
    if not name or name != rule.ruleName:
        raise ValueError(f"Empty or untrimmed rule name: {rule.ruleName!r}")
    sql = rule.sqlQuery.get("sql")
    if (
        not isinstance(sql, str)
        or not sql.strip()
        or not isinstance(rule.sqlQuery.get("params"), dict)
    ):
        raise ValueError(f"Rule {name!r} requires sqlQuery.sql and sqlQuery.params")
    # SQL parameters are stored as JSON. YAML can produce values such as dates.
    try:
        json.dumps(rule.sqlQuery["params"], allow_nan=False)
    except (RecursionError, TypeError, ValueError) as exc:
        raise ValueError(
            f"Rule {name!r} requires JSON-compatible SQL parameters"
        ) from exc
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
    return rule


def _load_rule_file(path: Path) -> ProvisionedRule:
    contents = path.read_text(encoding="utf-8")
    try:
        manifest = yaml.load(contents, Loader=_CorrelationRuleLoader)
    except Exception as exc:
        # PyYAML scalar constructors can raise built-in exceptions for bad tags.
        raise ValueError(f"Invalid YAML: {exc}") from exc
    return validate_correlation_rule(manifest)


def provision_correlation_rules_from_env(tenant_id: str) -> None:
    """Reconcile the tenant's file-managed rules at backend startup."""
    directory = os.getenv(KEEP_CORRELATIONS_DIRECTORY_ENV_VAR, "").strip()
    if not directory:
        return

    with db.correlation_rule_session(tenant_id) as session:
        try:
            files = sorted(
                path
                for path in Path(directory).iterdir()
                if path.suffix in {".yaml", ".yml"}
            )
        except OSError as exc:
            raise UnreadableCorrelationRulesDirectory(
                f"Cannot read correlation rules directory: {exc}"
            ) from exc

        tenant = session.get(Tenant, tenant_id)
        if tenant is None:
            raise ValueError(f"Cannot provision rules for unknown tenant {tenant_id!r}")

        configuration = tenant.configuration or {}
        ownership = db.correlation_rule_ownership(configuration)
        previous_rule_ids_by_file = configuration.get(CORRELATION_RULE_SOURCE_FILES, {})
        rule_names_by_id = {rule_id: name for name, rule_id in ownership.items()}
        rule_names_by_file = {
            filename: rule_names_by_id[rule_id]
            for filename, rule_id in previous_rule_ids_by_file.items()
            if rule_id in rule_names_by_id
        }
        files_by_rule_name = {
            name: filename for filename, name in rule_names_by_file.items()
        }
        retained_names = set(ownership) - set(rule_names_by_file.values())
        retained_rule_names_by_file = {
            path.name: rule_names_by_file[path.name]
            for path in files
            if path.name in rule_names_by_file
        }
        candidates = {}
        for path in files:
            try:
                spec = _load_rule_file(path)
            except (OSError, ValueError) as exc:
                logger.error("Skipped correlation rule file %s: %s", path.name, exc)
                continue

            name = spec.ruleName.casefold()
            old_name = rule_names_by_file.get(path.name)
            owner_file = files_by_rule_name.get(name)
            if old_name is not None and old_name != name:
                logger.error(
                    "Skipped correlation rule file %s: ruleName changed", path.name
                )
                continue
            if owner_file in retained_rule_names_by_file and owner_file != path.name:
                logger.error(
                    "Skipped correlation rule file %s: rule is owned by %s",
                    path.name,
                    owner_file,
                )
                continue
            candidates[path.name] = (name, spec)

        counts = Counter(name for name, _ in candidates.values())
        specs_by_file: dict[str, ProvisionedRule] = {}
        for filename, (name, spec) in candidates.items():
            if counts[name] > 1:
                logger.error(
                    "Skipped correlation rule file %s: duplicate ruleName", filename
                )
                continue
            specs_by_file[filename] = spec

        retained_names.update(retained_rule_names_by_file.values())
        updated_ownership, applied_rule_ids_by_file = _reconcile_correlation_rules(
            session, tenant_id, ownership, specs_by_file, retained_names
        )
        updated_sources = {
            filename: ownership[name]
            for filename, name in retained_rule_names_by_file.items()
        }
        updated_sources.update(applied_rule_ids_by_file)
        if (
            ownership != updated_ownership
            or previous_rule_ids_by_file != updated_sources
        ):
            tenant.configuration = {
                **configuration,
                db.CORRELATION_RULE_OWNERSHIP: updated_ownership,
                CORRELATION_RULE_SOURCE_FILES: updated_sources,
            }
        session.commit()


def _reconcile_correlation_rules(
    session: Session,
    tenant_id: str,
    ownership: dict[str, str],
    specs_by_file: dict[str, ProvisionedRule],
    retained_names: set[str],
) -> tuple[dict[str, str], dict[str, str]]:
    """Apply desired rules and retain named rules without updating their stored rows."""
    owned_ids = {UUID(rule_id) for rule_id in ownership.values()}
    rules_by_id = {}
    active_by_name = defaultdict(list)
    # A legacy API can soft-delete an owned rule during rollback. Include
    # those rows so reconciliation can restore their original identity.
    query = select(Rule).where(
        Rule.tenant_id == tenant_id,
        or_(Rule.is_deleted == false(), Rule.id.in_(owned_ids)),
    )
    for rule in session.exec(query):
        rules_by_id[str(rule.id)] = rule
        if not rule.is_deleted:
            active_by_name[rule.name.casefold()].append(rule)

    updated_ownership = {key: ownership[key] for key in retained_names}
    applied_rule_ids_by_file = {}
    now = datetime.utcnow()
    for filename, spec in specs_by_file.items():
        key = spec.ruleName.casefold()
        owned_rule = rules_by_id.get(ownership.get(key))
        existing = active_by_name.get(key, [])
        try:
            if len(existing) > 1 or (
                owned_rule and any(row.id != owned_rule.id for row in existing)
            ):
                raise RuleProvisioningConflict(
                    f"Conflicting active rules named {spec.ruleName!r}"
                )

            rule = owned_rule or (existing[0] if existing else None)
            if rule is not None and owned_rule is None:
                if rule.id in owned_ids:
                    raise RuleProvisioningConflict(
                        f"Rule {spec.ruleName!r} is already managed under another name"
                    )
                if not spec.adoptExisting:
                    raise RuleProvisioningConflict(
                        f"Rule {spec.ruleName!r} already exists. "
                        "Set adoptExisting to true to manage it."
                    )

            fields = spec.rule_fields()
            # Keep each file's write independent while committing source ownership together.
            with session.begin_nested():
                if rule is None:
                    rule = db.create_rule(
                        tenant_id=tenant_id,
                        created_by=SYSTEM_ACTOR,
                        is_provisioned=True,
                        session=session,
                        **fields,
                    )
                else:
                    fields["is_deleted"] = False
                    if any(
                        getattr(rule, field) != value for field, value in fields.items()
                    ):
                        rule.sqlmodel_update(fields)
                        rule.updated_by = SYSTEM_ACTOR
                        rule.update_time = now
        except RuleProvisioningConflict as exc:
            logger.error("Skipped correlation rule file %s: %s", filename, exc)
            continue
        except (DataError, IntegrityError) as exc:
            logger.error(
                "Database rejected correlation rule file %s: %s", filename, exc.orig
            )
            continue

        rule_id = str(rule.id)
        updated_ownership[key] = rule_id
        applied_rule_ids_by_file[filename] = rule_id

    for key in ownership.keys() - updated_ownership.keys():
        rule = rules_by_id.get(ownership[key])
        if rule and not rule.is_deleted:
            rule.is_deleted = True
            rule.updated_by = SYSTEM_ACTOR
            rule.update_time = now

    return updated_ownership, applied_rule_ids_by_file
