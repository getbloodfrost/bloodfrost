import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { errorMessage } from "@/lib/api";
import { useKeys, useTeams, useUsage } from "@/lib/queries";
import { formatCompact, formatNumber } from "@/lib/utils";

function KpiCard({ label, value, description }: { label: string; value: string; description: string }) {
  return (
    <Card>
      <CardContent className="p-5">
        <div className="text-xs font-medium uppercase tracking-wide text-muted">{label}</div>
        <div className="mt-2 text-2xl font-semibold tabular-nums">{value}</div>
        <div className="mt-1 text-xs text-muted">{description}</div>
      </CardContent>
    </Card>
  );
}

function ProgressBar({ value, cap }: { value: number; cap: number }) {
  const percent = cap > 0 ? Math.min(100, Math.max(0, (value / cap) * 100)) : 0;
  return (
    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-hover" aria-hidden="true">
      <div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
    </div>
  );
}

function capLabel(value: number): string {
  return value > 0 ? formatNumber(value) : "Unlimited";
}

export function UsagePage() {
  const usageQuery = useUsage();
  const keysQuery = useKeys();
  const teamsQuery = useTeams();
  const usage = usageQuery.data ?? [];
  const keys = keysQuery.data ?? [];
  const teams = teamsQuery.data ?? [];
  const totalRequests = usage.reduce((sum, item) => sum + item.requests, 0);
  const promptTokens = usage.reduce((sum, item) => sum + item.prompt_tokens, 0);
  const completionTokens = usage.reduce((sum, item) => sum + item.completion_tokens, 0);
  const totalTokens = usage.reduce((sum, item) => sum + item.total_tokens, 0);
  const keyName = (keyId: number) => keys.find((key) => key.id === keyId)?.name ?? "Virtual key";
  const teamName = (teamId: number) => teams.find((team) => team.id === teamId)?.name ?? "Unknown team";
  const chartRows = [...usage].sort((a, b) => b.total_tokens - a.total_tokens).slice(0, 8);
  const chartMax = Math.max(1, ...chartRows.map((item) => item.total_tokens));

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">Usage</h2>
        <p className="mt-1 text-sm text-muted">Consumption and budget visibility across virtual keys.</p>
      </div>
      {usageQuery.isError ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-danger">{errorMessage(usageQuery.error)}</CardContent>
        </Card>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiCard label="Total Requests" value={formatNumber(totalRequests)} description="Across all virtual keys" />
            <KpiCard label="Prompt Tokens" value={formatCompact(promptTokens)} description="Input token volume" />
            <KpiCard label="Completion Tokens" value={formatCompact(completionTokens)} description="Output token volume" />
            <KpiCard label="Total Tokens" value={formatCompact(totalTokens)} description="Prompt + completion tokens" />
          </div>
          <Card>
            <CardHeader>
              <CardTitle>Tokens by Virtual Key</CardTitle>
              <CardDescription>Total token consumption, highest first.</CardDescription>
            </CardHeader>
            <CardContent>
              {usageQuery.isPending ? (
                <div className="py-10 text-center text-sm text-muted">Loading usage…</div>
              ) : chartRows.length === 0 ? (
                <div className="py-10 text-center text-sm text-muted">No usage has been recorded yet.</div>
              ) : (
                <div className="space-y-4">
                  {chartRows.map((item) => {
                    const width = item.total_tokens > 0 ? Math.max(3, Math.round((item.total_tokens / chartMax) * 100)) : 0;
                    return (
                      <div key={item.key_id}>
                        <div className="mb-1 flex justify-between gap-3 text-xs">
                          <span className="truncate text-foreground">{keyName(item.key_id)}</span>
                          <span className="tabular-nums text-muted">{formatCompact(item.total_tokens)}</span>
                        </div>
                        <div className="h-2 overflow-hidden rounded-full bg-hover" aria-hidden="true">
                          <div className="h-full rounded-full bg-frost" style={{ width: `${width}%` }} />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle>Usage & Budgets</CardTitle>
              <CardDescription>Detailed request, token, and rate-limit usage per virtual key.</CardDescription>
            </CardHeader>
            <CardContent>
              {usage.length === 0 ? (
                <div className="py-10 text-center text-sm text-muted">No per-key usage is available.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[1000px] text-left text-sm">
                    <thead className="border-b border-border text-xs uppercase tracking-wide text-muted">
                      <tr>
                        <th className="py-3 pr-4 font-medium">Virtual key</th>
                        <th className="py-3 pr-4 font-medium">Team</th>
                        <th className="py-3 pr-4 font-medium">Requests / cap</th>
                        <th className="py-3 pr-4 font-medium">Tokens / cap</th>
                        <th className="py-3 pr-4 font-medium">Prompt</th>
                        <th className="py-3 pr-4 font-medium">Completion</th>
                        <th className="py-3 font-medium">RPM</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {usage.map((item) => (
                        <tr key={item.key_id} className="align-top">
                          <td className="py-4 pr-4 font-medium">{keyName(item.key_id)}</td>
                          <td className="py-4 pr-4 text-muted">{teamName(item.team_id)}</td>
                          <td className="py-4 pr-4 tabular-nums">
                            <div className="flex justify-between gap-3">
                              <span>{formatNumber(item.requests)}</span>
                              <span className="text-muted">/ {capLabel(item.max_requests)}</span>
                            </div>
                            <ProgressBar value={item.requests} cap={item.max_requests} />
                          </td>
                          <td className="py-4 pr-4 tabular-nums">
                            <div className="flex justify-between gap-3">
                              <span>{formatNumber(item.total_tokens)}</span>
                              <span className="text-muted">/ {capLabel(item.max_tokens)}</span>
                            </div>
                            <ProgressBar value={item.total_tokens} cap={item.max_tokens} />
                          </td>
                          <td className="py-4 pr-4 tabular-nums text-muted">{formatNumber(item.prompt_tokens)}</td>
                          <td className="py-4 pr-4 tabular-nums text-muted">{formatNumber(item.completion_tokens)}</td>
                          <td className="py-4 tabular-nums text-muted">
                            {item.rpm_limit > 0 ? `${formatNumber(item.rpm_limit)} / min` : "Unlimited"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>
          <div className="flex flex-wrap gap-2">
            <Badge variant="muted">Budgets use zero for unlimited</Badge>
            <Badge variant="info">Values update from gateway usage</Badge>
          </div>
        </>
      )}
    </div>
  );
}
