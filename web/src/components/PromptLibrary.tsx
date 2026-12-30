import { useState, type JSX } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Plus, Trash2 } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { DialogActions, ModalDialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState, FormError } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import { api, ApiError, captureSession, errorMessage, isCurrentSession } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { queryKeys } from "@/lib/queries";
import { formatTimestamp } from "@/lib/utils";
import type { Team } from "@/types";

const path = "/api/prompt-repo/prompts";
const encoder = new TextEncoder();

interface SavedPrompt {
  id: number;
  team_id: number;
  name: string;
  deployed_version?: number;
  deployment_revision?: number;
  versions: { version: number; content: string; created_at: number }[];
}

type Draft = { name: string; content: string } & (
  | { id?: undefined }
  | { id: number; baseVersion: number }
);

export async function loadTeamPrompts(teamId: number, signal: AbortSignal): Promise<SavedPrompt[]> {
  const { prompts } = await api<{ prompts: SavedPrompt[] }>(path, { signal });
  return prompts.filter((item) => item.team_id === teamId);
}

export function promptErrors(name: string, content: string) {
  return {
    name: !name.trim() ? "Enter a name" : encoder.encode(name.trim()).length > 128 ? "Use up to 128 UTF-8 bytes" : "",
    content: !content.trim() ? "Enter prompt text" : encoder.encode(content).length > 65536 ? "Use up to 64 KiB of text" : "",
  };
}

export function savePrompt(teamId: number, draft: Draft): Promise<SavedPrompt> {
  const { name, content } = draft;
  return draft.id === undefined
    ? api(path, { method: "POST", body: { team_id: teamId, name: name.trim(), content } })
    : api(`${path}/${draft.id}/versions`, { method: "POST", body: { base_version: draft.baseVersion, content } });
}

// Keep draft values local to this dialog. Substituted text is never parsed again.
export function previewTemplate(source: string, values: ReadonlyMap<string, string>) {
  const names = new Set<string>();
  const invalid = "Use up to 32 variables with 1–64 letters A–Z, digits or underscores between double braces.";
  const tooLarge = "The preview exceeds 64 KiB. Shorten the variable values.";
  let pos = 0;
  let text = "";
  while (pos < source.length) {
    const start = source.indexOf("{{", pos);
    if (start < 0) {
      text += source.slice(pos);
      break;
    }
    const end = source.indexOf("}}", start + 2);
    const name = source.slice(start + 2, end);
    names.add(name);
    if (end < 0 || !/^[a-zA-Z0-9_]{1,64}$/.test(name) || names.size > 32) {
      return { names: [], text: source, error: invalid };
    }
    text += source.slice(pos, start) + (values.get(name) || source.slice(start, end + 2));
    pos = end + 2;
    if (text.length > 65536) return { names: [...names], text: source, error: tooLarge };
  }
  if (encoder.encode(text).length > 65536) return { names: [...names], text: source, error: tooLarge };
  return { names: [...names], text, error: "" };
}

function PromptPreview({ content, onLoad }: { content: string; onLoad: (text: string) => void }) {
  const [values, setValues] = useState(new Map<string, string>());
  const preview = previewTemplate(content, values);
  return (
    <>
      {preview.names.length > 0 && (
        <fieldset className="space-y-2">
          <legend className="text-table font-semibold">Try variables</legend>
          <p className="text-meta text-muted">Values stay in this preview until you load the message. Blank fields keep their braces.</p>
          {preview.names.map((name) => (
            <Field key={name} label={`Variable ${name}`} className="break-all">
              {(field) => <Textarea {...field} rows={2} maxLength={65536} value={values.get(name) ?? ""}
                onChange={(event) => setValues(new Map(values).set(name, event.target.value))} />}
            </Field>
          ))}
        </fieldset>
      )}
      <Field label="Preview" hint="You can edit the loaded message before sending it." error={preview.error}>
        {(field) => <Textarea {...field} readOnly rows={7} value={preview.text} />}
      </Field>
      <DialogActions>
        <Button variant="primary" onClick={() => onLoad(preview.text)}>
          {preview.error ? "Load original text" : "Load into message"}
        </Button>
      </DialogActions>
    </>
  );
}

type Deployment = { prompt: SavedPrompt; version: number };

interface BrowserProps {
  prompts: SavedPrompt[];
  canEdit: boolean;
  initialId?: number;
  onLoad: (text: string) => void;
  onEdit: (draft?: Draft) => void;
  onDelete: (prompt: SavedPrompt) => void;
  onDeploy?: (deployment: Deployment) => void;
}

export function PromptBrowser({ prompts, canEdit, initialId, onLoad, onEdit, onDelete, onDeploy }: BrowserProps): JSX.Element {
  const [id, setId] = useState(initialId);
  const [version, setVersion] = useState<number>();
  const prompt = prompts.find((item) => item.id === id) ?? prompts[0];
  const latest = prompt?.versions.at(-1);
  const selected = prompt?.versions.find((item) => item.version === version) ?? latest;
  const create = canEdit ? <Button onClick={() => onEdit()}><Plus aria-hidden="true" />New prompt</Button> : null;
  if (!prompt || !latest || !selected) {
    return <EmptyState title="No team prompts yet" description={canEdit ? "Start with your message or write a new prompt." : "A team admin can add prompts here."} action={create} />;
  }

  return (
    <div className="space-y-3">
      <Field label="Saved prompt">
        {(field) => (
          <Select {...field} value={prompt.id} onChange={(event) => {
            setId(Number(event.target.value));
            setVersion(undefined);
          }}>
            {prompts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </Select>
        )}
      </Field>
      <Field label="Version">
        {(field) => (
          <Select {...field} value={selected.version} onChange={(event) => setVersion(Number(event.target.value))}>
            {prompt.versions.slice().reverse().map((entry) => (
              <option key={entry.version} value={entry.version}>
                Version {entry.version}{entry === latest ? " (latest)" : ""} · {formatTimestamp(entry.created_at)}
              </option>
            ))}
          </Select>
        )}
      </Field>
      {Boolean(prompt.deployed_version) && (
        <div className="space-y-1 text-table">
          <p className="font-semibold">Version {prompt.deployed_version} is live</p>
          <code className="break-all">POST /v1/prompts/{prompt.id}/chat/completions</code>
          <p className="text-muted">Send a model and a variables object with a team virtual key.</p>
        </div>
      )}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          {create}
          <Button disabled={latest.version >= 64} onClick={() => onEdit({
            id: prompt.id, name: prompt.name, content: selected.content, baseVersion: latest.version,
          })}>New version</Button>
          {onDeploy && prompt.deployed_version !== selected.version && (
            <Button onClick={() => onDeploy({ prompt, version: selected.version })}>Deploy version {selected.version}</Button>
          )}
          {prompt.deployed_version ? (
            <Button variant="ghost" className="text-danger" onClick={() => onDeploy?.({ prompt, version: 0 })}>
              Stop deployment
            </Button>
          ) : (
            <Button variant="ghost" className="text-danger" onClick={() => onDelete(prompt)}>
              <Trash2 aria-hidden="true" />Delete prompt
            </Button>
          )}
          {latest.version >= 64 && <p className="text-meta text-muted">This prompt has reached the 64-version limit.</p>}
        </div>
      )}
      <PromptPreview key={`${prompt.id}/${selected.version}`} content={selected.content} onLoad={onLoad} />
    </div>
  );
}

interface LibraryProps {
  team: Team;
  message: string;
  onLoad: (text: string) => void;
  disabled: boolean;
}

export function PromptLibrary({ team, message, onLoad, disabled }: LibraryProps): JSX.Element {
  const { user, isGlobalAdmin } = useAuth();
  const canEdit = isGlobalAdmin() || team.members.some((item) => item.user_id === user?.id && item.role === "admin");
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [selectedId, setSelectedId] = useState<number>();
  const [deployment, setDeployment] = useState<Deployment>();
  const [removing, setRemoving] = useState<SavedPrompt>();
  const [replacement, setReplacement] = useState<string>();
  const client = useQueryClient();
  const queryKey = ["prompts", team.id];
  const list = useQuery({ queryKey, enabled: open, queryFn: ({ signal }) => loadTeamPrompts(team.id, signal) });
  const change = useMutation({
    onMutate: captureSession,
    mutationFn: async (action: Draft | Deployment | { remove: number }) => {
      if ("prompt" in action) {
        return api<SavedPrompt>(`${path}/${action.prompt.id}/deployment`, {
          method: "PUT", body: { base_revision: action.prompt.deployment_revision ?? 0, version: action.version },
        });
      }
      if ("remove" in action) {
        await api(`${path}/${action.remove}`, { method: "DELETE" });
        return undefined;
      }
      return savePrompt(team.id, action);
    },
    onSuccess: async (saved, action, context) => {
      if (!isCurrentSession(context)) return;
      void client.invalidateQueries({ queryKey: queryKeys.auditLogs });
      await client.invalidateQueries({ queryKey });
      if (!isCurrentSession(context)) return;
      setSelectedId(saved?.id);
      setDraft(undefined);
      const message = "prompt" in action ? (action.version ? "Prompt deployed" : "Deployment stopped")
        : saved ? "Prompt saved" : "Prompt deleted";
      toast(message, "success");
    },
    onError: (error, _, context) => {
      if (isCurrentSession(context) && error instanceof ApiError && [404, 409].includes(error.status)) {
        void client.invalidateQueries({ queryKey });
      }
    },
    onSettled: (_, __, ___, context) => {
      if (isCurrentSession(context)) {
        setRemoving(undefined);
        setDeployment(undefined);
      }
    },
  });
  const close = () => {
    if (change.isPending) return;
    setOpen(false);
    setDeployment(undefined);
    setDraft(undefined);
    setRemoving(undefined);
    setReplacement(undefined);
    change.reset();
  };
  const load = (text: string) => {
    onLoad(text);
    close();
  };
  const errors = draft && promptErrors(draft.name, draft.content);
  const conflict = change.error instanceof ApiError && change.error.code === "version_conflict";
  const failure = conflict
    ? "Someone saved a newer version. Copy your edits, then cancel to review the latest version."
    : change.error ? errorMessage(change.error) : "";

  return (
    <>
      <Button className="w-full" disabled={disabled} onClick={() => setOpen(true)}>
        <BookOpen aria-hidden="true" />Prompt library
      </Button>
      <ModalDialog open={open} onOpenChange={(next) => !next && close()} title="Prompt library"
        description={`Shared with ${team.name}`} wide>
        <div className="space-y-3">
          <FormError message={failure} />
          {canEdit && draft && errors ? (
            <form className="space-y-3" onSubmit={(event) => {
              event.preventDefault();
              if (!errors.name && !errors.content && !change.isPending && !conflict) change.mutate(draft);
            }}>
              <Field label="Prompt name" error={draft.name ? errors.name : ""}>
                {(field) => <Input {...field} required readOnly={draft.id !== undefined} value={draft.name}
                  onChange={(event) => setDraft({ ...draft, name: event.target.value })} />}
              </Field>
              <Field label="Prompt text" error={draft.content ? errors.content : ""}
                hint={draft.id === undefined ? "Everyone in this team can read this prompt." : `Saving adds version ${draft.baseVersion + 1} and keeps earlier versions.`}>
                {(field) => <Textarea {...field} required rows={8} value={draft.content} disabled={change.isPending}
                  onChange={(event) => setDraft({ ...draft, content: event.target.value })} />}
              </Field>
              <DialogActions>
                <Button disabled={change.isPending} onClick={() => {
                  change.reset();
                  setSelectedId(draft.id);
                  setDraft(undefined);
                }}>Cancel</Button>
                <Button type="submit" variant="primary" disabled={Boolean(errors.name || errors.content || change.isPending || conflict)}>
                  {draft.id === undefined ? "Save prompt" : "Save version"}
                </Button>
              </DialogActions>
            </form>
          ) : list.isPending ? (
            <p role="status">Loading prompts…</p>
          ) : list.isError ? (
            <ErrorState error={list.error} onRetry={() => void list.refetch()} />
          ) : (
            <PromptBrowser prompts={list.data} initialId={selectedId} canEdit={canEdit}
              onLoad={(text) => message && message !== text ? setReplacement(text) : load(text)}
              onEdit={(item) => {
                change.reset();
                setDraft(item ?? { name: "", content: message });
              }} onDelete={setRemoving} onDeploy={setDeployment} />
          )}
        </div>
        <ConfirmDialog open={canEdit && !!deployment} onOpenChange={(next) => !next && setDeployment(undefined)}
          title={deployment?.version ? `Deploy version ${deployment.version}?` : "Stop deployment?"}
          description={deployment?.version
            ? `All virtual keys in ${team.name} can run this version of “${deployment.prompt.name}”. This replaces any live version. Keep secrets out of the prompt. Use {{name}} for a variable.`
            : `Applications using “${deployment?.prompt.name}” will receive a 404 until a version is deployed again.`}
          danger={!deployment?.version} confirmLabel={deployment?.version ? `Deploy version ${deployment.version}` : "Stop deployment"}
          loading={change.isPending} onConfirm={() => deployment && change.mutate(deployment)} />
        <ConfirmDialog open={canEdit && !!removing} onOpenChange={(next) => !next && setRemoving(undefined)}
          title="Delete prompt?" description={`Delete “${removing?.name}” and all its versions for ${team.name}? This cannot be undone.`}
          danger confirmLabel="Delete prompt" loading={change.isPending} onConfirm={() => removing && change.mutate({ remove: removing.id })} />
        <ConfirmDialog open={replacement !== undefined} onOpenChange={(next) => !next && setReplacement(undefined)}
          title="Replace message?" description="Your current unsent message will be replaced by this version."
          confirmLabel="Replace message" onConfirm={() => replacement !== undefined && load(replacement)} />
      </ModalDialog>
    </>
  );
}
