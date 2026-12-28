const TOKEN_KEY = "bf_session_token";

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

export function getToken(): string {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || "";
  } catch {
    return "";
  }
}

export function setToken(token: string): void {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token);
    else sessionStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage can be unavailable in hardened browser profiles.
  }
}

export interface ApiOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  auth?: boolean;
  signal?: AbortSignal;
}

interface Sent {
  res: Response;
  token: string;
}

async function send(path: string, opts: ApiOptions): Promise<Sent> {
  const headers: Record<string, string> = {};
  const token = opts.auth === false ? "" : getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;
  if (opts.body !== undefined) headers["Content-Type"] = "application/json";
  try {
    const res = await fetch(path, {
      method: opts.method ?? "GET",
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: opts.signal,
    });
    return { res, token };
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

async function sessionRejected(path: string, token: string): Promise<boolean> {
  if (!token || getToken() !== token) return false;
  if (AMBIGUOUS_401.includes(path)) {
    try {
      const probe = await fetch("/api/auth/me", { headers: { Authorization: `Bearer ${token}` } });
      if (probe.status !== 401) return false;
    } catch {
      return false;
    }
  }
  // A response can outlive the session that sent it. Only the live one counts.
  return getToken() === token;
}

async function failure(path: string, { res, token }: Sent): Promise<ApiError> {
  let message = "";
  let code = "";
  try {
    const parsed = JSON.parse(await res.text()) as { error?: { message?: unknown; type?: unknown } } | null;
    if (typeof parsed?.error?.message === "string") message = parsed.error.message;
    if (typeof parsed?.error?.type === "string") code = parsed.error.type;
  } catch {
    // Error bodies may be empty or plain text. The status still carries the meaning.
  }
  if (res.status === 401 && (await sessionRejected(path, token))) {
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
