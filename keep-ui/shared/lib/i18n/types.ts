export type Locale = "en" | "zh-CN";

export const DEFAULT_LOCALE: Locale = "en";
export const SUPPORTED_LOCALES: { id: Locale; label: string; shortLabel: string }[] = [
  { id: "en", label: "English", shortLabel: "EN" },
  { id: "zh-CN", label: "简体中文", shortLabel: "中" },
];

export const LOCALSTORAGE_LOCALE_KEY = "keep-locale";
export const COOKIE_LOCALE_KEY = "keep_locale";

export function isSupportedLocale(value: unknown): value is Locale {
  return value === "en" || value === "zh-CN";
}
