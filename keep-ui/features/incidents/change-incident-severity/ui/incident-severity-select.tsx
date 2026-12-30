import clsx from "clsx";
import Select, { ClassNamesConfig } from "react-select";
import React, { useCallback, useEffect, useMemo, useRef } from "react";
import { capitalize } from "@/utils/helpers";
import { Severity } from "@/entities/incidents/model/models";
import { getIncidentSeverityIconAndColor } from "@/entities/incidents/lib/utils";
import { Icon } from "@tremor/react";
import { useI18n } from "@/shared/lib/i18n";

const customClassNames: ClassNamesConfig<any, false, any> = {
  container: () => "inline-flex",
  control: (state) =>
    clsx(
      "p-1 min-w-14 !rounded-full !min-h-0",
      state.isFocused ? "border-orange-500" : ""
    ),
  valueContainer: () => "!p-0",
  dropdownIndicator: () => "!p-0",
  indicatorSeparator: () => "hidden",
  menuList: () => "!p-0",
  menu: () => "!p-0 !overflow-hidden min-w-36",
  menuPortal: () => "!z-60",
  option: (state) =>
    clsx(
      "!p-1",
      state.isSelected ? "!bg-orange-500 !text-white [&_svg]:text-white" : "",
      state.isFocused && !state.isSelected ? "!bg-slate-100" : ""
    ),
};

type Props = {
  value: Severity;
  onChange?: (status: Severity) => void;
  className?: string;
};

export function IncidentSeveritySelect({ value, onChange, className }: Props) {
  const { t } = useI18n();
  // Use a portal to render the menu outside the table container with overflow: hidden
  const menuPortalTarget = useRef<HTMLElement | null>(null);
  useEffect(() => {
    menuPortalTarget.current = document.body;
  }, []);

  const severityLabels: Record<string, string> = useMemo(
    () => ({
      critical: t("severity.critical"),
      high: t("severity.high"),
      warning: t("severity.warning"),
      info: t("severity.info"),
      low: t("severity.low"),
    }),
    [t]
  );

  const severityOptions = useMemo(
    () =>
      Object.values(Severity).map((severity) => {
        const { icon, color } = getIncidentSeverityIconAndColor(severity);
        const labelText = severityLabels[severity] || capitalize(severity);
        return {
          value: severity,
          label: (
            <div className="flex items-center">
              <Icon
                icon={icon}
                tooltip={labelText}
                color={color}
                className="w-4 h-4 mr-2"
              />
              <span>{labelText}</span>
            </div>
          ),
        };
      }),
    [severityLabels]
  );

  const handleChange = useCallback(
    (option: any) => onChange?.(option?.value || null),
    [onChange]
  );

  const selectedOption = useMemo(
    () => severityOptions.find((option) => option.value === value),
    [severityOptions, value]
  );

  return (
    <Select
      className={className}
      isSearchable={false}
      options={severityOptions}
      value={selectedOption}
      onChange={handleChange}
      placeholder={t("common.severity")}
      classNames={customClassNames}
      menuPortalTarget={menuPortalTarget.current}
      menuPosition="fixed"
    />
  );
}
