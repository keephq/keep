"use client";

import React, { useMemo } from "react";
import TimeAgo, { Formatter, Suffix, Unit } from "react-timeago";
import { useI18n } from "./I18nProvider";

const unitLabelsZh: Record<Unit, string> = {
  second: "秒",
  minute: "分钟",
  hour: "小时",
  day: "天",
  week: "周",
  month: "个月",
  year: "年",
};

const zhFormatter: Formatter = (
  value: number,
  unit: Unit,
  suffix: Suffix
) => {
  if (unit === "second") {
    return suffix === "ago" ? "刚刚" : "片刻后";
  }
  const suffixText = suffix === "ago" ? "前" : "后";
  return `${value} ${unitLabelsZh[unit]}${suffixText}`;
};

export function LocalizedTimeAgo({
  date,
  className,
}: {
  date: string | number | Date;
  className?: string;
}) {
  const { locale } = useI18n();
  const formatter = useMemo(
    () => (locale === "zh-CN" ? zhFormatter : undefined),
    [locale]
  );

  return <TimeAgo date={date} formatter={formatter} className={className} />;
}
