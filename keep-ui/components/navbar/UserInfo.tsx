"use client";

import { useState } from "react";
import { Menu } from "@headlessui/react";
import { LinkWithIcon } from "components/LinkWithIcon";
import { Session } from "next-auth";
import { useConfig } from "utils/hooks/useConfig";
import { AuthType } from "@/utils/authenticationType";
import Link from "next/link";
import { VscDebugDisconnect } from "react-icons/vsc";
import { useFloating } from "@floating-ui/react";
import { Subtitle } from "@tremor/react";
import UserAvatar from "./UserAvatar";
import { useSignOut } from "@/shared/lib/hooks/useSignOut";
import { FaSlack } from "react-icons/fa";
import { ThemeControl } from "@/shared/ui";
import { LanguageControl, useI18n } from "@/shared/lib/i18n";
import { HiOutlineDocumentText } from "react-icons/hi2";
import { ChangePasswordModal } from "./ChangePasswordModal";

const ONBOARDING_FLOW_ID = "flow_FHDz1hit";

type UserDropdownProps = {
  session: Session;
};

const UserDropdown = ({ session }: UserDropdownProps) => {
  const { t } = useI18n();
  const { data: configData } = useConfig();
  const signOut = useSignOut();
  const [isChangePasswordOpen, setIsChangePasswordOpen] = useState(false);
  const { refs, floatingStyles } = useFloating({
    placement: "right-end",
    strategy: "fixed",
  });

  if (!session || !session.user) {
    return null;
  }
  const { userRole, user } = session;
  const { name, image, email } = user;

  const isNoAuth = configData?.AUTH_TYPE === AuthType.NOAUTH;
  // Self-service password change is only supported for local (DB) accounts.
  const canChangePassword = configData?.AUTH_TYPE === AuthType.DB;
  return (
    <Menu as="li" ref={refs.setReference} className="min-w-0 flex-1">
      <Menu.Button className="flex items-center justify-between w-full text-sm pl-2.5 pr-2 py-1 text-gray-700 hover:bg-stone-200/50 font-medium rounded-lg hover:text-orange-400 focus:ring focus:ring-orange-300 group capitalize">
        <span className="space-x-3 flex items-center min-w-0 flex-1">
          <span className="flex-shrink-0">
            <UserAvatar image={image} name={name ?? email} />
          </span>
          <Subtitle className="truncate block">{name ?? email}</Subtitle>
        </span>
      </Menu.Button>

      <Menu.Items
        className="w-48 ml-2 origin-right divide-y divide-gray-100 rounded-md bg-white shadow-lg ring-1 ring-black/5 focus:outline-none z-10"
        style={floatingStyles}
        ref={refs.setFloating}
        as="ul"
      >
        <div className="px-1 py-1 ">
          {userRole !== "noc" && (
            <li>
              <Menu.Item
                as={Link}
                href="/settings"
                className="ui-active:bg-orange-400 ui-active:text-white ui-not-active:text-gray-900 group flex w-full items-center rounded-md px-2 py-2 text-sm"
              >
                {t("nav.settings")}
              </Menu.Item>
            </li>
          )}
          {canChangePassword && (
            <li>
              <Menu.Item
                as="button"
                className="ui-active:bg-orange-400 ui-active:text-white ui-not-active:text-gray-900 group flex w-full items-center rounded-md px-2 py-2 text-sm"
                onClick={() => setIsChangePasswordOpen(true)}
              >
                {t("nav.changePassword")}
              </Menu.Item>
            </li>
          )}
          {!isNoAuth && (
            <li>
              <Menu.Item
                as="button"
                className="ui-active:bg-orange-400 ui-active:text-white ui-not-active:text-gray-900 group flex w-full items-center rounded-md px-2 py-2 text-sm"
                onClick={signOut}
              >
                {t("nav.signOut")}
              </Menu.Item>
            </li>
          )}
        </div>
      </Menu.Items>
      {canChangePassword && (
        <ChangePasswordModal
          isOpen={isChangePasswordOpen}
          onClose={() => setIsChangePasswordOpen(false)}
        />
      )}
    </Menu>
  );
};

type UserInfoProps = {
  session: Session | null;
};

export const UserInfo = ({ session }: UserInfoProps) => {
  const { t } = useI18n();
  const { data: config } = useConfig();

  const docsUrl = config?.KEEP_DOCS_URL || "https://docs.keephq.dev";

  return (
    <>
      <ul className="space-y-2 p-2">
        <li>
          <LinkWithIcon href="/providers" icon={VscDebugDisconnect}>
            <Subtitle className="text-xs">{t("nav.providers")}</Subtitle>
          </LinkWithIcon>
        </li>
        <li className="flex text-xs items-center gap-2">
          <LinkWithIcon
            icon={FaSlack}
            href="https://slack.keephq.dev/"
            className="w-auto pr-3.5"
            target="_blank"
          >
            {t("nav.slack")}
          </LinkWithIcon>
          <LinkWithIcon
            icon={HiOutlineDocumentText}
            iconClassName="w-4"
            href={docsUrl}
            className="w-auto px-3.5"
            target="_blank"
          >
            {t("nav.docs")}
          </LinkWithIcon>
        </li>
        <div className="flex items-center gap-2">
          {session && <UserDropdown session={session} />}
          <LanguageControl className="text-sm size-10 flex-shrink-0 flex items-center justify-center font-medium rounded-lg focus:ring focus:ring-orange-300 hover:!bg-stone-200/50" />
          <ThemeControl className="text-sm size-10 flex-shrink-0 flex items-center justify-center font-medium rounded-lg focus:ring focus:ring-orange-300 hover:!bg-stone-200/50" />
        </div>
      </ul>
    </>
  );
};
