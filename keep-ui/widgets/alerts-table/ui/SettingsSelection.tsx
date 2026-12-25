import { useRef } from "react";
import {
  Button,
  Tab,
  TabGroup,
  TabList,
  TabPanels,
  TabPanel,
} from "@tremor/react";
import { Popover } from "@headlessui/react";
import { FiSettings } from "react-icons/fi";
import { FloatingArrow, arrow, offset, useFloating } from "@floating-ui/react";
import { Table } from "@tanstack/table-core";
import { AlertDto } from "@/entities/alerts/model";
import ColumnSelection from "./ColumnSelection";
import { AlertTableThemeSelection } from "@/features/alerts/change-alert-table-theme";
import { LabelColorsSelection } from "@/features/alerts/label-colors";
import { SeverityMappingSelection } from "@/features/alerts/severity-mapping";
import { RowStyleSelection } from "@/widgets/alerts-table/ui/RowStyleSelection";
import { ActionTraySelection } from "@/widgets/alerts-table/ui/ActionTraySelection";

interface SettingsSelectionProps {
  table: Table<AlertDto>;
  presetName: string;
  presetId?: string;
}

export default function SettingsSelection({
  table,
  presetName,
  presetId,
}: SettingsSelectionProps) {
  const arrowRef = useRef(null);
  const { refs, floatingStyles, context } = useFloating({
    strategy: "fixed",
    placement: "bottom-end",
    middleware: [
      offset({ mainAxis: 10 }),
      arrow({
        element: arrowRef,
      }),
    ],
  });

  return (
    <Popover as="div" className="flex items-center">
      {({ close }) => (
        <>
          <Popover.Button
            variant="light"
            color="gray"
            as={Button}
            icon={FiSettings}
            ref={refs.setReference}
            data-testid="settings-button"
            aria-label="Settings"
          />
          <Popover.Overlay className="fixed inset-0 bg-black opacity-30 z-20" />
          {/* The fixed 600px panel must not hang off a narrow viewport:
              the max-width keeps a 1rem margin on each side. */}
          <Popover.Panel
            className="bg-white z-30 p-4 rounded-sm w-[600px] max-w-[calc(100vw-2rem)]"
            ref={refs.setFloating}
            data-testid="settings-panel"
            style={{
              ...floatingStyles,
              maxHeight: "80vh", // Limit height to 80% of viewport height
              overflowY: "auto", // Add scroll when content exceeds max height
            }}
          >
            <FloatingArrow
              className="fill-white [&>path:last-of-type]:stroke-white"
              ref={arrowRef}
              context={context}
            />
            <div
              className="flex flex-col"
              style={{ maxHeight: "calc(80vh - 40px)" }}
            >
              <TabGroup className="flex flex-col flex-1">
                <TabList className="mb-4">
                  <Tab data-testid="tab-columns">Columns</Tab>
                  <Tab data-testid="tab-theme">Theme</Tab>
                  <Tab data-testid="tab-severity">Severity</Tab>
                  <Tab data-testid="tab-row-style">Row Style</Tab>
                  <Tab data-testid="tab-action-tray">Action Tray</Tab>
                  <Tab data-testid="tab-label-colors">Label colors</Tab>
                </TabList>
                <TabPanels className="flex-1 overflow-hidden">
                  <TabPanel className="h-full" data-testid="panel-columns">
                    <ColumnSelection
                      table={table}
                      presetName={presetName}
                      presetId={presetId}
                      onClose={close}
                    />
                  </TabPanel>
                  <TabPanel className="h-full" data-testid="panel-theme">
                    <AlertTableThemeSelection onClose={close} />
                  </TabPanel>
                  <TabPanel className="h-full" data-testid="panel-severity">
                    <SeverityMappingSelection onClose={close} />
                  </TabPanel>
                  <TabPanel className="h-full" data-testid="panel-row-style">
                    <RowStyleSelection onClose={close} />
                  </TabPanel>
                  <TabPanel className="h-full" data-testid="panel-action-tray">
                    <ActionTraySelection onClose={close} />
                  </TabPanel>
                  <TabPanel className="h-full" data-testid="panel-label-colors">
                    <LabelColorsSelection onClose={close} />
                  </TabPanel>
                </TabPanels>
              </TabGroup>
            </div>
          </Popover.Panel>
        </>
      )}
    </Popover>
  );
}
