"use client";

import { format } from "date-fns";
import { LocalizedTimeAgo } from "@/shared/lib/i18n";

export const DateTimeField = ({ date }: { date: Date }) => {
  const formatString = "dd MMM yy, HH:mm.ss 'UTC'";
  return (
    <div>
      <p className="">
        <LocalizedTimeAgo date={date + "Z"} />
      </p>
      <p className="text-gray-500 text-xs">
        {format(new Date(date), formatString)}
      </p>
    </div>
  );
};
