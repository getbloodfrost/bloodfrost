import { useEffect, useState, type FormEvent } from "react";
import { Pencil, Plus, Trash2, UserPlus } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { SearchCombobox } from "@/components/ui/combobox";
import { ModalDialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  useCreateTeamMutation,
  useModels,
  useRemoveMemberMutation,
  useSaveMemberMutation,
  useTeams,
  useUpdateTeamMutation,
  useUsers,
} from "@/lib/queries";
import { cn } from "@/lib/utils";
import type { Team, TeamMember, UserRole } from "@/types";

function ModelPicker({
  models,
  selected,
  onChange,
}: {
  models: string[];
  selected: string[];
  onChange: (models: string[]) => void;
}) {
  const [search, setSearch] = useState("");
  const [customModel, setCustomModel] = useState("");
  const allModels = Array.from(new Set([...models, ...selected])).sort();
  const visibleModels = allModels.filter((model) => model.toLowerCase().includes(search.trim().toLowerCase()));

  const toggle = (model: string) => {
    onChange(selected.includes(model) ? selected.filter((item) => item !== model) : [...selected, model]);
  };
  const addCustom = () => {
    const value = customModel.trim();
    if (value && !selected.includes(value)) onChange([...selected, value]);
    setCustomModel("");
  };

  return (
    <div className="space-y-3">
      <Input
        type="search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Filter models"
        aria-label="Filter allowed models"
      />
      <div className="flex max-h-56 flex-wrap gap-2 overflow-y-auto rounded-md border border-border p-3">
        {visibleModels.length > 0 ? (
          visibleModels.map((model) => {
            const isSelected = selected.includes(model);
            return (
              <button
                key={model}
                type="button"
                aria-pressed={isSelected}
                onClick={() => toggle(model)}
                className={cn(
                  "rounded-full border px-3 py-1 font-mono text-xs transition-colors",
                  isSelected
                    ? "border-primary bg-primary/15 text-frost"
                    : "border-control text-muted hover:bg-hover hover:text-foreground",
                )}
              >
                {model}
              </button>
            );
          })
        ) : (
          <span className="text-sm text-muted">No models match this filter.</span>
        )}
      </div>
      <div className="flex gap-2">
        <Input
          value={customModel}
          onChange={(event) => setCustomModel(event.target.value)}
          placeholder="Add a custom model"
          aria-label="Custom model name"
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              addCustom();
            }
          }}
        />
        <Button type="button" variant="secondary" onClick={addCustom} disabled={!customModel.trim()}>
          Add
        </Button>
      </div>
      {selected.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {selected.map((model) => (
            <Badge key={model} variant="info" className="font-mono">
              {model}
            </Badge>
          ))}
        </div>
      )}
    </div>
  );
}

function TeamEditorDialog({
  open,
  onOpenChange,
  team,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  team: Team | null;
}) {
  const modelsQuery = useModels();
  const createTeam = useCreateTeamMutation();
  const updateTeam = useUpdateTeamMutation();
  const [name, setName] = useState("");
  const [selectedModels, setSelectedModels] = useState<string[]>([]);

  useEffect(() => {
    if (open) {
      setName(team?.name ?? "");
      setSelectedModels(team?.allowed_models ?? []);
    }
  }, [open, team]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!name.trim()) return;
    try {
      if (team) {
        await updateTeam.mutateAsync({ id: team.id, name: name.trim(), allowed_models: selectedModels });
      } else {
        await createTeam.mutateAsync({ name: name.trim(), allowed_models: selectedModels });
      }
      onOpenChange(false);
      toast(team ? "Team updated" : "Team created", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title={team ? "Edit Team" : "Create Team"}
      description="Choose the public models this team can access."
      wide
    >
      <form className="space-y-4" onSubmit={(event) => void submit(event)}>
        <label className="block space-y-1 text-sm">
          <span className="text-muted">Team name</span>
          <Input required value={name} onChange={(event) => setName(event.target.value)} placeholder="Engineering" />
        </label>
        <div className="space-y-2">
          <div className="text-sm text-muted">Allowed models</div>
          <ModelPicker
            models={(modelsQuery.data ?? []).map((model) => model.id)}
            selected={selectedModels}
            onChange={setSelectedModels}
          />
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            type="submit"
            variant="primary"
            disabled={!name.trim() || createTeam.isPending || updateTeam.isPending}
          >
            {createTeam.isPending || updateTeam.isPending ? "Saving…" : team ? "Save Team" : "Create Team"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}

function MemberDialog({
  open,
  onOpenChange,
  team,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  team: Team | null;
}) {
  const usersQuery = useUsers(true);
  const saveMember = useSaveMemberMutation();
  const [userId, setUserId] = useState("");
  const [role, setRole] = useState<UserRole>("member");

  useEffect(() => {
    if (open) {
      setUserId("");
      setRole("member");
    }
  }, [open, team]);

  const users = usersQuery.data ?? [];
  const existingIds = new Set(team?.members.map((member) => member.user_id) ?? []);
  const options = users
    .filter((user) => !existingIds.has(user.id) && !user.disabled)
    .map((user) => ({
      value: String(user.id),
      label: user.email,
      meta: `Global ${user.role}`,
    }));

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!team) return;
    const user = users.find((item) => String(item.id) === userId);
    if (!user) return;
    try {
      await saveMember.mutateAsync({ teamId: team.id, userId: user.id, role });
      onOpenChange(false);
      toast("Team member added", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Add Member"
      description={team ? `Add a user to ${team.name}.` : "Add a user to this team."}
    >
      <form className="space-y-4" onSubmit={(event) => void submit(event)}>
        <label className="block space-y-1 text-sm">
          <span className="text-muted">User</span>
          <SearchCombobox
            options={options}
            value={userId}
            onChange={setUserId}
            placeholder="Select a user by email"
            emptyText="No available users"
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="text-muted">Team role</span>
          <Select value={role} onChange={(event) => setRole(event.target.value as UserRole)}>
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </Select>
        </label>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={!userId || saveMember.isPending}>
            {saveMember.isPending ? "Adding…" : "Add Member"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}

interface RemoveTarget {
  team: Team;
  member: TeamMember;
  email: string;
}

export function TeamsPage() {
  const { user, isGlobalAdmin } = useAuth();
  const admin = isGlobalAdmin();
  const teamsQuery = useTeams();
  const usersQuery = useUsers(admin);
  const saveMember = useSaveMemberMutation();
  const removeMember = useRemoveMemberMutation();
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingTeam, setEditingTeam] = useState<Team | null>(null);
  const [memberTeam, setMemberTeam] = useState<Team | null>(null);
  const [removeTarget, setRemoveTarget] = useState<RemoveTarget | null>(null);

  const teams = teamsQuery.data ?? [];
  const users = usersQuery.data ?? [];
  const memberEmail = (member: TeamMember) => {
    const found = users.find((item) => item.id === member.user_id);
    if (found) return found.email;
    return user?.id === member.user_id ? user.email : "Unknown member";
  };

  const toggleRole = async (team: Team, member: TeamMember) => {
    try {
      await saveMember.mutateAsync({
        teamId: team.id,
        userId: member.user_id,
        role: member.role === "admin" ? "member" : "admin",
      });
      toast("Team role updated", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const confirmRemove = async () => {
    if (!removeTarget) return;
    try {
      await removeMember.mutateAsync({ teamId: removeTarget.team.id, userId: removeTarget.member.user_id });
      setRemoveTarget(null);
      toast("Team member removed", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Teams</h2>
          <p className="mt-1 text-sm text-muted">Control model access and membership for each team.</p>
        </div>
        {admin && (
          <Button
            variant="primary"
            onClick={() => {
              setEditingTeam(null);
              setEditorOpen(true);
            }}
          >
            <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
            Create Team
          </Button>
        )}
      </div>
      {teamsQuery.isPending ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted">Loading teams…</CardContent>
        </Card>
      ) : teamsQuery.isError ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-danger">{errorMessage(teamsQuery.error)}</CardContent>
        </Card>
      ) : teams.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted">No teams have been created yet.</CardContent>
        </Card>
      ) : (
        <div className="space-y-5">
          {teams.map((team) => (
            <Card key={team.id}>
              <CardHeader>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <CardTitle>{team.name}</CardTitle>
                      <Badge variant="muted">{team.members.length} members</Badge>
                    </div>
                    <CardDescription className="mt-1">Allowed models and team membership</CardDescription>
                  </div>
                  {admin && (
                    <div className="flex flex-wrap gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => {
                          setEditingTeam(team);
                          setEditorOpen(true);
                        }}
                      >
                        <Pencil className="mr-2 h-4 w-4" aria-hidden="true" />
                        Edit Team
                      </Button>
                      <Button variant="ghost" size="sm" onClick={() => setMemberTeam(team)}>
                        <UserPlus className="mr-2 h-4 w-4" aria-hidden="true" />
                        Add Member
                      </Button>
                    </div>
                  )}
                </div>
              </CardHeader>
              <CardContent className="space-y-5">
                <div className="flex flex-wrap gap-2">
                  {team.allowed_models.length > 0 ? (
                    team.allowed_models.map((model) => (
                      <Badge key={model} variant="info" className="font-mono">
                        {model}
                      </Badge>
                    ))
                  ) : (
                    <span className="text-sm text-muted">No allowed models configured.</span>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[560px] text-left text-sm">
                    <thead className="border-b border-border text-xs uppercase tracking-wide text-muted">
                      <tr>
                        <th className="py-2 pr-4 font-medium">Email</th>
                        <th className="py-2 pr-4 font-medium">Team role</th>
                        {admin && <th className="py-2 font-medium">Actions</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {team.members.length === 0 ? (
                        <tr>
                          <td colSpan={admin ? 3 : 2} className="py-5 text-muted">
                            No members yet.
                          </td>
                        </tr>
                      ) : (
                        team.members.map((member) => {
                          const email = memberEmail(member);
                          return (
                            <tr key={member.user_id}>
                              <td className="py-3 pr-4 text-foreground">{email}</td>
                              <td className="py-3 pr-4">
                                <Badge variant={member.role === "admin" ? "admin" : "member"}>{member.role}</Badge>
                              </td>
                              {admin && (
                                <td className="py-3">
                                  <div className="flex flex-wrap gap-2">
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      disabled={saveMember.isPending}
                                      onClick={() => void toggleRole(team, member)}
                                    >
                                      Toggle Role
                                    </Button>
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className="text-danger"
                                      onClick={() => setRemoveTarget({ team, member, email })}
                                    >
                                      <Trash2 className="mr-1 h-4 w-4" aria-hidden="true" />
                                      Remove
                                    </Button>
                                  </div>
                                </td>
                              )}
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
      {admin && (
        <>
          <TeamEditorDialog open={editorOpen} onOpenChange={setEditorOpen} team={editingTeam} />
          <MemberDialog open={Boolean(memberTeam)} onOpenChange={(open) => !open && setMemberTeam(null)} team={memberTeam} />
        </>
      )}
      <ConfirmDialog
        open={Boolean(removeTarget)}
        onOpenChange={(open) => {
          if (!open) setRemoveTarget(null);
        }}
        title="Remove Team Member"
        description={removeTarget ? `Remove ${removeTarget.email} from ${removeTarget.team.name}?` : ""}
        confirmLabel="Remove Member"
        danger
        loading={removeMember.isPending}
        onConfirm={() => void confirmRemove()}
      />
    </div>
  );
}
