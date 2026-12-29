// Ignore late responses from requests sent before an account switch. The
// controller belongs to the current generation and is aborted on every reset.
let generation = 0;
let sessionController = new AbortController();

export function sessionGeneration(): number {
  return generation;
}

export function sessionSignal(): AbortSignal {
  return sessionController.signal;
}

// Links a caller-owned AbortSignal to the current session so resetSessionUI()
// cancels caller-driven streams and ceremonies as well as default API calls.
export function linkedSessionSignal(callerSignal?: AbortSignal): AbortSignal {
  const session = sessionSignal();
  if (!callerSignal) return session;
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (session.aborted || callerSignal.aborted) {
    controller.abort();
    return controller.signal;
  }
  session.addEventListener("abort", abort, { once: true });
  callerSignal.addEventListener("abort", abort, { once: true });
  return controller.signal;
}

export interface SessionMutationContext {
  generation: number;
}

export function captureSession(): SessionMutationContext {
  return { generation: sessionGeneration() };
}

export function isCurrentSession(context: SessionMutationContext | undefined): boolean {
  return context?.generation === sessionGeneration();
}

export function advanceSession(): void {
  generation++;
  sessionController.abort();
  sessionController = new AbortController();
}

export class ApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code = "error") {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

let unauthorizedHandler: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn;
}

export interface ApiOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  auth?: boolean;
  signal?: AbortSignal;
}

interface Sent {
  res: Response;
  session: number | null;
}

async function send(path: string, opts: ApiOptions): Promise<Sent> {
  const headers: Record<string, string> = {};
  const session = opts.auth === false ? null : generation;
  // Bind every authenticated request to the current session so resetSessionUI()
  // cancels caller-owned streams and ceremonies as well as default API calls.
  const signal = opts.auth === false ? opts.signal : linkedSessionSignal(opts.signal);
  if (opts.method && opts.method !== "GET") headers["X-Bloodfrost-CSRF"] = "1";
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  try {
    const res = await fetch(path, {
      credentials: "same-origin",
      cache: !opts.method || opts.method === "GET" ? "no-store" : "default",
      method: opts.method ?? "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal,
    });
    return { res, session };
  } catch (err) {
    throw transportError(err);
  }
}

function transportError(err: unknown): ApiError {
  if (err instanceof ApiError) return err;
  if (err instanceof DOMException && err.name === "AbortError") {
    return new ApiError("Request cancelled", 0, "aborted");
  }
  return new ApiError("Could not reach the Bloodfrost server. Check your connection and try again.", 0, "network_error");
}

// These routes also answer 401 for reasons unrelated to the console session: a
// wrong current password, or a revoked or expired virtual key.
const AMBIGUOUS_401 = ["/api/auth/change-password", "/api/playground/chat"];

async function sessionRejected(path: string, session: number | null): Promise<boolean> {
  if (generation !== session) return false;
  if (AMBIGUOUS_401.includes(path)) {
    try {
      const probe = await fetch("/api/auth/me", { credentials: "same-origin", cache: "no-store" });
      if (probe.status !== 401) return false;
    } catch {
      return false;
    }
  }
  // A response can outlive the session that sent it. Only the live one counts.
  return generation === session;
}

async function failure(path: string, { res, session }: Sent): Promise<ApiError> {
  let message = "";
  let code = "";
  try {
    const parsed = JSON.parse(await res.text()) as { error?: { message?: unknown; type?: unknown } } | null;
    if (typeof parsed?.error?.message === "string") message = parsed.error.message;
    if (typeof parsed?.error?.type === "string") code = parsed.error.type;
  } catch {
    // Error bodies may be empty or plain text. The status still carries the meaning.
  }
  if (res.status === 401 && (await sessionRejected(path, session))) {
    unauthorizedHandler?.();
    return new ApiError("Your session has expired. Sign in again.", 401, "session_expired");
  }
  return new ApiError(message || res.statusText || `Request failed (${res.status})`, res.status, code || "api_error");
}

export async function api<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  const sent = await send(path, opts);
  if (!sent.res.ok) throw await failure(path, sent);
  if (sent.res.status === 204) return undefined as T;
  let text: string;
  try {
    text = await sent.res.text();
  } catch (err) {
    throw transportError(err);
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new ApiError("The server returned a response that is not valid JSON.", sent.res.status, "invalid_response");
  }
}

export function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return "An unexpected error occurred";
}

export function isAborted(err: unknown): boolean {
  return err instanceof ApiError && err.code === "aborted";
}

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface PlaygroundRequest {
  key_id: number;
  model: string;
  messages: ChatMessage[];
  temperature?: number;
  max_tokens?: number;
  stream?: boolean;
}

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface PlaygroundHandlers {
  onContent: (text: string) => void;
  onReasoning: (text: string) => void;
  onUsage: (usage: TokenUsage) => void;
}

interface ChatPiece {
  content?: unknown;
  reasoning_content?: unknown;
  reasoning?: unknown;
}

interface ChatPayload {
  error?: { message?: unknown; type?: unknown } | string;
  usage?: Partial<TokenUsage> | null;
  choices?: Array<{ delta?: ChatPiece; message?: ChatPiece; finish_reason?: string | null }>;
}

// Applies one completion document or stream chunk. Returns true once a choice has finished.
function applyChatPayload(payload: ChatPayload, handlers: PlaygroundHandlers): boolean {
  if (payload.error) {
    const message = typeof payload.error === "string" ? payload.error : payload.error.message;
    throw new ApiError(typeof message === "string" ? message : "The upstream reported an error", 200, "stream_error");
  }
  const usage = payload.usage;
  if (usage && typeof usage.total_tokens === "number") {
    handlers.onUsage({
      prompt_tokens: usage.prompt_tokens ?? 0,
      completion_tokens: usage.completion_tokens ?? 0,
      total_tokens: usage.total_tokens,
    });
  }
  const choice = payload.choices?.[0];
  const piece = choice?.delta ?? choice?.message;
  const reasoning = piece?.reasoning_content ?? piece?.reasoning;
  if (typeof reasoning === "string" && reasoning) handlers.onReasoning(reasoning);
  if (typeof piece?.content === "string" && piece.content) handlers.onContent(piece.content);
  return Boolean(choice?.finish_reason);
}

// Sends a Playground chat and reports output as it arrives. Abort the signal to cancel.
export async function streamPlaygroundChat(
  body: PlaygroundRequest,
  handlers: PlaygroundHandlers,
  signal: AbortSignal,
): Promise<void> {
  const path = "/api/playground/chat";
  const sent = await send(path, { method: "POST", body, signal });
  const { res } = sent;
  if (!res.ok) throw await failure(path, sent);

  if (!(res.headers.get("Content-Type") ?? "").includes("text/event-stream")) {
    let text: string;
    try {
      text = await res.text();
    } catch (err) {
      throw transportError(err);
    }
    let payload: ChatPayload;
    try {
      payload = JSON.parse(text) as ChatPayload;
    } catch {
      throw new ApiError("The upstream returned a response that is not valid JSON.", res.status, "invalid_response");
    }
    applyChatPayload(payload, handlers);
    return;
  }

  if (!res.body) throw new ApiError("This browser cannot read streamed responses.", 0, "stream_unsupported");
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finished = false;

  const takeLine = (raw: string) => {
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (!data) return;
    if (data === "[DONE]") {
      finished = true;
      return;
    }
    let payload: ChatPayload;
    try {
      payload = JSON.parse(data) as ChatPayload;
    } catch {
      throw new ApiError("The stream contained an event that is not valid JSON.", res.status, "invalid_response");
    }
    if (applyChatPayload(payload, handlers)) finished = true;
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = done ? "" : (lines.pop() ?? "");
      lines.forEach(takeLine);
      if (done) break;
    }
  } catch (err) {
    void reader.cancel().catch(() => undefined);
    throw transportError(err);
  }
  if (!finished) {
    throw new ApiError("The connection closed before the response finished.", 0, "stream_truncated");
  }
}
