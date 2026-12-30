import { useState, type FormEvent, type JSX } from "react";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import { Ban, Check, Eye, Shield, UserCheck, UserPlus, UserX } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge, RoleBadge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { MultiCombobox } from "@/components/ui/combobox";
import { DataTable } from "@/components/ui/data-table";
import { DialogActions, ModalDialog } from "@/components/ui/dialog";
import { Alert, CopyButton, EmptyState, FormError } from "@/components/ui/feedback";
import { Field, Input, SearchInput, Select } from "@/components/ui/input";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { emptyCatalog } from "@/lib/models";
import {
  useCreateInvitationMutation,
  useCreateUserMutation,
  useInvitations,
  useModels,
  useRevokeInvitationMutation,
  useSetUserStatusMutation,
  useSetUserRoleMutation,
  useTeams,
  useUsers,
} from "@/lib/queries";
import { formatExpiry, formatFull, formatTimestamp, plural } from "@/lib/utils";
import type { CreatedInvitation, Invitation, InvitationStatus, User, UserRole } from "@/types";

const route = getRouteApi("/users");

const invitationTone: Record<InvitationStatus, BadgeVariant> = {
  pending: "frost",
  accepted: "success",
  expired: "muted",
  revoked: "muted",
};

function invitationTiming(invitation: Invitation): string {
  switch (invitation.status) {
    case "accepted":
      return `Accepted ${formatTimestamp(invitation.accepted_at)}`;
    case "revoked":
      return "No longer valid";
    case "expired":
      return `Expired ${formatTimestamp(invitation.expires_at)}`;
    case "pending":
      return `Expires ${formatExpiry(invitation.expires_at)}`;
  }
}

function RoleField({ value, onChange }: { value: UserRole; onChange: (role: UserRole) => void }): JSX.Element {
  return (
    <Field label="Global role" hint={value === "admin" ? "Full access to every team, key and user" : "Access through their teams only"}>
      {(field) => (
        <Select {...field} value={value} onChange={(event) => onChange(event.target.value as UserRole)}>
          <option value="member">Member</option>
          <option value="admin">Global admin</option>
        </Select>
      )}
    </Field>
  );
}

function AddUserForm({ onClose }: { onClose: () => void }): JSX.Element {
  const createUser = useCreateUserMutation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const [error, setError] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    try {
      await createUser.mutateAsync({ email: email.trim(), password, role });
      toast("User added", "success");
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <form className="space-y-3" onSubmit={(event) => void submit(event)}>
      <FormError message={error} />
      <Field label="Email">
        {(field) => <Input {...field} type="email" autoFocus autoComplete="off" required placeholder="teammate@example.com" value={email} onChange={(event) => setEmail(event.target.value)} />}
      </Field>
      <Field label="Initial password" hint="At least 8 characters. Share it privately and ask them to change it.">
        {(field) => <Input {...field} type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(event) => setPassword(event.target.value)} />}
      </Field>
      <RoleField value={role} onChange={setRole} />
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={createUser.isPending}>
          {createUser.isPending ? "Adding…" : "Add user"}
        </Button>
      </DialogActions>
    </form>
  );
}

function InviteForm({ onClose, onCreated }: { onClose: () => void; onCreated: (invitation: CreatedInvitation) => void }): JSX.Element {
  const teams = useTeams().data ?? [];
  const catalog = useModels().data ?? emptyCatalog;
  const createInvitation = useCreateInvitationMutation();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [hours, setHours] = useState("72");
  const [error, setError] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError("");
    try {
      onCreated(
        await createInvitation.mutateAsync({ email: email.trim(), role, team_ids: teamIds.map(Number), expires_in_hours: Number(hours) }),
      );
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <form className="space-y-3" onSubmit={(event) => void submit(event)}>
      <FormError message={error} />
      <Field label="Email">
        {(field) => <Input {...field} type="email" autoFocus autoComplete="off" required placeholder="teammate@example.com" value={email} onChange={(event) => setEmail(event.target.value)} />}
      </Field>
      <Field label="Teams" hint="They can create keys in these teams. You can change this later.">
        {(field) => (
          <MultiCombobox
            id={field.id}
            options={teams.map((team) => ({ value: String(team.id), label: team.name, meta: plural(catalog.grants(team.allowed_models).length, "allowed model") }))}
            values={teamIds}
            onChange={setTeamIds}
            placeholder="Select teams"
            emptyText="No team matches"
          />
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <RoleField value={role} onChange={setRole} />
        <Field label="Link expires">
          {(field) => (
            <Select {...field} value={hours} onChange={(event) => setHours(event.target.value)}>
              <option value="24">In 24 hours</option>
              <option value="72">In 3 days</option>
              <option value="168">In 7 days</option>
              <option value="720">In 30 days</option>
            </Select>
          )}
        </Field>
      </div>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={createInvitation.isPending}>
          {createInvitation.isPending ? "Creating…" : "Create invitation"}
        </Button>
      </DialogActions>
    </form>
  );
}

export function InviteUserDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }): JSX.Element {
  const [created, setCreated] = useState<CreatedInvitation | null>(null);
  const close = () => {
    onOpenChange(false);
    setCreated(null);
  };
  const url = created ? window.location.origin + created.invite_path : "";
  return (
    <ModalDialog open={open} onOpenChange={(next) => !next && close()} title={created ? "Copy the invitation link" : "Invite user"} sticky={Boolean(created)}>
      {created ? (
        <div className="space-y-3">
          <Alert tone="warn">This link is shown once. Bloodfrost does not send email, so pass it on yourself.</Alert>
          <code className="block select-all break-all rounded-md border border-border bg-canvas px-3 py-2 font-mono text-table">{url}</code>
          <dl className="space-y-1 text-table">
            {[
              ["Email", created.email],
              ["Role", created.role === "admin" ? "Global admin" : "Member"],
              ["Teams", created.team_names.join(", ") || "None"],
              ["Expires", formatFull(created.expires_at)],
            ].map(([label, value]) => (
              <div key={label} className="flex gap-2">
                <dt className="w-16 shrink-0 text-muted">{label}:</dt> <dd className="min-w-0 break-words">{value}</dd>
              </div>
            ))}
          </dl>
          <DialogActions>
            <Button onClick={close}>Done</Button>
            <CopyButton text={url} label="Invite link" variant="primary">
              Copy link
            </CopyButton>
          </DialogActions>
        </div>
      ) : (
        <InviteForm onClose={close} onCreated={setCreated} />
      )}
    </ModalDialog>
  );
}

export function UsersInvitesPage(): JSX.Element {
  const { user: me, completeSession } = useAuth();
  const search = route.useSearch();
  const navigate = useNavigate();
  const usersQuery = useUsers(true);
  const invitationsQuery = useInvitations(true);
  const teams = useTeams().data ?? [];
  const revokeInvitation = useRevokeInvitationMutation();
  const setUserStatus = useSetUserStatusMutation();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [status, setStatus] = useState<"" | InvitationStatus>("");
  const [revoking, setRevoking] = useState<Invitation | null>(null);
  const setRole = useSetUserRoleMutation();
  const [target, setTarget] = useState<{ user: User; action: "role" | "impersonate" } | null>(null);
  const [switching, setSwitching] = useState(false);
  const roleLabel = (user: User) => user.role === "admin" ? "Demote to Member" : "Promote to Admin";
  const impersonating = target?.action === "impersonate";
  const confirmAction = async () => {
    if (!target) return;
    const { user } = target;
    try {
      if (impersonating) {
        setSwitching(true);
        const identity = await api<User>("/api/auth/impersonate", { method: "POST", body: { user_id: user.id } });
        await completeSession(identity);
        window.location.hash = "#/";
      } else {
        await setRole.mutateAsync({ id: user.id, role: user.role === "admin" ? "member" : "admin" });
        toast(`Updated global role for ${user.email}`, "success");
      }
    } catch (err) {
      toast(err instanceof ApiError && err.code === "last_admin" ? "At least one global admin must remain enabled." : errorMessage(err), "error");
    } finally {
      setTarget(null);
      setSwitching(false);
    }
  };
  const [toggling, setToggling] = useState<User | null>(null);

  const tab = search.tab ?? "users";
  const update = (patch: { q?: string; tab?: "invitations" }) =>
    void navigate({ to: "/users", search: (prev) => ({ ...prev, ...patch }), replace: true });
  const words = (search.q ?? "").trim().toLowerCase();
  const teamNames = (userId: number) =>
    teams.filter((team) => team.members.some((member) => member.user_id === userId)).map((team) => team.name).join(", ");

  const users = usersQuery.data ?? [];
  const shownUsers = users.filter((user) => `${user.email} ${user.role} ${teamNames(user.id)}`.toLowerCase().includes(words));
  const invitations = [...(invitationsQuery.data ?? [])].sort((a, b) => b.created_at - a.created_at);
  const shownInvitations = invitations.filter(
    (item) => (!status || item.status === status) && `${item.email} ${item.team_names.join(" ")}`.toLowerCase().includes(words),
  );
  const reset = () => {
    setStatus("");
    update({ q: undefined });
  };

  const revoke = async () => {
    if (!revoking) return;
    try {
      await revokeInvitation.mutateAsync(revoking.id);
      toast("Invitation revoked", "success");
      setRevoking(null);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };
  const toggleStatus = async () => {
    if (!toggling) return;
    try {
      await setUserStatus.mutateAsync({ userId: toggling.id, disabled: !toggling.disabled });
      toast(`${toggling.email} ${toggling.disabled ? "enabled" : "disabled"}`, "success");
    } catch (err) {
      const last = err instanceof ApiError && err.code === "last_admin";
      toast(last ? "This is the last enabled global admin. Enable or invite another one first." : errorMessage(err), "error");
    }
    setToggling(null);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput
          aria-label="Search users and invitations"
          placeholder="Search email or team"
          value={search.q ?? ""}
          onChange={(event) => update({ q: event.target.value || undefined })}
          className="min-w-48 flex-1 sm:max-w-72"
        />
        <span className="flex-1" />
        <Button onClick={() => setAddOpen(true)}>Add user</Button>
        <Button variant="primary" onClick={() => setInviteOpen(true)}>
          <UserPlus aria-hidden="true" />
          Invite user
        </Button>
      </div>

      <Tabs
        value={tab}
        onValueChange={(next) => update({ tab: next === "invitations" ? next : undefined })}
        items={[
          { value: "users", label: "Users", count: usersQuery.data?.length },
          { value: "invitations", label: "Invitations", count: invitationsQuery.data?.length },
        ]}
        actions={
          tab === "invitations" ? (
            <Select aria-label="Invitation status" value={status} onChange={(event) => setStatus(event.target.value as typeof status)} wrapperClassName="mb-1 w-36">
              <option value="">Any status</option>
              <option value="pending">Pending</option>
              <option value="accepted">Accepted</option>
              <option value="expired">Expired</option>
              <option value="revoked">Revoked</option>
            </Select>
          ) : null
        }
      >
        <TabsContent value="users">
          <DataTable
            label="Users"
            loading={usersQuery.isPending}
            error={usersQuery.error}
            onRetry={() => void usersQuery.refetch()}
            rows={shownUsers}
            rowKey={(user) => user.id}
            rowLabel={(user) => user.email}
            summary={plural(shownUsers.length, "user")}
            empty={<EmptyState title="No users match this search" action={<Button onClick={reset}>Reset search</Button>} />}
            actions={(user) =>
              user.id === me?.id
                ? []
                : [
                    ...(!user.disabled && user.role === "member" ? [{
                      label: "Impersonate", icon: <Eye aria-hidden="true" />, onSelect: () => setTarget({ user, action: "impersonate" }),
                    }] : []),
                    { label: roleLabel(user), icon: <Shield aria-hidden="true" />, onSelect: () => setTarget({ user, action: "role" }) },
                    user.disabled
                      ? { label: "Enable", ariaLabel: `Enable user ${user.email}`, icon: <UserCheck aria-hidden="true" />, onSelect: () => setToggling(user) }
                      : { label: "Disable", ariaLabel: `Disable user ${user.email}`, icon: <UserX aria-hidden="true" />, danger: true, onSelect: () => setToggling(user) },
                  ]
            }
            columns={[
              {
                id: "email",
                header: "Email",
                sort: (user) => user.email,
                cell: (user) => (
                  <span className="font-medium">
                    {user.email}
                    {user.id === me?.id ? <span className="font-normal text-muted"> (you)</span> : null}
                  </span>
                ),
              },
              { id: "role", header: "Global role", className: "w-28", sort: (user) => user.role, cell: (user) => <RoleBadge role={user.role} /> },
              { id: "teams", header: "Teams", className: "hidden @3xl:table-cell w-1/3", sort: (user) => teamNames(user.id), cell: (user) => <span title={teamNames(user.id)}>{teamNames(user.id) || <span className="text-muted">None</span>}</span> },
              {
                id: "status",
                header: "Status",
                className: "w-28",
                sort: (user) => Number(user.disabled),
                cell: (user) =>
                  user.disabled ? <Badge><Ban aria-hidden="true" />Disabled</Badge> : <Badge variant="success"><Check aria-hidden="true" />Active</Badge>,
              },
            ]}
          />
        </TabsContent>
        <TabsContent value="invitations">
          <DataTable
            label="Invitations"
            loading={invitationsQuery.isPending}
            error={invitationsQuery.error}
            onRetry={() => void invitationsQuery.refetch()}
            rows={shownInvitations}
            rowKey={(item) => item.id}
            rowLabel={(item) => `invitation for ${item.email}`}
            summary={plural(shownInvitations.length, "invitation")}
            empty={
              invitations.length ? (
                <EmptyState title="No invitations match these filters" action={<Button onClick={reset}>Reset filters</Button>} />
              ) : (
                <EmptyState title="No invitations yet" description="Invite a teammate and send them the link." action={<Button onClick={() => setInviteOpen(true)}>Invite user</Button>} />
              )
            }
            actions={(item) =>
              item.status === "pending"
                ? [{ label: "Revoke", ariaLabel: `Revoke invitation for ${item.email}`, icon: <Ban aria-hidden="true" />, danger: true, onSelect: () => setRevoking(item) }]
                : []
            }
            columns={[
              { id: "email", header: "Email", sort: (item) => item.email, cell: (item) => <span className="font-medium">{item.email}</span> },
              { id: "status", header: "Status", className: "w-28", sort: (item) => item.status, cell: (item) => <Badge variant={invitationTone[item.status]}>{item.status.charAt(0).toUpperCase() + item.status.slice(1)}</Badge> },
              { id: "timing", header: "Validity", className: "w-44", sort: (item) => item.expires_at, cell: (item) => <span className="text-muted" title={formatFull(item.accepted_at || item.expires_at)}>{invitationTiming(item)}</span> },
              { id: "role", header: "Role", className: "hidden @2xl:table-cell w-24", sort: (item) => item.role, cell: (item) => <RoleBadge role={item.role} /> },
              { id: "teams", header: "Teams", className: "hidden @3xl:table-cell w-1/5", cell: (item) => item.team_names.join(", ") || <span className="text-muted">None</span> },
              { id: "by", header: "Invited by", className: "hidden @4xl:table-cell w-1/5", cell: (item) => <span className="text-muted">{item.created_by}</span> },
            ]}
          />
        </TabsContent>
      </Tabs>

      <InviteUserDialog open={inviteOpen} onOpenChange={setInviteOpen} />
      <ModalDialog open={addOpen} onOpenChange={setAddOpen} title="Add user" description="Creates the account right away, without an invitation.">
        <AddUserForm onClose={() => setAddOpen(false)} />
      </ModalDialog>
      <ConfirmDialog
        open={Boolean(revoking)}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Revoke the invitation for ${revoking?.email ?? "this person"}?`}
        description={`The link stops working immediately. Teams: ${revoking?.team_names.join(", ") || "none"}.`}
        confirmLabel="Revoke invitation"
        danger
        loading={revokeInvitation.isPending}
        onConfirm={() => void revoke()}
      />
      <ConfirmDialog
        open={Boolean(target)}
        onOpenChange={(open) => !open && setTarget(null)}
        title={impersonating ? `Impersonate ${target.user.email}?` : "Change global role?"}
        description={impersonating
          ? "You will use this member’s permissions for up to 30 minutes. Changes are real and the session is audited."
          : target?.user.role === "admin"
            ? `${target.user.email} will lose global administrator access. Team roles stay the same.`
            : `${target?.user.email} will be able to manage all users, teams and keys.`}
        confirmLabel={impersonating ? "Impersonate" : target ? roleLabel(target.user) : "Confirm"}
        loading={switching || setRole.isPending}
        onConfirm={() => void confirmAction()}
      />
      <ConfirmDialog
        open={Boolean(toggling)}
        onOpenChange={(open) => !open && setToggling(null)}
        title={`${toggling?.disabled ? "Enable" : "Disable"} ${toggling?.email ?? "user"}?`}
        description={
          toggling?.disabled
            ? "They can sign in again, and the keys they own start working again."
            : `They can no longer sign in, and the keys they own stop working. Teams: ${toggling ? teamNames(toggling.id) || "none" : "none"}.`
        }
        confirmLabel={toggling?.disabled ? "Enable user" : "Disable user"}
        danger={!toggling?.disabled}
        loading={setUserStatus.isPending}
        onConfirm={() => void toggleStatus()}
      />
    </div>
  );
}
