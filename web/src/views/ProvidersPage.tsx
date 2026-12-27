import { Server } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { errorMessage } from "@/lib/api";
import { useProviders } from "@/lib/queries";

export function ProvidersPage() {
  const providersQuery = useProviders();
  const data = providersQuery.data;
  const upstreams = data?.upstreams ?? [];
  const routes = data?.routes ?? [];
  const mcpServers = data?.mcp_servers ?? [];

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold tracking-tight">Providers</h2>
        <p className="mt-1 text-sm text-muted">Upstream connections, model fallback routes, and MCP servers.</p>
      </div>
      {providersQuery.isPending ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted">Loading providers…</CardContent>
        </Card>
      ) : providersQuery.isError ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-danger">{errorMessage(providersQuery.error)}</CardContent>
        </Card>
      ) : (
        <>
          <section className="space-y-3">
            <div>
              <h3 className="text-lg font-semibold">Upstreams</h3>
              <p className="text-sm text-muted">Configured model provider endpoints.</p>
            </div>
            {upstreams.length === 0 ? (
              <Card>
                <CardContent className="py-8 text-center text-sm text-muted">No upstreams are configured.</CardContent>
              </Card>
            ) : (
              <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
                {upstreams.map((upstream) => (
                  <Card key={upstream.name}>
                    <CardHeader>
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <Server className="h-4 w-4 text-frost" aria-hidden="true" />
                          <CardTitle>{upstream.name}</CardTitle>
                        </div>
                        {upstream.provider && <Badge variant="info">{upstream.provider}</Badge>}
                      </div>
                      <CardDescription className="break-all font-mono">{upstream.addr || "No address configured"}</CardDescription>
                    </CardHeader>
                    <CardContent className="flex flex-wrap gap-2">
                      <Badge variant={upstream.tls ? "success" : "warn"}>{upstream.tls ? "TLS" : "No TLS"}</Badge>
                      {upstream.base_path && <Badge variant="muted">{upstream.base_path}</Badge>}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </section>
          <Card>
            <CardHeader>
              <CardTitle>Model Routes</CardTitle>
              <CardDescription>Public aliases resolve to ordered fallback targets.</CardDescription>
            </CardHeader>
            <CardContent>
              {routes.length === 0 ? (
                <div className="py-8 text-center text-sm text-muted">No model routes are configured.</div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[640px] text-left text-sm">
                    <thead className="border-b border-border text-xs uppercase tracking-wide text-muted">
                      <tr>
                        <th className="py-3 pr-4 font-medium">Public alias</th>
                        <th className="py-3 font-medium">Fallback targets</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {routes.map((route) => (
                        <tr key={route.model}>
                          <td className="py-4 pr-4">
                            <Badge variant="info" className="font-mono">
                              {route.model}
                            </Badge>
                          </td>
                          <td className="py-4">
                            <div className="flex flex-wrap items-center gap-2">
                              {route.targets.map((target, index) => (
                                <span key={`${target.upstream}-${target.model}-${index}`} className="flex items-center gap-2">
                                  {index > 0 && <span className="text-muted" aria-hidden="true">→</span>}
                                  <Badge variant="muted">
                                    <span className="font-mono">{target.upstream}</span>
                                    <span className="mx-1 text-muted">/</span>
                                    <span className="font-mono">{target.model}</span>
                                  </Badge>
                                </span>
                              ))}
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
          {mcpServers.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>MCP Servers</CardTitle>
                <CardDescription>Configured model context protocol connections.</CardDescription>
              </CardHeader>
              <CardContent className="grid gap-4 md:grid-cols-2">
                {mcpServers.map((server) => (
                  <div key={server.name} className="rounded-md border border-border p-4">
                    <div className="font-medium text-foreground">{server.name}</div>
                    <div className="mt-1 break-all font-mono text-xs text-muted">{server.addr}</div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      {server.prefix && <Badge variant="muted">{server.prefix}</Badge>}
                      {server.path && <Badge variant="muted">{server.path}</Badge>}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          )}
        </>
      )}
    </div>
  );
}
