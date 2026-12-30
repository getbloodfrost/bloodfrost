import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { api, captureSession, isCurrentSession, sessionSignal, type SessionMutationContext } from "./api";
import { logRange, type LogFilters } from "./metrics";
import { modelCatalog } from "./models";
import type {
  AnalyticsMetric,
  GroupByDim,
  AuditPageResponse,
  AuthStatus,
  CreatedInvitation,
  HealthCheck,
  Invitation,
  KeyCreate,
  KeyPatch,
  KeySecretResponse,
  LogPage,
  ProvidersDocument,
  PublicInviteInfo,
  RequestLog,
  StorageInfo,
  SystemInfo,
  Team,
  TeamMember,
  TimeSeries,
  UpdateStatus,
  User,
  UserRole,
  VirtualKey,
  WindowId,
} from "../types";

export const queryKeys = {
  authStatus: ["auth", "status"] as const,
  inviteLookup: (token: string) => ["auth", "invite", token] as const,
  teams: ["teams"] as const,
  keys: ["keys"] as const,
  users: ["users"] as const,
  invitations: ["invitations"] as const,
  logs: ["logs"] as const,
  timeseries: ["timeseries"] as const,
  auditLogs: ["auditLogs"] as const,
  providers: ["providers"] as const,
  health: ["health"] as const,
  systemInfo: ["system", "info"] as const,
  storage: ["system", "storage"] as const,
  updates: ["system", "updates"] as const,
};

function queryString(params: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") query.set(name, String(value));
  }
  return query.toString();
}

export function useAuthStatus() {
  return useQuery({
    queryKey: queryKeys.authStatus,
    queryFn: ({ signal }) => api<AuthStatus>("/api/auth/status", { auth: false, signal }),
    staleTime: 30_000,
  });
}

export function useInviteLookup(token: string) {
  return useQuery({
    queryKey: queryKeys.inviteLookup(token),
    queryFn: ({ signal }) =>
      api<PublicInviteInfo>(`/api/auth/invite?token=${encodeURIComponent(token)}`, { auth: false, signal }),
    enabled: Boolean(token),
    retry: false,
  });
}

export function useTeams(enabled = true) {
  return useQuery({
    queryKey: queryKeys.teams,
    queryFn: async ({ signal }) => (await api<{ teams: Team[] }>("/api/teams", { signal })).teams,
    enabled,
  });
}

export function useKeys({ enabled = true, live = false } = {}) {
  return useQuery({
    queryKey: queryKeys.keys,
    queryFn: async ({ signal }) => (await api<{ keys: VirtualKey[] }>("/api/virtual-keys", { signal })).keys,
    enabled,
    // RPM windows last a minute, so pages that show them stay fresh.
    refetchInterval: live ? 5_000 : false,
  });
}

// Per-key consumption for Analytics. Same record as useKeys, served by the usage route.
export function useKeyUsage() {
  return useQuery({
    queryKey: [...queryKeys.keys, "usage"],
    queryFn: async ({ signal }) => (await api<{ usage: VirtualKey[] }>("/api/governance/usage", { signal })).usage,
    refetchInterval: 5_000,
  });
}

export function useUsers(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.users,
    queryFn: async ({ signal }) => (await api<{ users: User[] }>("/api/users", { signal })).users,
    enabled,
  });
}

export function useInvitations(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.invitations,
    queryFn: async ({ signal }) => (await api<{ invitations: Invitation[] }>("/api/invitations", { signal })).invitations,
    enabled,
  });
}

export function useRecentLogs(
  params: { limit?: number; search?: string; outcome?: string; status?: string },
  enabled = true,
) {
  return useQuery({
    queryKey: [...queryKeys.logs, "recent", params],
    queryFn: ({ signal }) =>
      api<LogPage>(
        `/api/governance/logs?${queryString({
          limit: params.limit ?? 8,
          search: params.search || undefined,
          outcome: params.outcome || undefined,
          status: params.status || undefined,
        })}`,
        { signal },
      ),
    placeholderData: keepPreviousData,
    enabled,
  });
}

function logPage(filters: LogFilters, limit: number, cursor: number | null, signal: AbortSignal) {
  const { since, until } = logRange(filters);
  const query = queryString({
    limit,
    before_id: cursor ?? undefined,
    search: filters.search,
    outcome: filters.outcome,
    status: filters.status,
    model: filters.model,
    model_view: filters.model_view,
    key_id: filters.key_id,
    team_id: filters.team_id,
    since: since || undefined,
    until: Number.isFinite(until) ? until : undefined,
  });
  return api<LogPage>(`/api/governance/logs?${query}`, { signal });
}

const PAGE_ROWS = 50;

async function logRows(filters: LogFilters, cursor: number | null, signal: AbortSignal) {
  const page = await logPage(filters, PAGE_ROWS, cursor, signal);
  return {
    rows: page.logs,
    next: page.next_before_id,
    retained: page.total_retained,
    matched: page.total_matched,
    limit: page.retention_limit,
  };
}

export function useLogTable(filters: LogFilters, refetchInterval: number | false) {
  return useInfiniteQuery({
    queryKey: [...queryKeys.logs, "table", filters],
    queryFn: ({ pageParam, signal }) => logRows(filters, pageParam, signal),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.next,
    placeholderData: keepPreviousData,
    refetchInterval,
  });
}

// Newest matching rows, polled while the table itself is held still for reading.
export function useLogHead(filters: LogFilters, enabled: boolean) {
  return useQuery({
    queryKey: [...queryKeys.logs, "head", filters],
    queryFn: async ({ signal }) => (await logRows(filters, null, signal)).rows,
    enabled,
    refetchInterval: 2_500,
    gcTime: 0,
  });
}

export function useLogDetail(id: number | undefined, enabled: boolean) {
  return useQuery({
    queryKey: [...queryKeys.logs, "detail", id],
    queryFn: ({ signal }) => api<RequestLog>(`/api/governance/logs/${id}`, { signal }),
    enabled: enabled && Boolean(id),
    retry: false,
  });
}

// Finds the record a Playground run just wrote, once the gateway has persisted it.
export async function findPlaygroundLog(keyId: number, model: string, since: number, signal: AbortSignal) {
  const query = queryString({ limit: 5, key_id: keyId, model, since });
  for (let attempt = 0; attempt < 4; attempt++) {
    if (attempt) await new Promise((resolve) => setTimeout(resolve, 250));
    const page = await api<LogPage>(`/api/governance/logs?${query}`, { signal });
    const found = page.logs.find((log) => log.endpoint === "/api/playground/chat");
    if (found) return found;
  }
  return null;
}

export interface SeriesFilters {
  window: WindowId;
  team_id?: number;
  key_id?: number;
  model?: string;
  model_view?: LogFilters["model_view"];
  outcome?: string;
  status?: string;
  provider?: string;
  upstream?: string;
  team_ids?: string;
  key_ids?: string;
  search?: string;
  since?: number;
  until?: number;
  group_by?: GroupByDim;
  metric?: AnalyticsMetric;
  top?: number;
}

export function useTimeseries(filters: SeriesFilters, enabled = true) {
  return useQuery({
    queryKey: [...queryKeys.timeseries, filters],
    queryFn: ({ signal }) =>
      api<TimeSeries>(
        `/api/governance/timeseries?${queryString({
          window: filters.window,
          team_id: filters.team_id,
          key_id: filters.key_id,
          model: filters.model,
          model_view: filters.model_view,
          outcome: filters.outcome,
          status: filters.status,
          provider: filters.provider,
          upstream: filters.upstream,
          team_ids: filters.team_ids,
          key_ids: filters.key_ids,
          search: filters.search,
          since: filters.since,
          until: filters.until,
          group_by: filters.group_by,
          metric: filters.metric,
          top: filters.top,
        })}`,
        { signal },
      ),
    placeholderData: keepPreviousData,
    enabled,
  });
}

export interface AuditFilters {
  action?: string;
  search?: string;
}

export function useAuditLogs(filters: AuditFilters) {
  return useInfiniteQuery({
    queryKey: [...queryKeys.auditLogs, filters],
    queryFn: ({ pageParam, signal }) =>
      api<AuditPageResponse>(
        `/api/governance/audit-logs?${queryString({ limit: 50, before_id: pageParam ?? undefined, ...filters })}`,
        { signal },
      ),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.next_before_id,
    placeholderData: keepPreviousData,
  });
}

export function useProviders(enabled = true) {
  return useQuery({
    queryKey: queryKeys.providers,
    queryFn: ({ signal }) => api<ProvidersDocument>("/api/providers", { signal }),
    enabled,
  });
}

export function useSystemInfo(enabled = true) {
  return useQuery({
    queryKey: queryKeys.systemInfo,
    queryFn: ({ signal }) => api<SystemInfo>("/api/system/info", { signal }),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useStorageInfo(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.storage,
    queryFn: ({ signal }) => api<StorageInfo>("/api/system/storage", { signal }),
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}

export function useUpdateStatus(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.updates,
    queryFn: ({ signal }) => api<UpdateStatus>("/api/system/updates", { signal }),
    enabled,
    staleTime: 60_000,
    retry: false,
  });
}

export function useUpdateSettingsMutation() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: captureSession,
    mutationFn: (enabled: boolean) =>
      api<UpdateStatus>("/api/system/updates", { method: "PATCH", body: { enabled } }),
    onSuccess: (status, _enabled, context) => {
      if (!isCurrentSession(context)) return;
      qc.setQueryData(queryKeys.updates, status);
    },
  });
}

export function useCheckUpdatesMutation() {
  const qc = useQueryClient();
  return useMutation({
    onMutate: captureSession,
    mutationFn: (opts?: { auto?: boolean }) =>
      api<UpdateStatus>("/api/system/updates/check", {
        method: "POST",
        body: opts?.auto ? { auto: true } : {},
      }),
    onSuccess: (status, _variables, context) => {
      if (!isCurrentSession(context)) return;
      qc.setQueryData(queryKeys.updates, status);
    },
  });
}

const selectModels = (data: ProvidersDocument) => modelCatalog(data.routes);

export function useModels(enabled = true) {
  return useQuery({
    // Browser sessions can read configured routes through the management API;
    // the inference model-list endpoint requires a key and may be blocked by a WAF.
    queryKey: queryKeys.providers,
    queryFn: ({ signal }) => api<ProvidersDocument>("/api/providers", { signal }),
    enabled,
    select: selectModels,
  });
}

// Latest probe result per upstream, filled in by useHealthMutation.
export function useHealthResults(): Record<string, HealthCheck> {
  return (
    useQuery<Record<string, HealthCheck>>({
      queryKey: queryKeys.health,
      queryFn: () => ({}),
      enabled: false,
      initialData: {},
    }).data ?? {}
  );
}

export function healthMutationOptions(qc: QueryClient) {
  return {
    onMutate: captureSession,
    mutationFn: (upstream: string) =>
      api<HealthCheck[]>("/api/providers/health", {
        method: "POST",
        body: { upstream },
        signal: sessionSignal(),
      }),
    onSuccess: (checks: HealthCheck[], _upstream: string, context: SessionMutationContext) => {
      // A response can resolve even when its fetch was aborted by a test or a
      // non-compliant transport. Never let that stale result touch the new cache.
      if (!isCurrentSession(context)) return;
      qc.setQueryData<Record<string, HealthCheck>>(queryKeys.health, (old) => ({
        ...old,
        ...Object.fromEntries(checks.map((check) => [check.name, check])),
      }));
    },
  };
}

export function useHealthMutation() {
  const qc = useQueryClient();
  return useMutation(healthMutationOptions(qc));
}

// Runs a management write, then refreshes what it changed plus the audit trail.
function useWrite<Input, Output>(write: (input: Input) => Promise<Output>, ...changed: QueryKey[]) {
  const qc = useQueryClient();
  return useMutation({
    onMutate: captureSession,
    mutationFn: write,
    onSuccess: (_output, _input, context) => {
      if (!isCurrentSession(context)) return;
      for (const queryKey of [...changed, queryKeys.auditLogs]) void qc.invalidateQueries({ queryKey });
    },
  });
}

export function useCreateKeyMutation() {
  return useWrite(
    (body: KeyCreate) => api<KeySecretResponse>("/api/virtual-keys", { method: "POST", body }),
    queryKeys.keys,
  );
}

export function useUpdateKeyMutation() {
  return useWrite(
    ({ id, patch }: { id: number; patch: KeyPatch }) =>
      api<VirtualKey>(`/api/virtual-keys/${id}`, { method: "PATCH", body: patch }),
    queryKeys.keys,
  );
}

export function useRotateKeyMutation() {
  return useWrite(
    (id: number) => api<KeySecretResponse>(`/api/virtual-keys/${id}/rotate`, { method: "POST" }),
    queryKeys.keys,
  );
}

export function useRevokeKeyMutation() {
  return useWrite((id: number) => api<VirtualKey>(`/api/virtual-keys/${id}`, { method: "DELETE" }), queryKeys.keys);
}

export function useCreateTeamMutation() {
  return useWrite(
    (body: Omit<Team, "id" | "members">) => api<Team>("/api/teams", { method: "POST", body }),
    queryKeys.teams,
  );
}

export function useUpdateTeamMutation() {
  return useWrite(
    ({ id, ...body }: Omit<Team, "members">) =>
      api<Team>(`/api/teams/${id}`, { method: "PUT", body }),
    queryKeys.teams,
  );
}

export function useDeleteTeamMutation() {
  return useWrite(
    (id: number) => api<unknown>(`/api/teams/${id}`, { method: "DELETE" }),
    queryKeys.teams,
    queryKeys.invitations,
    queryKeys.keys,
  );
}

export function useSetUserRoleMutation() {
  return useWrite(
    ({ id, role }: Pick<User, "id" | "role">) => api<User>(`/api/users/${id}/role`, { method: "PUT", body: { role } }),
    queryKeys.users,
  );
}

export function useSaveMemberMutation() {
  return useWrite(
    ({ teamId, userId, role }: { teamId: number; userId: number; role: UserRole }) =>
      api<TeamMember>(`/api/teams/${teamId}/members`, { method: "POST", body: { user_id: userId, role } }),
    queryKeys.teams,
  );
}

export function useRemoveMemberMutation() {
  return useWrite(
    ({ teamId, userId }: { teamId: number; userId: number }) =>
      api<unknown>(`/api/teams/${teamId}/members/${userId}`, { method: "DELETE" }),
    queryKeys.teams,
  );
}

export function useCreateInvitationMutation() {
  return useWrite(
    (body: { email: string; role: UserRole; team_ids: number[]; expires_in_hours: number }) =>
      api<CreatedInvitation>("/api/invitations", { method: "POST", body }),
    queryKeys.invitations,
  );
}

export function useRevokeInvitationMutation() {
  return useWrite(
    (id: number) => api<Invitation>(`/api/invitations/${id}`, { method: "DELETE" }),
    queryKeys.invitations,
  );
}

export function useCreateUserMutation() {
  return useWrite(
    (body: { email: string; password: string; role: UserRole }) => api<User>("/api/users", { method: "POST", body }),
    queryKeys.users,
  );
}

export function useSetUserStatusMutation() {
  return useWrite(
    ({ userId, disabled }: { userId: number; disabled: boolean }) =>
      api<User>(`/api/users/${userId}/status`, { method: "PUT", body: { disabled } }),
    queryKeys.users,
  );
}

export function useChangePasswordMutation() {
  return useWrite((body: { current_password: string; new_password: string }) =>
    api<unknown>("/api/auth/change-password", { method: "POST", body }),
  );
}
