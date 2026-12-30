import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PromptBrowser, loadTeamPrompts, promptErrors, savePrompt } from "../src/components/PromptLibrary";
import { ApiError } from "../src/lib/api";

const versions = [
  { version: 1, content: "Original", created_at: 20 },
  { version: 2, content: "Review <topic>", created_at: 40 },
];
const prompt = { id: 8, team_id: 3, name: "Review", versions };

test("only the active team's prompts are returned, with past versions intact", async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = (async () => Response.json({
      prompts: [{ ...prompt, id: 7, team_id: 2, name: "Private" }, prompt],
    })) as typeof fetch;
    expect(await loadTeamPrompts(3, new AbortController().signal)).toEqual([prompt]);
  } finally {
    globalThis.fetch = original;
  }
});

test("members can inspect and load saved versions without editing, deleting or running them", () => {
  const render = (canEdit: boolean) => renderToStaticMarkup(createElement(PromptBrowser, {
    prompts: [prompt], canEdit, onLoad: () => {}, onEdit: () => {}, onDelete: () => {},
  }));
  const member = render(false);
  expect(member).toContain("Review &lt;topic&gt;");
  expect(member).toContain("Version 1");
  expect(member).toContain("Load into message");
  expect(member).not.toMatch(/New version|New prompt|Delete prompt|type="submit"/);
  const admin = render(true);
  expect(admin).toContain("New prompt");
  expect(admin).toContain("New version");
  expect(admin).toContain("Delete prompt");
});

test("prompt limits count UTF-8 bytes and reject blank content", () => {
  expect(promptErrors(" é ".trim().repeat(64), "🚀".repeat(16384))).toEqual({ name: "", content: "" });
  expect(promptErrors("é".repeat(65), "🚀".repeat(16385)).name).toBeTruthy();
  expect(promptErrors("ok", "🚀".repeat(16385)).content).toBeTruthy();
  expect(promptErrors(" ", "\t\n").content).toBeTruthy();
  expect(promptErrors(" ", "valid").name).toBeTruthy();
});

test("save preserves whitespace and forwards the original base version, surfacing conflicts", async () => {
  const original = globalThis.fetch;
  const calls: unknown[] = [];
  try {
    globalThis.fetch = (async (path, init) => {
      calls.push([path, init?.method, JSON.parse(String(init?.body))]);
      return calls.length === 1 ? Response.json(prompt, { status: 201 }) :
        Response.json({ error: { type: "version_conflict", message: "Newer revision" } }, { status: 409 });
    }) as typeof fetch;
    const draft = { name: " Review ", content: "  test\n" };
    expect(await savePrompt(3, draft)).toEqual(prompt);
    const result = savePrompt(3, { ...draft, id: 8, baseVersion: 1 });
    await expect(result).rejects.toBeInstanceOf(ApiError);
    await expect(result).rejects.toMatchObject({ status: 409, code: "version_conflict" });
    expect(calls).toEqual([
      ["/api/prompt-repo/prompts", "POST", { team_id: 3, name: "Review", content: draft.content }],
      ["/api/prompt-repo/prompts/8/versions", "POST", { base_version: 1, content: draft.content }],
    ]);
  } finally {
    globalThis.fetch = original;
  }
});

test("team admins can publish drafts and members can find the live endpoint", () => {
  const render = (canEdit: boolean, deployed_version: number) => renderToStaticMarkup(createElement(PromptBrowser, {
    prompts: [{ ...prompt, deployed_version, deployment_revision: 3 }], canEdit, onLoad: () => {},
    onEdit: () => {}, onDelete: () => {}, onDeploy: () => {},
  }));
  expect(render(true, 0)).toContain("Deploy version 2");
  const live = render(true, 1);
  expect(live).toContain("/v1/prompts/8/chat/completions");
  expect(live).toContain("Stop deployment");
  expect(live).not.toContain("Delete prompt");
  const member = render(false, 1);
  expect(member).toContain("Version 1 is live");
  expect(member).not.toMatch(/Deploy version|Stop deployment/);
});

test("template previews use a bounded single pass and keep missing variables visible", async () => {
  const { previewTemplate } = await import("../src/components/PromptLibrary");
  const values = new Map([["a", "{{b}}"], ["b", "π"]]);
  expect(previewTemplate("{{a}} and {{b}} and {{a}}", values)).toEqual({
    names: ["a", "b"], text: "{{b}} and π and {{b}}", error: "",
  });
  expect(previewTemplate("{{constructor}}", values).text).toBe("{{constructor}}");
  expect(previewTemplate("{{", values).error).toBeTruthy();
  expect(previewTemplate("{{a-b}}", values).error).toBeTruthy();
  expect(previewTemplate("{{a}}{{a}}", new Map([["a", "π".repeat(16500)]])).error).toBeTruthy();
  expect(previewTemplate(Array.from({ length: 33 }, (_, i) => "{{a" + i + "}}").join(""), values).error).toBeTruthy();
});
