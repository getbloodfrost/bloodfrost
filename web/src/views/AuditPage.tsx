import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useAuditLogs } from "@/lib/queries";
import { formatTimestamp } from "@/lib/utils";
import type { AuditLog } from "@/types";

type Category = "all" | "auth" | "users" | "teams" | "keys";
type AuditEntry = AuditLog & { id?: number; timestamp?: number; created_at?: number };

function categoryFor(action: string): Exclude<Category, "all"> | "other" {
  const value = action.toLowerCase();
  if (
    value.includes("invit") ||
    value.includes("auth") ||
    value.includes("login") ||
    value.includes("logout") ||
    value.includes("signup") ||
    value.includes("bootstrap") ||
    value.includes("password")
  ) {
    return "auth";
  }
  if (value.includes("user")) return "users";
  if (value.includes("team")) return "teams";
  if (value.includes("key")) return "keys";
  return "other";
}

export function AuditPage() {
  const { isGlobalAdmin } = useAuth();
  const admin = isGlobalAdmin();
  const auditQuery = useAuditLogs(admin);
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<Category>("all");

  if (!admin) {
    return (
      <Card>
        <CardContent className="py-12 text-center text-sm text-muted">Administrator access is required.</CardContent>
      </Card>
    );
  }

  const entries = [...(auditQuery.data ?? [])].reverse() as AuditEntry[];
  entries.sort((a, b) => {
    const aTime = a.timestamp ?? a.created_at ?? a.id ?? 0;
    const bTime = b.timestamp ?? b.created_at ?? b.id ?? 0;
    return bTime - aTime;
  });
  const query = search.trim().toLowerCase();
  const filtered = entries.filter((entry) => {
    const actionCategory = categoryFor(entry.action);
    const matchesCategory = category === "all" || actionCategory === category;
    const matchesSearch =
      !query ||
      entry.actor.toLowerCase().includes(query) ||
      entry.action.toLowerCase().includes(query) ||
      entry.target.toLowerCase().includes(query) ||
      entry.detail.toLowerCase().includes(query);
    return matchesCategory && matchesSearch;
  });
  const filters: Array<{ value: Category; label: string }> = [
    { value: "all", label: "All" },
    { value: "auth", label: "Auth & Invites" },
    { value: "users", label: "Users" },
    { value: "teams", label: "Teams" },
    { value: "keys", label: "Keys" },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">Audit Logs</h2>
        <p className="mt-1 text-sm text-muted">Administrative and authentication activity, newest first.</p>
      </div>
      <Card>
        <CardHeader>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
            <div>
              <CardTitle>Audit Events</CardTitle>
              <CardDescription>Search actor, action, target, or detail.</CardDescription>
            </div>
            <Input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search audit logs"
              aria-label="Search audit logs"
              className="max-w-sm"
            />
          </div>
          <div className="flex flex-wrap gap-2 pt-2" aria-label="Audit category filters">
            {filters.map((filter) => (
              <Button
                key={filter.value}
                type="button"
                size="sm"
                variant={category === filter.value ? "secondary" : "ghost"}
                aria-pressed={category === filter.value}
                onClick={() => setCategory(filter.value)}
              >
                {filter.label}
              </Button>
            ))}
          </div>
        </CardHeader>
        <CardContent>
          {auditQuery.isPending ? (
            <div className="py-12 text-center text-sm text-muted">Loading audit logs…</div>
          ) : auditQuery.isError ? (
            <div className="py-12 text-center text-sm text-danger">{errorMessage(auditQuery.error)}</div>
          ) : filtered.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted">No audit events match these filters.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[900px] text-left text-sm">
                <thead className="border-b border-border text-xs uppercase tracking-wide text-muted">
                  <tr>
                    <th className="py-3 pr-4 font-medium">Time</th>
                    <th className="py-3 pr-4 font-medium">Actor</th>
                    <th className="py-3 pr-4 font-medium">Action</th>
                    <th className="py-3 pr-4 font-medium">Target</th>
                    <th className="py-3 font-medium">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filtered.map((entry, index) => (
                    <tr key={`${entry.action}-${entry.target}-${index}`} className="align-top">
                      <td className="py-4 pr-4 whitespace-nowrap text-muted">
                        {formatTimestamp(entry.timestamp ?? entry.created_at ?? 0)}
                      </td>
                      <td className="py-4 pr-4 text-foreground">{entry.actor}</td>
                      <td className="py-4 pr-4">
                        <Badge
                          variant={
                            categoryFor(entry.action) === "keys"
                              ? "warn"
                              : categoryFor(entry.action) === "users"
                                ? "admin"
                                : categoryFor(entry.action) === "teams"
                                  ? "info"
                                  : "muted"
                          }
                        >
                          {entry.action}
                        </Badge>
                      </td>
                      <td className="py-4 pr-4 font-mono text-xs text-frost">{entry.target}</td>
                      <td className="py-4 whitespace-pre-wrap text-muted">{entry.detail}</td>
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
