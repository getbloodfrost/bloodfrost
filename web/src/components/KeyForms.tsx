import { useState, type FormEvent, type JSX } from "react";
import { Link, useNavigate } from "@tanstack/react-router";
import { MessageSquare } from "lucide-react";
import { ModelPicker } from "@/components/ModelPicker";
import { SnippetTabs } from "@/components/Snippets";
import { LimitEditor, LimitUsage, limitDrafts, limitPatch, validateLimits } from "@/components/UsageLimits";
import { VirtualKeysInfoTooltip } from "@/components/VirtualKeysInfoTooltip";
import { Button, buttonClass } from "@/components/ui/button";
import { SearchCombobox } from "@/components/ui/combobox";
import { DialogActions, ModalDialog } from "@/components/ui/dialog";
import { InspectorDrawer } from "@/components/ui/drawer";
import { Alert, CopyButton, EmptyState, Facts, FormError, Quota } from "@/components/ui/feedback";
import { Field, Input, Select } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { errorMessage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { emptyCatalog, type ModelCatalog } from "@/lib/models";
import { useCreateKeyMutation, useKeys, useModels, useTeams, useUpdateKeyMutation } from "@/lib/queries";
import { chatSnippets } from "@/lib/snippets";
import { formatAgo, formatFull, formatNumber, nowSecs, plural, toDatetimeLocal } from "@/lib/utils";
import type { KeyPatch, KeyPolicy, KeySecretResponse, Team, VirtualKey } from "@/types";

/** Editable text for a policy. Blank limits inherit any member ceilings. A blank expiry means never. */
interface PolicyDraft {
  windows: ReturnType<typeof limitDrafts>;
  maxRequests: string;
  maxTokens: string;
  rpm: string;
  expires: string;
  models: string[];
}

const LIMITS = [
  { field: "rpm", label: "RPM limit" },
  { field: "maxRequests", label: "Total requests" },
  { field: "maxTokens", label: "Total tokens" },
] as const;

function draftOf(key?: VirtualKey): PolicyDraft {
  const cap = (n: number | undefined) => (n ? String(n) : "");
  return {
    windows: limitDrafts(key?.limits),
    maxRequests: cap(key?.max_requests),
    maxTokens: cap(key?.max_tokens),
    rpm: cap(key?.rpm_limit),
    expires: toDatetimeLocal(key?.expires_at ?? 0),
    models: key?.allowed_models ?? [],
  };
}

function limitError(value: string): string {
  const n = Number(value);
  return value === "" || (Number.isSafeInteger(n) && n >= 0) ? "" : "Enter a whole number, or leave blank for unlimited.";
}

function policyOf(draft: PolicyDraft): KeyPolicy {
  const cap = (value: string) => (value === "" ? 0 : Number(value));
  return {
    limits: validateLimits(draft.windows).limits,
    max_requests: cap(draft.maxRequests),
    max_tokens: cap(draft.maxTokens),
    rpm_limit: cap(draft.rpm),
    expires_at: draft.expires ? Math.floor(new Date(draft.expires).getTime() / 1000) : 0,
    allowed_models: draft.models,
  };
}

function draftValid(draft: PolicyDraft): boolean {
  return LIMITS.every(({ field }) => !limitError(draft[field])) && !!validateLimits(draft.windows).limits;
}

// One sentence saying what the key will and will not allow, before it is saved.
function describePolicy(policy: KeyPolicy, team: Team | undefined, configured: ModelCatalog): string {
  const teamModels = team?.allowed_models ?? [];
  const callable = configured.callable(teamModels, policy.allowed_models);
  const teamCallable = configured.callable(teamModels, []);
  let models: string;
  if (!team) {
    models = "call every model its team allows";
  } else if (!teamCallable.length) {
    models = teamModels.length
      ? `call no configured models from ${team.name}`
      : `call nothing yet, because ${team.name} allows no models`;
  } else if (policy.allowed_models.length) {
    models = callable.length
      ? `call ${callable.length} of ${plural(teamCallable.length, "callable model")} in ${team.name}`
      : `call no models with the current selection in ${team.name}`;
  } else {
    models = `call all ${plural(callable.length, "callable model")} in ${team.name}`;
  }
  const rate = policy.rpm_limit ? `, up to ${plural(policy.rpm_limit, "request")} per minute` : "";
  const windows = policy.limits?.length ? ` This key also has ${plural(policy.limits.length, "usage window")}.` : "";
  const caps = [
    policy.max_requests ? plural(policy.max_requests, "request") : "",
    policy.max_tokens ? plural(policy.max_tokens, "token") : "",
  ].filter(Boolean);
  const total = caps.length ? `It stops after ${caps.join(" or ")}` : "It has no total budget";
  const expiry = policy.expires_at ? `expires ${formatFull(policy.expires_at)}` : "never expires";
  return `This key can ${models}${rate}. ${total} and ${expiry}.${windows}`;
}

function PolicySummary({ policy, team }: { policy: KeyPolicy; team: Team | undefined }): JSX.Element {
  const configuredQuery = useModels();
  if (configuredQuery.data === undefined) {
    return (
      <p className="text-table text-muted">
        {configuredQuery.isError ? "Callable model summary unavailable." : "Loading callable model summary…"}
      </p>
    );
  }
  return <p>{describePolicy(policy, team, configuredQuery.data)}</p>;
}

function PolicyFields({
  draft,
  onChange,
  team,
  customer,
  ceilings,
  disabled = false,
  readOnly = false,
}: {
  draft: PolicyDraft;
  onChange: (draft: PolicyDraft) => void;
  team: Team | undefined;
  customer?: Team;
  ceilings?: Record<(typeof LIMITS)[number]["field"], number>;
  disabled?: boolean;
  readOnly?: boolean;
}): JSX.Element {
  const { isGlobalAdmin } = useAuth();
  const configuredQuery = useModels();
  const catalog = configuredQuery.data ?? emptyCatalog;
  const selected = catalog.grants(draft.models);
  const configuredReady = configuredQuery.data !== undefined;
  const teamModels = catalog.grants(team?.allowed_models ?? []);
  const teamCallable = catalog.callable(teamModels, []);
  const callable = catalog.callable(teamModels, selected);
  const set = (patch: Partial<PolicyDraft>) => onChange({ ...draft, ...patch });
  const setExpiryIn = (days: string) => set({ expires: days ? toDatetimeLocal(nowSecs() + Number(days) * 86400) : "" });
  return (
    <>
      <div className="space-y-1">
        <div className="flex items-baseline justify-between">
          <span className="text-table font-medium">Allowed models</span>
          <span className="text-meta text-muted">
            {selected.length ? `${selected.length} selected` : "None selected: inherits the team list"}
          </span>
        </div>
        <ModelPicker
          label="Allowed models"
          catalog={catalog}
          options={teamModels}
          selected={selected}
          onChange={(models) => set({ models })}
          disabled={disabled || !team}
          configured={configuredReady ? catalog.names : undefined}
        />
      </div>
      {team ? (
        <div className="rounded-md border border-border bg-canvas p-3" aria-live="polite">
          <p className="text-table font-medium">Callable with this key{configuredReady ? ` (${callable.length})` : ""}</p>
          {!configuredReady ? (
            configuredQuery.isError ? (
              <p role="alert" className="mt-1 text-meta text-warning">
                Could not load configured models: {errorMessage(configuredQuery.error)}
              </p>
            ) : (
              <p className="mt-1 text-meta text-muted">Loading configured models…</p>
            )
          ) : callable.length ? (
            <>
              <p className="mt-1 text-meta text-muted">
                {selected.length === 0
                  ? `Inheriting ${plural(teamCallable.length, "callable model")} from ${team.name}:`
                  : `Restricted to ${callable.length} of ${plural(teamCallable.length, "callable model")} in ${team.name}:`}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Callable models">
                {callable.map((model) => (
                  <code key={model} className="rounded border border-border bg-elevated px-1.5 py-0.5 font-mono text-meta text-foreground">
                    {model}
                  </code>
                ))}
              </div>
            </>
          ) : (
            <Alert tone="warn" className="mt-2">
              <p>
                {teamModels.length === 0 ? (
                  <>
                    Team {team.name} has no allowed models yet — this key won't be able to call any model until models are added to the team.{" "}
                    {isGlobalAdmin() ? (
                      <Link to="/teams" search={{ team: team.id }} className="font-medium underline">
                        Update team models
                      </Link>
                    ) : null}
                  </>
                ) : teamCallable.length === 0 ? (
                  `None of ${team.name}'s allowed models match a configured gateway route.`
                ) : (
                  `None of the selected key models are callable with ${team.name}. Choose one or more of the team's callable models.`
                )}
              </p>
            </Alert>
          )}
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-3">
        {LIMITS.map(({ field, label }) => (
          <Field key={field} label={label} error={limitError(draft[field])}>
            {(props) => (
              <Input
                {...props}
                inputMode="numeric"
                placeholder={ceilings?.[field] ? formatNumber(ceilings[field]) : "Unlimited"}
                disabled={disabled}
                value={draft[field]}
                onChange={(event) => set({ [field]: event.target.value.trim() })}
              />
            )}
          </Field>
        ))}
      </div>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_9rem]">
        <Field label="Expires">
          {(props) => (
            <Input {...props} type="datetime-local" disabled={disabled} value={draft.expires} onChange={(event) => set({ expires: event.target.value })} />
          )}
        </Field>
        <Field label="Quick set">
          {(props) => (
            <Select {...props} disabled={disabled} value={draft.expires ? "custom" : ""} onChange={(event) => setExpiryIn(event.target.value)}>
              <option value="">Never</option>
              <option value="7">In 7 days</option>
              <option value="30">In 30 days</option>
              <option value="90">In 90 days</option>
              {draft.expires ? <option value="custom">Custom</option> : null}
            </Select>
          )}
        </Field>
      </div>
      {!readOnly && <LimitEditor rows={draft.windows} onChange={windows => set({ windows })} disabled={disabled} />}
      {team && <LimitUsage scope={team} title={`Shared team limits · ${team.name}`} />}
      {customer && <LimitUsage scope={customer} title={`Shared customer limits · ${customer.name}`} />}
    </>
  );
}

export function CreateKeyDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (result: KeySecretResponse) => void;
}): JSX.Element {
  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Create virtual key"
      titleAccessory={<VirtualKeysInfoTooltip />}
    >
      <CreateKeyForm onClose={() => onOpenChange(false)} onCreated={onCreated} />
    </ModalDialog>
  );
}

export function memberPolicy(team: Team, admin: boolean, userId?: number) {
  return !admin && !team.members.some((member) => member.user_id === userId && member.role === "admin");
}

function CreateKeyForm({ onClose, onCreated }: { onClose: () => void; onCreated: (result: KeySecretResponse) => void }): JSX.Element {
  const { isGlobalAdmin, user } = useAuth();
  const keys = useKeys();
  const teamsQuery = useTeams();
  const catalog = useModels().data ?? emptyCatalog;
  const createKey = useCreateKeyMutation();
  const teams = teamsQuery.data ?? [];
  const [picked, setPicked] = useState("");
  const [name, setName] = useState("");
  const [draft, setDraft] = useState(() => draftOf());
  const [error, setError] = useState("");
  const teamId = picked || (teams.length === 1 ? String(teams[0].id) : "");
  const team = teams.find((item) => String(item.id) === teamId);
  const customer = isGlobalAdmin() ? teams.find(item => item.id === team?.parent_team_id) : undefined;

  const member = team && memberPolicy(team, isGlobalAdmin(), user?.id) ? team : undefined;
  const disabled = member && !member.members_can_create_keys;
  const count = keys.data?.filter((key) => key.team_id === team?.id && key.owner_user_id === user?.id && !key.revoked).length ?? 0;
  const cap = member?.max_keys_per_member ?? 0;
  const full = cap > 0 && count >= cap;
  const ceilings = member && {
    maxRequests: member.default_key_max_requests,
    maxTokens: member.default_key_max_tokens,
    rpm: member.default_key_rpm_limit,
  };
  const hints = ceilings ? LIMITS.filter(({ field }) => ceilings[field] > 0) : [];
  const exceeds = ceilings && hints.some(({ field }) => Number(draft[field]) > ceilings[field]);
  const blocked = disabled || full || exceeds || (cap > 0 && !keys.data);
  const effective = policyOf(draft);
  if (ceilings) {
    effective.max_requests ||= ceilings.maxRequests;
    effective.max_tokens ||= ceilings.maxTokens;
    effective.rpm_limit ||= ceilings.rpm;
  }

  if (teamsQuery.isPending) return <p className="py-6 text-center text-muted">Loading teams…</p>;
  if (teamsQuery.isError) return <FormError message={errorMessage(teamsQuery.error)} />;
  if (!teams.length) {
    return isGlobalAdmin() ? (
      <EmptyState
        className="py-4"
        title="Create a team first"
        description="Every key belongs to a team, and the team decides which models it may call."
        action={
          <Link to="/teams" search={{ create: true }} onClick={onClose} className={buttonClass("primary")}>
            Create a team
          </Link>
        }
      />
    ) : (
      <EmptyState
        className="py-4"
        title="You are not on a team yet"
        description="Every key belongs to a team. Ask a global administrator to add you to one."
      />
    );
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (blocked || !team || !name.trim() || !draftValid(draft)) return;
    setError("");
    try {
      const result = await createKey.mutateAsync({ team_id: team.id, name: name.trim(), ...policyOf(draft) });
      onClose();
      onCreated(result);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <form className="space-y-3" onSubmit={(event) => void submit(event)}>
      <FormError message={error} />
      <Field label="Name">
        {(field) => (
          <Input {...field} autoFocus required maxLength={120} placeholder="Production" value={name} onChange={(event) => setName(event.target.value)} />
        )}
      </Field>
      <Field label="Team">
        {(field) => (
          <SearchCombobox
            id={field.id}
            options={teams.map((item) => ({ value: String(item.id), label: item.name, meta: plural(catalog.grants(item.allowed_models).length, "allowed model") }))}
            value={teamId}
            onChange={(value) => {
              setPicked(value);
              setError("");
              setDraft((prev) => ({ ...prev, models: [] }));
            }}
            placeholder="Select a team"
            emptyText="No team matches"
          />
        )}
      </Field>
      {disabled ? (
        <Alert tone="warn">Member key creation is disabled for this team.</Alert>
      ) : member && (cap > 0 || hints.length > 0) ? (
        <Alert tone={full || exceeds ? "warn" : "info"}>
          {cap > 0 && <p>{count} of {formatNumber(cap)} active keys. {full && "Revoke a key before creating another."}</p>}
          {ceilings && hints.length > 0 && (
            <p>Team limits apply unless you choose lower values. {hints.map(({ label, field }) => `${label} ${formatNumber(ceilings[field])}`).join(" · ")}</p>
          )}
          {exceeds && <p>Reduce the limits to match your team policy.</p>}
        </Alert>
      ) : null}
      <details className="group rounded-md border border-border">
        <summary className="cursor-pointer rounded-md px-3 py-1.5 text-table font-medium">Limits and models</summary>
        <div className="space-y-3 border-t border-border p-3">
          <PolicyFields draft={draft} onChange={setDraft} team={team} customer={customer} ceilings={ceilings} disabled={disabled || full || createKey.isPending} />
        </div>
      </details>
      {!effective.limits && <p role="status" className="text-table text-danger">Check the usage windows in Limits and models.</p>}
      {team && !blocked && draftValid(draft) ? (
        <div className="text-table text-muted">
          <PolicySummary policy={effective} team={team} />
        </div>
      ) : null}
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={blocked || createKey.isPending || !team || !name.trim() || !draftValid(draft)}>
          {createKey.isPending ? "Creating…" : "Create key"}
        </Button>
      </DialogActions>
    </form>
  );
}

export function EditKeyDrawer({ apiKey, onClose }: { apiKey: VirtualKey | undefined; onClose: () => void }): JSX.Element {
  return (
    <InspectorDrawer
      open={Boolean(apiKey)}
      onClose={onClose}
      title={apiKey?.name ?? "Virtual key"}
      subtitle={apiKey ? <span className="font-mono">{apiKey.key_prefix ? `${apiKey.key_prefix}…` : `#${apiKey.id}`}</span> : null}
    >
      {apiKey ? <EditKeyForm key={apiKey.id} apiKey={apiKey} onClose={onClose} /> : null}
    </InspectorDrawer>
  );
}

function EditKeyForm({ apiKey, onClose }: { apiKey: VirtualKey; onClose: () => void }): JSX.Element {
  const { user, isGlobalAdmin } = useAuth();
  const teams = useTeams().data;
  const updateKey = useUpdateKeyMutation();
  const keys = useKeys({ enabled: false });
  const [initial] = useState(() => ({ name: apiKey.name, draft: draftOf(apiKey), limits: apiKey.limits }));
  const [checking, setChecking] = useState(false);
  const [name, setName] = useState(initial.name);
  const [draft, setDraft] = useState(initial.draft);
  const [error, setError] = useState("");
  const team = teams?.find((item) => item.id === apiKey.team_id);
  const customer = isGlobalAdmin() ? teams?.find(item => item.id === team?.parent_team_id) : undefined;
  const teamAdmin = team?.members.some((member) => member.user_id === user?.id && member.role === "admin") ?? false;
  const canEditPolicy = isGlobalAdmin() || teamAdmin;

  // Send only what changed, so an edit never overwrites a limit someone else just set.
  const before = policyOf(initial.draft);
  const after = policyOf(draft);
  const windows = canEditPolicy && after.limits ? limitPatch(initial.limits, apiKey.limits, after.limits) : {};
  const patch: KeyPatch = { ...windows };
  if (name.trim() !== initial.name) patch.name = name.trim();
  if (canEditPolicy) {
    if (after.max_requests !== before.max_requests) patch.max_requests = after.max_requests;
    if (after.max_tokens !== before.max_tokens) patch.max_tokens = after.max_tokens;
    if (after.rpm_limit !== before.rpm_limit) patch.rpm_limit = after.rpm_limit;
    if (draft.expires !== initial.draft.expires) patch.expires_at = after.expires_at;
    if (after.allowed_models.join("\n") !== before.allowed_models.join("\n")) patch.allowed_models = after.allowed_models;
  }
  const dirty = Object.keys(patch).length > 0;
  const pending = checking || updateKey.isPending;
  const canSave = dirty && !!name.trim() && (!canEditPolicy || draftValid(draft)) && windows !== null && !pending;
  const catalog = useModels().data ?? emptyCatalog;
  const teamModels = catalog.grants(team?.allowed_models ?? []);
  const outside = catalog.grants(after.allowed_models).filter((model) => team && !teamModels.includes(model));
  const exhausted =
    (after.max_requests > 0 && apiKey.requests >= after.max_requests) ||
    (after.max_tokens > 0 && apiKey.total_tokens >= after.max_tokens);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave) return;
    const form = event.currentTarget;
    setError("");
    try {
      if (patch.limits) {
        setChecking(true);
        const latest = (await keys.refetch({ throwOnError: true })).data?.find(key => key.id === apiKey.id);
        if (!form.isConnected || !latest || !limitPatch(initial.limits, latest.limits, patch.limits)) return;
      }
      await updateKey.mutateAsync({ id: apiKey.id, patch });
      toast("Virtual key updated", "success");
      onClose();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setChecking(false);
    }
  };

  return (
    <form className="space-y-4" onSubmit={(event) => void submit(event)} aria-busy={pending}>
      <Field label="Name">
        {(field) => <Input {...field} disabled={pending} required maxLength={120} value={name} onChange={(event) => setName(event.target.value)} />}
      </Field>
      {canEditPolicy ? null : (
        <Alert tone="info">You can rename this key. Models, limits and expiry are set by a team or global administrator.</Alert>
      )}
      <LimitUsage scope={apiKey} title="Current key limits" />
      <PolicyFields draft={draft} onChange={setDraft} team={team} customer={customer} disabled={pending || !canEditPolicy} readOnly={!canEditPolicy} />
      {draftValid(draft) ? (
        <div className="rounded-md border border-border bg-canvas p-3 text-table">
          <PolicySummary policy={after} team={team} />
          {exhausted ? (
            <p className="mt-1 text-warning">Usage has already reached this budget, so requests are blocked until it is raised.</p>
          ) : null}
          {after.expires_at && after.expires_at <= nowSecs() ? (
            <p className="mt-1 text-warning">This expiry is in the past, so the key is rejected.</p>
          ) : null}
          {outside.length ? (
            <p className="mt-1 text-warning">
              {team?.name} does not allow {outside.join(", ")}, so {outside.length === 1 ? "it stays" : "they stay"} blocked.
            </p>
          ) : null}
        </div>
      ) : null}
      <Facts
        items={[
          { label: "Requests used", value: <Quota used={apiKey.requests} cap={apiKey.max_requests} unit="requests" /> },
          { label: "Tokens used", value: <Quota used={apiKey.total_tokens} cap={apiKey.max_tokens} unit="tokens" /> },
          { label: "Created", value: apiKey.created_at ? formatFull(apiKey.created_at) : "Not recorded" },
          { label: "Last used", value: formatAgo(apiKey.last_used_at, "Never") },
        ]}
      />
      <FormError message={windows === null ? "Key limits changed. Reopen this key to review them." : error} />
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary" disabled={!canSave}>
          {pending ? "Saving…" : "Save changes"}
        </Button>
      </DialogActions>
    </form>
  );
}

export function SecretRevealDialog({ secret, onClose }: { secret: KeySecretResponse | null; onClose: () => void }): JSX.Element {
  const { user, isGlobalAdmin } = useAuth();
  const navigate = useNavigate();
  const teams = useTeams(Boolean(secret)).data;
  const configured = useModels(Boolean(secret)).data;
  const mine = secret && (secret.owner_user_id === user?.id || (!secret.owner_user_id && isGlobalAdmin()));
  const team = teams?.find((item) => item.id === secret?.team_id);
  const key = useKeys({ enabled: Boolean(secret) }).data?.find((item) => item.id === secret?.id);
  const model = configured?.callable(team?.allowed_models ?? [], key?.allowed_models ?? [])[0] ?? "your-model";

  return (
    <ModalDialog
      open={Boolean(secret)}
      onOpenChange={(open) => !open && onClose()}
      title={secret ? `${secret.name}: copy your key` : ""}
      wide
      sticky
    >
      {secret ? (
        <div className="space-y-4">
          <Alert tone="warn">This is the only time the full key is shown. Store it before you close this window.</Alert>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 select-all break-all rounded-md border border-border bg-canvas px-3 py-1.5 font-mono text-table">
              {secret.key}
            </code>
            <CopyButton text={secret.key} label="Key" variant="primary">
              Copy key
            </CopyButton>
          </div>
          <SnippetTabs snippets={chatSnippets({ baseUrl: `${window.location.origin}/v1`, apiKey: secret.key, model })} />
          <DialogActions>
            {mine ? (
              <Button
                onClick={() => {
                  onClose();
                  void navigate({ to: "/playground", search: { key_id: secret.id } });
                }}
              >
                <MessageSquare aria-hidden="true" />
                Open in Playground
              </Button>
            ) : null}
            <Button onClick={onClose}>I have stored it</Button>
          </DialogActions>
        </div>
      ) : null}
    </ModalDialog>
  );
}
