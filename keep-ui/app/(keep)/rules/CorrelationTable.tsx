import {
  Badge,
  Button,
  Card,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from "@tremor/react";
import { useMemo, useState } from "react";
import { Rule } from "utils/hooks/useRules";
import { CorrelationSidebar } from "./CorrelationSidebar";
import {
  createColumnHelper,
  flexRender,
  getCoreRowModel,
  useReactTable,
} from "@tanstack/react-table";
import { useRouter, useSearchParams } from "next/navigation";
import { DeleteRuleCell } from "./CorrelationSidebar/DeleteRule";
import { PageSubtitle, PageTitle } from "@/shared/ui";
import { useI18n } from "@/shared/lib/i18n";
import { PlusIcon } from "@heroicons/react/20/solid";
import { GroupedByCell } from "./GroupedByCel";
import CelInput from "@/features/cel-input/cel-input";

const columnHelper = createColumnHelper<Rule>();

type CorrelationTableProps = {
  rules: Rule[];
};

export const CorrelationTable = ({ rules }: CorrelationTableProps) => {
  const router = useRouter();
  const searchParams = useSearchParams();

  const selectedId = searchParams ? searchParams.get("id") : null;
  const selectedRule = rules.find((rule) => rule.id === selectedId);

  const { t } = useI18n();
  const [isRuleCreation, setIsRuleCreation] = useState(false);

  const onCloseCorrelation = () => {
    setIsRuleCreation(false);
    router.replace("/rules");
  };

  const CORRELATION_TABLE_COLS = useMemo(
    () => [
      columnHelper.accessor("name", {
        header: t("correlations.name"),
        cell: (context) => {
          return (
            <div
              title={context.getValue()}
              className="max-w-28 md:max-w-40 overflow-hidden overflow-ellipsis"
            >
              {context.getValue()}
              {context.row.original.is_provisioned && (
                <Badge color="gray" className="ml-2">
                  Managed by Git
                </Badge>
              )}
            </div>
          );
        },
      }),
      columnHelper.accessor("incident_name_template", {
        header: t("correlations.incidentNameTemplate"),
        cell: (context) => {
          const template = context.getValue();
          return template ? (
            <Badge title={context.getValue() as string} color="orange">
              {
                <div className="max-w-28 md:max-w-40 2xl:max-w-96 overflow-hidden overflow-ellipsis">
                  {template}
                </div>
              }
            </Badge>
          ) : (
            <Badge color="gray">default</Badge>
          );
        },
      }),
      columnHelper.accessor("incident_prefix", {
        header: t("correlations.incidentPrefix"),
        cell: (context) =>
          context.getValue() && (
            <Badge color="orange">{context.getValue()}</Badge>
          ),
      }),
      columnHelper.accessor("definition_cel", {
        header: t("correlations.description"),
        cell: (context) => {
          let cel = context.getValue();

          return (
            <div
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
              }}
            >
              <CelInput readOnly={true} value={cel}></CelInput>
            </div>
          );
        },
      }),
      columnHelper.accessor("grouping_criteria", {
        header: t("correlations.groupedBy"),
        cell: (context) => (
          <GroupedByCell fields={context.getValue()}></GroupedByCell>
        ),
      }),
      columnHelper.accessor("incidents", {
        header: t("correlations.incidents"),
        cell: (context) => context.getValue(),
      }),
      columnHelper.display({
        id: "menu",
        cell: (context) =>
          context.row.original.is_provisioned ? null : (
            <DeleteRuleCell ruleId={context.row.original.id} />
          ),
      }),
    ],
    [t]
  );

  const table = useReactTable({
    getRowId: (row) => row.id,
    data: rules,
    columns: CORRELATION_TABLE_COLS,
    getCoreRowModel: getCoreRowModel(),
  });

  return (
    <div className="flex-1 flex flex-col h-full gap-6">
      <div className="flex items-center justify-between">
        <div>
          <PageTitle>
            {t("correlations.title")} <span className="text-gray-400">({rules.length})</span>
          </PageTitle>
          <PageSubtitle>
            {t("correlations.subtitle")}
          </PageSubtitle>
        </div>
        <Button
          color="orange"
          size="md"
          variant="primary"
          onClick={() => setIsRuleCreation(true)}
          icon={PlusIcon}
        >
          {t("correlations.createRule")}
        </Button>
      </div>
      <Card className="p-0">
        <Table>
          <TableHead>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow
                key={headerGroup.id}
                className="border-b border-slate-200"
              >
                {headerGroup.headers.map((header) => (
                  <TableHeaderCell key={header.id}>
                    {flexRender(
                      header.column.columnDef.header,
                      header.getContext()
                    )}
                  </TableHeaderCell>
                ))}
              </TableRow>
            ))}
          </TableHead>
          <TableBody>
            {table.getRowModel().rows.map((row) => (
              <TableRow
                key={row.id}
                className="cursor-pointer hover:bg-slate-50 group"
              >
                {row.getVisibleCells().map((cell) => (
                  <TableCell
                    key={cell.id}
                    onClick={() => router.push(`?id=${cell.row.original.id}`)}
                  >
                    {flexRender(cell.column.columnDef.cell, cell.getContext())}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
      {(isRuleCreation || !!selectedRule) && (
        <CorrelationSidebar
          isOpen={true}
          toggle={onCloseCorrelation}
          selectedRule={selectedRule}
        />
      )}
    </div>
  );
};
