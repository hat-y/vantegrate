"use client";

/**
 * DocumentsTable — Arconte Mesa de entrada table built on the unified `DataTable` primitive.
 *
 * Uses guaranteed minimum column widths (preventing supplier/number overlap when VantiOS is
 * docked or on laptop viewports), server-backed column sorting, conditional exportable selection,
 * and automatic mobile card rendering when the container narrows below 640px.
 */

import { useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import {
  CircleCheck,
  Mail,
  MessageCircle,
  RefreshCw,
  TriangleAlert,
  Upload,
} from "lucide-react";
import DataTable, {
  type DataTableColumn,
  type DataTableSort,
} from "@/core/components/ui/DataTable";
import StatusBadge from "@/core/components/ui/StatusBadge";
import { arconteDocuments } from "../lib/client";
import {
  DOCUMENT_TYPE_LABEL,
  SOURCE_LABEL,
  STATUS_LABEL,
  STUCK_COPY,
  isReading,
  isStuck,
  STATUS_TONE,
  alertIsWarning,
  confidenceOf,
  statusOf,
  type ArconteDocument,
  type DocumentSource,
} from "../lib/contract";
import { formatDocumentTotal, isoToDmy } from "../lib/format";
import { useArconteFieldAccess } from "../lib/fieldAccess";
import NoAccess from "./NoAccess";
import { userMessage } from "@/core/lib/errors/userError";
import { Btn, Pulse } from "./ui";

export type ColumnKey = "num" | "fecha" | "conf";

export const COLUMN_LABEL: Record<ColumnKey, string> = {
  num: "Número y tipo",
  fecha: "Fecha",
  conf: "Confianza",
};

export const SOURCE_ICON = {
  upload: Upload,
  whatsapp: MessageCircle,
  email: Mail,
} as const;

export function isExportable(doc: Pick<ArconteDocument, "status">): boolean {
  return doc.status === "approved" || doc.status === "exported";
}

export function documentHref(id: string): string {
  return `/arconte/documentos/${encodeURIComponent(id)}`;
}

const UNREAD = "Arconte no pudo leer el documento.";

function numberOf(doc: ArconteDocument): string {
  if (!doc.documentNumber) return "";
  return [
    doc.letter,
    [doc.pointOfSale, doc.documentNumber].filter(Boolean).join("-"),
  ]
    .filter(Boolean)
    .join(" ");
}

/** Whether a field is known to be out of the person's reach (not while permissions load). */
type Hidden = (key: string) => boolean;

function SupplierCell({
  doc,
  hidden,
  unknown,
}: {
  doc: ArconteDocument;
  hidden: Hidden;
  unknown: boolean;
}) {
  if (hidden("supplierName")) {
    return (
      <>
        <NoAccess unknown={unknown} />
        {hidden("supplierTaxId") ? null : (
          <span className="block truncate font-mono text-xs leading-4 text-text-muted">
            {doc.supplierTaxId}
          </span>
        )}
      </>
    );
  }
  if (!doc.supplierName) return <span className="text-text-muted">—</span>;
  return (
    <>
      <span className="block truncate font-medium" title={doc.supplierName}>
        {doc.supplierName}
      </span>
      <span className="block truncate font-mono text-xs leading-4 text-text-muted">
        {doc.supplierForeign ? (
          <span className="font-sans" title="Proveedor del exterior, sin CUIT">
            Exterior
          </span>
        ) : hidden("supplierTaxId") ? (
          <span className="font-sans">
            <NoAccess unknown={unknown} />
          </span>
        ) : (
          doc.supplierTaxId
        )}
      </span>
    </>
  );
}

function ConfidenceCell({
  doc,
  threshold,
}: {
  doc: ArconteDocument;
  threshold: number;
}) {
  const value = confidenceOf(doc);
  if (value === null) return <span className="text-text-muted">—</span>;
  const low = value < threshold;
  return (
    <span
      className={[
        "inline-flex items-center justify-end gap-2 tabular-nums",
        low ? "font-semibold text-status-warning" : "",
      ].join(" ")}
      title={low ? `Por debajo del umbral de ${threshold}%` : undefined}
    >
      {value}%
      <span
        aria-hidden="true"
        className="h-1 w-8 overflow-hidden rounded-full bg-border-subtle"
      >
        <i
          className={[
            "block h-full",
            low ? "bg-status-warning" : "bg-status-success",
          ].join(" ")}
          style={{ width: `${Math.min(100, value)}%` }}
        />
      </span>
    </span>
  );
}

function AlertCell({ doc }: { doc: ArconteDocument }) {
  if (doc.alertCount <= 0) return null;
  const labels = doc.alerts.filter(alertIsWarning).map((a) => a.label);
  const text = doc.alertCount === 1 ? "1 alerta" : `${doc.alertCount} alertas`;
  return (
    <span
      role="img"
      aria-label={labels.length ? `${text}: ${labels.join(", ")}` : text}
      title={labels.join("\n")}
      className="inline-flex h-6 items-center gap-1 rounded-md border border-status-warning/30 bg-status-warning-soft px-1.5 text-xs font-semibold text-status-warning"
    >
      <TriangleAlert className="size-4" aria-hidden="true" />
      {doc.alertCount}
    </span>
  );
}

/** «Releer» from a row whose reading did not finish. */
export interface RowReread {
  offered: boolean;
  disabled: boolean;
  title?: string;
  run: (doc: ArconteDocument) => void;
}

function StuckNotice({ doc, reread }: { doc: ArconteDocument; reread: RowReread }) {
  return (
    <div className="flex flex-col items-start gap-1">
      <span className="whitespace-normal text-xs font-medium leading-4 text-status-warning">{STUCK_COPY}</span>
      {reread.offered ? (
        <Btn
          size="sm"
          disabled={reread.disabled}
          title={reread.title}
          onClick={(ev) => {
            ev.stopPropagation();
            reread.run(doc);
          }}
        >
          <RefreshCw className="size-4" aria-hidden="true" />
          Releer
        </Btn>
      ) : null}
    </div>
  );
}

export default function DocumentsTable({
  docs,
  hidden,
  selected,
  fresh,
  threshold,
  sort,
  onSortChange,
  onToggle,
  onToggleAll,
  reread,
  exporting,
}: {
  docs: ArconteDocument[];
  hidden: ReadonlySet<ColumnKey>;
  selected: ReadonlySet<string>;
  fresh: ReadonlySet<string>;
  threshold: number;
  sort?: DataTableSort | null;
  onSortChange?: (next: DataTableSort | null) => void;
  onToggle: (id: string, on: boolean) => void;
  onToggleAll: (on: boolean) => void;
  reread: RowReread;
  /** Rows are ticked only to export them. */
  exporting: boolean;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { access, loading: accessLoading, unavailable: unknown } = useArconteFieldAccess();
  const noAccess = useMemo<Hidden>(
    () => (key) => !accessLoading && !access.canRead(key),
    [access, accessLoading],
  );

  const columns = useMemo<DataTableColumn<ArconteDocument>[]>(() => {
    const cols: DataTableColumn<ArconteDocument>[] = [
      {
        key: "code",
        header: "Documento",
        width: 210,
        sortable: true,
        cell: (doc) => {
          const source = doc.source as DocumentSource;
          const SourceIcon = SOURCE_ICON[source] ?? Upload;
          return (
            <>
              <Link
                href={documentHref(doc.id)}
                title={`Abrir ${doc.code}`}
                className="block font-semibold text-primary hover:underline"
              >
                {doc.code}
                {doc.qrStatus === "verified" ? (
                  <span
                    role="img"
                    aria-label="Verificado: coincide con el código impreso en el documento"
                    title="Verificado: coincide con el código impreso en el documento"
                    className="ml-1 inline-flex align-[-3px] text-status-success"
                  >
                    <CircleCheck className="size-4" />
                  </span>
                ) : null}
              </Link>
              <span
                className="flex items-center gap-1 overflow-hidden text-xs leading-4 text-text-muted"
                title={`Origen: ${SOURCE_LABEL[source] ?? doc.source}`}
              >
                <SourceIcon className="size-4 shrink-0" aria-hidden="true" />
                <span className="truncate" title={doc.fileName ?? undefined}>
                  {doc.fileName}
                </span>
              </span>
              {source === "email" && (doc.emailFrom || doc.emailSubject) ? (
                <span
                  className="block overflow-hidden text-xs leading-4"
                  title={[doc.emailFrom, doc.emailSubject]
                    .filter(Boolean)
                    .join(" — ")}
                >
                  {doc.emailFrom ? (
                    <span
                      data-testid="arconte-email-from"
                      className="block truncate font-medium text-text-main"
                    >
                      {doc.emailFrom}
                    </span>
                  ) : null}
                  {doc.emailSubject ? (
                    <span
                      data-testid="arconte-email-subject"
                      className="block truncate text-text-muted"
                    >
                      {doc.emailSubject}
                    </span>
                  ) : null}
                </span>
              ) : null}
            </>
          );
        },
      },
      {
        key: "supplierName",
        header: "Proveedor",
        minWidth: 200,
        sortable: true,
        cell: (doc) => <SupplierCell doc={doc} hidden={noAccess} unknown={unknown} />,
      },
    ];

    if (!hidden.has("num")) {
      cols.push({
        key: "num",
        header: "Número",
        width: 156,
        cell: (doc) => {
          const number = numberOf(doc);
          if (noAccess("documentNumber")) return <NoAccess unknown={unknown} />;
          if (number) {
            return (
              <>
                <span className="font-mono text-[13px]">{number}</span>
                <span className="block truncate text-xs leading-4 text-text-muted">
                  {noAccess("documentType") ? (
                    <NoAccess unknown={unknown} />
                  ) : (
                    (DOCUMENT_TYPE_LABEL[doc.documentType ?? ""] ?? "")
                  )}
                </span>
              </>
            );
          }
          if (doc.documentType) {
            return DOCUMENT_TYPE_LABEL[doc.documentType] ?? doc.documentType;
          }
          return <span className="text-text-muted">—</span>;
        },
      });
    }

    if (!hidden.has("fecha")) {
      cols.push({
        key: "issueDate",
        header: "Fecha",
        width: 108,
        sortable: true,
        cell: (doc) =>
          noAccess("issueDate") ? (
            <NoAccess unknown={unknown} />
          ) : doc.issueDate ? (
            isoToDmy(doc.issueDate)
          ) : (
            <span className="text-text-muted">—</span>
          ),
      });
    }

    cols.push({
      key: "totalAmount",
      header: "Total",
      width: 148,
      align: "right",
      sortable: true,
      cellClassName: "tabular-nums",
      cell: (doc) =>
        noAccess("totalAmount") ? (
          <NoAccess unknown={unknown} />
        ) : doc.totalAmount ? (
          <b className="whitespace-normal font-semibold">
            {formatDocumentTotal(doc, noAccess("currency"))}
          </b>
        ) : (
          <span className="text-text-muted">—</span>
        ),
    });

    if (!hidden.has("conf")) {
      cols.push({
        key: "confidence",
        header: "Confianza",
        width: 128,
        align: "right",
        sortable: true,
        cell: (doc) => <ConfidenceCell doc={doc} threshold={threshold} />,
      });
    }

    cols.push(
      {
        key: "status",
        header: "Estado",
        width: 128,
        sortable: true,
        cell: (doc) => {
          const status = statusOf(doc);
          return (
            <>
              <StatusBadge
                status={STATUS_TONE[status] ?? "neutral"}
                className="gap-1.5"
              >
                {isReading(doc) ? <Pulse /> : null}
                {STATUS_LABEL[status] ?? doc.status}
              </StatusBadge>
              {isStuck(doc) ? <StuckNotice doc={doc} reread={reread} /> : null}
              {status === "error" && doc.errorMessage ? (
                <span
                  className="block truncate text-xs leading-4 text-status-danger"
                  title={userMessage(doc.errorMessage, UNREAD)}
                >
                  {userMessage(doc.errorMessage, UNREAD)}
                </span>
              ) : null}
            </>
          );
        },
      },
      {
        key: "alertCount",
        header: "Alertas",
        headerNode: (
          <>
            <span className="sr-only">Alertas</span>
            <TriangleAlert className="size-4" aria-hidden="true" />
          </>
        ),
        width: 72,
        sortable: true,
        cell: (doc) => <AlertCell doc={doc} />,
      },
    );

    return cols;
  }, [hidden, noAccess, reread, threshold]);

  return (
    <DataTable
      rows={docs}
      columns={columns}
      rowKey={(d) => d.id}
      ariaLabel="Documentos recibidos por Arconte"
      caption="Documentos recibidos por Arconte"
      sort={sort}
      onSortChange={onSortChange}
      scrollContainerTestId="arconte-table-scroll"
      rowTestId={(d) => `arconte-row-${d.code}`}
      rowClassName={(d) =>
        selected.has(d.id)
          ? "bg-primary-soft/50"
          : fresh.has(d.id)
            ? "bg-primary-soft/55"
            : ""
      }
      selection={
        exporting
          ? {
              selectedIds: selected,
              onToggleRow: onToggle,
              onToggleAll,
              isRowSelectable: isExportable,
              selectAllLabel: "Seleccionar todos los documentos que se pueden exportar",
              selectRowLabel: (d) => `Seleccionar ${d.code} para exportar`,
            }
          : undefined
      }
      onRowMouseEnter={(doc) => {
        void queryClient.prefetchQuery({
          queryKey: ["arconte", "document", doc.id],
          queryFn: ({ signal }) => arconteDocuments.get(doc.id, signal),
        });
      }}
      onRowClick={(doc) => router.push(documentHref(doc.id))}
      renderMobileCard={(doc, { selected: isSelected, selectable }) => {
        const status = statusOf(doc);
        const number = numberOf(doc);
        const source = doc.source as DocumentSource;
        const SourceIcon = SOURCE_ICON[source] ?? Upload;

        return (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2">
                {selectable ? (
                  <label
                    className="-my-2 -ml-3 grid size-11 shrink-0 place-items-center"
                    onClick={(ev) => ev.stopPropagation()}
                  >
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      aria-label={`Seleccionar ${doc.code} para exportar`}
                      checked={isSelected}
                      onChange={(ev) => onToggle(doc.id, ev.target.checked)}
                    />
                  </label>
                ) : null}
                <Link
                  href={documentHref(doc.id)}
                  className="inline-flex min-h-11 items-center font-semibold text-primary hover:underline sm:min-h-0"
                >
                  {doc.code}
                </Link>
                <AlertCell doc={doc} />
              </div>
              <StatusBadge
                status={STATUS_TONE[status] ?? "neutral"}
                className="shrink-0 gap-1.5"
              >
                {isReading(doc) ? <Pulse /> : null}
                {STATUS_LABEL[status] ?? doc.status}
              </StatusBadge>
            </div>

            <div className="truncate text-sm font-medium text-text-main">
              {noAccess("supplierName") ? (
                <NoAccess unknown={unknown} />
              ) : (
                (doc.supplierName ?? (
                  <span className="inline-flex items-center gap-1 text-xs text-text-muted">
                    <SourceIcon
                      className="size-3.5 shrink-0"
                      aria-hidden="true"
                    />
                    <span className="truncate">
                      {doc.fileName ?? "Sin proveedor"}
                    </span>
                  </span>
                ))
              )}
            </div>

            <div className="flex items-baseline justify-between gap-2 text-xs text-text-muted">
              <span className="truncate">
                {noAccess("documentNumber") ? (
                  <NoAccess unknown={unknown} />
                ) : number ? (
                  <span className="font-mono">{number}</span>
                ) : null}
                {(noAccess("documentNumber") || number) &&
                (noAccess("issueDate") || doc.issueDate)
                  ? " · "
                  : null}
                {noAccess("issueDate") ? (
                  <NoAccess unknown={unknown} />
                ) : doc.issueDate ? (
                  isoToDmy(doc.issueDate)
                ) : null}
              </span>
              <span className="shrink-0 text-sm font-semibold tabular-nums text-text-main">
                {noAccess("totalAmount") ? (
                  <NoAccess unknown={unknown} />
                ) : doc.totalAmount ? (
                  formatDocumentTotal(doc, noAccess("currency"))
                ) : (
                  "—"
                )}
              </span>
            </div>

            {isStuck(doc) ? <StuckNotice doc={doc} reread={reread} /> : null}

            {status === "error" && doc.errorMessage ? (
              <p className="truncate text-xs text-status-danger">
                {userMessage(doc.errorMessage, UNREAD)}
              </p>
            ) : null}
          </div>
        );
      }}
    />
  );
}
