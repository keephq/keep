import { Button, Icon, Subtitle, Title, Text } from "@tremor/react";
import { Dialog } from "@headlessui/react";
import { IoMdClose } from "react-icons/io";
import { useSearchParams } from "next/navigation";

type CorrelationSidebarHeaderProps = {
  toggle: VoidFunction;
  readOnly?: boolean;
};

export const CorrelationSidebarHeader = ({
  toggle,
  readOnly = false,
}: CorrelationSidebarHeaderProps) => {
  const searchParams = useSearchParams();
  const isRuleBeingEdited = searchParams ? searchParams.get("id") : null;

  return (
    <div className="flex justify-between p-4">
      <div>
        <Title className="font-bold">
          {readOnly ? "View" : isRuleBeingEdited ? "Edit" : "Create"}{" "}
          correlation
        </Title>
        <Text>
          {readOnly
            ? "Managed by Git. Edit this rule in its provisioning manifest."
            : "Group multiple alerts into a single incident"}
        </Text>
      </div>
      <div>
        <Button onClick={toggle} variant="light">
          <Icon color="gray" icon={IoMdClose} size="xl" />
        </Button>
      </div>
    </div>
  );
};
