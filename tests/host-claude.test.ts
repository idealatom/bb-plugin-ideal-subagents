import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readClaudePrompt } from "../src/adapters/host-claude.js";

const tempDirs: string[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "bb-subagents-claude-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const transcript = {
  sessionId: "ad827e7d-f283-465f-8979-5271d0012f98",
  agentId: "a42933e87012e6f1f",
};

function agentFile(projects: string, folder: string): string {
  const dir = join(projects, folder, transcript.sessionId, "subagents");
  mkdirSync(dir, { recursive: true });
  return join(dir, `agent-${transcript.agentId}.jsonl`);
}

const user = (content: unknown, extra = {}) =>
  JSON.stringify({ type: "user", message: { role: "user", content }, ...extra });

describe("host-claude adapter", () => {
  it("finds what an agent was told in whichever project folder has the session", async () => {
    const projects = makeDir();
    mkdirSync(join(projects, "-another-project"));
    writeFileSync(
      agentFile(projects, "-Users-me-app"),
      [
        JSON.stringify({ type: "attachment" }),
        user("<system-reminder>Hand back your report</system-reminder>", { isMeta: true }),
        user("Review the diff"),
        user("The coordinator sent a message", { isMeta: true }),
        user("Not the first message"),
      ].join("\n"),
    );
    expect(await readClaudePrompt(transcript, projects)).toBe("Review the diff");
  });

  it("reads a message made of blocks", async () => {
    const projects = makeDir();
    writeFileSync(
      agentFile(projects, "-app"),
      user([
        { type: "tool_result", content: "Fork started" },
        { type: "text", text: "Check the tests" },
      ]),
    );
    expect(await readClaudePrompt(transcript, projects)).toBe("Check the tests");
  });

  it("has no prompt without a transcript, for an unsafe id, or behind a link out of the folder", async () => {
    const projects = makeDir();
    expect(await readClaudePrompt(transcript, join(projects, "missing"))).toBeNull();
    expect(await readClaudePrompt(transcript, projects)).toBeNull();
    expect(
      await readClaudePrompt({ ...transcript, sessionId: "../../etc/secret" }, projects),
    ).toBeNull();

    const secret = join(makeDir(), "secret.jsonl");
    writeFileSync(secret, user("SECRET"));
    symlinkSync(secret, agentFile(projects, "-app"));
    expect(await readClaudePrompt(transcript, projects)).toBeNull();
  });
});
