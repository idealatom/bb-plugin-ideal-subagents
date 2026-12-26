import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { isConfinedPath, statusOfUnfinished } from "../src/adapters/shared.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "bb-subagents-paths-"));
});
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

it.skipIf(process.getuid?.() === 0)("takes a file it may not see for an unknown one", () => {
  const folder = join(root, "locked");
  const file = join(folder, "transcript.jsonl");
  mkdirSync(folder);
  writeFileSync(file, "");
  expect(statusOfUnfinished(file)).toBe("running");
  chmodSync(folder, 0o000);
  try {
    expect(statusOfUnfinished(file)).toBe("unknown");
    expect(isConfinedPath(root, file, { mayBeMissing: true })).toBe(false);
  } finally {
    chmodSync(folder, 0o700);
  }
});
