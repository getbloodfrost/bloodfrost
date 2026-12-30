import { useCallback, useEffect, useRef, useState, type JSX, type ReactNode } from "react";
import { getRouteApi, Link, useNavigate } from "@tanstack/react-router";
import { useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Code, Play, Square } from "lucide-react";
import { PromptLibrary } from "@/components/PromptLibrary";
import { SnippetTabs } from "@/components/Snippets";
import { Badge, Mono } from "@/components/ui/badge";
import { Button, buttonClass } from "@/components/ui/button";
import { InspectorDrawer } from "@/components/ui/drawer";
import { Alert, EmptyState } from "@/components/ui/feedback";
import { Field, Input, Select, Textarea } from "@/components/ui/input";
import { errorMessage, isAborted, linkedSessionSignal, sessionGeneration, streamPlaygroundChat, type ChatMessage, type PlaygroundRequest, type TokenUsage } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { keyStatus } from "@/lib/metrics";
import { findPlaygroundLog, queryKeys, useKeys, useModels, useTeams } from "@/lib/queries";
import { chatSnippets } from "@/lib/snippets";
import { cn, formatMs, formatNumber, nowSecs } from "@/lib/utils";

const route = getRouteApi("/playground");

interface Turn {
  id: number;
  prompt: string;
  model: string;
  keyId: number;
  teamId: number;
  answer: string;
  reasoning: string;
  state: "running" | "done" | "stopped" | "failed";
  error?: string;
  ttft?: number;
  latency?: number;
  usage?: TokenUsage;
  logId?: number;
}

function Chip({ label, value }: { label: string; value: ReactNode }): JSX.Element {
  return (
    <Badge>
      {label} <span className="font-mono tabular-nums text-foreground">{value}</span>
    </Badge>
  );
}

function TurnView({ turn }: { turn: Turn }): JSX.Element {
  const running = turn.state === "running";
  return (
    <li className="space-y-2">
      <div className="ml-auto w-fit max-w-[85%] whitespace-pre-wrap break-words rounded-md bg-frost/10 px-3 py-2">{turn.prompt}</div>
      <div className="max-w-[95%] space-y-2" aria-busy={running}>
        {turn.reasoning ? (
          <details open={running && !turn.answer} className="rounded-md border border-border px-3 py-1.5 text-table text-muted">
            <summary className="cursor-pointer">Reasoning</summary>
            <p className="mt-1 whitespace-pre-wrap break-words">{turn.reasoning}</p>
          </details>
        ) : null}
        {turn.answer ? <p className="whitespace-pre-wrap break-words">{turn.answer}</p> : null}
        {running && !turn.answer && !turn.reasoning ? <p className="animate-pulse text-muted">Waiting for the first token…</p> : null}
        {turn.state === "done" && !turn.answer ? <p className="text-muted">The model returned an empty response.</p> : null}
        {turn.error ? <Alert>{turn.error}</Alert> : null}
        <div className="flex flex-wrap items-center gap-1.5">
          <Mono className="text-muted">{turn.model}</Mono>
          {turn.state === "stopped" ? <Badge>Stopped</Badge> : null}
          {turn.ttft === undefined ? null : <Chip label="TTFT" value={formatMs(turn.ttft)} />}
          {turn.latency === undefined ? null : <Chip label="Total" value={formatMs(turn.latency)} />}
          {turn.usage && turn.usage.total_tokens > 0 ? (
            <Chip label="Tokens" value={`${formatNumber(turn.usage.prompt_tokens)} + ${formatNumber(turn.usage.completion_tokens)} = ${formatNumber(turn.usage.total_tokens)}`} />
          ) : null}
          {running ? null : (
            <Link
              to="/logs"
              search={turn.logId ? { log: turn.logId } : { key_id: turn.keyId }}
              className="inline-flex items-center gap-1 text-meta font-medium text-frost hover:underline"
            >
              View in Logs
              <ArrowRight className="size-3" aria-hidden="true" />
            </Link>
          )}
        </div>
      </div>
    </li>
  );
}

export function PlaygroundPage(): JSX.Element {
  const { user, isGlobalAdmin } = useAuth();
  const search = route.useSearch();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const keysQuery = useKeys();
  const teamsQuery = useTeams();
  const modelsQuery = useModels();
  const [system, setSystem] = useState("");
  const [temperature, setTemperature] = useState("");
  const [maxTokens, setMaxTokens] = useState("");
  const [stream, setStream] = useState(true);
  const [message, setMessage] = useState<{ text: string; teamId?: number }>({ text: "" });
  const [allTurns, setTurns] = useState<Turn[]>([]);
  const [codeOpen, setCodeOpen] = useState(false);
  const run = useRef<AbortController | null>(null);
  const transcript = useRef<HTMLDivElement>(null);

  useEffect(() => () => run.current?.abort(), []);

  const teams = teamsQuery.data ?? [];
  // The gateway only accepts your own keys here, plus shared legacy keys for global administrators.
  const usable = (keysQuery.data ?? []).filter(
    (key) => keyStatus(key) === "active" && (key.owner_user_id === user?.id || (!key.owner_user_id && isGlobalAdmin())),
  );
  const loading = keysQuery.isPending || teamsQuery.isPending || modelsQuery.isPending;
  const loadError = keysQuery.error ?? teamsQuery.error ?? modelsQuery.error;
  const apiKey = usable.find((key) => key.id === search.key_id) ?? usable[0];
  const team = teams.find((item) => item.id === apiKey?.team_id);
  // A loaded team prompt must not follow a key switch into another team's request.
  const prompt = message.teamId === undefined || message.teamId === apiKey?.team_id ? message.text : "";
  const setPrompt = (text: string) => setMessage({ text, teamId: apiKey?.team_id });
  const turns = allTurns.filter((turn) => turn.teamId === apiKey?.team_id);
  const models = apiKey && modelsQuery.data ? modelsQuery.data.callable(team?.allowed_models ?? [], apiKey.allowed_models) : [];
  const selected = search.model && modelsQuery.data?.canonical(search.model);
  const model = selected && models.includes(selected) ? selected : models[0];

  const temp = temperature === "" ? undefined : Number(temperature);
  const cap = maxTokens === "" ? undefined : Number(maxTokens);
  const tempError = temp !== undefined && !(temp >= 0 && temp <= 2) ? "Use a number from 0 to 2" : "";
  const capError = cap !== undefined && !(Number.isSafeInteger(cap) && cap > 0) ? "Use a whole number above 0" : "";

  const running = turns.at(-1)?.state === "running";
  const history: ChatMessage[] = [
    ...(system.trim() ? [{ role: "system" as const, content: system.trim() }] : []),
    ...turns
      .filter((turn) => turn.answer)
      .flatMap((turn) => [
        { role: "user" as const, content: turn.prompt },
        { role: "assistant" as const, content: turn.answer },
      ]),
  ];

  let hint = "";
  let hintAction: ReactNode = null;
  if (loading) hint = "Loading your keys and models…";
  else if (loadError) hint = errorMessage(loadError);
  else if (!apiKey) hint = "You need an active virtual key that you own.";
  else if (!model) {
    hint = `${team?.name ?? "This team"} and this key do not share a configured model. Update the allowed models to continue.`;
    hintAction = isGlobalAdmin() ? (
      <Link to="/teams" className="font-medium text-frost hover:underline">
        Update team allowed models
      </Link>
    ) : (
      <Link to="/keys" className="font-medium text-frost hover:underline">
        Review virtual key policy
      </Link>
    );
  } else if (tempError || capError) hint = "Fix the highlighted settings first.";

  const stick = useRef(true);
  useEffect(() => {
    const element = transcript.current;
    if (element && stick.current) element.scrollTop = element.scrollHeight;
  }, [turns]);

  const patchTurn = useCallback((id: number, patch: (turn: Turn) => Partial<Turn>) => {
    setTurns((prev) => prev.map((turn) => (turn.id === id ? { ...turn, ...patch(turn) } : turn)));
  }, []);

  const send = async () => {
    const text = prompt.trim();
    if (!text || running || hint || !apiKey || !model) return;
    const gen = sessionGeneration();
    const controller = new AbortController();
    run.current = controller;
    const id = Date.now();
    const body: PlaygroundRequest = {
      key_id: apiKey.id,
      model,
      messages: [...history, { role: "user", content: text }],
      stream,
      ...(temp === undefined ? {} : { temperature: temp }),
      ...(cap === undefined ? {} : { max_tokens: cap }),
    };
    stick.current = true;
    setTurns((prev) => [...prev, { id, prompt: text, model, keyId: apiKey.id, teamId: apiKey.team_id, answer: "", reasoning: "", state: "running" }]);
    setPrompt("");

    const since = nowSecs() - 1;
    const started = performance.now();
    let first = 0;
    const mark = () => {
      if (first || !stream) return {};
      first = performance.now();
      return { ttft: first - started };
    };
    let outcome: Partial<Turn> = { state: "done" };
    try {
      await streamPlaygroundChat(
        body,
        {
          onContent: (piece) => {
            if (sessionGeneration() !== gen) return;
            const timing = mark();
            patchTurn(id, (turn) => ({ ...timing, answer: turn.answer + piece }));
          },
          onReasoning: (piece) => {
            if (sessionGeneration() !== gen) return;
            const timing = mark();
            patchTurn(id, (turn) => ({ ...timing, reasoning: turn.reasoning + piece }));
          },
          onUsage: (usage) => {
            if (sessionGeneration() !== gen) return;
            patchTurn(id, () => ({ usage }));
          },
        },
        linkedSessionSignal(controller.signal),
      );
    } catch (err) {
      outcome = isAborted(err) ? { state: "stopped" } : { state: "failed", error: errorMessage(err) };
    }
    if (sessionGeneration() !== gen) return;
    const latency = performance.now() - started;
    patchTurn(id, () => ({ ...outcome, latency }));

    // The log record links this run to its request and fills in tokens the stream left out.
    const lookup = new AbortController();
    run.current = lookup;
    try {
      const log = await findPlaygroundLog(apiKey.id, model, since, linkedSessionSignal(lookup.signal));
      if (sessionGeneration() !== gen) return;
      if (log) {
        patchTurn(id, (turn) => ({
          logId: log.id,
          usage: turn.usage ?? (log.usage_known ? log : undefined),
        }));
      }
    } catch {
      // Without the record, the link falls back to this key's requests.
    }
    if (sessionGeneration() !== gen) return;
    for (const queryKey of [queryKeys.logs, queryKeys.keys, queryKeys.timeseries]) {
      void queryClient.invalidateQueries({ queryKey });
    }
  };

  const createKey = (
    <Link to="/keys" search={{ create: true }} className={buttonClass("secondary", "sm")}>
      Create virtual key
    </Link>
  );

  return (
    <div className="flex flex-col gap-3 lg:h-full lg:min-h-[480px] lg:flex-row">
      <section aria-label="Settings" className="shrink-0 space-y-3 rounded-md border border-border bg-surface p-4 lg:w-72 lg:overflow-y-auto">
        <Field label="Virtual key" hint={apiKey ? `Team: ${team?.name ?? `#${apiKey.team_id}`}` : undefined}>
          {(field) => (
            <Select
              {...field}
              disabled={!usable.length || running}
              value={apiKey?.id ?? ""}
              onChange={(event) => void navigate({ to: "/playground", search: { key_id: Number(event.target.value), model }, replace: true })}
            >
              {usable.length ? null : <option value="">{loading ? "Loading…" : "No active key"}</option>}
              {usable.map((key) => (
                <option key={key.id} value={key.id}>
                  {`${key.name} · ${key.key_prefix || `#${key.id}`} · ${teams.find((item) => item.id === key.team_id)?.name ?? "team"}`}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {!loading && !apiKey ? createKey : null}
        <Field label="Model" hint={model ? "Only models that this key and its team both allow" : undefined}>
          {(field) => (
            <Select
              {...field}
              disabled={!models.length || running}
              value={model ?? ""}
              onChange={(event) => void navigate({ to: "/playground", search: { key_id: apiKey?.id, model: event.target.value }, replace: true })}
              className="font-mono"
            >
              {models.length ? null : <option value="">No callable models</option>}
              {models.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field label="System prompt">
          {(field) => <Textarea {...field} rows={4} placeholder="Optional" value={system} onChange={(event) => setSystem(event.target.value)} />}
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Temperature" error={tempError}>
            {(field) => <Input {...field} inputMode="decimal" placeholder="Default" value={temperature} onChange={(event) => setTemperature(event.target.value.trim())} />}
          </Field>
          <Field label="Max tokens" error={capError}>
            {(field) => <Input {...field} inputMode="numeric" placeholder="Default" value={maxTokens} onChange={(event) => setMaxTokens(event.target.value.trim())} />}
          </Field>
        </div>
        <label className="flex cursor-pointer items-center justify-between gap-2 text-table font-medium">
          Stream response (SSE)
          <input type="checkbox" role="switch" checked={stream} disabled={running} onChange={(event) => setStream(event.target.checked)} className="peer sr-only" />
          <span aria-hidden="true" className="flex h-5 w-9 items-center rounded-full border border-control bg-canvas px-0.5 transition-colors peer-checked:justify-end peer-checked:border-frost peer-checked:bg-frost/30 peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-frost">
            <span className="size-3.5 rounded-full bg-foreground" />
          </span>
        </label>
        {team && <PromptLibrary key={team.id} team={team} message={prompt} onLoad={setPrompt} disabled={running} />}
        <Button className="w-full" onClick={() => setCodeOpen(true)}>
          <Code aria-hidden="true" />
          View code
        </Button>
      </section>

      <section aria-label="Conversation" className="flex min-h-[420px] min-w-0 flex-1 flex-col rounded-md border border-border bg-surface">
        <div
          ref={transcript}
          onScroll={(event) => {
            const box = event.currentTarget;
            stick.current = box.scrollHeight - box.scrollTop - box.clientHeight < 40;
          }}
          className="min-h-0 flex-1 overflow-y-auto p-4"
        >
          {turns.length ? (
            <ol className="space-y-5">
              {turns.map((turn) => (
                <TurnView key={turn.id} turn={turn} />
              ))}
            </ol>
          ) : (
            <EmptyState
              title="Send a message to test your gateway"
              description="Requests use the selected key, so its limits apply and the result appears in Request Logs."
              className="py-16"
            />
          )}
        </div>
        <div className="shrink-0 border-t border-border p-3">
          {hint ? (
            <div id="run-hint" className={cn("mb-2 text-table", loading ? "text-muted" : "text-warning")}>
              <p>{hint}</p>
              {hintAction ? <p className="mt-1">{hintAction}</p> : null}
            </div>
          ) : null}
          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <Textarea
              aria-label="Message"
              placeholder="Message"
              rows={2}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  void send();
                }
              }}
              className="max-h-48 flex-1"
            />
            {running ? (
              <Button onClick={() => run.current?.abort()}>
                <Square aria-hidden="true" />
                Stop
              </Button>
            ) : (
              <Button type="submit" variant="primary" disabled={Boolean(hint) || !prompt.trim()} aria-describedby={hint ? "run-hint" : undefined}>
                <Play aria-hidden="true" />
                Run
              </Button>
            )}
          </form>
          <div className="mt-1.5 flex items-center justify-between text-meta text-muted">
            <span>Enter to send, Shift+Enter for a new line</span>
            {turns.length ? (
              <button type="button" disabled={running} onClick={() => setTurns((prev) => prev.filter((turn) => turn.teamId !== apiKey?.team_id))} className="rounded-sm hover:text-foreground disabled:opacity-50">
                Clear conversation
              </button>
            ) : null}
          </div>
        </div>
      </section>

      <InspectorDrawer open={codeOpen} onClose={() => setCodeOpen(false)} title="Code for this request" subtitle="Set BLOODFROST_API_KEY to your full virtual key">
        <SnippetTabs
          snippets={chatSnippets({
            baseUrl: `${window.location.origin}/v1`,
            model: model ?? "your-model",
            messages: [...history, { role: "user", content: prompt.trim() || "Hello" }],
            temperature: tempError ? undefined : temp,
            maxTokens: capError ? undefined : cap,
            stream,
          })}
        />
      </InspectorDrawer>
    </div>
  );
}
