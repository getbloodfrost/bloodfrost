import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Select } from "@/components/ui/input";
import { errorMessage } from "@/lib/api";
import { useKeys, useLogs, useTeams } from "@/lib/queries";
import { formatNumber, formatTimestamp } from "@/lib/utils";

type StatusFilter = "all" | "2xx" | "4xx" | "5xx";

function matchesStatus(status: number, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  return Math.floor(status / 100) === Number(filter[0]);
}

export function LogsPage() {
  const logsQuery = useLogs();
  const keysQuery = useKeys();
  const teamsQuery = useTeams();
  const [search, setSearch] = useState("");
  const [model, setModel] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const logs = logsQuery.data ?? [];
  const keys = keysQuery.data ?? [];
  const teams = teamsQuery.data ?? [];
  const models = Array.from(new Set(logs.map((log) => log.model))).sort();
  const keyName = (keyId: number) => keys.find((key) => key.id === keyId)?.name ?? "Unknown key";
  const teamName = (teamId: number) => teams.find((team) => team.id === teamId)?.name ?? "Unknown team";
  const filtered = logs
    .filter((log) => {
      const query = search.trim().toLowerCase();
      const matchesSearch =
        !query ||
        log.model.toLowerCase().includes(query) ||
        keyName(log.key_id).toLowerCase().includes(query) ||
        teamName(log.team_id).toLowerCase().includes(query);
      return matchesSearch && (model === "all" || log.model === model) && matchesStatus(log.status, status);
    })
    .sort((a, b) => b.timestamp - a.timestamp);
  const statusFilters: Array<{ value: StatusFilter; label: string }> = [
    { value: "all", label: "All" },
    { value: "2xx", label: "2xx" },
    { value: "4xx", label: "4xx" },
    { value: "5xx", label: "5xx" },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">Request Logs</h2>
        <p className="mt-1 text-sm text-muted">Inspect recent gateway requests, newest first.</p>
      </div>
      <Card>
        <CardHeader>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <CardTitle>Requests</CardTitle>
              <CardDescription>Filter by model, status class, key, or team.</CardDescription>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search requests"
                aria-label="Search request logs"
                className="sm:w-64"
              />
              <Select value={model} onChange={(event) => setModel(event.target.value)} aria-label="Filter by model">
                <option value="all">All models</option>
                {models.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </Select>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pt-2" aria-label="HTTP status filters">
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
          {logsQuery.isPending ? (
            <div className="py-12 text-center text-sm text-muted">Loading request logs…</div>
          ) : logsQuery.isError ? (
            <div className="py-12 text-center text-sm text-danger">{errorMessage(logsQuery.error)}</div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted">No requests match these filters.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1000px] text-left text-sm">
                <thead className="border-b border-border text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="py-3 pr-4 font-medium">Time</th>
                    <th className="py-3 pr-4 font-medium">Model</th>
                    <th className="py-3 pr-4 font-medium">Key</th>
                    <th className="py-3 pr-4 font-medium">Team</th>
                    <th className="py-3 pr-4 font-medium">Status</th>
                    <th className="py-3 pr-4 font-medium">Prompt</th>
                    <th className="py-3 pr-4 font-medium">Completion</th>
                    <th className="py-3 font-medium">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filtered.map((log) => (
                    <tr key={log.id}>
                      <td className="py-4 pr-4 whitespace-nowrap text-muted">{formatTimestamp(log.timestamp)}</td>
                      <td className="py-4 pr-4">
                        <Badge variant="info" className="font-mono">
                          {log.model}
                        </Badge>
                      </td>
                      <td className="py-4 pr-4 text-foreground">{keyName(log.key_id)}</td>
                      <td className="py-4 pr-4 text-muted">{teamName(log.team_id)}</td>
                      <td className="py-4 pr-4">
                        <Badge variant={log.status >= 500 ? "danger" : log.status >= 400 ? "warn" : log.status >= 200 ? "success" : "muted"}>
                          {log.status}
                        </Badge>
                      </td>
                      <td className="py-4 pr-4 tabular-nums text-muted">{formatNumber(log.prompt_tokens)}</td>
                      <td className="py-4 pr-4 tabular-nums text-muted">{formatNumber(log.completion_tokens)}</td>
                      <td className="py-4 tabular-nums text-foreground">{formatNumber(log.total_tokens)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
