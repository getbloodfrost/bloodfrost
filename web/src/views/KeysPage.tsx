import { useEffect, useState, type FormEvent } from "react";
import { Copy, Plus, RotateCw, ShieldAlert, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { SearchCombobox } from "@/components/ui/combobox";
import { ModalDialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import {
  useCreateKeyMutation,
  useKeys,
  useModels,
  useRevokeKeyMutation,
  useRotateKeyMutation,
  useTeams,
  useUsers,
} from "@/lib/queries";
import { copyText, formatNumber } from "@/lib/utils";
import type { KeySecretResponse, VirtualKey } from "@/types";

function numericValue(value: string): number {
  return Math.max(0, Math.floor(Number(value) || 0));
}

function capLabel(value: number): string {
  return value > 0 ? formatNumber(value) : "Unlimited";
}

function ProgressBar({ value, cap }: { value: number; cap: number }) {
  const percent = cap > 0 ? Math.min(100, Math.max(0, (value / cap) * 100)) : 0;
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-hover" aria-hidden="true">
      <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
    </div>
  );
}

export function CreateKeyDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (result: KeySecretResponse) => void;
}) {
  const teamsQuery = useTeams();
  const createKey = useCreateKeyMutation();
  const [teamId, setTeamId] = useState("");
  const [name, setName] = useState("");
  const [maxRequests, setMaxRequests] = useState("0");
  const [maxTokens, setMaxTokens] = useState("0");
  const [rpmLimit, setRpmLimit] = useState("0");

  useEffect(() => {
    if (open) {
      setTeamId("");
      setName("");
      setMaxRequests("0");
      setMaxTokens("0");
      setRpmLimit("0");
    }
  }, [open]);

  const teams = teamsQuery.data ?? [];
  const options = teams.map((team) => ({
    value: String(team.id),
    label: team.name,
    meta: team.allowed_models.length > 0 ? team.allowed_models.join(" · ") : "No allowed models",
  }));

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!teamId || !name.trim()) return;
    try {
      const result = await createKey.mutateAsync({
        team_id: Number(teamId),
        name: name.trim(),
        max_requests: numericValue(maxRequests),
        max_tokens: numericValue(maxTokens),
        rpm_limit: numericValue(rpmLimit),
      });
      onOpenChange(false);
      onCreated(result);
      toast("Virtual key created", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Create Virtual Key"
      description="Create a scoped credential for a team. Zero means unlimited."
    >
      <form className="space-y-4" onSubmit={(event) => void submit(event)}>
        <label className="block space-y-1 text-sm">
          <span className="text-muted">Team</span>
          <SearchCombobox
            options={options}
            value={teamId}
            onChange={setTeamId}
            placeholder="Select a team"
            emptyText="No teams available"
          />
        </label>
        <label className="block space-y-1 text-sm">
          <span className="text-muted">Key name</span>
          <Input
            required
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Production gateway"
          />
        </label>
        <div className="grid gap-4 sm:grid-cols-3">
          <label className="block space-y-1 text-sm">
            <span className="text-muted">Max requests</span>
            <Input
              type="number"
              min="0"
              step="1"
              value={maxRequests}
              onChange={(event) => setMaxRequests(event.target.value)}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-muted">Max tokens</span>
            <Input
              type="number"
              min="0"
              step="1"
              value={maxTokens}
              onChange={(event) => setMaxTokens(event.target.value)}
            />
          </label>
          <label className="block space-y-1 text-sm">
            <span className="text-muted">RPM limit</span>
            <Input
              type="number"
              min="0"
              step="1"
              value={rpmLimit}
              onChange={(event) => setRpmLimit(event.target.value)}
            />
          </label>
        </div>
        <p className="text-xs text-muted">Set any budget or rate limit to 0 for unlimited usage.</p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" variant="primary" disabled={createKey.isPending || !teamId || !name.trim()}>
            {createKey.isPending ? "Creating…" : "Create Key"}
          </Button>
        </div>
      </form>
    </ModalDialog>
  );
}

export function SecretRevealDialog({ secret, onClose }: { secret: KeySecretResponse | null; onClose: () => void }) {
  const teamsQuery = useTeams();
  const modelsQuery = useModels();
  const [activeTab, setActiveTab] = useState("curl");

  if (!secret) return null;

  const team = (teamsQuery.data ?? []).find((item) => item.id === secret.team_id);
  const model = team?.allowed_models[0] ?? modelsQuery.data?.[0]?.id ?? "default-model";
  const baseUrl = window.location.origin + "/v1";
  const snippets = [
    {
      value: "curl",
      label: "cURL",
      code: `curl -X POST "${baseUrl}/chat/completions"\n  -H "Authorization: Bearer ${secret.key}"\n  -H "Content-Type: application/json"\n  -d '{\n    "model": "${model}",\n    "messages": [{"role": "user", "content": "Hello"}]\n  }'`,
    },
    {
      value: "python",
      label: "OpenAI Python",
      code: `from openai import OpenAI\n\nclient = OpenAI(base_url="${baseUrl}", api_key="${secret.key}")\nresponse = client.chat.completions.create(\n    model="${model}",\n    messages=[{"role": "user", "content": "Hello"}],\n)\nprint(response.choices[0].message.content)`,
    },
    {
      value: "javascript",
      label: "OpenAI JS/TS",
      code: `import OpenAI from "openai";\n\nconst client = new OpenAI({ baseURL: "${baseUrl}", apiKey: "${secret.key}" });\nconst response = await client.chat.completions.create({\n  model: "${model}",\n  messages: [{ role: "user", content: "Hello" }],\n});\nconsole.log(response.choices[0].message.content);`,
    },
    {
      value: "fx",
      label: "fx Config",
      code: JSON.stringify({ baseUrl, apiKey: secret.key, model }, null, 2),
    },
  ];
  const activeSnippet = snippets.find((snippet) => snippet.value === activeTab) ?? snippets[0];

  const copy = async (value: string, label: string) => {
    const copied = await copyText(value);
    toast(copied ? `${label} copied` : `Could not copy ${label.toLowerCase()}`, copied ? "success" : "error");
  };

  return (
    <ModalDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`${secret.name} secret`}
      description="One-time credential reveal. Store this key securely."
      wide
    >
      <div className="space-y-5">
        <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm text-warning">
          <div className="flex items-start gap-2">
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Warning: this secret will not be shown again. Copy it now and store it securely.</span>
          </div>
        </div>
        <div className="space-y-2">
          <div className="text-xs font-medium uppercase tracking-wide text-muted">Virtual key</div>
          <code className="block break-all rounded-md border border-border bg-canvas p-3 font-mono text-sm text-frost">
            {secret.key}
          </code>
          <Button variant="secondary" size="sm" onClick={() => void copy(secret.key, "Key")}>
            <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
            Copy Key
          </Button>
        </div>
        <Tabs value={activeTab} onValueChange={setActiveTab}>
          <TabsList className="flex flex-wrap">
            {snippets.map((snippet) => (
              <TabsTrigger key={snippet.value} value={snippet.value}>
                {snippet.label}
              </TabsTrigger>
            ))}
          </TabsList>
          {snippets.map((snippet) => (
            <TabsContent key={snippet.value} value={snippet.value} className="mt-3">
              <pre className="max-h-80 overflow-auto rounded-md border border-border bg-canvas p-4 text-xs leading-relaxed text-foreground">
                <code className="font-mono">{snippet.code}</code>
              </pre>
            </TabsContent>
          ))}
        </Tabs>
        <div className="flex justify-end">
          <Button variant="secondary" size="sm" onClick={() => void copy(activeSnippet.code, "Snippet")}>
            <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
            Copy Snippet
          </Button>
        </div>
      </div>
    </ModalDialog>
  );
}

type StatusFilter = "all" | "active" | "revoked";

export function KeysPage() {
  const auth = useAuth();
  const admin = auth.isGlobalAdmin();
  const keysQuery = useKeys();
  const teamsQuery = useTeams();
  const usersQuery = useUsers(admin);
  const rotateKey = useRotateKeyMutation();
  const revokeKey = useRevokeKeyMutation();
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [createOpen, setCreateOpen] = useState(false);
  const [secret, setSecret] = useState<KeySecretResponse | null>(null);
  const [rotateTarget, setRotateTarget] = useState<VirtualKey | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<VirtualKey | null>(null);

  const keys = keysQuery.data ?? [];
  const teams = teamsQuery.data ?? [];
  const users = usersQuery.data ?? [];
  const teamName = (teamId: number) => teams.find((team) => team.id === teamId)?.name ?? "Unknown team";
  const ownerEmail = (key: VirtualKey) => {
    const owner = users.find((user) => user.id === key.owner_user_id);
    if (owner) return owner.email;
    return auth.user?.id === key.owner_user_id ? auth.user.email : "Unknown owner";
  };
  const filtered = keys.filter((key) => {
    const matchesStatus = status === "all" || (status === "active" ? !key.revoked : key.revoked);
    const query = search.trim().toLowerCase();
    const matchesSearch =
      !query ||
      key.name.toLowerCase().includes(query) ||
      teamName(key.team_id).toLowerCase().includes(query) ||
      ownerEmail(key).toLowerCase().includes(query);
    return matchesStatus && matchesSearch;
  });

  const confirmRotate = async () => {
    if (!rotateTarget) return;
    try {
      const result = await rotateKey.mutateAsync(rotateTarget.id);
      setRotateTarget(null);
      setSecret(result);
      toast("Virtual key rotated", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const confirmRevoke = async () => {
    if (!revokeTarget) return;
    try {
      await revokeKey.mutateAsync(revokeTarget.id);
      setRevokeTarget(null);
      toast("Virtual key revoked", "success");
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  const statusFilters: Array<{ value: StatusFilter; label: string }> = [
    { value: "all", label: "All" },
    { value: "active", label: "Active" },
    { value: "revoked", label: "Revoked" },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 className="text-2xl font-semibold tracking-tight">Virtual Keys</h2>
          <p className="mt-1 text-sm text-muted">Manage scoped credentials, budgets, and access revocation.</p>
        </div>
        <Button variant="primary" onClick={() => setCreateOpen(true)}>
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          Create Virtual Key
        </Button>
      </div>
      <Card>
        <CardHeader>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <CardTitle>Keys</CardTitle>
              <CardDescription>Team names and owner emails are resolved for readability.</CardDescription>
            </div>
            <Input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search keys, teams, or owners"
              aria-label="Search virtual keys"
              className="max-w-sm"
            />
          </div>
          <div className="flex flex-wrap gap-2 pt-2" aria-label="Key status filters">
            {statusFilters.map((filter) => (
              <Button
                key={filter.value}
                type="button"
                size="sm"
                variant={status === filter.value ? "secondary" : "ghost"}
                aria-pressed={status === filter.value}
                onClick={() => setStatus(filter.value)}
              >
                {filter.label}
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          {keysQuery.isPending ? (
            <div className="py-12 text-center text-sm text-muted">Loading virtual keys…</div>
          ) : keysQuery.isError ? (
            <div className="py-12 text-center text-sm text-danger">{errorMessage(keysQuery.error)}</div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted">No virtual keys match these filters.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[820px] text-left text-sm">
                <thead className="border-b border-border text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="py-3 pr-4 font-medium">Key</th>
                    <th className="py-3 pr-4 font-medium">Team</th>
                    <th className="py-3 pr-4 font-medium">Owner</th>
                    <th className="py-3 pr-4 font-medium">Requests</th>
                    <th className="py-3 pr-4 font-medium">Tokens</th>
                    <th className="py-3 pr-4 font-medium">RPM cap</th>
                    <th className="py-3 pr-4 font-medium">Status</th>
                    <th className="py-3 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filtered.map((key) => (
                    <tr key={key.id} className="align-top">
                      <td className="py-4 pr-4">
                        <div className="font-medium text-foreground">{key.name}</div>
                        <Badge variant="muted" className="mt-1 font-mono">
                          bfrost_
                        </Badge>
                      </td>
                      <td className="py-4 pr-4 text-muted">{teamName(key.team_id)}</td>
                      <td className="py-4 pr-4 text-muted">{ownerEmail(key)}</td>
                      <td className="py-4 pr-4">
                        <div className="mb-2 flex justify-between gap-3 tabular-nums">
                          <span>{formatNumber(key.requests)}</span>
                          <span className="text-muted">/ {capLabel(key.max_requests)}</span>
                        </div>
                        <ProgressBar value={key.requests} cap={key.max_requests} />
                      </td>
                      <td className="py-4 pr-4">
                        <div className="mb-2 flex justify-between gap-3 tabular-nums">
                          <span>{formatNumber(key.total_tokens)}</span>
                          <span className="text-muted">/ {capLabel(key.max_tokens)}</span>
                        </div>
                        <ProgressBar value={key.total_tokens} cap={key.max_tokens} />
                      </td>
                      <td className="py-4 pr-4 tabular-nums text-muted">
                        {key.rpm_limit > 0 ? `${formatNumber(key.rpm_limit)} / min` : "Unlimited"}
                      </td>
                      <td className="py-4 pr-4">
                        <Badge variant={key.revoked ? "danger" : "success"}>{key.revoked ? "Revoked" : "Active"}</Badge>
                      </td>
                      <td className="py-4">
                        <div className="flex flex-wrap gap-2">
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => setRotateTarget(key)}
                            disabled={key.revoked}
                          >
                            <RotateCw className="mr-1 h-4 w-4" aria-hidden="true" />
                            Rotate
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-danger"
                            onClick={() => setRevokeTarget(key)}
                            disabled={key.revoked}
                          >
                            <Trash2 className="mr-1 h-4 w-4" aria-hidden="true" />
                            Revoke
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
      <CreateKeyDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={setSecret} />
      <SecretRevealDialog secret={secret} onClose={() => setSecret(null)} />
      <ConfirmDialog
        open={Boolean(rotateTarget)}
        onOpenChange={(open) => {
          if (!open) setRotateTarget(null);
        }}
        title="Rotate Virtual Key"
        description={rotateTarget ? `Rotate ${rotateTarget.name}? The current secret will stop working.` : ""}
        confirmLabel="Rotate Key"
        loading={rotateKey.isPending}
        onConfirm={() => void confirmRotate()}
      />
      <ConfirmDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
        title="Revoke Virtual Key"
        description={revokeTarget ? `Revoke ${revokeTarget.name}? Requests using this key will be rejected.` : ""}
        confirmLabel="Revoke Key"
        danger
        loading={revokeKey.isPending}
        onConfirm={() => void confirmRevoke()}
      />
    </div>
  );
}
