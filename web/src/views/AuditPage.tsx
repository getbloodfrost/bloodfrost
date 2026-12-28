import { useEffect, useRef, useState, type JSX } from "react";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { Badge, Mono, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { InspectorDrawer } from "@/components/ui/drawer";
import { EmptyState } from "@/components/ui/feedback";
import { SearchInput, Select } from "@/components/ui/input";
import { useAuditLogs } from "@/lib/queries";
import { formatAgo, formatFull, formatNumber } from "@/lib/utils";
import type { AuditLog } from "@/types";

const route = getRouteApi("/audit");

const ACTIONS = [
  "auth.impersonate_start",
  "auth.impersonate_stop",
  "invitation.accept",
  "invitation.create",
  "invitation.revoke",
  "key.create",
  "key.revoke",
  "key.rotate",
  "key.update",
  "team.create",
  "team.delete",
  "team.member.add",
  "team.member.remove",
  "team.member.update",
  "team.update",
  "user.create",
  "user.password_change",
  "user.role_update",
  "user.signup",
  "user.status",
];

function actionTone(entry: AuditLog): BadgeVariant {
  if (/revoke|remove|delete/.test(entry.action) || entry.detail === "disabled") return "danger";
  return /create|add|accept|signup/.test(entry.action) ? "frost" : "muted";
}

function ActionBadge({ entry }: { entry: AuditLog }): JSX.Element {
  return (
    <Badge variant={actionTone(entry)} className="font-mono whitespace-nowrap">
      {entry.action}
    </Badge>
  );
}

function Target({ entry }: { entry: AuditLog }): JSX.Element {
  const label = entry.target_label || entry.target;
  return (
    <span title={label}>
      {label}
      {label === entry.target ? null : <Mono className="text-muted"> {entry.target}</Mono>}
    </span>
  );
}

export function AuditPage(): JSX.Element {
  const search = route.useSearch();
  const navigate = useNavigate();
  const auditQuery = useAuditLogs({ action: search.action, search: search.search });
  const pages = auditQuery.data?.pages ?? [];
  const rows = pages.flatMap((page) => page.audit_logs);
  const matched = pages.at(-1)?.total_matched ?? 0;
  const entry = rows.find((row) => row.id === search.entry);
  const filtered = Boolean(search.action || search.search);

  const update = (patch: { search?: string; action?: string; entry?: number }) =>
    void navigate({ to: "/audit", search: (prev) => ({ ...prev, ...patch }), replace: true });
  const reset = () => {
    setDraft("");
    update({ search: undefined, action: undefined });
  };

  const [draft, setDraft] = useState(search.search ?? "");
  const apply = useRef(update);
  apply.current = update;
  useEffect(() => {
    const timer = setTimeout(() => {
      const next = draft.trim() || undefined;
      if (next !== search.search) apply.current({ search: next });
    }, 250);
    return () => clearTimeout(timer);
  }, [draft, search.search]);

  const facts: Array<[string, JSX.Element | string]> = entry
    ? [
        ["Time", `${formatFull(entry.timestamp)}${entry.timestamp ? ` (${formatAgo(entry.timestamp)})` : ""}`],
        ["Actor", entry.actor],
        ["Action", entry.action],
        ["Target", entry.target_label || entry.target],
        ["Target ID", entry.target],
        ["Detail", entry.detail || "—"],
        ["Entry", `#${entry.id}`],
      ]
    : [];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          aria-label="Search audit logs"
          placeholder="Search actor, target, detail"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          className="min-w-48 flex-1 sm:max-w-72"
        />
        <Select aria-label="Action" value={search.action ?? ""} onChange={(event) => update({ action: event.target.value || undefined })} wrapperClassName="w-52">
          <option value="">Any action</option>
          {ACTIONS.map((action) => (
            <option key={action} value={action}>
              {action}
            </option>
          ))}
        </Select>
        {filtered ? (
          <Button size="sm" variant="ghost" onClick={reset}>
            Reset filters
          </Button>
        ) : null}
      </div>

      <DataTable
        label="Audit logs"
        className={auditQuery.isPlaceholderData ? "opacity-60" : undefined}
        loading={auditQuery.isPending}
        error={auditQuery.error}
        onRetry={() => void auditQuery.refetch()}
        rows={rows}
        rowKey={(row) => row.id}
        rowLabel={(row) => `audit entry ${row.id}, ${row.action}`}
        selected={search.entry}
        onRowClick={(row) => update({ entry: row.id })}
        summary={`Showing ${formatNumber(rows.length)} of ${formatNumber(matched)}, newest first`}
        more={{ available: auditQuery.hasNextPage, loading: auditQuery.isFetchingNextPage, load: () => void auditQuery.fetchNextPage() }}
        empty={
          filtered ? (
            <EmptyState title="No entries match these filters" action={<Button onClick={reset}>Reset filters</Button>} />
          ) : (
            <EmptyState title="No audit entries yet" description="Changes to users, teams, keys and invitations are recorded here." />
          )
        }
        columns={[
          {
            id: "time",
            header: "Time",
            className: "w-48 @3xl:w-64",
            cell: (row) => (
              <span className="tabular-nums">
                {row.timestamp ? formatFull(row.timestamp) : "Not recorded"}
                {row.timestamp ? <span className="hidden text-muted @3xl:inline"> · {formatAgo(row.timestamp)}</span> : null}
              </span>
            ),
          },
          { id: "action", header: "Action", className: "w-56", cell: (row) => <ActionBadge entry={row} /> },
          { id: "actor", header: "Actor", className: "hidden @3xl:table-cell", cell: (row) => <span title={row.actor}>{row.actor}</span> },
          { id: "target", header: "Target", cell: (row) => <Target entry={row} /> },
          { id: "detail", header: "Detail", className: "hidden @4xl:table-cell w-1/6", cell: (row) => <span className="text-muted">{row.detail || "—"}</span> },
        ]}
      />

      <InspectorDrawer
        open={Boolean(entry)}
        onClose={() => update({ entry: undefined })}
        title={entry?.action ?? "Audit entry"}
        subtitle={entry ? formatFull(entry.timestamp) : null}
      >
        <dl className="divide-y divide-border">
          {facts.map(([label, value]) => (
            <div key={label} className="py-2 first:pt-0">
              <dt className="text-meta text-muted">{label}</dt> <dd className="whitespace-pre-wrap break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </InspectorDrawer>
    </div>
  );
}
