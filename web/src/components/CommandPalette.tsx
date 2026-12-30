import { useEffect, useId, useMemo, useState, type JSX, type KeyboardEvent } from "react";
import { Dialog } from "@base-ui/react/dialog";
import { useNavigate } from "@tanstack/react-router";
import { Box, FileText, Key, Plus, Search, User, Users, type LucideIcon } from "lucide-react";
import { scrimClass } from "@/components/ui/dialog";
import { useAuth } from "@/lib/auth";
import { outcomeLabels, outcomeOf } from "@/lib/metrics";
import { navItems } from "@/lib/navigation";
import { useKeys, useModels, useRecentLogs, useTeams, useUsers } from "@/lib/queries";
import { cn, formatAgo } from "@/lib/utils";

interface Command {
  id: string;
  group: string;
  label: string;
  hint?: string;
  /** Extra text that matches a search but is not shown. */
  terms?: string;
  icon: LucideIcon;
  run: () => void;
}

const GROUP_LIMIT = 6;

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }): JSX.Element {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className={scrimClass} />
        <Dialog.Popup className="fixed left-1/2 top-[12vh] z-50 flex max-h-[70vh] w-[calc(100vw-1.5rem)] max-w-xl -translate-x-1/2 flex-col overflow-hidden rounded-md border border-border bg-elevated text-foreground outline-none">
          <Dialog.Title className="sr-only">Search the console</Dialog.Title>
          <PaletteBody close={() => onOpenChange(false)} />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function PaletteBody({ close }: { close: () => void }): JSX.Element {
  const navigate = useNavigate();
  const { isGlobalAdmin } = useAuth();
  const admin = isGlobalAdmin();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [active, setActive] = useState(0);
  useEffect(() => {
    const trimmed = query.trim();
    const timer = setTimeout(() => setDebouncedQuery(trimmed), 150);
    return () => clearTimeout(timer);
  }, [query]);
  const keys = useKeys().data;
  const teams = useTeams().data;
  const users = useUsers(admin).data;
  const models = useModels().data;
  const logs = useRecentLogs({ limit: 15, search: debouncedQuery || undefined }).data?.logs;

  const commands = useMemo<Command[]>(() => {
    const keyNames = new Map(keys?.map((key) => [key.id, key.name]));
    return [
      ...navItems
        .filter((item) => admin || !item.admin)
        .map((item) => ({ id: item.to, group: "Pages", label: item.label, icon: item.icon, run: () => void navigate({ to: item.to }) })),
      { id: "new-key", group: "Actions", label: "Create virtual key", icon: Plus, run: () => void navigate({ to: "/keys", search: { create: true } }) },
      ...(admin
        ? [{ id: "new-team", group: "Actions", label: "Create team", icon: Plus, run: () => void navigate({ to: "/teams", search: { create: true } }) }]
        : []),
      ...(keys ?? []).map((key) => ({
        id: `key-${key.id}`,
        group: "Virtual keys",
        label: key.name,
        hint: key.key_prefix,
        icon: Key,
        run: () => void navigate({ to: "/keys", search: { key: key.id } }),
      })),
      ...(teams ?? []).map((team) => ({
        id: `team-${team.id}`,
        group: "Teams",
        label: team.name,
        icon: Users,
        run: () => void navigate({ to: "/teams", search: { team: team.id } }),
      })),
      ...(users ?? []).map((user) => ({
        id: `user-${user.id}`,
        group: "Users",
        label: user.email,
        hint: user.role,
        icon: User,
        run: () => void navigate({ to: "/users", search: { q: user.email } }),
      })),
      ...(models?.names ?? []).map((model) => ({
        id: `model-${model}`,
        group: "Models",
        label: model,
        hint: models?.aliases.get(model)?.join(", "),
        icon: Box,
        run: () => void navigate({ to: "/providers", search: { q: model } }),
      })),
      ...(logs ?? []).map((log) => ({
        id: `log-${log.id}`,
        group: "Recent requests",
        label: log.request_id || `#${log.id}`,
        hint: `${log.model || log.endpoint} · ${outcomeLabels[outcomeOf(log)]} ${log.status} · ${formatAgo(log.timestamp)}`,
        terms: `${log.id} ${keyNames.get(log.key_id) ?? ""}`,
        icon: FileText,
        run: () => void navigate({ to: "/logs", search: { log: log.id } }),
      })),
    ];
  }, [admin, keys, teams, users, models, logs, navigate]);

  const results = useMemo(() => {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    const seen: Record<string, number> = {};
    return commands.filter((command) => {
      const idle = !words.length && !["Pages", "Actions", "Recent requests"].includes(command.group);
      const haystack = `${command.label} ${command.hint ?? ""} ${command.terms ?? ""} ${command.group}`.toLowerCase();
      if (idle || !words.every((word) => haystack.includes(word))) return false;
      seen[command.group] = (seen[command.group] ?? 0) + 1;
      return command.group === "Pages" || seen[command.group] <= (words.length ? GROUP_LIMIT : 3);
    });
  }, [commands, query]);

  useEffect(() => setActive(0), [query]);
  const at = Math.min(active, results.length - 1);
  useEffect(() => {
    document.getElementById(`${listId}-${at}`)?.scrollIntoView({ block: "nearest" });
  }, [at, listId]);

  const run = (command: Command | undefined) => {
    if (!command) return;
    close();
    command.run();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      run(results[at]);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      if (results.length) setActive((at + step + results.length) % results.length);
    }
  };

  return (
    <>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-border px-3">
        <Search className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={at >= 0 ? `${listId}-${at}` : undefined}
          aria-label="Search pages, keys, teams, models and request IDs"
          placeholder="Search pages, keys, teams, models, request IDs"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={onKeyDown}
          className="h-full min-w-0 flex-1 bg-transparent text-body outline-none placeholder:text-muted"
        />
        <kbd className="rounded border border-border px-1 font-sans text-meta text-muted">Esc</kbd>
      </div>
      <div id={listId} role="listbox" aria-label="Results" className="min-h-0 overflow-y-auto p-1">
        {results.map((command, i) => {
          const Icon = command.icon;
          return (
            <div key={command.id} role="presentation">
              {command.group !== results[i - 1]?.group ? (
                <div role="presentation" className="px-2 pb-1 pt-2 text-meta font-medium text-muted">
                  {command.group}
                </div>
              ) : null}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === at}
                onPointerMove={() => setActive(i)}
                onClick={() => run(command)}
                className={cn("flex h-8 items-center gap-2.5 rounded px-2 text-body", i === at && "bg-frost/15")}
              >
                <Icon className={cn("size-4 shrink-0", i === at ? "text-frost" : "text-muted")} aria-hidden="true" />
                <span className={cn("shrink-0 truncate", command.group === "Recent requests" && "font-mono text-table")}>{command.label}</span>
                {command.hint ? <span className="min-w-0 truncate font-mono text-meta text-muted">{command.hint}</span> : null}
              </div>
            </div>
          );
        })}
        {results.length ? null : <p className="px-3 py-8 text-center text-table text-muted">Nothing matches “{query}”</p>}
      </div>
    </>
  );
}
