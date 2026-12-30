import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  limitDrafts, limitPatch, LimitEditor, LimitUsage, parentChoices, validateLimits,
} from "../src/components/UsageLimits";

const rule = { window_seconds: 3600, max_requests: 100, max_tokens: 20000, max_cost_microusd: 1500000 };
const [draft] = limitDrafts([rule]);

describe("rolling limits", () => {
  test("round-trips decimal dollars exactly, including single microdollars and large amounts", () => {
    for (const [amount, cost] of [[1, "0.000001"], [1500000, "1.5"], [1000001, "1.000001"], [Number.MAX_SAFE_INTEGER, "9007199254.740991"]] as const) {
      const limits = [{ ...rule, max_cost_microusd: amount }];
      const rows = limitDrafts(limits);
      expect(rows[0].cost).toBe(cost);
      expect(validateLimits(rows).limits).toEqual(limits);
    }
    expect(validateLimits([{ ...draft, cost: "1.000010" }]).limits?.[0].max_cost_microusd).toBe(1000010);
  });

  test("rejects fractional counts, unsafe values and ambiguous or over-precise prices", () => {
    for (const value of ["-1", "1e2", "0x11", "1,23", " ", "Infinity", "9007199254740992"]) {
      for (const field of ["duration", "requests", "tokens", "cost"]) {
        expect(validateLimits([{ ...draft, [field]: value }]).limits).toBeUndefined();
      }
    }
    for (const cost of ["1.0000001", "9007199254.740992", ".", "1.2.3"]) {
      expect(validateLimits([{ ...draft, cost }]).limits).toBeUndefined();
    }
    expect(validateLimits([{ ...draft, tokens: "1.2" }]).limits).toBeUndefined();
  });

  test("requires one positive cap and one to eight distinct durations when configured", () => {
    expect(validateLimits([{ ...draft, requests: "", tokens: "0", cost: "0.0" }]).limits).toBeUndefined();
    expect(validateLimits([draft, { ...draft, duration: "60", unit: 60 }]).limits).toBeUndefined();
    for (const duration of ["", "0", "31536001", "0.5"]) {
      expect(validateLimits([{ ...draft, duration, unit: 1 }]).limits).toBeUndefined();
    }
    const rows = limitDrafts([1, 59, 60, 3600, 3601, 86400, 604800, 31536000].map(window_seconds => ({ window_seconds, max_tokens: 1 })));
    expect(validateLimits(rows).limits).toHaveLength(8);
    expect(validateLimits([...rows, { ...draft, duration: "2" }]).limits).toBeUndefined();
  });

  test("omits unchanged fields, clears explicitly and refuses to replace newer limits", () => {
    const saved = [{ window_seconds: 60, max_requests: 1 }];
    const edited = [{ window_seconds: 60, max_requests: 2 }];
    const normalized = validateLimits(limitDrafts(saved)).limits!;
    expect(limitPatch(saved, edited, normalized)).toEqual({});
    expect(limitPatch(saved, saved, [])).toEqual({ limits: [] });
    expect(limitPatch(saved, saved, edited)).toEqual({ limits: edited });
    expect(limitPatch(saved, edited, [])).toBeNull();
  });

  test("filters invalid parents and prevents nesting a customer with children", () => {
    const teams = [{ id: 1 }, { id: 2, parent_team_id: 1 }, { id: 3, parent_team_id: 0 }];
    expect(parentChoices(teams).map(t => t.id)).toEqual([1, 3]);
    expect(parentChoices(teams, 1)).toEqual([]);
    expect(parentChoices(teams, 3).map(t => t.id)).toEqual([1]);
  });

  test("labels each editable window, links validation feedback and disables adding a ninth", () => {
    const rows = limitDrafts(Array.from({ length: 8 }, (_, i) => ({ ...rule, window_seconds: i + 1 })));
    rows[1].cost = "0.0000001";
    const html = renderToStaticMarkup(createElement(LimitEditor, { rows, onChange: () => {} }));
    expect(html.match(/<legend[^>]*>Rolling window /g)).toHaveLength(8);
    expect(html.match(/aria-label="Remove window /g)).toHaveLength(8);
    expect(html.match(/<label for=/g)).toHaveLength(40);
    expect(html).toContain("Spend (USD)");
    expect(html).toContain('aria-invalid="true"');
    const note = html.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(note).toBeDefined();
    expect(html).toContain(`id="${note}"`);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>[^]*Add window/);
  });

  test("matches usage by window, renders precise spend and distinguishes hidden usage", () => {
    const scope = {
      limits: [rule],
      limit_usage: [60, 3600].map(window_seconds => ({
        window_seconds, requests: 3, total_tokens: 456, cost_microusd: window_seconds === 60 ? 15 : 1, next_expiry_at: 1893456000,
      })),
    };
    const html = renderToStaticMarkup(createElement(LimitUsage, { scope }));
    expect(html).toContain("$0.000001");
    expect(html).toContain("$1.5");
    expect(html).toContain("Next expiry");
    expect(html).toContain("456");
    const hidden = renderToStaticMarkup(createElement(LimitUsage, { scope: { limits: [rule] } }));
    expect(hidden).toContain("$1.5");
    expect(hidden).not.toContain("$0");
    expect(hidden).not.toContain("Next expiry");
    const capped = renderToStaticMarkup(createElement(LimitUsage, {
      scope: { ...scope, limits: [{ window_seconds: 3600, max_cost_microusd: 1 }] },
    }));
    expect(capped).toContain("Reached");
    expect(capped).toContain("No cap");
  });
});

test("keeps UTC calendar windows separate from rolling limits and each other", () => {
  const limits = [
    { ...rule, window_seconds: 0, calendar: "month" as const },
    { ...rule, window_seconds: 0, calendar: "week" as const },
    { ...rule, window_seconds: 86400 },
    { ...rule, window_seconds: 0, calendar: "day" as const },
  ];
  const rows = limitDrafts(limits);
  expect(validateLimits(rows).limits).toEqual(limits);
  expect(validateLimits([...rows, rows[1]]).limits).toBeUndefined();
  expect(limitPatch([limits[0]], [limits[1]], [limits[3]])).toBeNull();
  const scope = {
    limits,
    limit_usage: limits.map(({ window_seconds, calendar }, i) => ({
      window_seconds, calendar, requests: 42 + i, total_tokens: 0, cost_microusd: 0, next_expiry_at: 1893456000,
    })).reverse(),
  };
  const rendered = renderToStaticMarkup(createElement(LimitUsage, { scope }));
  expect(rendered).toMatch(/Calendar month[^]*42 \/ 100[^]*Calendar week[^]*43 \/ 100[^]*Last 1 day[^]*44 \/ 100[^]*Calendar day[^]*45 \/ 100/);
  const editor = renderToStaticMarkup(createElement(LimitEditor, { rows, onChange: () => {} }));
  expect(editor).toContain("Monday");
  expect(editor).toContain("UTC");
});
