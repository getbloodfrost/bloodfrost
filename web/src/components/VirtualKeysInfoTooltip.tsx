import type { JSX } from "react";
import { Info } from "lucide-react";
import { Tooltip } from "@/components/ui/tooltip";

const explanation = (
  <>
    Gateway-issued proxy keys (<code className="font-mono">bfrost_*</code>) with their own rate limits, token caps, expiry, and model
    allowlists—so apps and users never touch your real upstream provider keys.
  </>
);

export function VirtualKeysInfoTooltip(): JSX.Element {
  return (
    <Tooltip text={explanation} side="bottom">
      <button
        type="button"
        aria-label="What are Virtual Keys?"
        className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted transition-colors hover:bg-hover hover:text-foreground"
      >
        <Info className="size-3.5" aria-hidden="true" />
      </button>
    </Tooltip>
  );
}
