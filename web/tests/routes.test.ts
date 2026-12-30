import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RouteTargets } from "../src/components/RouteTargets";

const first = { upstream: "local", model: "small" };
const second = { upstream: "remote", model: "large" };

test("ordered targets stay ordered without weights", () => {
  const html = renderToStaticMarkup(createElement(RouteTargets, { route: { model: "chat", targets: [first, second] } }));
  expect(html.indexOf("local")).toBeLessThan(html.indexOf("remote"));
  expect(html).not.toContain("Weight");
  expect(html).not.toContain("Fallback only");
  expect(html).not.toContain("<details");
});

test("shows weighted primaries, fallback-only targets and conditional destinations", () => {
  const html = renderToStaticMarkup(createElement(RouteTargets, {
    route: { model: "chat", targets: [{ ...first, weight: 3 }, second],
      rules: [{ when: { header: "X-Zone", equals: "private-value", stream: false }, targets: [{ ...first, model: "regional" }] }] },
  }));
  for (const word of ["Weight 3", "Fallback only", "1 routing rule", "X-Zone", "Non-streaming", "regional"]) {
    expect(html).toContain(word);
  }
  expect(html).not.toContain("private-value");
});
