export type UserRole = "admin" | "member";

export type GroupByDim = "team" | "key" | "model" | "provider" | "upstream" | "user" | "outcome" | "none";
export type AnalyticsMetric = "tokens" | "requests" | "errors" | "cost";
export type AnalyticsTab = "overview" | "teams" | "keys" | "models" | "providers" | "users";

export interface User {
  impersonating?: boolean;
  impersonated_by?: Pick<User, "id" | "email">;
  id: number;
  email: string;
  role: UserRole;
  disabled: boolean;
}

export interface AuthStatus {
  authenticated: boolean;
  bootstrapped: boolean;
  signup_enabled: boolean;
  passkeys_enabled: boolean;
}

export interface LoginResponse {
  user: User;
}

export interface TeamMember {
  user_id: number;
  role: UserRole;
}

export type CalendarPeriod = "day" | "week" | "month" | "quarter" | "year";

export interface UsageLimit {
  calendar?: CalendarPeriod;
  window_seconds: number;
  max_requests?: number;
  max_tokens?: number;
  max_cost_microusd?: number;
}

export interface LimitScope {
  limits?: UsageLimit[];
  limit_usage?: Array<{
    calendar?: CalendarPeriod;
    window_seconds: number;
    requests: number;
    total_tokens: number;
    cost_microusd: number;
    next_expiry_at: number;
  }>;
}

export interface Team extends LimitScope {
  parent_team_id?: number;
  members_can_create_keys: boolean;
  max_keys_per_member: number;
  default_key_max_requests: number;
  default_key_max_tokens: number;
  default_key_rpm_limit: number;
  id: number;
  name: string;
  allowed_models: string[];
  members: TeamMember[];
}

export interface VirtualKey extends LimitScope {
  id: number;
  key_id: number;
  team_id: number;
  owner_user_id: number;
  name: string;
  key_prefix: string;
  revoked: boolean;
  created_at: number;
  last_used_at: number;
  expires_at: number;
  allowed_models: string[];
  requests: number;
  max_requests: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_microusd?: number;
  max_tokens: number;
  rpm_limit: number;
  rpm_used: number;
  rpm_reset_at: number;
}

export interface KeyPolicy {
  limits?: UsageLimit[];
  max_requests: number;
  max_tokens: number;
  rpm_limit: number;
  expires_at: number;
  allowed_models: string[];
}

export type KeyCreate = KeyPolicy & { team_id: number; name: string };
export type KeyPatch = Partial<KeyPolicy & { name: string }>;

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

export interface RequestLog {
  id: number;
  request_id: string;
  metadata_version: number;
  timestamp: number;
  key_id: number;
  team_id: number;
  endpoint: string;
  model: string;
  canonical_model?: string;
  upstream: string;
  upstream_model: string;
  provider: string;
  stream: boolean;
  attempts: number;
  failovers: number;
  cache_status: string;
  latency_ms: number;
  status: number;
  outcome: string;
  error_code: string;
  usage_known: boolean;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_microusd?: number;
}

export interface LogPage {
  logs: RequestLog[];
  next_before_id: number | null;
  has_more: boolean;
  total_matched: number;
  total_retained: number;
  retention_limit: number;
}

export interface AuditLog {
  id: number;
  timestamp: number;
  actor: string;
  action: string;
  target: string;
  target_label: string;
  detail: string;
}

export interface AuditPageResponse {
  audit_logs: AuditLog[];
  next_before_id: number | null;
  has_more: boolean;
  total_matched: number;
}

export type WindowId = "1h" | "24h" | "7d" | "30d" | "90d" | "365d";

export interface UsageBucket {
  timestamp: number;
  requests: number;
  errors: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  latency_avg_ms: number;
  latency_samples: number;
  latency_p50_ms?: number;
  latency_p95_ms?: number;
  cache_hits?: number;
  failovers?: number;
  cost_microusd?: number;
}

export interface ModelUsage {
  model: string;
  requests: number;
  errors: number;
  total_tokens: number;
  latency_avg_ms: number;
  latency_samples: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  error_rate?: number;
  latency_p50_ms?: number;
  latency_p95_ms?: number;
  failovers?: number;
  cache_hits?: number;
  cost_microusd?: number;
  cost_usd?: number;
}

export interface DimensionStats {
  key: string;
  id: number;
  label: string;
  sublabel: string;
  team_id: number;
  requests: number;
  errors: number;
  error_rate: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_microusd: number;
  cost_usd: number;
  latency_avg_ms: number;
  latency_p50_ms: number;
  latency_p95_ms: number;
  latency_samples: number;
  failovers: number;
  cache_hits: number;
}

export interface GroupedPoint {
  requests: number;
  errors: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_microusd: number;
  latency_avg_ms: number;
  latency_samples: number;
}

export interface GroupedSeries {
  key: string;
  id: number;
  label: string;
  sublabel: string;
  is_other: boolean;
  requests: number;
  errors: number;
  total_tokens: number;
  cost_microusd: number;
  points: GroupedPoint[];
}

export interface TimeSeries {
  window: WindowId;
  bucket_seconds: number;
  coverage_start: number;
  retention_limit: number;
  partial: boolean;
  summary: {
    requests: number;
    errors: number;
    error_rate: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    latency_avg_ms: number;
    latency_p50_ms: number;
    latency_p95_ms: number;
    failovers: number;
    latency_p99_ms?: number;
    cache_hits?: number;
    cache_hit_rate?: number;
    cost_microusd?: number;
    cost_usd?: number;
    active_teams?: number;
    active_keys?: number;
    active_models?: number;
    rollup_backed?: boolean;
  };
  by_model: ModelUsage[];
  model_aliases?: Array<{ alias: string; model: string }>;
  buckets: UsageBucket[];
  group_by?: GroupByDim;
  by_team?: DimensionStats[];
  by_key?: DimensionStats[];
  by_provider?: DimensionStats[];
  by_upstream?: DimensionStats[];
  by_user?: DimensionStats[];
  by_outcome?: DimensionStats[];
  by_cache_status?: DimensionStats[];
  grouped_series?: GroupedSeries[];
}

export interface UpstreamInfo {
  name: string;
  addr: string;
  provider: string;
  tls: boolean;
  auth_declared: boolean;
  credential_count?: number;
  auth_configured: boolean;
}

interface RouteTarget {
  upstream: string;
  model: string;
  weight?: number;
}

export interface RouteRule {
  when: {
    team_id?: number;
    key_id?: number;
    path?: string;
    stream?: boolean | null;
    min_body_bytes?: number;
    max_body_bytes?: number;
    header?: string;
    equals?: string;
  };
  targets: RouteTarget[];
}

export interface RouteInfo {
  model: string;
  aliases?: string[];
  targets: RouteTarget[];
  rules?: RouteRule[];
  input_cost_per_1m_usd?: number;
  output_cost_per_1m_usd?: number;
}

export interface McpServerInfo {
  name: string;
  prefix: string;
  endpoint: string;
  enabled: boolean;
}

export interface ProvidersDocument {
  zero_log: boolean;
  upstreams: UpstreamInfo[];
  routes: RouteInfo[];
  mcp_servers: McpServerInfo[];
}

export interface HealthCheck {
  name: string;
  status: "reachable" | "unreachable";
  latency_ms: number;
  checked_at: number;
  check: "tcp" | "tls";
  error_code: string;
}

export interface ModelItem {
  id: string;
  object: string;
}

export interface SystemInfo {
  version: string;
  commit: string;
  short_commit: string;
  channel: string;
  display: string;
}

export interface StorageInfo {
  driver: "sqlite" | "postgres" | "file" | string;
  location: string;
  log_retention_days: number;
  rollup_retention_days: number;
  max_logs: number;
  total_logs: number;
  total_rollups: number;
  oldest_log_at: number;
  newest_log_at: number;
  migrated_from_file: boolean;
}

export interface UpdateStatus {
  enabled: boolean;
  disabled_by_env: boolean;
  enabled_by_config: boolean;
  is_dev_build: boolean;
  current_version: string;
  current_channel: string;
  last_checked_at: number;
  latest_tag: string;
  latest_version: string;
  latest_channel: string;
  latest_published_at: string;
  update_available: boolean;
  last_error: string;
}
