import { useState, type FormEvent, type JSX } from "react";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { Pencil, Plus, RefreshCw, Trash2, UserMinus, UserPlus, Users } from "lucide-react";
import { ModelPicker } from "@/components/ModelPicker";
import { LimitEditor, LimitUsage, limitDrafts, limitPatch, parentChoices, validateLimits } from "@/components/UsageLimits";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Mono, RoleBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SearchCombobox } from "@/components/ui/combobox";
import { DataTable } from "@/components/ui/data-table";
import { DialogActions, ModalDialog } from "@/components/ui/dialog";
import { InspectorDrawer } from "@/components/ui/drawer";
import { EmptyState, Facts, FormError } from "@/components/ui/feedback";
import { Field, Input, SearchInput, Select } from "@/components/ui/input";
import { RowMenu } from "@/components/ui/menu";
import { toast } from "@/components/ui/toast";
import { ApiError, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { emptyCatalog } from "@/lib/models";
import { keyStatus } from "@/lib/metrics";
import {
  useCreateTeamMutation,
  useDeleteTeamMutation,
  useKeys,
  useModels,
  useProviders,
  useRemoveMemberMutation,
  useSaveMemberMutation,
  useTeams,
  useUpdateTeamMutation,
  useUsers,
} from "@/lib/queries";
import { formatCompact, formatNumber, plural } from "@/lib/utils";
import type { Team, TeamMember, UserRole } from "@/types";

const route = getRouteApi("/teams");

const limits = [
  ["max_keys_per_member", "Max active keys per member"],
  ["default_key_max_requests", "Requests per key"],
  ["default_key_max_tokens", "Tokens per key"],
  ["default_key_rpm_limit", "RPM per key"],
] as const;

function TeamForm({ team, onClose, onSaved }: { team: Team | null; onClose: () => void; onSaved: (team: Team) => void }): JSX.Element {
  const teamsQuery = useTeams();
  const teams = teamsQuery.data ?? [];
  const current = teams.find(item => item.id === team?.id);
  const parents = parentChoices(teams, team?.id);
  const hasChildren = !!team && teams.some(item => item.parent_team_id === team.id);
  const [parent, setParent] = useState(team?.parent_team_id ?? 0);
  const [windows, setWindows] = useState(() => limitDrafts(team?.limits));
  const validated = validateLimits(windows).limits;
  const customer = parents.find(item => item.id === parent);
  const invalidParent = !!parent && !customer;
  const [checking, setChecking] = useState(false);
  const catalog = useModels().data ?? emptyCatalog;
  const mcp = useProviders().data?.mcp_servers ?? [];
  const createTeam = useCreateTeamMutation();
  const updateTeam = useUpdateTeamMutation();
  const [name, setName] = useState(team?.name ?? "");
  const [allowed, setAllowed] = useState(team?.members_can_create_keys ?? true);
  const [policy, setPolicy] = useState(() => ({
    max_keys_per_member: team?.max_keys_per_member ?? 0,
    default_key_max_requests: team?.default_key_max_requests ?? 0,
    default_key_max_tokens: team?.default_key_max_tokens ?? 0,
    default_key_rpm_limit: team?.default_key_rpm_limit ?? 0,
  }));
  const [models, setModels] = useState(team?.allowed_models ?? []);
  const selected = catalog.grants(models);
  const [error, setError] = useState("");
  const pending = checking || createTeam.isPending || updateTeam.isPending;
  const options = [...catalog.names, ...(mcp.length ? ["mcp:*", ...mcp.map((server) => `mcp:${server.name}`)] : [])];

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim() || !validated || invalidParent || pending) return;
    const form = event.currentTarget;
    setError("");
    const body = { name: name.trim(), allowed_models: models, members_can_create_keys: allowed, ...policy };
    try {
      let saved: Team;
      if (team) {
        setChecking(true);
        const latest = (await teamsQuery.refetch({ throwOnError: true })).data?.find(item => item.id === team.id);
        if (!form.isConnected) return;
        const changes = limitPatch(team.limits, latest?.limits, validated);
        const parentChanged = parent !== (team.parent_team_id ?? 0);
        // The existing team update also writes the member policy and model list.
        // Check these fields independently of frequently changing usage counters.
        if (!latest || !changes || (parentChanged && team.parent_team_id !== latest.parent_team_id) ||
            latest.name !== team.name || latest.members_can_create_keys !== team.members_can_create_keys ||
            limits.some(([field]) => team[field] !== latest[field]) ||
            JSON.stringify(team.allowed_models) !== JSON.stringify(latest.allowed_models)) {
          setError("Team settings changed. Reopen this team to review them.");
          return;
        }
        saved = await updateTeam.mutateAsync({
          id: team.id, ...body, ...changes, ...(parentChanged ? { parent_team_id: parent } : {}),
        });
      } else {
        saved = await createTeam.mutateAsync({ ...body, parent_team_id: parent, limits: validated });
      }
      toast(team ? "Team updated" : "Team created", "success");
      onSaved(saved);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setChecking(false);
    }
  };

  return (
    <form className="space-y-3" onSubmit={(event) => void submit(event)} aria-busy={pending}>
      <Field label="Team name">
        {(field) => <Input {...field} disabled={pending} autoFocus required maxLength={120} placeholder="Engineering" value={name} onChange={(event) => setName(event.target.value)} />}
      </Field>
      <Field
        label="Parent team"
        hint={hasChildren ? "Move the child teams first. Only one parent level is allowed." : "A top-level team acts as a customer. Its usage limits cover all child teams."}
        error={invalidParent ? "Choose an available parent or detach this team." : undefined}
      >
        {field => (
          <Select {...field} value={parent} disabled={pending || (hasChildren && !parent)} onChange={event => setParent(Number(event.target.value))}>
            <option value={0}>No parent · top-level team</option>
            {invalidParent && <option value={parent} disabled>Unavailable parent</option>}
            {parents.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        )}
      </Field>
      {customer && <LimitUsage scope={customer} title={`Shared customer limits · ${customer.name}`} />}
      <div className="space-y-1">
        <div className="flex items-baseline justify-between">
          <span className="text-table font-medium">Allowed models</span>
          <span className="text-meta text-muted">{selected.length} selected</span>
        </div>
        <ModelPicker label="Allowed models" catalog={catalog} options={options} selected={selected} onChange={setModels} allowCustom disabled={pending} />
        <p className="text-meta text-muted">
          {models.length ? "Keys in this team can never call anything outside this list." : "With nothing selected, keys in this team cannot call any model."}
        </p>
      </div>
      {current && <LimitUsage scope={current} title="Current team limits" />}
      <LimitEditor rows={windows} onChange={setWindows} team disabled={pending} />
      <fieldset className="space-y-2 border-t border-border pt-3" disabled={pending}>
        <legend className="pr-2 text-table font-semibold">Member key policy</legend>
        <label className="flex items-center gap-2 text-table">
          <input type="checkbox" className="size-4 accent-primary" checked={allowed} onChange={(event) => setAllowed(event.target.checked)} />
          Allow member key creation
        </label>
        <div className="grid gap-3 sm:grid-cols-2">
          {limits.map(([key, label]) => (
            <Field key={key} label={label}>
              {(field) => (
                <Input {...field} type="number" min={0} step={1} max={Number.MAX_SAFE_INTEGER} placeholder="Unlimited"
                  value={policy[key] || ""} onChange={(event) => setPolicy({ ...policy, [key]: Number(event.target.value) })} />
              )}
            </Field>
          ))}
        </div>
        <p className="text-meta text-muted">
          Blank or zero means unlimited. New member keys inherit these limits. Members can choose lower limits. Team and global admins are exempt.
        </p>
      </fieldset>
      <FormError message={error} />
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!name.trim() || pending || !validated || invalidParent}>
          {pending ? "Saving…" : team ? "Save team" : "Create team"}
        </Button>
      </DialogActions>
    </form>
  );
}

function AddMemberForm({ team, onClose }: { team: Team; onClose: () => void }): JSX.Element {
  const users = useUsers(true).data ?? [];
  const saveMember = useSaveMemberMutation();
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const [error, setError] = useState("");
  const options = users
    .filter((user) => !user.disabled && !team.members.some((member) => member.user_id === user.id))
    .map((user) => ({ value: String(user.id), label: user.email }));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!userId) return;
    setError("");
    try {
      await saveMember.mutateAsync({ teamId: team.id, userId: Number(userId), role });
      toast("Member added", "success");
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <form className="space-y-3" onSubmit={(event) => void submit(event)}>
      <FormError message={error} />
      <Field label="User">
        {(field) => (
          <SearchCombobox id={field.id} options={options} value={userId} onChange={setUserId} placeholder="Search by email" emptyText="Everyone is already on this team" />
        )}
      </Field>
      <Field label="Team role" hint={role === "admin" ? "Can see and manage every key in this team" : "Can manage their own keys under the team policy"}>
        {(field) => (
          <Select {...field} value={role} onChange={(event) => setRole(event.target.value as UserRole)}>
            <option value="member">Member</option>
            <option value="admin">Team admin</option>
          </Select>
        )}
      </Field>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!userId || saveMember.isPending}>
          {saveMember.isPending ? "Adding…" : "Add member"}
        </Button>
      </DialogActions>
    </form>
  );
}

export function TeamsPage(): JSX.Element {
  const { user, isGlobalAdmin } = useAuth();
  const admin = isGlobalAdmin();
  const search = route.useSearch();
  const navigate = useNavigate();
  const teamsQuery = useTeams();
  const catalog = useModels().data ?? emptyCatalog;
  const keys = useKeys().data ?? [];
  const users = useUsers(admin).data ?? [];
  const saveMember = useSaveMemberMutation();
  const deleteTeam = useDeleteTeamMutation();
  const [deleting, setDeleting] = useState<Team | null>(null);
  const removeMember = useRemoveMemberMutation();
  const [editing, setEditing] = useState<Team | null>(null);
  const [addingTo, setAddingTo] = useState<Team | null>(null);
  const [removing, setRemoving] = useState<{ team: Team; member: TeamMember } | null>(null);

  const update = (patch: { q?: string; team?: number; create?: true }) =>
    void navigate({ to: "/teams", search: (prev) => ({ ...prev, ...patch }), replace: true });

  const teams = teamsQuery.data ?? [];
  const open = teams.find((team) => team.id === search.team);
  const parent = admin && open?.parent_team_id ? teams.find(team => team.id === open.parent_team_id) : undefined;
  const children = admin && open ? teams.filter(team => team.parent_team_id === open.id) : [];
  const myRole = (team: Team) => team.members.find((member) => member.user_id === user?.id)?.role;
  // The gateway hides teammates from plain members, so only wider roles get a count.
  const seesMembers = (team: Team) => admin || myRole(team) === "admin";
  const email = (member: TeamMember) =>
    member.user_id === user?.id ? user.email : (users.find((item) => item.id === member.user_id)?.email ?? `User #${member.user_id}`);
  const usage = (team: Team) => {
    const own = keys.filter((key) => key.team_id === team.id);
    return {
      keys: own.length,
      active: own.filter((key) => keyStatus(key) === "active").length,
      requests: own.reduce((sum, key) => sum + key.requests, 0),
      tokens: own.reduce((sum, key) => sum + key.total_tokens, 0),
    };
  };
  const membership = (team: Team) =>
    seesMembers(team) ? plural(team.members.length, "member") : <span className="text-muted">Member</span>;

  const words = (search.q ?? "").trim().toLowerCase();
  const rows = teams.filter((team) => {
    const models = catalog.grants(team.allowed_models).flatMap((name) => [name, ...(catalog.aliases.get(name) ?? [])]);
    return `${team.name} ${models.join(" ")}`.toLowerCase().includes(words);
  });

  const setRole = async (team: Team, member: TeamMember) => {
    const role = member.role === "admin" ? "member" : "admin";
    try {
      await saveMember.mutateAsync({ teamId: team.id, userId: member.user_id, role });
      toast(`${email(member)} is now a ${role === "admin" ? "team admin" : "member"}`, "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };
  const remove = async () => {
    if (!removing) return;
    try {
      await removeMember.mutateAsync({ teamId: removing.team.id, userId: removing.member.user_id });
      toast("Member removed", "success");
      setRemoving(null);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const destroy = async () => {
    if (!deleting) return;
    try {
      await deleteTeam.mutateAsync(deleting.id);
      if (search.team === deleting.id) update({ team: undefined });
      toast("Team deleted", "success");
    } catch (err) {
      toast(err instanceof ApiError && err.code === "team_has_active_keys"
        ? "Revoke all active keys before deleting this team." : errorMessage(err), "error");
    } finally {
      setDeleting(null);
    }
  };

  const openUsage = open ? usage(open) : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          aria-label="Search teams"
          placeholder="Search teams or models"
          value={search.q ?? ""}
          onChange={(event) => update({ q: event.target.value || undefined })}
          className="min-w-48 flex-1 sm:max-w-72"
        />
        <span className="flex-1" />
        {admin ? (
          <Button variant="primary" onClick={() => update({ create: true })}>
            <Plus aria-hidden="true" />
            Create team
          </Button>
        ) : null}
      </div>

      <DataTable
        label="Teams"
        loading={teamsQuery.isPending}
        error={teamsQuery.error}
        onRetry={() => void teamsQuery.refetch()}
        rows={rows}
        rowKey={(team) => team.id}
        rowLabel={(team) => `team ${team.name}`}
        selected={search.team}
        onRowClick={(team) => update({ team: team.id })}
        summary={plural(rows.length, "team")}
        actions={
          admin
            ? (team) => [
                { label: "View details", ariaLabel: `View details of team ${team.name}`, icon: <Users aria-hidden="true" />, onSelect: () => update({ team: team.id }) },
                { label: "Edit", ariaLabel: `Edit team ${team.name}`, icon: <Pencil aria-hidden="true" />, onSelect: () => setEditing(team) },
                { label: "Add member", ariaLabel: `Add member to team ${team.name}`, icon: <UserPlus aria-hidden="true" />, onSelect: () => setAddingTo(team) },
                { label: "Delete team", ariaLabel: `Delete team ${team.name}`, icon: <Trash2 aria-hidden="true" />, danger: true, onSelect: () => setDeleting(team) },
              ]
            : undefined
        }
        empty={
          teams.length ? (
            <EmptyState title="No teams match this search" action={<Button onClick={() => update({ q: undefined })}>Reset search</Button>} />
          ) : admin ? (
            <EmptyState
              title="No teams yet"
              description="A team groups people and keys, and decides which models they may call."
              action={<Button onClick={() => update({ create: true })}>Create your first team</Button>}
            />
          ) : (
            <EmptyState title="You are not on a team yet" description="Ask a global administrator to add you to one." />
          )
        }
        columns={[
          { id: "name", header: "Name", sort: (team) => team.name.toLowerCase(), cell: (team) => <span className="font-medium">{team.name}</span> },
          { id: "members", header: "Members", className: "w-32", sort: (team) => (seesMembers(team) ? team.members.length : 0), cell: membership },
          {
            id: "models",
            header: "Allowed models",
            className: "hidden @3xl:table-cell w-1/4",
            cell: (team) => {
              const models = catalog.grants(team.allowed_models);
              return models.length ? (
                <span title={models.join(", ")}>
                  <Mono>{models.slice(0, 2).join(", ")}</Mono>
                  {models.length > 2 ? <span className="text-muted"> +{models.length - 2}</span> : null}
                </span>
              ) : (
                <span className="text-warning">None, all calls blocked</span>
              );
            },
          },
          { id: "keys", header: admin ? "Active keys" : "Visible keys", numeric: true, className: "w-28", sort: (team) => usage(team).active, cell: (team) => formatNumber(usage(team).active) },
          { id: "requests", header: "Requests", numeric: true, className: "hidden @4xl:table-cell w-24", sort: (team) => usage(team).requests, cell: (team) => formatCompact(usage(team).requests) },
          { id: "tokens", header: "Tokens", numeric: true, className: "w-24", sort: (team) => usage(team).tokens, cell: (team) => formatCompact(usage(team).tokens) },
        ]}
      />

      <InspectorDrawer
        open={Boolean(open)}
        onClose={() => update({ team: undefined })}
        title={open?.name ?? "Team"}
        subtitle={open ? membership(open) : null}
        actions={
          admin && open ? (
            <Button size="sm" onClick={() => setEditing(open)}>
              <Pencil aria-hidden="true" />
              Edit
            </Button>
          ) : null
        }
      >
        {open && openUsage ? (
          <div className="space-y-5">
            <Facts
              items={[
                { label: "Requests", value: formatNumber(openUsage.requests), mono: true },
                { label: "Tokens", value: formatNumber(openUsage.tokens), mono: true },
                { label: seesMembers(open) ? "Active keys" : "Your active keys", value: `${openUsage.active} of ${openUsage.keys}`, mono: true },
                { label: "Your role", value: myRole(open) === "admin" ? "Team admin" : myRole(open) ? "Member" : "Not a member" },
              ]}
            />
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-table">
              <Link to="/keys" search={{ team_id: open.id }} className="text-frost hover:underline">View keys</Link>
              <Link to="/logs" search={{ team_id: open.id }} className="text-frost hover:underline">View requests</Link>
              <Link to="/analytics" search={{ team_id: open.id }} className="text-frost hover:underline">View analytics</Link>
            </div>
            {parent && (
              <p className="text-table [overflow-wrap:anywhere]">
                Parent team · <Link to="/teams" search={{ team: parent.id }} className="text-frost hover:underline">{parent.name}</Link>
              </p>
            )}
            {children.length > 0 && (
              <section>
                <h3 className="text-table font-semibold">Child teams</h3>
                <p className="text-meta text-muted">These teams share this customer's usage limits.</p>
                <ul className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-table">
                  {children.map(child => (
                    <li key={child.id} className="min-w-0 [overflow-wrap:anywhere]">
                      <Link to="/teams" search={{ team: child.id }} className="text-frost hover:underline">{child.name}</Link>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            <LimitUsage scope={open} title="Team usage limits" />
            {parent && <LimitUsage scope={parent} title={`Shared customer limits · ${parent.name}`} />}
            {admin && (open.limits?.length || parent?.limits?.length) ? (
              <Button size="sm" disabled={teamsQuery.isFetching} onClick={() => void teamsQuery.refetch()}>
                <RefreshCw aria-hidden="true" />
                {teamsQuery.isFetching ? "Refreshing…" : "Refresh usage"}
              </Button>
            ) : null}
            <section>
              <h3 className="mb-1.5 text-table font-semibold">Allowed models</h3>
              {open.allowed_models.length ? (
                <ul className="flex flex-wrap gap-1.5">
                  {catalog.grants(open.allowed_models).map((model) => (
                    <li key={model} className="rounded border border-border bg-canvas px-1.5 py-0.5"><Mono>{model}</Mono></li>
                  ))}
                </ul>
              ) : (
                <p className="text-table text-warning">None. Every call from this team is blocked.</p>
              )}
            </section>
            <section>
              <div className="mb-1.5 flex items-center justify-between">
                <h3 className="text-table font-semibold">Members</h3>
                {admin ? (
                  <Button size="sm" onClick={() => setAddingTo(open)}>
                    <UserPlus aria-hidden="true" />
                    Add member
                  </Button>
                ) : null}
              </div>
              {open.members.length ? (
                <ul className="divide-y divide-border rounded-md border border-border">
                  {open.members.map((member) => (
                    <li key={member.user_id} className="flex min-h-10 items-center gap-2 px-3">
                      <span className="min-w-0 flex-1 truncate">{email(member)}</span>
                      {member.user_id === user?.id ? <span className="text-meta text-muted">You</span> : null}
                      <RoleBadge role={member.role} />
                      {admin ? (
                        <RowMenu
                          label={`Actions for ${email(member)}`}
                          actions={[
                            {
                              label: member.role === "admin" ? "Demote to Member" : "Make Team Admin",
                              icon: <Users aria-hidden="true" />,
                              disabled: saveMember.isPending,
                              onSelect: () => void setRole(open, member),
                            },
                            {
                              label: "Remove from team",
                              ariaLabel: `Remove ${email(member)} from ${open.name}`,
                              icon: <UserMinus aria-hidden="true" />,
                              danger: true,
                              onSelect: () => setRemoving({ team: open, member }),
                            },
                          ]}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-table text-muted">No members yet.</p>
              )}
              {seesMembers(open) ? null : <p className="mt-1.5 text-meta text-muted">Only team admins can see other members.</p>}
            </section>
          </div>
        ) : null}
      </InspectorDrawer>

      {admin ? (
        <>
          <ModalDialog
            open={Boolean(search.create) || Boolean(editing)}
            onOpenChange={(next) => {
              if (next) return;
              setEditing(null);
              if (search.create) update({ create: undefined });
            }}
            title={editing ? `Edit ${editing.name}` : "Create team"}
          >
            <TeamForm
              key={editing?.id ?? "new"}
              team={editing}
              onClose={() => (editing ? setEditing(null) : update({ create: undefined }))}
              onSaved={(team) => (editing ? setEditing(null) : update({ create: undefined, team: team.id }))}
            />
          </ModalDialog>
          <ModalDialog open={Boolean(addingTo)} onOpenChange={(next) => !next && setAddingTo(null)} title={`Add a member to ${addingTo?.name ?? "team"}`}>
            {addingTo ? <AddMemberForm team={addingTo} onClose={() => setAddingTo(null)} /> : null}
          </ModalDialog>
        </>
      ) : null}
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(next) => !next && setDeleting(null)}
        title={`Delete ${deleting?.name ?? "team"}?`}
        description="This removes the team, its memberships and its links to pending invitations. You cannot undo this."
        confirmLabel="Delete team"
        danger
        loading={deleteTeam.isPending}
        onConfirm={() => void destroy()}
      />
      <ConfirmDialog
        open={Boolean(removing)}
        onOpenChange={(next) => !next && setRemoving(null)}
        title={`Remove ${removing ? email(removing.member) : "member"}?`}
        description={`Keys they own in ${removing?.team.name ?? "this team"} stop working until they are added back.`}
        confirmLabel="Remove member"
        danger
        loading={removeMember.isPending}
        onConfirm={() => void remove()}
      />
    </div>
  );
}
