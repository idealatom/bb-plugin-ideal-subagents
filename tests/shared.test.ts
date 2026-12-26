import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { isConfinedPath } from "../src/adapters/shared.js";

const root = mkdtempSync(join(tmpdir(), "bb-subagents-paths-"));
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("tells a file that is yet to appear from a link that leads out", () => {
  mkdirSync(join(root, "brain"), { recursive: true });
  symlinkSync(join(root, "missing"), join(root, "brain", "dangling"));
  const confined = (...path: string[]) =>
    isConfinedPath(join(root, "brain"), join(root, "brain", ...path), {
      mayBeMissing: true,
    });
  expect(confined("new", "transcript.jsonl")).toBe(true);
  expect(confined("dangling")).toBe(false);
  expect(confined("dangling", "transcript.jsonl")).toBe(false);
  expect(confined("..", "elsewhere")).toBe(false);
});
