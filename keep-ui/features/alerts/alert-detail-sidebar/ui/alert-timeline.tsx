import React from "react";
import { Subtitle, Button, Card, Title } from "@tremor/react";
import { Chrono } from "react-chrono";
import { ArrowPathIcon } from "@heroicons/react/24/outline";
import { AlertDto, AuditEvent } from "@/entities/alerts/model";
import { getInitials } from "@/components/navbar/UserAvatar";
import { DynamicImageProviderIcon } from "@/components/ui";
import {
  areAllGroupsEnabled,
  EnabledGroups,
  GROUPS,
  TIMELINE_LIMIT,
} from "../lib/timeline-groups";
import { AlertTimelineFilter } from "./alert-timeline-filter";

const formatTimestamp = (timestamp: Date | string) => {
  const date = timestamp.toString().endsWith("Z")
    ? new Date(timestamp)
    : new Date(timestamp.toString() + "Z");
  return date.toLocaleString();
};

type AlertTimelineProps = {
  alert: AlertDto | null;
  auditData: AuditEvent[];
  isLoading: boolean;
  onRefresh: () => void;
  groups: EnabledGroups;
  onGroupsChange: (groups: EnabledGroups) => void;
  onReset: () => void;
};

export const AlertTimeline: React.FC<AlertTimelineProps> = ({
  alert,
  auditData,
  isLoading,
  onRefresh,
  groups,
  onGroupsChange,
  onReset,
}) => {
  // The backend applies the group filter in SQL before the limit and
  // returns only events of the requested groups; every received event is
  // rendered as is.
  const allGroupsEnabled = areAllGroupsEnabled(groups);

  // Default audit event if no audit data is available
  const defaultAuditEvent = alert
    ? [
        {
          user_id: "system",
          action: "Alert is triggered",
          description: "alert received from provider with status firing",
          timestamp: alert.lastReceived,
        },
      ]
    : [];

  const auditContent = auditData.length
    ? auditData
    : allGroupsEnabled
      ? defaultAuditEvent
      : [];

  const content = auditContent.map((entry, index) => (
    <div
      key={index}
      className="flex items-start space-x-4 ml-6"
      style={{ width: "400px" }}
    >
      {entry.user_id.toLowerCase() === "system" ? (
        <DynamicImageProviderIcon
          src="/icons/keep-icon.png"
          alt="Keep Logo"
          width={40}
          height={40}
          providerType="keep"
          className="rounded-full flex-shrink-0"
        />
      ) : (
        <span className="relative inline-flex items-center justify-center w-10 h-10 overflow-hidden bg-orange-400 rounded-full flex-shrink-0">
          <span className="font-medium text-white text-xs">
            {getInitials(entry.user_id)}
          </span>
        </span>
      )}
      <div className="flex flex-col justify-center flex-grow overflow-hidden">
        <Subtitle className="text-sm text-orange-500 font-semibold whitespace-normal overflow-wrap-break-word">
          {entry.action.toLowerCase()}
        </Subtitle>
        <Subtitle className="text-xs whitespace-normal overflow-wrap-break-word">
          {entry.description.toLowerCase()}
        </Subtitle>
      </div>
    </div>
  ));

  const showEmptyFilterState =
    !isLoading && !auditContent.length && !allGroupsEnabled;
  // A full window means older matching events may exist beyond the server's
  // limit; there is no truncation flag in the response, so the exact count
  // is the signal.
  const isFullWindow = !isLoading && auditData.length === TIMELINE_LIMIT;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex justify-between items-center">
        <Title>Timeline</Title>
        <div className="flex items-center gap-1">
          <AlertTimelineFilter
            groups={groups}
            onChange={onGroupsChange}
            onReset={onReset}
          />
          <Button
            icon={ArrowPathIcon}
            color="orange"
            size="xs"
            disabled={isLoading}
            loading={isLoading}
            onClick={onRefresh}
            title="Refresh"
          />
        </div>
      </div>
      {isFullWindow && (
        <p
          className="text-xs text-gray-500"
          data-testid="timeline-window-banner"
        >
          Showing the latest {TIMELINE_LIMIT} matching events. Older matching
          events are not shown.
        </p>
      )}
      <Card className="max-h-[500px] overflow-y-auto p-0">
        {isLoading ? (
          <div className="flex justify-center items-center h-full">
            <p>Loading...</p>
          </div>
        ) : showEmptyFilterState ? (
          <div className="flex flex-col items-center justify-center gap-2 p-6">
            <Subtitle>No events in the selected groups</Subtitle>
            <Button
              size="xs"
              variant="light"
              color="orange"
              onClick={() =>
                onGroupsChange(
                  Object.fromEntries(GROUPS.map((group) => [group.id, true]))
                )
              }
            >
              Show all groups
            </Button>
          </div>
        ) : (
          // Chrono keeps internal state that goes stale when the event list
          // changes (e.g. a group toggle swaps the response), so the
          // timeline body re-inits through a key here. The key must stay on
          // this inner element and not on the whole component: remounting
          // the component would also remount the header with the filter
          // menu, closing it in the middle of the interaction.
          <div className="flex-grow" key={auditData.length}>
            <Chrono
              items={
                auditContent.map((entry) => ({
                  title: formatTimestamp(entry.timestamp),
                })) || []
              }
              hideControls
              disableToolbar
              borderLessCards
              slideShow={false}
              mode="VERTICAL"
              theme={{
                primary: "orange",
                secondary: "rgb(255 247 237)",
                titleColor: "orange",
                titleColorActive: "orange",
              }}
              fontSizes={{
                title: ".75rem",
              }}
              cardWidth={400}
              cardHeight="auto"
              classNames={{
                card: "hidden",
                cardMedia: "hidden",
                cardSubTitle: "hidden",
                cardTitle: "hidden",
                cardText: "hidden",
                title: "mb-3",
                contentDetails: "w-full !m-0",
              }}
            >
              {content}
            </Chrono>
          </div>
        )}
      </Card>
    </div>
  );
};
