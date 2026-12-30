import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ModelPicker } from "../src/components/ModelPicker";
import { modelCatalog } from "../src/lib/models";

const targets = [{ upstream: "local", model: "chat" }];
const catalog = modelCatalog([
  { model: "code", targets },
  { model: "chat", aliases: ["local/chat", "assistant"], targets },
  { model: "other/chat", targets },
]);

describe("explicit model aliases", () => {
  test("normalizes saved grants and URL selections without dropping unknown or MCP grants", () => {
    const saved = ["assistant", "chat", "local/chat", "retired", "mcp:docs"];
    expect(catalog.grants(saved)).toEqual(["chat", "retired", "mcp:docs"]);
    expect(saved).toHaveLength(5);
    expect(catalog.canonical("local/chat")).toBe("chat");
    expect(catalog.names).toEqual(["code", "chat", "other/chat"]);
    expect(catalog.aliases.get("chat")).toEqual(["local/chat", "assistant"]);
  });

  test("renders one checked option for an alias-only grant and keeps stale grants visible", () => {
    const html = renderToStaticMarkup(createElement(ModelPicker, {
      label: "Allowed models",
      catalog,
      options: catalog.names,
      selected: catalog.grants(["assistant", "local/chat", "retired"]),
      onChange: () => {},
    }));
    expect(html.match(/type="checkbox"/g)).toHaveLength(4);
    expect(html.match(/checked=""/g)).toHaveLength(2);
    expect(html).toContain("local/chat, assistant");
    expect(html).toContain("retired");
    expect(html).toContain("not configured");
  });

  test("intersects team and key grants using explicit aliases in either direction", () => {
    expect(catalog.callable(["chat"], ["assistant"])).toEqual(["chat"]);
    expect(catalog.callable(["assistant"], ["chat"])).toEqual(["chat"]);
    expect(catalog.callable(["assistant", "code"], ["local/chat"])).toEqual(["chat"]);
    expect(catalog.callable(["chat", "assistant"], [])).toEqual(["chat"]);
    expect(catalog.callable([], ["chat"])).toEqual([]);
    expect(catalog.callable(["chat"], ["retired"])).toEqual([]);
  });

  test("never infers permission from similar names or identical targets", () => {
    expect(catalog.callable(["other/chat"], ["chat"])).toEqual([]);
    expect(catalog.callable(["chat"], ["other/chat"])).toEqual([]);
    expect(catalog.callable(["code"], ["assistant"])).toEqual([]);
    expect(catalog.callable(["LOCAL/chat", "mcp:*"], [])).toEqual([]);
  });
});
