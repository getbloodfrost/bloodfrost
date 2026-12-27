import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type {
  AuditLog,
  AuthStatus,
  CreatedInvitation,
  Invitation,
  KeySecretResponse,
  ModelItem,
  ProvidersDocument,
  PublicInviteInfo,
  RequestLog,
  Team,
  TeamMember,
  UsageEntry,
  User,
  UserRole,
  VirtualKey,
} from "../types";

export const queryKeys = {
  authStatus: ["auth", "status"] as const,
  me: ["auth", "me"] as const,
  inviteLookup: (token: string) => ["auth", "invite", token] as const,
  teams: ["teams"] as const,
  keys: ["keys"] as const,
  users: ["users"] as const,
  invitations: ["invitations"] as const,
  usage: ["usage"] as const,
  logs: ["logs"] as const,
  auditLogs: ["auditLogs"] as const,
  providers: ["providers"] as const,
  models: ["models"] as const,
};

export function useAuthStatus() {
  return useQuery({
    queryKey: queryKeys.authStatus,
    queryFn: () => api<AuthStatus>("/api/auth/status", { auth: false }),
    staleTime: 30_000,
  });
}

export function useInviteLookup(token: string) {
  return useQuery({
    queryKey: queryKeys.inviteLookup(token),
    queryFn: () =>
      api<PublicInviteInfo>(`/api/auth/invite?token=${encodeURIComponent(token)}`, {
        auth: false,
      }),
    enabled: Boolean(token),
    retry: false,
  });
}

export function useTeams(enabled = true) {
  return useQuery({
    queryKey: queryKeys.teams,
    queryFn: async () => (await api<{ teams: Team[] }>("/api/teams")).teams,
    enabled,
  });
}

export function useKeys(enabled = true) {
  return useQuery({
    queryKey: queryKeys.keys,
    queryFn: async () => (await api<{ keys: VirtualKey[] }>("/api/virtual-keys")).keys,
    enabled,
  });
}

export function useUsers(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.users,
    queryFn: async () => (await api<{ users: User[] }>("/api/users")).users,
    enabled,
  });
}

export function useInvitations(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.invitations,
    queryFn: async () => (await api<{ invitations: Invitation[] }>("/api/invitations")).invitations,
    enabled,
  });
}

export function useUsage(enabled = true) {
  return useQuery({
    queryKey: queryKeys.usage,
    queryFn: async () => (await api<{ usage: UsageEntry[] }>("/api/governance/usage")).usage,
    enabled,
  });
}

export function useLogs(enabled = true) {
  return useQuery({
    queryKey: queryKeys.logs,
    queryFn: async () => (await api<{ logs: RequestLog[] }>("/api/governance/logs")).logs,
    enabled,
  });
}

export function useAuditLogs(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.auditLogs,
    queryFn: async () => (await api<{ logs: AuditLog[] }>("/api/governance/audit-logs")).logs,
    enabled,
  });
}

export function useProviders(enabled = true) {
  return useQuery({
    queryKey: queryKeys.providers,
    queryFn: () => api<ProvidersDocument>("/api/providers"),
    enabled,
  });
}

export function useModels(enabled = true) {
  return useQuery({
    queryKey: queryKeys.models,
    queryFn: async () => (await api<{ data: ModelItem[] }>("/v1/models")).data || [],
    enabled,
  });
}

export function useCreateKeyMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      team_id: number;
      name: string;
      max_requests: number;
      max_tokens: number;
      rpm_limit: number;
    }) => api<KeySecretResponse>("/api/virtual-keys", { method: "POST", body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.keys });
      void qc.invalidateQueries({ queryKey: queryKeys.usage });
      void qc.invalidateQueries({ queryKey: queryKeys.auditLogs });
    },
  });
}

export function useRotateKeyMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (keyId: number) =>
      api<KeySecretResponse>(`/api/virtual-keys/${keyId}/rotate`, { method: "POST" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.keys });
      void qc.invalidateQueries({ queryKey: queryKeys.auditLogs });
    },
  });
}

export function useRevokeKeyMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (keyId: number) =>
      api<VirtualKey>(`/api/virtual-keys/${keyId}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.keys });
      void qc.invalidateQueries({ queryKey: queryKeys.auditLogs });
    },
  });
}

export function useCreateTeamMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { name: string; allowed_models: string[] }) =>
      api<Team>("/api/teams", { method: "POST", body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.teams });
      void qc.invalidateQueries({ queryKey: queryKeys.auditLogs });
    },
  });
}

export function useUpdateTeamMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, name, allowed_models }: { id: number; name: string; allowed_models: string[] }) =>
      api<Team>(`/api/teams/${id}`, { method: "PUT", body: { name, allowed_models } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.teams });
      void qc.invalidateQueries({ queryKey: queryKeys.auditLogs });
    },
  });
}

export function useSaveMemberMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ teamId, userId, role }: { teamId: number; userId: number; role: UserRole }) =>
      api<TeamMember>(`/api/teams/${teamId}/members`, {
        method: "POST",
        body: { user_id: userId, role },
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.teams });
      void qc.invalidateQueries({ queryKey: queryKeys.auditLogs });
    },
  });
}

export function useRemoveMemberMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ teamId, userId }: { teamId: number; userId: number }) =>
      api<Record<string, unknown>>(`/api/teams/${teamId}/members/${userId}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.teams });
      void qc.invalidateQueries({ queryKey: queryKeys.auditLogs });
    },
  });
}

export function useCreateInvitationMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      email: string;
      role: UserRole;
      team_ids: number[];
      expires_in_hours: number;
    }) => api<CreatedInvitation>("/api/invitations", { method: "POST", body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.invitations });
      void qc.invalidateQueries({ queryKey: queryKeys.auditLogs });
    },
  });
}

export function useRevokeInvitationMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: number) =>
      api<Invitation>(`/api/invitations/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.invitations });
      void qc.invalidateQueries({ queryKey: queryKeys.auditLogs });
    },
  });
}

export function useCreateUserMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { email: string; password: string; role: UserRole }) =>
      api<User>("/api/users", { method: "POST", body }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.users });
      void qc.invalidateQueries({ queryKey: queryKeys.auditLogs });
    },
  });
}

export function useSetUserStatusMutation() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, disabled }: { userId: number; disabled: boolean }) =>
      api<User>(`/api/users/${userId}/status`, { method: "PUT", body: { disabled } }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: queryKeys.users });
      void qc.invalidateQueries({ queryKey: queryKeys.auditLogs });
    },
  });
}

export function useChangePasswordMutation() {
  return useMutation({
    mutationFn: (body: { current_password: string; new_password: string }) =>
      api<Record<string, unknown>>("/api/auth/change-password", { method: "POST", body }),
  });
}
