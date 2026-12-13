import logging

from fastapi import APIRouter, Depends, HTTPException, Request

from keep.api.core.cel_to_sql.cel_ast_converter import CelToAstConverter
from keep.api.core.db import create_rule as create_rule_db
from keep.api.core.db import delete_rule as delete_rule_db
from keep.api.core.db import get_managed_correlation_rule_ids
from keep.api.core.db import get_rule_distribution as get_rule_distribution_db
from keep.api.core.db import get_rule_incidents_count_db
from keep.api.core.db import get_rules as get_rules_db
from keep.api.core.db import update_rule as update_rule_db
from keep.api.models.db.rule import RuleProvisioningConflict
from keep.api.models.rule import RuleCreateDto
from keep.identitymanager.authenticatedentity import AuthenticatedEntity
from keep.identitymanager.identitymanagerfactory import IdentityManagerFactory

router = APIRouter()

logger = logging.getLogger(__name__)


@router.get(
    "",
    description="Get Rules",
)
def get_rules(
    authenticated_entity: AuthenticatedEntity = Depends(
        IdentityManagerFactory.get_auth_verifier(["read:rules"])
    ),
):
    tenant_id = authenticated_entity.tenant_id
    logger.info("Getting rules")
    rules = get_rules_db(tenant_id=tenant_id)
    # now add this:
    rules_dist = get_rule_distribution_db(tenant_id=tenant_id, minute=True)
    rules_incidents = get_rule_incidents_count_db(tenant_id=tenant_id)
    logger.info("Got rules")
    # return rules
    managed_ids = get_managed_correlation_rule_ids(tenant_id)
    rules = [rule.model_dump() for rule in rules]
    for rule in rules:
        rule["is_provisioned"] = str(rule["id"]) in managed_ids
        rule["distribution"] = rules_dist.get(rule["id"], [])
        rule["incidents"] = rules_incidents.get(rule["id"], 0)
        rule["definition_cel_ast"] = CelToAstConverter().convert_to_ast(
            rule["definition_cel"]
        )

    return rules


def _validate_rule_fields(fields: dict) -> None:
    definition = fields["definition"]
    params = definition["params"]
    checks = (
        (definition["sql"], "SQL is required"),
        (params or params == {}, "Params are required"),
        (fields["definition_cel"], "CEL is required"),
        (fields["name"], "Rule name is required"),
        (fields["timeframe"], "Timeframe is required"),
        (fields["timeunit"], "Timeunit is required"),
        (fields["resolve_on"], "resolveOn is required"),
        (fields["create_on"], "createOn is required"),
        (fields["threshold"], "threshold is required"),
    )
    for value, detail in checks:
        if not value:
            raise HTTPException(status_code=400, detail=detail)


@router.post(
    "",
    description="Create Rule",
)
async def create_rule(
    rule_create_request: RuleCreateDto,
    authenticated_entity: AuthenticatedEntity = Depends(
        IdentityManagerFactory.get_auth_verifier(["write:rules"])
    ),
):
    tenant_id = authenticated_entity.tenant_id
    created_by = authenticated_entity.email
    logger.info("Creating rule")
    fields = rule_create_request.rule_fields()
    _validate_rule_fields(fields)

    try:
        rule = create_rule_db(tenant_id=tenant_id, created_by=created_by, **fields)
    except RuleProvisioningConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    logger.info("Rule created")
    return rule.model_dump() | {"is_provisioned": False}


@router.delete(
    "/{rule_id}",
    description="Delete Rule",
)
async def delete_rule(
    rule_id: str,
    request: Request,
    authenticated_entity: AuthenticatedEntity = Depends(
        IdentityManagerFactory.get_auth_verifier(["delete:rules"])
    ),
):
    tenant_id = authenticated_entity.tenant_id
    logger.info(f"Deleting rule {rule_id}")
    try:
        deleted = delete_rule_db(tenant_id=tenant_id, rule_id=rule_id)
    except RuleProvisioningConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if deleted:
        logger.info(f"Rule {rule_id} deleted")
        return {"message": "Rule deleted"}
    else:
        logger.info(f"Rule {rule_id} not found")
        raise HTTPException(status_code=404, detail="Rule not found")


@router.put(
    "/{rule_id}",
    description="Update Rule",
)
async def update_rule(
    rule_id: str,
    request: Request,
    authenticated_entity: AuthenticatedEntity = Depends(
        IdentityManagerFactory.get_auth_verifier(["update:rules"])
    ),
):
    tenant_id = authenticated_entity.tenant_id
    updated_by = authenticated_entity.email
    logger.info(f"Updating rule {rule_id}")
    try:
        body = await request.json()
        rule_name = body["ruleName"]
        sql_query = body["sqlQuery"]
        cel_query = body["celQuery"]
        timeframe = body["timeframeInSeconds"]
        timeunit = body["timeUnit"]
        resolve_on = body["resolveOn"]
        create_on = body["createOn"]
        grouping_criteria = body.get("groupingCriteria", [])
        require_approve = body.get("requireApprove", [])
        incident_template_name = body.get("incidentNameTemplate", None)
        incident_prefix = body.get("incidentPrefix", None)
        multi_level = body.get("multiLevel", False)
        multi_level_property_name = body.get("multiLevelPropertyName", None)
        threshold = body.get("threshold", 1)
        assignee = body.get("assignee", None)
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid request body")

    sql = sql_query.get("sql")
    params = sql_query.get("params")

    if not sql:
        raise HTTPException(status_code=400, detail="SQL is required")

    if (
        not params and not params == {}
    ):  # params can be {} for example on '(( source is not null ))'
        raise HTTPException(status_code=400, detail="Params are required")

    if not cel_query:
        raise HTTPException(status_code=400, detail="CEL is required")

    if not rule_name:
        raise HTTPException(status_code=400, detail="Rule name is required")

    if not timeframe:
        raise HTTPException(status_code=400, detail="Timeframe is required")

    if not timeunit:
        raise HTTPException(status_code=400, detail="Timeunit is required")

    if not resolve_on:
        raise HTTPException(status_code=400, detail="resolveOn is required")

    if not create_on:
        raise HTTPException(status_code=400, detail="createOn is required")

    if not threshold:
        raise HTTPException(status_code=400, detail="threshold is required")

    try:
        rule = update_rule_db(
            tenant_id=tenant_id,
            rule_id=rule_id,
            name=rule_name,
            definition={
                "sql": sql,
                "params": params,
            },
            timeframe=timeframe,
            timeunit=timeunit,
            definition_cel=cel_query,
            updated_by=updated_by,
            grouping_criteria=grouping_criteria,
            require_approve=require_approve,
            resolve_on=resolve_on,
            create_on=create_on,
            incident_name_template=incident_template_name,
            incident_prefix=incident_prefix,
            multi_level=multi_level,
            multi_level_property_name=multi_level_property_name,
            threshold=threshold,
            assignee=assignee,
        )
    except RuleProvisioningConflict as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    if rule:
        logger.info(f"Rule {rule_id} updated")
        return rule.model_dump() | {"is_provisioned": False}
    else:
        logger.info(f"Rule {rule_id} not found")
        raise HTTPException(status_code=404, detail="Rule not found")
