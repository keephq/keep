import clsx from "clsx";
import { LabelColor } from "@/shared/lib/color-utils";

const BADGE_BASE_CLASS =
  "inline-flex max-w-full items-center truncate rounded-md px-1.5 text-xs font-semibold align-bottom whitespace-nowrap";

// keep's dark theme is an invert filter on <html>; undo it on the badge so the
// picked color survives, and only there (the same filter would invert the
// badge in the light theme).
const DARK_THEME_FILTER_CLASS =
  "[html.workaround-dark_&]:[filter:invert(100%)_hue-rotate(180deg)_contrast(100%)]";

interface LabelBadgeProps {
  name: string; // label key, for example "severity"
  value: string; // label value, for example "critical"
  color: LabelColor | null;
  style: "solid" | "soft";
  showName?: boolean; // default true -> "name=value", false -> value only
}

export function LabelBadge({
  name,
  value,
  color,
  style,
  showName = true,
}: LabelBadgeProps) {
  const text = showName ? `${name}=${value}` : value;

  if (!color) {
    return (
      <span
        data-testid="label-badge"
        title={text}
        className={clsx(BADGE_BASE_CLASS, "bg-gray-100 text-gray-600")}
      >
        {text}
      </span>
    );
  }

  const hasBorder = style === "soft" && color.border != null;

  return (
    <span
      data-testid="label-badge"
      title={text}
      className={clsx(
        BADGE_BASE_CLASS,
        DARK_THEME_FILTER_CLASS,
        hasBorder && "border"
      )}
      style={{
        backgroundColor: color.background,
        color: color.text,
        ...(hasBorder ? { borderColor: color.border as string } : {}),
      }}
    >
      {text}
    </span>
  );
}
