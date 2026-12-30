"use client";

import { IoIosGitNetwork } from "react-icons/io";
import { Workflows } from "components/icons";
import { useParams, usePathname } from "next/navigation";
import { TabLinkNavigation, TabNavigationLink } from "@/shared/ui";
import { BellAlertIcon, BoltIcon } from "@heroicons/react/24/outline";
import { CiViewTimeline } from "react-icons/ci";
import { useIncidentAlerts } from "@/utils/hooks/useIncidents";
import { useI18n } from "@/shared/lib/i18n";

export const tabs = [
  { icon: BellAlertIcon, label: "Alerts", labelKey: "incidents.tabAlerts" as const, path: "alerts" },
  { icon: BoltIcon, label: "Activity", labelKey: "incidents.tabActivity" as const, path: "activity", prefetch: true },
  { icon: CiViewTimeline, label: "Timeline", labelKey: "incidents.tabTimeline" as const, path: "timeline" },
  {
    icon: IoIosGitNetwork,
    label: "Topology",
    labelKey: "incidents.tabTopology" as const,
    path: "topology",
  },
  { icon: Workflows, label: "Workflows", labelKey: "incidents.tabWorkflows" as const, path: "workflows" },
];

export function IncidentTabsNavigation() {
  const { t } = useI18n();
  // Using type assertion because this component only renders on the /incidents/[id] routes
  const { id } = useParams<{ id: string }>() as { id: string };
  const pathname = usePathname();
  const { data: alerts } = useIncidentAlerts(id);

  return (
    <TabLinkNavigation className="sticky xl:-top-10 -top-4 bg-tremor-background-muted">
      {tabs.map((tab) => (
        <TabNavigationLink
          key={tab.path}
          icon={tab.icon}
          isActive={pathname?.endsWith(tab.path)}
          href={`/incidents/${id}/${tab.path}`}
          prefetch={!!tab.prefetch}
          count={tab.path === "alerts" ? alerts?.count : undefined}
        >
          {t(tab.labelKey)}
        </TabNavigationLink>
      ))}
    </TabLinkNavigation>
  );
}
