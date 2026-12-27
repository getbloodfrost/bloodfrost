import { useEffect, useState, type FormEvent } from "react";
import type { JSX } from "react";
import { Copy, Loader2, Search, UserPlus, Users } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MultiCombobox, type ComboboxOption } from "@/components/ui/combobox";
import { ModalDialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  useCreateInvitationMutation,
  useCreateUserMutation,
  useInvitations,
  useRevokeInvitationMutation,
  useSetUserStatusMutation,
  useTeams,
  useUsers,
} from "@/lib/queries";
import { copyText, formatExpiry, formatTimestamp } from "@/lib/utils";
import type {
  CreatedInvitation,
  Invitation,
  InvitationStatus,
  Team,
  User,
  UserRole,
} from "@/types";

function ErrorMessage({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div role="alert" className="rounded-md border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">
      {message}
    </div>
  );
}

function LoadingState({ label }: { label: string }): JSX.Element {
  return (
    <div role="status" className="flex items-center gap-2 py-8 text-sm text-muted">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      {label}
    </div>
  );
}

function RoleBadge({ role }: { role: UserRole }): JSX.Element {
  return <Badge variant={role === "admin" ? "admin" : "member"}>{role === "admin" ? "Admin" : "Member"}</Badge>;
}

function TeamChips({ names }: { names: string[] }): JSX.Element {
  if (!names.length) return <span className="text-sm text-muted">No teams</span>;
  return (
    <div className="flex flex-wrap gap-1.5">
      {names.map((name, index) => (
        <Badge key={`${name}-${index}`} variant="muted">
          {name}
        </Badge>
      ))}
    </div>
  );
}

const statusVariants: Record<InvitationStatus, BadgeVariant> = {
  pending: "warn",
  accepted: "success",
  expired: "muted",
  revoked: "danger",
};

function statusLabel(status: InvitationStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

function teamNamesForUser(teams: Team[], userId: number): string[] {
  return teams
    .filter((team) => team.members.some((member) => member.user_id === userId))
    .map((team) => team.name);
}

function AddUserDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): JSX.Element {
  const createUser = useCreateUserMutation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) {
      setEmail("");
      setPassword("");
      setRole("member");
      setError("");
    }
  }, [open]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (createUser.isPending) return;
    if (!email.trim()) {
      setError("Enter an email address.");
      return;
    }
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    setError("");
    try {
      await createUser.mutateAsync({ email: email.trim(), password, role });
      toast("User added", "success");
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add User"
      description="Create a user account with an initial password."
    >
      <form className="space-y-4" onSubmit={(event) => void submit(event)}>
        <ErrorMessage message={error} />
        <label className="block space-y-1.5 text-sm">
          <span className="text-muted">Email</span>
          <Input
            type="email"
            autoComplete="email"
            placeholder="teammate@example.com"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </label>
        <label className="block space-y-1.5 text-sm">
          <span className="text-muted">Initial password</span>
          <Input
            type="password"
            autoComplete="new-password"
            minLength={8}
            required
            value={password}
            onChange={(event) => setPassword(event.target.value)}
          />
        </label>
        <label className="block space-y-1.5 text-sm">
          <span className="text-muted">Global role</span>
          <Select value={role} onChange={(event) => setRole(event.target.value as UserRole)}>
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </Select>
        </label>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="submit" variant="primary" disabled={createUser.isPending}>
            {createUser.isPending ? "Adding…" : "Add User"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}

export function InviteUserDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}): JSX.Element {
  const teamsQuery = useTeams();
  const createInvitation = useCreateInvitationMutation();
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<UserRole>("member");
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [expiry, setExpiry] = useState(72);
  const [created, setCreated] = useState<CreatedInvitation | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!open) {
      setEmail("");
      setRole("member");
      setTeamIds([]);
      setExpiry(72);
      setCreated(null);
      setError("");
    }
  }, [open]);

  const teamOptions: ComboboxOption[] = (teamsQuery.data ?? []).map((team) => ({
    value: String(team.id),
    label: team.name,
    meta: `${team.allowed_models.length} models`,
  }));
  const inviteUrl = created ? window.location.origin + created.invite_path : "";

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (createInvitation.isPending) return;
    if (!email.trim()) {
      setError("Enter an email address.");
      return;
    }
    setError("");
    try {
      const result = await createInvitation.mutateAsync({
        email: email.trim(),
        role,
        team_ids: teamIds.map((id) => Number(id)),
        expires_in_hours: expiry,
      });
      setCreated(result);
      toast("Invitation created", "success");
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const copyInvite = async () => {
    if (!inviteUrl) return;
    const copied = await copyText(inviteUrl);
    toast(copied ? "Invite link copied" : "Could not copy the invite link", copied ? "success" : "error");
  };

  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title={created ? "Invitation Created" : "Invite User"}
      description={created ? `Invite ${created.email} to join Bloodfrost.` : "Send a secure, expiring invitation to a teammate."}
      wide
    >
      {created ? (
        <div className="space-y-4">
          <div className="flex gap-2 rounded-md border border-success/30 bg-success/10 p-3 text-sm text-success">
            <UserPlus className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>The invitation was created successfully. Share this one-time link with your teammate.</span>
          </div>
          <div className="space-y-1.5">
            <span className="text-sm text-muted">One-time invite link</span>
            <code className="block break-all rounded-md border border-border bg-canvas p-3 font-mono text-sm text-frost">
              {inviteUrl}
            </code>
          </div>
          <Button variant="primary" className="w-full" onClick={() => void copyInvite()}>
            <Copy className="h-4 w-4" aria-hidden="true" />
            Copy Invite Link
          </Button>
          <div className="space-y-3 rounded-md border border-border bg-canvas p-4 text-sm">
            <div className="flex flex-wrap justify-between gap-2">
              <span className="text-muted">Email</span>
              <span>{created.email}</span>
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <span className="text-muted">Role</span>
              <RoleBadge role={created.role} />
            </div>
            <div className="space-y-1.5">
              <span className="text-muted">Teams</span>
              <TeamChips names={created.team_names} />
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <span className="text-muted">Expires</span>
              <span className="tabular-nums">
                {formatTimestamp(created.expires_at)} · {formatExpiry(created.expires_at)}
              </span>
            </div>
          </div>
          <p className="text-xs text-muted">For security, the token and full invite link are shown only once. Copy it now.</p>
          <div className="flex justify-end">
            <Button variant="secondary" onClick={() => onOpenChange(false)}>Done</Button>
          </div>
        </div>
      ) : (
        <form className="space-y-4" onSubmit={(event) => void submit(event)}>
          <ErrorMessage message={error} />
          {teamsQuery.error ? <ErrorMessage message={errorMessage(teamsQuery.error)} /> : null}
          <label className="block space-y-1.5 text-sm">
            <span className="text-muted">Email</span>
            <Input
              type="email"
              autoComplete="email"
              placeholder="teammate@example.com"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="block space-y-1.5 text-sm">
              <span className="text-muted">Global role</span>
              <Select value={role} onChange={(event) => setRole(event.target.value as UserRole)}>
                <option value="member">Member</option>
                <option value="admin">Admin</option>
              </Select>
            </label>
            <label className="block space-y-1.5 text-sm">
              <span className="text-muted">Expiry</span>
              <Select value={String(expiry)} onChange={(event) => setExpiry(Number(event.target.value))}>
                <option value="24">24 hours</option>
                <option value="72">72 hours (default)</option>
                <option value="168">7 days</option>
                <option value="720">30 days</option>
              </Select>
            </label>
          </div>
          <div className="space-y-1.5 text-sm">
            <span className="text-muted">Teams</span>
            <MultiCombobox
              options={teamOptions}
              values={teamIds}
              onChange={setTeamIds}
              placeholder={teamsQuery.isPending ? "Loading teams…" : "Select teams"}
              emptyText={teamsQuery.isPending ? "Loading teams…" : "No teams available"}
            />
            <p className="text-xs text-muted">Choose the teams this teammate can access.</p>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" variant="primary" disabled={createInvitation.isPending || teamsQuery.isPending}>
              {createInvitation.isPending ? "Creating…" : "Create Invitation"}
            </Button>
          </div>
        </form>
      )}
    </ModalDialog>
  );
}

const invitationFilters = [
  { value: "all", label: "All" },
  { value: "pending", label: "Pending" },
  { value: "accepted", label: "Accepted" },
  { value: "expired", label: "Expired" },
  { value: "revoked", label: "Revoked" },
] as const;

export function UsersInvitesPage(): JSX.Element {
  const { user } = useAuth();
  const usersQuery = useUsers(true);
  const invitationsQuery = useInvitations(true);
  const teamsQuery = useTeams();
  const revokeInvitation = useRevokeInvitationMutation();
  const setUserStatus = useSetUserStatusMutation();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [filter, setFilter] = useState<"all" | InvitationStatus>("all");
  const [search, setSearch] = useState("");
  const [revokeTarget, setRevokeTarget] = useState<Invitation | null>(null);
  const [statusTarget, setStatusTarget] = useState<User | null>(null);

  const invitations = invitationsQuery.data ?? [];
  const users = usersQuery.data ?? [];
  const teams = teamsQuery.data ?? [];
  const filteredInvitations = invitations.filter(
    (invitation) => filter === "all" || invitation.status === filter,
  );
  const normalizedSearch = search.trim().toLowerCase();
  const filteredUsers = users.filter((candidate) =>
    `${candidate.email} ${candidate.role}`.toLowerCase().includes(normalizedSearch),
  );

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    try {
      await revokeInvitation.mutateAsync(revokeTarget.id);
      toast("Invitation revoked", "success");
      setRevokeTarget(null);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const confirmStatusChange = async () => {
    if (!statusTarget) return;
    const disabled = !statusTarget.disabled;
    try {
      await setUserStatus.mutateAsync({ userId: statusTarget.id, disabled });
      toast(disabled ? "User disabled" : "User enabled", "success");
      setStatusTarget(null);
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Users & Invitations</h2>
          <p className="mt-1 text-sm text-muted">Manage workspace access, roles, and team membership.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" onClick={() => setAddOpen(true)}>
            <Users className="h-4 w-4" aria-hidden="true" />
            Add User
          </Button>
          <Button variant="primary" onClick={() => setInviteOpen(true)}>
            <UserPlus className="h-4 w-4" aria-hidden="true" />
            Invite User
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Invitations</CardTitle>
          <CardDescription>Review pending, accepted, expired, and revoked invitations.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap gap-2" aria-label="Filter invitations">
            {invitationFilters.map((item) => (
              <Button
                key={item.value}
                size="sm"
                variant={filter === item.value ? "primary" : "ghost"}
                className="rounded-full"
                onClick={() => setFilter(item.value)}
              >
                {item.label}
              </Button>
            ))}
          </div>
          {invitationsQuery.isPending ? (
            <LoadingState label="Loading invitations…" />
          ) : invitationsQuery.error ? (
            <ErrorMessage message={errorMessage(invitationsQuery.error)} />
          ) : filteredInvitations.length === 0 ? (
            <div className="py-10 text-center">
              <UserPlus className="mx-auto mb-3 h-6 w-6 text-muted" aria-hidden="true" />
              <h3 className="font-medium">No invitations in this view</h3>
              <p className="mt-1 text-sm text-muted">Choose another filter or invite a teammate.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="py-3 pr-4 font-medium">Email</th>
                    <th className="py-3 pr-4 font-medium">Role</th>
                    <th className="py-3 pr-4 font-medium">Teams</th>
                    <th className="py-3 pr-4 font-medium">Status</th>
                    <th className="py-3 pr-4 font-medium">Expires / Accepted</th>
                    <th className="py-3 pr-4 font-medium">Created by</th>
                    <th className="py-3 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredInvitations.map((invitation) => (
                    <tr key={invitation.id}>
                      <td className="py-3 pr-4 font-medium">{invitation.email}</td>
                      <td className="py-3 pr-4"><RoleBadge role={invitation.role} /></td>
                      <td className="py-3 pr-4"><TeamChips names={invitation.team_names} /></td>
                      <td className="py-3 pr-4">
                        <Badge variant={statusVariants[invitation.status]}>{statusLabel(invitation.status)}</Badge>
                      </td>
                      <td className="py-3 pr-4 text-muted tabular-nums">
                        {invitation.accepted_at
                          ? `Accepted ${formatTimestamp(invitation.accepted_at)}`
                          : `Expires ${formatTimestamp(invitation.expires_at)} · ${formatExpiry(invitation.expires_at)}`}
                      </td>
                      <td className="py-3 pr-4 text-muted">{invitation.created_by}</td>
                      <td className="py-3">
                        {invitation.status === "pending" ? (
                          <Button variant="ghost" size="sm" className="text-danger" onClick={() => setRevokeTarget(invitation)}>
                            Revoke
                          </Button>
                        ) : (
                          <span className="text-muted">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Users</CardTitle>
          <CardDescription>Manage global roles and account status.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="relative max-w-sm">
            <Search className="absolute left-3 top-3 h-4 w-4 text-muted" aria-hidden="true" />
            <Input
              type="search"
              aria-label="Search users by email or role"
              placeholder="Search email or role"
              className="pl-9"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>
          {usersQuery.isPending ? (
            <LoadingState label="Loading users…" />
          ) : usersQuery.error ? (
            <ErrorMessage message={errorMessage(usersQuery.error)} />
          ) : filteredUsers.length === 0 ? (
            <div className="py-10 text-center">
              <Users className="mx-auto mb-3 h-6 w-6 text-muted" aria-hidden="true" />
              <h3 className="font-medium">{users.length ? "No matching users" : "No users yet"}</h3>
              <p className="mt-1 text-sm text-muted">{users.length ? "Try a different email address or role." : "Add a user to start building your workspace."}</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-border text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="py-3 pr-4 font-medium">Email</th>
                    <th className="py-3 pr-4 font-medium">Global Role</th>
                    <th className="py-3 pr-4 font-medium">Teams</th>
                    <th className="py-3 pr-4 font-medium">Status</th>
                    <th className="py-3 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredUsers.map((candidate) => (
                    <tr key={candidate.id}>
                      <td className="py-3 pr-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{candidate.email}</span>
                          {user?.id === candidate.id ? <Badge variant="info">You</Badge> : null}
                        </div>
                      </td>
                      <td className="py-3 pr-4"><RoleBadge role={candidate.role} /></td>
                      <td className="py-3 pr-4"><TeamChips names={teamNamesForUser(teams, candidate.id)} /></td>
                      <td className="py-3 pr-4">
                        <Badge variant={candidate.disabled ? "danger" : "success"}>
                          {candidate.disabled ? "Disabled" : "Active"}
                        </Badge>
                      </td>
                      <td className="py-3">
                        <Button
                          variant={candidate.disabled ? "secondary" : "ghost"}
                          size="sm"
                          className={candidate.disabled ? "" : "text-danger"}
                          onClick={() => setStatusTarget(candidate)}
                        >
                          {candidate.disabled ? "Enable" : "Disable"}
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <InviteUserDialog open={inviteOpen} onOpenChange={setInviteOpen} />
      <AddUserDialog open={addOpen} onOpenChange={setAddOpen} />
      <ConfirmDialog
        open={revokeTarget !== null}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title="Revoke invitation"
        description={`Revoke the invitation for ${revokeTarget?.email ?? "this user"}? This cannot be undone.`}
        confirmLabel="Revoke"
        danger
        loading={revokeInvitation.isPending}
        onConfirm={confirmRevoke}
      />
      <ConfirmDialog
        open={statusTarget !== null}
        onOpenChange={(open) => {
          if (!open) setStatusTarget(null);
        }}
        title={statusTarget?.disabled ? "Enable user" : "Disable user"}
        description={`${statusTarget?.disabled ? "Enable" : "Disable"} ${statusTarget?.email ?? "this user"}? ${statusTarget?.disabled ? "They will be able to sign in again." : "They will no longer be able to sign in."}`}
        confirmLabel={statusTarget?.disabled ? "Enable" : "Disable"}
        danger={statusTarget ? !statusTarget.disabled : false}
        loading={setUserStatus.isPending}
        onConfirm={confirmStatusChange}
      />
    </div>
  );
}
