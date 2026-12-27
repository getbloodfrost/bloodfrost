export type UserRole = "admin" | "member";

export interface User {
  id: number;
  email: string;
  role: UserRole;
  disabled: boolean;
}

export interface AuthStatus {
  bootstrapped: boolean;
  signup_enabled: boolean;
}

export interface LoginResponse {
  token: string;
  user?: User;
}

export interface TeamMember {
  user_id: number;
  role: UserRole;
}

export interface Team {
  id: number;
  name: string;
  allowed_models: string[];
  members: TeamMember[];
}

export interface VirtualKey {
  id: number;
  team_id: number;
  owner_user_id: number;
  name: string;
  revoked: boolean;
  requests: number;
  max_requests: number;
  total_tokens: number;
  max_tokens: number;
  rpm_limit: number;
}

export interface KeySecretResponse {
  id: number;
  team_id: number;
  owner_user_id: number;
  name: string;
  key: string;
}

export type InvitationStatus = "pending" | "accepted" | "expired" | "revoked";

export interface Invitation {
  id: number;
  email: string;
  role: UserRole;
  team_ids: number[];
  team_names: string[];
  created_by: string;
  created_at: number;
  expires_at: number;
  accepted_at: number;
  revoked: boolean;
  status: InvitationStatus;
}

export interface CreatedInvitation extends Invitation {
  token: string;
  invite_path: string;
}

export interface PublicInviteInfo {
  email: string;
  role: UserRole;
  team_ids: number[];
  team_names: string[];
  expires_at: number;
}

export interface UsageEntry {
  key_id: number;
  team_id: number;
  requests: number;
  max_requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  max_tokens: number;
  rpm_limit: number;
}

export interface RequestLog {
  id: number;
  key_id: number;
  team_id: number;
  model: string;
  status: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  timestamp: number;
}

export interface AuditLog {
  actor: string;
  action: string;
  target: string;
  detail: string;
}

export interface UpstreamInfo {
  name: string;
  addr?: string;
  provider?: string;
  tls?: boolean;
  base_path?: string;
}

export interface RouteTargetInfo {
  upstream: string;
  model: string;
}

export interface RouteInfo {
  model: string;
  targets: RouteTargetInfo[];
}

export interface ProvidersDocument {
  upstreams: UpstreamInfo[];
  routes: RouteInfo[];
  mcp_servers?: Array<{ name: string; addr: string; prefix?: string; path?: string }>;
}

export interface ModelItem {
  id: string;
  object: string;
}

export type ViewId =
  | "overview"
  | "keys"
  | "teams"
  | "users"
  | "providers"
  | "usage"
  | "logs"
  | "audit";
