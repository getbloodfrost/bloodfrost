import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialogActions, ModalDialog } from "@/components/ui/dialog";
import { Alert, FormError } from "@/components/ui/feedback";
import { errorMessage } from "@/lib/api";
import { useCheckUpdatesMutation, useUpdateSettingsMutation, useUpdateStatus } from "@/lib/queries";
import { formatFull } from "@/lib/utils";
import type { SystemInfo } from "@/types";

export function UpdatesDialog({
  open,
  onOpenChange,
  systemInfo,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  systemInfo?: SystemInfo;
}) {
  const updates = useUpdateStatus(open);
  const updateSettings = useUpdateSettingsMutation();
  const checkUpdates = useCheckUpdatesMutation();
  const status = updates.data;
  const requestError = updates.error ?? updateSettings.error ?? checkUpdates.error;

  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Updates"
      description="Review release metadata and choose automatic checks."
    >
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-3 rounded-md border border-border bg-surface p-3 text-table">
          <div>
            <dt className="text-meta text-muted">Current version</dt>
            <dd className="break-words font-mono">{systemInfo?.display || status?.current_version || "Unknown"}</dd>
          </div>
          <div>
            <dt className="text-meta text-muted">Channel</dt>
            <dd>{systemInfo?.channel || status?.current_channel || "Unknown"}</dd>
          </div>
        </dl>

        <div>
          <label className="flex cursor-pointer items-center gap-2 text-table font-medium">
            <input
              type="checkbox"
              className="size-4 shrink-0 accent-primary"
              checked={status?.enabled ?? false}
              disabled={!status || status.disabled_by_env || status.enabled_by_config || updateSettings.isPending}
              onChange={(event) => updateSettings.mutate(event.target.checked)}
            />
            <span>Automatic daily update checks</span>
          </label>
          {status?.disabled_by_env ? (
            <Alert tone="info" className="mt-2">
              <span>
                <code>DO_NOT_TRACK=1</code> is set in the server environment, so automatic update checks are disabled.
              </span>
            </Alert>
          ) : null}
          {status?.enabled_by_config && !status.disabled_by_env ? (
            <Alert tone="info" className="mt-2">
              <span>
                Enabled by server flag (<code>--check-updates</code>) or <code>BLOODFROST_CHECK_UPDATES</code>. Remove the
                flag or set <code>DO_NOT_TRACK=1</code> to disable.
              </span>
            </Alert>
          ) : null}
        </div>

        <Alert tone="info">
          Off by default. When enabled or triggered manually, Bloodfrost requests release metadata from bloodfrost.ai with
          only its version, platform, and runtime — no prompts, keys, hostnames, or usage data.
        </Alert>

        <section aria-label="Update status" className="space-y-2 rounded-md border border-border bg-surface p-3">
          <h3 className="text-body font-semibold">Status</h3>
          {updates.isPending ? (
            <p role="status" className="text-table text-muted">
              Loading update status…
            </p>
          ) : null}
          {status?.is_dev_build && status.last_checked_at > 0 && !status.last_error ? (
            <div className="space-y-1.5">
              <p className="text-table">Development build — version comparison unavailable</p>
              <p className="text-meta text-muted">Latest published release: {status.latest_tag}</p>
            </div>
          ) : status?.update_available ? (
            <div className="space-y-1.5">
              <Badge variant="frost" className="h-auto whitespace-normal py-1">
                Update available: {status.latest_tag}
              </Badge>
              <p className="text-meta text-muted">
                Published {status.latest_published_at || "unknown"} · Channel {status.latest_channel || status.current_channel || "unknown"}
              </p>
            </div>
          ) : status && status.last_checked_at > 0 && !status.last_error ? (
            <p className="text-table">Up to date ({status.latest_tag || status.current_version})</p>
          ) : status?.last_error ? (
            <FormError message={status.last_error} />
          ) : status ? (
            <p className="text-table text-muted">Not checked yet.</p>
          ) : null}
          {status && status.last_checked_at > 0 ? (
            <p className="text-meta text-muted">Last checked {formatFull(status.last_checked_at)}</p>
          ) : null}
        </section>

        <FormError message={requestError ? errorMessage(requestError) : ""} />
        <DialogActions>
          <Button
            variant="primary"
            disabled={checkUpdates.isPending || updateSettings.isPending || !status || status.disabled_by_env}
            onClick={() => checkUpdates.mutate({})}
          >
            {checkUpdates.isPending ? "Checking…" : "Check for updates now"}
          </Button>
          <Button onClick={() => onOpenChange(false)}>Close</Button>
        </DialogActions>
      </div>
    </ModalDialog>
  );
}
