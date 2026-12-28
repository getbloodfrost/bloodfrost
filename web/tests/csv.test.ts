import { describe, expect, test } from "bun:test";
import { csvCell } from "../src/lib/utils";

describe("csvCell spreadsheet-formula hardening", () => {
  test("leaves ordinary strings and numbers unchanged", () => {
    expect(csvCell("ordinary text")).toBe("ordinary text");
    expect(csvCell("  ordinary text")).toBe("  ordinary text");
    expect(csvCell(42)).toBe("42");
    expect(csvCell(-42)).toBe("-42");
  });

  test("prefixes formula characters before CSV quoting", () => {
    expect(csvCell("=cmd")).toBe("'=cmd");
    expect(csvCell("\n=cmd")).toBe("\"'\n=cmd\"");
    expect(csvCell("  +1+1")).toBe("'  +1+1");
    expect(csvCell("\t@SUM(A1)")).toBe("'\t@SUM(A1)");
    expect(csvCell("＝1+1")).toBe("'＝1+1");
  });

  test("covers carriage returns and every full-width formula character", () => {
    expect(csvCell("\r=cmd")).toBe("\"'\r=cmd\"");
    expect(csvCell("＋1")).toBe("'＋1");
    expect(csvCell("－1")).toBe("'－1");
    expect(csvCell("＠SUM(A1)")).toBe("'＠SUM(A1)");
  });
});
