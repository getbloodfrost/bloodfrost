import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Copy, FileText, Key, Mail, Plus, Server } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast";
import { useAuth } from "@/lib/auth";
import {
  useInvitations,
  useKeys,
  useLogs,
  useModels,
  useTeams,
  useUsage,
  useUsers,
} from "@/lib/queries";
import { copyText, formatCompact, formatNumber } from "@/lib/utils";
import type { KeySecretResponse } from "@/types";
import { InviteUserDialog } from "@/views/UsersInvitesPage";
import { CreateKeyDialog, SecretRevealDialog } from "@/views/KeysPage";

function KpiCard({ label, value, description }: { label: string; value: string; description: string }) {
  return (
    <Card>
      <CardContent className="p-5">
        <div className="text-xs font-medium uppercase tracking-wide text-muted">{label}</div>
        <div className="mt-2 text-2xl font-semibold tabular-nums text-foreground">{value}</div>
        <div className="mt-1 text-xs text-muted">{description}</div>
      </CardContent>
    </Card>
  );
}

interface UsageRow {
  label: string;
  value: number;
}

function TokenChart({ rows }: { rows: UsageRow[] }) {
  if (rows.length === 0) {
    return <div className="py-10 text-center text-sm text-muted">No token usage has been recorded yet.</div>;
  }
  const visibleRows = rows.slice(0, 8);
  const max = Math.max(1, ...visibleRows.map((row) => row.value));
  return (
    <div className="space-y-4">
      {visibleRows.map((row) => {
        const width = row.value > 0 ? Math.max(3, Math.round((row.value / max) * 100)) : 0;
        return (
          <div key={row.label} className="grid grid-cols-[minmax(0,1fr)_auto] gap-3">
            <div className="min-w-0">
              <div className="mb-1 flex justify-between gap-3 text-xs">
                <span className="truncate text-foreground" title={row.label}>
                  {row.label}
                </span>
                <span className="tabular-nums text-muted">{formatCompact(row.value)}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-hover" aria-hidden="true">
                <div className="h-full rounded-full bg-frost" style={{ width: `${width}%` }} />
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function OverviewPage() {
  const { user, isGlobalAdmin } = useAuth();
  const admin = isGlobalAdmin();
  const navigate = useNavigate();
  const keysQuery = useKeys();
  const teamsQuery = useTeams();
  const usageQuery = useUsage();
  const logsQuery = useLogs();
  const modelsQuery = useModels();
  const invitationsQuery = useInvitations(admin);
  const usersQuery = useUsers(admin);
  const [createOpen, setCreateOpen] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [secret, setSecret] = useState<KeySecretResponse | null>(null);

  const keys = keysQuery.data ?? [];
  const teams = teamsQuery.data ?? [];
  const usage = usageQuery.data ?? [];
  const logs = logsQuery.data ?? [];
  const models = modelsQuery.data ?? [];
  const invitations = invitationsQuery.data ?? [];
  const users = usersQuery.data ?? [];
  const activeKeys = keys.filter((key) => !key.revoked).length;
  const totalRequests = usage.reduce((sum, item) => sum + item.requests, 0);
  const promptTokens = usage.reduce((sum, item) => sum + item.prompt_tokens, 0);
  const completionTokens = usage.reduce((sum, item) => sum + item.completion_tokens, 0);
  const totalTokens = usage.reduce((sum, item) => sum + item.total_tokens, 0);
  const pendingInvitations = invitations.filter((item) => item.status === "pending").length;
  const accessibleModels = new Set(teams.flatMap((team) => team.allowed_models)).size;

  const modelRows: UsageRow[] = logs.length > 0
    ? Array.from(
        logs.reduce((map, log) => {
          map.set(log.model, (map.get(log.model) ?? 0) + log.total_tokens);
          return map;
        }, new Map<string, number>()),
        ([label, value]) => ({ label, value }),
      ).sort((a, b) => b.value - a.value)
    : usage
        .map((item) => ({
          label: keys.find((key) => key.id === item.key_id)?.name ?? "Virtual key",
          value: item.total_tokens,
        }))
        .sort((a, b) => b.value - a.value);

  const modelNames = Array.from(
    new Set([...models.map((model) => model.id), ...teams.flatMap((team) => team.allowed_models)]),
  ).sort();
  const baseUrl = window.location.origin + "/v1";

  const copyBaseUrl = async () => {
    const copied = await copyText(baseUrl);
    toast(copied ? "Gateway URL copied" : "Copy unavailable", copied ? "success" : "error");
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">Overview</h2>
        <p className="mt-1 text-sm text-muted">
          A live view of gateway access, usage, and routing{user ? ` · ${user.email}` : ""}.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <KpiCard label="Active Keys" value={formatNumber(activeKeys)} description={`${keys.length} total keys`} />
        <KpiCard label="Teams" value={formatNumber(teams.length)} description={`${accessibleModels} accessible models`} />
        <KpiCard
          label="Total Requests"
          value={formatNumber(totalRequests)}
          description="Across accessible virtual keys"
        />
        <KpiCard
          label="Total Tokens"
          value={formatCompact(totalTokens)}
          description={`${formatNumber(promptTokens)} prompt + ${formatNumber(completionTokens)} completion`}
        />
        {admin && (
          <KpiCard
            label="Pending Invitations"
            value={formatNumber(pendingInvitations)}
            description={`${users.length} total users`}
          />
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => setCreateOpen(true)}>
          <Plus className="mr-2 h-4 w-4" aria-hidden="true" />
          Create Virtual Key
        </Button>
        {admin && (
          <Button variant="secondary" onClick={() => setInviteOpen(true)}>
            <Mail className="mr-2 h-4 w-4" aria-hidden="true" />
            Invite User
          </Button>
        )}
        <Button variant="ghost" onClick={() => void navigate({ to: "/providers" })}>
          <Server className="mr-2 h-4 w-4" aria-hidden="true" />
          Explore Providers
        </Button>
        <Button variant="ghost" onClick={() => void navigate({ to: "/logs" })}>
          <FileText className="mr-2 h-4 w-4" aria-hidden="true" />
          View Request Logs
        </Button>
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Token Usage by Model</CardTitle>
            <CardDescription>Total tokens grouped from the latest request logs.</CardDescription>
          </CardHeader>
          <CardContent>
            <TokenChart rows={modelRows} />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Gateway Quickstart</CardTitle>
            <CardDescription>Use this base URL with a virtual key and an allowed model.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div>
              <div className="mb-2 text-xs font-medium uppercase tracking-wide text-muted">Base URL</div>
              <code className="block break-all rounded-md border border-border bg-canvas p-3 font-mono text-sm text-frost">
                {baseUrl}
              </code>
              <Button variant="secondary" size="sm" className="mt-3" onClick={() => void copyBaseUrl()}>
                <Copy className="mr-2 h-4 w-4" aria-hidden="true" />
                Copy
              </Button>
            </div>
            <div className="flex flex-wrap gap-2">
              {modelNames.length > 0 ? (
                modelNames.map((model) => (
                  <Badge key={model} variant="info" className="font-mono">
                    {model}
                  </Badge>
                ))
              ) : (
                <span className="text-sm text-muted">No models are configured yet.</span>
              )}
            </div>
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              <Key className="mr-2 h-4 w-4" aria-hidden="true" />
              Create a bfrost_ Virtual Key
            </Button>
          </CardContent>
        </Card>
      </div>
      <CreateKeyDialog open={createOpen} onOpenChange={setCreateOpen} onCreated={setSecret} />
      <SecretRevealDialog secret={secret} onClose={() => setSecret(null)} />
      {admin && <InviteUserDialog open={inviteOpen} onOpenChange={setInviteOpen} />}
    </div>
  );
}
