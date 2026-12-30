import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CatalogResults } from "../src/components/ModelDiscovery";

function renderCatalog(page: { upstream: string; models: string[]; has_more: boolean }, wide: boolean) {
  const original = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", {
    configurable: true, value: { matchMedia: () => ({ matches: wide }) },
  });
  try {
    return renderToStaticMarkup(createElement(CatalogResults, { page, routes }));
  } finally {
    if (original) Object.defineProperty(globalThis, "window", original);
    else Reflect.deleteProperty(globalThis, "window");
  }
}

const routes = [
  { model: "chat", targets: [{ upstream: "local", model: "m1" }],
    rules: [{ when: { team_id: 7 }, targets: [{ upstream: "local", model: "m2" }] }] },
  { model: "another", targets: [{ upstream: "other", model: "m3" }] },
];

test("discovery labels exact default and conditional targets without confusing other providers", () => {
  const page = { upstream: "local", models: ["m1", "m2", "m3", "<input>"], has_more: true };
  const html = renderCatalog(page, true);
  expect(html).toContain("More models");
  expect(html.match(/>Routed</g)).toHaveLength(2);
  expect(html).toContain("&lt;input&gt;");
  expect(html).toContain("Search model IDs");
});

test("discovery distinguishes a successful empty catalog", () => {
  const page = { upstream: "local", models: [], has_more: false };
  const html = renderCatalog(page, false);
  expect(html).toContain("The upstream returned no models");
  expect(html).not.toContain("More models");
});
