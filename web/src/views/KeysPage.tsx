import { useState, type JSX } from "react";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { Ban, Copy, FileText, Pencil, Plus, RotateCw } from "lucide-react";
import { CreateKeyDialog, EditKeyDrawer, memberPolicy, SecretRevealDialog } from "@/components/KeyForms";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { KeyStatusBadge, Mono } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type Column } from "@/components/ui/data-table";
import { copyWithToast, EmptyState, Quota } from "@/components/ui/feedback";
import { SearchInput, Select } from "@/components/ui/input";
import { Segmented } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { keyStatus } from "@/lib/metrics";
import { emptyCatalog } from "@/lib/models";
import { useKeys, useModels, useRevokeKeyMutation, useRotateKeyMutation, useTeams, useUsers } from "@/lib/queries";
import { cn, formatAgo, formatExpiry, formatFull, plural } from "@/lib/utils";
import type { KeysSearch } from "@/router";
import type { KeySecretResponse, VirtualKey } from "@/types";

const route = getRouteApi("/keys");

export function KeysPage(): JSX.Element {
  const { user, isGlobalAdmin } = useAuth();
  const admin = isGlobalAdmin();
  const search = route.useSearch();
  const navigate = useNavigate();
  const keysQuery = useKeys({ live: true });
  const catalog = useModels().data ?? emptyCatalog;
  const teams = useTeams().data ?? [];
  const creationDisabled = teams.length > 0 && teams.every((team) =>
    memberPolicy(team, admin, user?.id) && !team.members_can_create_keys);
  const users = useUsers(admin).data ?? [];
  const rotateKey = useRotateKeyMutation();
  const revokeKey = useRevokeKeyMutation();
  const [secret, setSecret] = useState<KeySecretResponse | null>(null);
  const [rotateTarget, setRotateTarget] = useState<VirtualKey | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<VirtualKey | null>(null);

  const update = (patch: Partial<KeysSearch>) =>
    void navigate({ to: "/keys", search: { ...search, ...patch }, replace: true });

  const keys = keysQuery.data ?? [];
  const team = (id: number) => teams.find((item) => item.id === id);
  const teamName = (key: VirtualKey) => team(key.team_id)?.name ?? `#${key.team_id}`;
  const owner = (key: VirtualKey) => {
    if (!key.owner_user_id) return "Shared";
    if (key.owner_user_id === user?.id) return "You";
    return users.find((item) => item.id === key.owner_user_id)?.email ?? `User #${key.owner_user_id}`;
  };
  const showOwner = admin || keys.some((key) => key.owner_user_id !== user?.id);

  const words = (search.q ?? "").trim().toLowerCase();
  const rows = keys.filter(
    (key) =>
      (!search.status || keyStatus(key) === search.status) &&
      (!search.team_id || key.team_id === search.team_id) &&
      `${key.name} ${key.key_prefix} ${teamName(key)} ${owner(key)}`.toLowerCase().includes(words),
  );
  const filtered = Boolean(search.q || search.status || search.team_id);

  const rotate = async () => {
    if (!rotateTarget) return;
    try {
      const result = await rotateKey.mutateAsync(rotateTarget.id);
      setRotateTarget(null);
      setSecret(result);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };
  const revoke = async () => {
    if (!revokeTarget) return;
    try {
      await revokeKey.mutateAsync(revokeTarget.id);
      toast(`${revokeTarget.name} revoked`, "success");
      setRevokeTarget(null);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const columns: Array<Column<VirtualKey>> = [
    {
      id: "name",
      header: "Name",
      sort: (key) => key.name.toLowerCase(),
      cell: (key) => (
        <span className="flex min-w-0 flex-col items-start @6xl:flex-row @6xl:items-center @6xl:gap-2">
          <span title={key.name} className={cn("max-w-full truncate font-medium", key.revoked && "text-muted")}>{key.name}</span>
          {key.key_prefix ? <Mono className="shrink-0 rounded bg-hover px-1 text-muted">{key.key_prefix}</Mono> : null}
        </span>
      ),
    },
    { id: "team", header: "Team", className: "hidden @min-[52rem]:table-cell w-28", sort: teamName, cell: teamName },
    ...(showOwner ? [{ id: "owner", header: "Owner", className: "hidden @min-[100rem]:table-cell w-36", sort: owner, cell: (key: VirtualKey) => <span className="text-muted" title={owner(key)}>{owner(key)}</span> }] : []),
    {
      id: "models",
      header: "Models",
      className: "hidden @min-[86rem]:table-cell w-40",
      cell: (key) => {
        const models = catalog.grants(key.allowed_models);
        return models.length ? (
          <span title={models.join(", ")}>
            <Mono>{models[0]}</Mono>
            {models.length > 1 ? <span className="text-muted"> +{models.length - 1}</span> : null}
          </span>
        ) : (
          <span className="text-muted">Inherits team</span>
        );
      },
    },
    { id: "requests", header: "Requests", className: "w-42", sort: (key) => key.requests, cell: (key) => <Quota used={key.requests} cap={key.max_requests} unit="requests" /> },
    { id: "tokens", header: "Tokens", className: "hidden @min-[46rem]:table-cell w-42", sort: (key) => key.total_tokens, cell: (key) => <Quota used={key.total_tokens} cap={key.max_tokens} unit="tokens" /> },
    {
      id: "rpm",
      header: "RPM",
      className: "hidden @5xl:table-cell w-24",
      sort: (key) => key.rpm_limit,
      cell: (key) =>
        key.rpm_limit ? (
          <span className={cn("font-mono tabular-nums", key.rpm_used >= key.rpm_limit && "text-danger")}>
            {key.rpm_used} / {key.rpm_limit}
          </span>
        ) : (
          <span className="text-muted">Unlimited</span>
        ),
    },
    {
      id: "used",
      header: "Last used",
      className: "hidden @6xl:table-cell w-24",
      sort: (key) => key.last_used_at,
      cell: (key) => <span className="text-muted" title={key.last_used_at ? formatFull(key.last_used_at) : undefined}>{formatAgo(key.last_used_at, "Never")}</span>,
    },
    {
      id: "expiry",
      header: "Expires",
      className: "hidden @min-[100rem]:table-cell w-20",
      sort: (key) => key.expires_at || Number.MAX_SAFE_INTEGER,
      cell: (key) => <span className="text-muted" title={key.expires_at ? formatFull(key.expires_at) : undefined}>{key.revoked ? "—" : formatExpiry(key.expires_at)}</span>,
    },
    { id: "status", header: "Status", className: "w-24", sort: keyStatus, cell: (key) => <KeyStatusBadge status={keyStatus(key)} /> },
  ];

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          aria-label="Search virtual keys"
          placeholder={admin ? "Search name, bfrost_ prefix, owner" : "Search name, bfrost_ prefix"}
          value={search.q ?? ""}
          onChange={(event) => update({ q: event.target.value || undefined })}
          className="min-w-48 flex-1 sm:max-w-72"
        />
        <Segmented
          label="Key status"
          value={search.status ?? "all"}
          options={[
            { value: "all", label: "All" },
            { value: "active", label: "Active" },
            { value: "expired", label: "Expired" },
            { value: "revoked", label: "Revoked" },
          ]}
          onChange={(status) => update({ status: status === "all" ? undefined : status })}
        />
        {teams.length > 1 ? (
          <Select
            aria-label="Team"
            value={search.team_id ?? ""}
            onChange={(event) => update({ team_id: event.target.value ? Number(event.target.value) : undefined })}
            wrapperClassName="w-36"
          >
            <option value="">Any team</option>
            {teams.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </Select>
        ) : null}
        <span className="flex-1" />
        <Button variant="primary" disabled={creationDisabled} onClick={() => update({ create: true })}>
          <Plus aria-hidden="true" />
          Create key
        </Button>
      </div>

      {creationDisabled && <p className="text-table text-muted">Your teams have disabled member key creation. Ask a team admin for help.</p>}

      <DataTable
        label="Virtual keys"
        columns={columns}
        rows={rows}
        rowKey={(key) => key.id}
        rowLabel={(key) => `key ${key.name}`}
        selected={search.key}
        onRowClick={(key) => update({ key: key.id })}
        loading={keysQuery.isPending}
        error={keysQuery.error}
        onRetry={() => void keysQuery.refetch()}
        summary={filtered ? `${rows.length} of ${plural(keys.length, "key")}` : plural(keys.length, "key")}
        actions={(key) => [
          { label: "Edit", ariaLabel: `Edit key ${key.name}`, icon: <Pencil aria-hidden="true" />, onSelect: () => update({ key: key.id }) },
          { label: "View requests", ariaLabel: `View requests for key ${key.name}`, icon: <FileText aria-hidden="true" />, onSelect: () => void navigate({ to: "/logs", search: { key_id: key.id } }) },
          ...(key.key_prefix
            ? [{ label: "Copy prefix", ariaLabel: `Copy prefix of key ${key.name}`, icon: <Copy aria-hidden="true" />, onSelect: () => void copyWithToast(key.key_prefix, "Prefix") }]
            : []),
          { label: "Rotate", ariaLabel: `Rotate key ${key.name}`, icon: <RotateCw aria-hidden="true" />, disabled: key.revoked, onSelect: () => setRotateTarget(key) },
          { label: "Revoke", ariaLabel: `Revoke key ${key.name}`, icon: <Ban aria-hidden="true" />, danger: true, disabled: key.revoked, onSelect: () => setRevokeTarget(key) },
        ]}
        empty={
          filtered ? (
            <EmptyState
              title="No keys match these filters"
              action={<Button onClick={() => update({ q: undefined, status: undefined, team_id: undefined })}>Reset filters</Button>}
            />
          ) : (
            <EmptyState
              title="No virtual keys yet"
              description="A key lets an application call the models its team allows, within limits you set."
              action={creationDisabled ? undefined : <Button onClick={() => update({ create: true })}>Create your first key</Button>}
            />
          )
        }
      />

      <EditKeyDrawer apiKey={keys.find((key) => key.id === search.key)} onClose={() => update({ key: undefined })} />
      <CreateKeyDialog open={Boolean(search.create)} onOpenChange={(open) => update({ create: open || undefined })} onCreated={setSecret} />
      <SecretRevealDialog secret={secret} onClose={() => setSecret(null)} />
      <ConfirmDialog
        open={Boolean(rotateTarget)}
        onOpenChange={(open) => !open && setRotateTarget(null)}
        title={`Rotate ${rotateTarget?.name ?? "key"}?`}
        description="A new secret is issued and the current one stops working immediately. Limits and usage stay the same."
        confirmLabel="Rotate key"
        loading={rotateKey.isPending}
        onConfirm={() => void rotate()}
      />
      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => !open && setRevokeTarget(null)}
        title={`Revoke ${revokeTarget?.name ?? "key"}?`}
        description="Every request that uses this key will be rejected. This cannot be undone."
        confirmLabel="Revoke key"
        danger
        loading={revokeKey.isPending}
        onConfirm={() => void revoke()}
      />
    </div>
  );
}
