import { useState, type JSX } from "react";
import { CopyButton } from "@/components/ui/feedback";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import type { Snippet } from "@/lib/snippets";

export function CodeBlock({ code, label }: { code: string; label: string }): JSX.Element {
  return (
    <div className="relative rounded-md border border-border bg-canvas">
      <CopyButton text={code} label={label} size="icon" variant="ghost" className="absolute right-1 top-1 bg-canvas" />
      <pre className="max-h-72 overflow-auto p-3 pr-11 font-mono text-meta leading-relaxed" tabIndex={0} aria-label={label}>
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function SnippetTabs({ snippets }: { snippets: Snippet[] }): JSX.Element {
  const [tab, setTab] = useState(snippets[0].id);
  return (
    <Tabs value={tab} onValueChange={setTab} items={snippets.map(({ id, label }) => ({ value: id, label }))}>
      {snippets.map((snippet) => (
        <TabsContent key={snippet.id} value={snippet.id}>
          <CodeBlock code={snippet.code} label={`${snippet.label} snippet`} />
        </TabsContent>
      ))}
    </Tabs>
  );
}
