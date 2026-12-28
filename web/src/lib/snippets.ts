export interface SnippetInput {
  baseUrl: string;
  /** A literal secret, or undefined to read BLOODFROST_API_KEY from the environment. */
  apiKey?: string;
  model: string;
  messages?: Array<{ role: string; content: string }>;
  temperature?: number;
  maxTokens?: number;
  stream?: boolean;
}

export interface Snippet {
  id: string;
  label: string;
  code: string;
}

function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`;
}

function indent(text: string, pad: string): string {
  return text.split("\n").join(`\n${pad}`);
}

export function curl(url: string, apiKey: string | undefined, body: unknown): string {
  return [
    `curl "${url}"`,
    `  -H "Authorization: Bearer ${apiKey ?? "$BLOODFROST_API_KEY"}"`,
    `  -H "Content-Type: application/json"`,
    `  -d ${shellQuote(JSON.stringify(body, null, 2))}`,
  ].join(" \\\n");
}

export function chatSnippets(input: SnippetInput): Snippet[] {
  const { baseUrl, apiKey, model, temperature, maxTokens, stream } = input;
  const messages = input.messages?.length ? input.messages : [{ role: "user", content: "Hello" }];
  const body = {
    model,
    messages,
    ...(temperature === undefined ? {} : { temperature }),
    ...(maxTokens === undefined ? {} : { max_tokens: maxTokens }),
    ...(stream ? { stream } : {}),
  };
  const s = (value: string) => JSON.stringify(value);

  const python = [
    ...(apiKey ? [] : ["import os", ""]),
    "from openai import OpenAI",
    "",
    "client = OpenAI(",
    `    base_url=${s(baseUrl)},`,
    `    api_key=${apiKey ? s(apiKey) : 'os.environ["BLOODFROST_API_KEY"]'},`,
    ")",
    "",
    `${stream ? "stream" : "response"} = client.chat.completions.create(`,
    `    model=${s(model)},`,
    `    messages=${indent(JSON.stringify(messages, null, 4), "    ")},`,
    ...(temperature === undefined ? [] : [`    temperature=${temperature},`]),
    ...(maxTokens === undefined ? [] : [`    max_tokens=${maxTokens},`]),
    ...(stream ? ["    stream=True,"] : []),
    ")",
    ...(stream
      ? [
          "for chunk in stream:",
          "    if chunk.choices and chunk.choices[0].delta.content:",
          '        print(chunk.choices[0].delta.content, end="", flush=True)',
        ]
      : ["print(response.choices[0].message.content)"]),
  ].join("\n");

  const typescript = [
    'import OpenAI from "openai";',
    "",
    "const client = new OpenAI({",
    `  baseURL: ${s(baseUrl)},`,
    `  apiKey: ${apiKey ? s(apiKey) : "process.env.BLOODFROST_API_KEY"},`,
    "});",
    "",
    `const ${stream ? "stream" : "response"} = await client.chat.completions.create({`,
    `  model: ${s(model)},`,
    `  messages: ${indent(JSON.stringify(messages, null, 2), "  ")},`,
    ...(temperature === undefined ? [] : [`  temperature: ${temperature},`]),
    ...(maxTokens === undefined ? [] : [`  max_tokens: ${maxTokens},`]),
    ...(stream ? ["  stream: true,"] : []),
    "});",
    ...(stream
      ? ["for await (const chunk of stream) {", '  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");', "}"]
      : ["console.log(response.choices[0].message.content);"]),
  ].join("\n");

  return [
    { id: "curl", label: "cURL", code: curl(`${baseUrl}/chat/completions`, apiKey, body) },
    { id: "python", label: "Python", code: python },
    { id: "typescript", label: "TypeScript", code: typescript },
  ];
}

// Rebuilds a request template from log metadata. Bodies are never stored.
export function logCurl(endpoint: string, model: string, stream: boolean): string {
  const path = endpoint && endpoint !== "/api/playground/chat" ? endpoint : "/v1/chat/completions";
  let body: unknown = {
    model,
    messages: [{ role: "user", content: "Your prompt here" }],
    ...(path === "/v1/messages" ? { max_tokens: 1024 } : {}),
    ...(stream ? { stream } : {}),
  };
  if (path === "/mcp") body = { jsonrpc: "2.0", id: 1, method: "tools/list" };
  if (path === "/v1/embeddings") body = { model, input: "Your text here" };
  return curl(window.location.origin + path, undefined, body);
}
