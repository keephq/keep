"use client";

import {
  createContext,
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { en, Messages } from "./messages/en";
import { zhCN } from "./messages/zh-CN";
import {
  COOKIE_LOCALE_KEY,
  DEFAULT_LOCALE,
  isSupportedLocale,
  LOCALSTORAGE_LOCALE_KEY,
  Locale,
} from "./types";

const MESSAGES_MAP: Record<Locale, Messages> = {
  en,
  "zh-CN": zhCN,
};

type NestedKeyOf<T, Prefix extends string = ""> = {
  [K in keyof T & string]: T[K] extends string
    ? `${Prefix}${K}`
    : NestedKeyOf<T[K], `${Prefix}${K}.`>;
}[keyof T & string];

export type TranslationKey = NestedKeyOf<Messages>;

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function resolveMessage(messages: Messages, key: string): string | undefined {
  const parts = key.split(".");
  let current: unknown = messages;
  for (const part of parts) {
    if (current && typeof current === "object" && part in current) {
      current = (current as Record<string, unknown>)[part];
    } else {
      return undefined;
    }
  }
  return typeof current === "string" ? current : undefined;
}

function detectInitialLocale(): Locale {
  if (typeof window === "undefined") {
    return DEFAULT_LOCALE;
  }
  try {
    const saved = window.localStorage.getItem(LOCALSTORAGE_LOCALE_KEY);
    if (isSupportedLocale(saved)) {
      return saved;
    }
  } catch {
    // ignore storage access errors
  }

  const cookieMatch = document.cookie.match(
    new RegExp(`(?:^|;\\s*)${COOKIE_LOCALE_KEY}=([^;]+)`)
  );
  if (cookieMatch) {
    const decoded = decodeURIComponent(cookieMatch[1]);
    if (isSupportedLocale(decoded)) {
      return decoded;
    }
  }

  if (navigator.language && navigator.language.toLowerCase().startsWith("zh")) {
    return "zh-CN";
  }
  return DEFAULT_LOCALE;
}

export function I18nProvider({
  children,
  initialLocale = DEFAULT_LOCALE,
}: {
  children: ReactNode;
  initialLocale?: Locale;
}) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);

  useEffect(() => {
    const detected = detectInitialLocale();
    if (detected !== locale) {
      setLocaleState(detected);
    }
    document.documentElement.lang = detected;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(LOCALSTORAGE_LOCALE_KEY, next);
      } catch {
        // ignore storage access errors
      }
      document.cookie = `${COOKIE_LOCALE_KEY}=${encodeURIComponent(
        next
      )}; path=/; max-age=31536000; SameSite=Lax`;
      document.documentElement.lang = next;
    }
  }, []);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>): string => {
      const template =
        resolveMessage(MESSAGES_MAP[locale], key) ??
        resolveMessage(en, key) ??
        key;
      if (!vars) {
        return template;
      }
      return template.replace(/\{(\w+)\}/g, (_, k) =>
        vars[k] !== undefined ? String(vars[k]) : `{${k}}`
      );
    },
    [locale]
  );

  const value = useMemo(
    () => ({ locale, setLocale, t }),
    [locale, setLocale, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    return {
      locale: DEFAULT_LOCALE,
      setLocale: () => {},
      t: (key) => resolveMessage(en, key) ?? key,
    };
  }
  return ctx;
}
