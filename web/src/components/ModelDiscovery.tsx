import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Badge, Mono } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { ModalDialog } from "@/components/ui/dialog";
import { Alert, CopyButton, EmptyState, ErrorState } from "@/components/ui/feedback";
import { Field, SearchInput, Select } from "@/components/ui/input";
import { api, captureSession, isCurrentSession } from "@/lib/api";
import { plural } from "@/lib/utils";
import type { ProvidersDocument, RouteInfo } from "@/types";

interface ModelPage {
  upstream: string;
  models: string[];
  has_more: boolean;
}

export function CatalogResults({ page, routes }: { page: ModelPage; routes: RouteInfo[] }) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const matches = page.models.filter((id) => id.toLowerCase().includes(search));
  const routed = new Set<string>();
  for (const route of routes) {
    for (const { targets } of [route, ...(route.rules ?? [])]) {
      for (const target of targets) {
        if (target.upstream === page.upstream) routed.add(target.model);
      }
    }
  }

  return (
    <div className="space-y-3">
      {page.has_more ? <Alert tone="warn">More models may be available. Only the first page is shown.</Alert> : null}
      {page.models.length ? (
        <SearchInput aria-label="Search model IDs" placeholder="Search model IDs" value={query} onChange={(event) => setQuery(event.target.value)} />
      ) : null}
      <DataTable
        key={search}
        label="Discovered models"
        rows={matches}
        rowKey={(id) => id}
        rowLabel={(id) => id}
        summary={plural(matches.length, "model")}
        empty={<EmptyState title={page.models.length ? "No models match this search" : "The upstream returned no models"} />}
        columns={[
          { id: "model", header: "Model ID", sort: (id) => id, cell: (id) => <Mono className="whitespace-normal break-all">{id}</Mono> },
          {
            id: "route", header: "Routing", className: "w-28", card: "short",
            cell: (id) => routed.has(id) ? <Badge variant="frost">Routed</Badge> : <span className="text-muted">No route</span>,
          },
          {
            id: "copy", header: "Copy", className: "w-16", card: "head",
            cell: (id) => <CopyButton text={id} label="Model ID" size="icon" variant="ghost" aria-label={`Copy model ID ${id}`} />,
          },
        ]}
      />
    </div>
  );
}

export function ModelDiscovery({ upstreams, routes }: Pick<ProvidersDocument, "upstreams" | "routes">) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const upstream = upstreams.find((item) => item.name === selected)?.name ?? upstreams[0]?.name;
  const discovery = useMutation({
    onMutate: captureSession,
    mutationFn: (name: string) => api<ModelPage>("/api/providers/models", { method: "POST", body: { upstream: name } }),
    retry: false,
    gcTime: 0,
  });
  const current = isCurrentSession(discovery.context) && discovery.variables === upstream;
  const list = () => discovery.mutate(upstream);
  return (
    <>
      <Button onClick={() => setOpen(true)}>Discover models</Button>
      <ModalDialog
        open={open}
        onOpenChange={(next) => {
          if (!next) discovery.reset();
          setOpen(next);
        }}
        title="Discover models"
        description="List model IDs with the upstream’s configured credential. Routes and team access stay unchanged."
        wide
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-2">
            <Field label="Upstream" className="flex-1">
              {(props) => (
                <Select
                  {...props}
                  value={upstream}
                  disabled={discovery.isPending}
                  onChange={(event) => {
                    discovery.reset();
                    setSelected(event.target.value);
                  }}
                >
                  {upstreams.map((item) => <option key={item.name} value={item.name}>{item.name}</option>)}
                </Select>
              )}
            </Field>
            <Button variant="primary" disabled={!upstream || discovery.isPending} onClick={list}>
              {discovery.isPending ? "Loading…" : "List models"}
            </Button>
          </div>
          {current && discovery.isError ? <ErrorState error={discovery.error} onRetry={list} /> : null}
          {current && discovery.data ? <CatalogResults page={discovery.data} routes={routes} /> : null}
        </div>
      </ModalDialog>
    </>
  );
}
