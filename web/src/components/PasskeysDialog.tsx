import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fingerprint } from "lucide-react";
import { ConfirmDialog } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { ModalDialog } from "@/components/ui/dialog";
import { FormError } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/input";
import { api, captureSession, errorMessage, isCurrentSession } from "@/lib/api";
import { registerPasskey } from "@/lib/passkeys";
import { formatFull } from "@/lib/utils";

interface Passkey {
  id: number;
  name: string;
  rp_id: string;
  alg: number;
  created_at: number;
  last_used_at: number;
}

const algorithms: Record<number, string> = { [-7]: "ES256", [-8]: "Ed25519", [-257]: "RS256" };
const queryKey = ["passkeys"];
const path = "/api/auth/passkeys";

export function PasskeysDialog({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const client = useQueryClient();
  const keys = useQuery({ queryKey, queryFn: ({ signal }) => api<Passkey[]>(path, { signal }) });
  const [name, setName] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const reset = () => {
    setEditing(null);
    setName("");
    setRemoving(null);
  };
  const change = useMutation({
    onMutate: captureSession,
    mutationFn: async (action: "save" | "remove") => {
      if (action === "remove" && removing) {
        await api(`${path}/${removing.id}`, { method: "DELETE" });
      } else if (editing !== null) {
        await api(`${path}/${editing}`, { method: "PATCH", body: { name: name.trim() } });
      } else {
        await registerPasskey(name.trim());
      }
    },
    onSuccess: async (_data, _action, context) => {
      if (!isCurrentSession(context)) return;
      reset();
      await client.invalidateQueries({ queryKey });
    },
    onError: (_error, _action, context) => {
      if (isCurrentSession(context)) setRemoving(null);
    },
  });
  const error = change.error ?? keys.error;
  return (
    <ModalDialog open onOpenChange={onOpenChange} title="Passkeys" description="Use a device or password manager that can save a passkey and verify your identity.">
      <form className="space-y-3" onSubmit={(event) => {
        event.preventDefault();
        change.mutate("save");
      }}>
        <Field label="Passkey name">
          {(field) => (
            <Input {...field} ref={nameInput} required maxLength={32} placeholder="MacBook Touch ID" value={name}
              disabled={change.isPending} onChange={(event) => setName(event.target.value)} />
          )}
        </Field>
        <FormError message={error ? errorMessage(error) : ""} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={!name.trim() || change.isPending}>
            <Fingerprint aria-hidden="true" />
            {editing === null ? "Register a Passkey" : "Save name"}
          </Button>
          {editing !== null && <Button disabled={change.isPending} onClick={() => {
            change.reset();
            reset();
          }}>Cancel</Button>}
        </div>
      </form>
      <h3 className="mt-5 text-body font-semibold">Registered passkeys</h3>
      {keys.isPending && <p role="status" className="mt-2 text-table text-muted">Loading passkeys…</p>}
      {keys.data?.length === 0 && <p className="mt-2 text-table text-muted">No passkeys registered yet.</p>}
      <ul className="mt-2 divide-y divide-border">
        {keys.data?.map((key) => (
          <li key={key.id} className="space-y-1 py-3 text-table">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="break-all">{key.name}</strong>
              <span className="break-all rounded bg-frost/10 px-1.5 py-0.5 text-meta text-frost">{key.rp_id}</span>
              <span className="text-meta text-muted">{algorithms[key.alg]}</span>
            </div>
            <p className="text-muted">Created {formatFull(key.created_at)}</p>
            <p className="text-muted">Last used {key.last_used_at ? formatFull(key.last_used_at) : "Never"}</p>
            <div className="flex gap-2 pt-1">
              <Button size="sm" disabled={change.isPending} onClick={() => {
                change.reset();
                setName(key.name);
                setEditing(key.id);
                nameInput.current?.focus();
              }}>Rename</Button>
              <Button size="sm" variant="ghost" disabled={change.isPending} onClick={() => setRemoving(key)}>Delete</Button>
            </div>
          </li>
        ))}
      </ul>
      <ConfirmDialog open={!!removing} onOpenChange={(open) => { if (!open) setRemoving(null); }}
        title="Delete passkey?" description={`You will no longer be able to sign in with “${removing?.name}”.`}
        confirmLabel="Delete passkey" danger loading={change.isPending} onConfirm={() => change.mutate("remove")} />
    </ModalDialog>
  );
}
