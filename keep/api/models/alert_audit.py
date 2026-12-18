import re
from datetime import datetime
from typing import List, Optional, Union

from pydantic import BaseModel

from keep.api.models.action_type import ActionType
from keep.api.models.alert import AlertStatus
from keep.api.models.db.alert import AlertAudit


class CommentMentionDto(BaseModel):
    mentioned_user_id: str


# Description patterns for the audit actions that parse the new status out
# of the description keep itself wrote (process_event_task.py and
# enrichments_bl.py). The typos in those descriptions ("recieved") are
# stored data and must stay as they are.
_STATUS_DESCRIPTION_PATTERNS = {
    ActionType.TIGGERED: re.compile(r"with status ([a-z]+)"),
    ActionType.MANUAL_STATUS_CHANGE: re.compile(r"changed to ([a-z]+)"),
    ActionType.API_STATUS_CHANGE: re.compile(r"changed to ([a-z]+)"),
}

_ALERT_STATUS_VALUES = {status.value for status in AlertStatus}


def derive_status(
    action: Union[ActionType, str], description: Optional[str]
) -> Optional[str]:
    """Derive the alert status after an audit event, if the event describes
    a status transition.

    Only six actions describe status transitions: the three resolve actions
    always mean "resolved", while TIGGERED and the two status-change actions
    carry the new status in the description text. The parsed status is
    validated against AlertStatus; anything else (other actions, unparsable
    or unknown statuses) yields None.
    """
    if isinstance(action, str):
        try:
            action = ActionType(action)
        except ValueError:
            return None
    if action in (
        ActionType.AUTOMATIC_RESOLVE,
        ActionType.MANUAL_RESOLVE,
        ActionType.API_AUTOMATIC_RESOLVE,
    ):
        return AlertStatus.RESOLVED.value
    pattern = _STATUS_DESCRIPTION_PATTERNS.get(action)
    if pattern is None:
        return None
    match = pattern.search(description or "")
    if not match:
        return None
    status = match.group(1)
    if status not in _ALERT_STATUS_VALUES:
        return None
    return status


class AlertAuditDto(BaseModel):
    id: str
    timestamp: datetime
    fingerprint: str
    action: ActionType
    user_id: str
    description: str
    status: Optional[str] = None
    mentions: Optional[List[CommentMentionDto]] = None

    @classmethod
    def from_orm(cls, alert_audit: AlertAudit) -> "AlertAuditDto":
        mentions_data = None
        if hasattr(alert_audit, 'mentions') and alert_audit.mentions:
            mentions_data = [
                CommentMentionDto(mentioned_user_id=mention.mentioned_user_id)
                for mention in alert_audit.mentions
            ]

        return cls(
            id=str(alert_audit.id),
            timestamp=alert_audit.timestamp,
            fingerprint=alert_audit.fingerprint,
            action=alert_audit.action,
            user_id=alert_audit.user_id,
            description=alert_audit.description,
            # the stored status wins; rows written before the column existed
            # fall back to parsing it out of the stored description
            status=(
                alert_audit.status
                or derive_status(alert_audit.action, alert_audit.description)
            ),
            mentions=mentions_data,
        )

    @classmethod
    def from_orm_list(
        cls, alert_audits: list[AlertAudit], collapse_duplicates: bool = True
    ) -> list["AlertAuditDto"]:
        if not collapse_duplicates:
            return [cls.from_orm(alert_audit) for alert_audit in alert_audits]
        grouped_events = []
        previous_event = None
        count = 1

        for event in alert_audits:
            # Check if the current event is similar to the previous event
            if previous_event and (
                event.user_id == previous_event.user_id
                and event.action == previous_event.action
                and event.description == previous_event.description
            ):
                # Increment the count if the events are similar
                count += 1
            else:
                # If the events are not similar, append the previous event to the grouped events
                if previous_event:
                    if count > 1:
                        previous_event.description += f" x{count}"
                    grouped_events.append(AlertAuditDto.from_orm(previous_event))
                # Update the previous event to the current event and reset the count
                previous_event = event
                count = 1

        # Add the last event to the grouped events
        if previous_event:
            if count > 1:
                previous_event.description += f" x{count}"
            grouped_events.append(AlertAuditDto.from_orm(previous_event))
        return grouped_events
