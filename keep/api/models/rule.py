from pydantic import BaseModel

from keep.api.models.db.rule import CreateIncidentOn, ResolveOn


class RuleCreateDto(BaseModel):
    ruleName: str
    sqlQuery: dict
    celQuery: str
    timeframeInSeconds: int
    timeUnit: str
    groupingCriteria: list = []
    groupDescription: str = None
    requireApprove: bool = False
    resolveOn: str = ResolveOn.NEVER.value
    createOn: str = CreateIncidentOn.ANY.value
    incidentNameTemplate: str = None
    incidentPrefix: str = None
    multiLevel: bool = False
    multiLevelPropertyName: str = None
    threshold: int = 1
    assignee: str = None

    def rule_fields(self) -> dict:
        return {
            "name": self.ruleName,
            "definition": {
                "sql": self.sqlQuery.get("sql"),
                "params": self.sqlQuery.get("params"),
            },
            "definition_cel": self.celQuery,
            "timeframe": self.timeframeInSeconds,
            "timeunit": self.timeUnit,
            "grouping_criteria": self.groupingCriteria,
            "group_description": self.groupDescription,
            "require_approve": self.requireApprove,
            "resolve_on": self.resolveOn,
            "create_on": self.createOn,
            "incident_name_template": self.incidentNameTemplate,
            "incident_prefix": self.incidentPrefix,
            "multi_level": self.multiLevel,
            "multi_level_property_name": self.multiLevelPropertyName,
            "threshold": self.threshold,
            "assignee": self.assignee,
        }
