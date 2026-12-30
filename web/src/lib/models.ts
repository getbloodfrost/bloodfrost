import type { RouteInfo } from "../types";

// Permissions follow explicit aliases only. Analytics can group additional
// routes which still have independent team and key grants.
export function modelCatalog(routes: RouteInfo[]) {
  const aliases = new Map<string, string[]>();
  const byAlias = new Map<string, string>();
  for (const route of routes) {
    aliases.set(route.model, route.aliases ?? []);
    for (const alias of route.aliases ?? []) byAlias.set(alias, route.model);
  }
  const names = Array.from(aliases.keys());
  const canonical = (name: string) => byAlias.get(name) ?? name;
  // Keep unknown grants, including MCP permissions, when editing a policy.
  const grants = (models: string[]) => Array.from(new Set(models.map(canonical)));
  const callable = (team: string[], key: string[]) => {
    const allowed = new Set(team.map(canonical));
    const restricted = new Set(key.map(canonical));
    return names.filter((name) => !name.startsWith("mcp:") && allowed.has(name) && (!key.length || restricted.has(name)));
  };
  return { names, aliases, canonical, grants, callable };
}

export type ModelCatalog = ReturnType<typeof modelCatalog>;
export const emptyCatalog = modelCatalog([]);
