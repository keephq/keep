"use client";

import { GlobeAltIcon, CheckIcon } from "@heroicons/react/20/solid";
import clsx from "clsx";
import { DropdownMenu } from "@/shared/ui";
import { SUPPORTED_LOCALES } from "./types";
import { useI18n } from "./I18nProvider";

export function LanguageControl({ className }: { className?: string }) {
  const { locale, setLocale, t } = useI18n();

  return (
    <DropdownMenu.Menu
      icon={() => <GlobeAltIcon className="w-4 h-4" />}
      label=""
      className={clsx(locale === "zh-CN" && "text-tremor-brand", className)}
      title={t("common.language")}
      aria-label={t("common.language")}
    >
      {SUPPORTED_LOCALES.map((item) => (
        <DropdownMenu.Item
          key={item.id}
          icon={item.id === locale ? CheckIcon : GlobeAltIcon}
          label={item.label}
          onClick={() => setLocale(item.id)}
          className={clsx(item.id === locale && "text-tremor-brand font-medium")}
        />
      ))}
    </DropdownMenu.Menu>
  );
}
