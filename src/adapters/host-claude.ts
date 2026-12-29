import { readdirSync } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { LIMITS, truncateText } from "../types.js";
import type { ClaudeTranscript } from "./bb-events.js";
import { asRecord, asString, isConfinedPath, parseRecord } from "./shared.js";

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/u;

function claudeProjects(): string {
  const configured = process.env["CLAUDE_CONFIG_DIR"]?.trim();
  return join(
    configured ? resolve(configured) : join(homedir(), ".claude"),
    "projects",
  );
}

function readText(content: unknown): string | null {
  if (!Array.isArray(content)) return asString(content);
  const texts = content.flatMap((block) => asString(asRecord(block)?.text) ?? []);
  return asString(texts.join("\n\n"));
}

/** Reads no further than the first message; a transcript can be megabytes. */
async function readFirstMessage(path: string): Promise<string | null> {
  const file = await open(path);
  try {
    for await (const line of file.readLines()) {
      const record = parseRecord(line);
      // The meta ones are Claude Code's own reminders.
      if (record?.type !== "user" || record.isMeta) continue;
      return readText(asRecord(record.message)?.content);
    }
    return null;
  } finally {
    await file.close();
  }
}

/** What a Claude Code subagent was told when it was launched. */
export async function readClaudePrompt(
  { sessionId, agentId }: ClaudeTranscript,
  projects = claudeProjects(),
): Promise<string | null> {
  if (![sessionId, agentId].every((id) => SAFE_ID_RE.test(id))) return null;
  let folders: string[];
  try {
    folders = readdirSync(projects);
  } catch {
    return null;
  }
  // A folder per working directory, and a session can move to another one.
  const path = folders
    .map((folder) =>
      join(projects, folder, sessionId, "subagents", `agent-${agentId}.jsonl`),
    )
    .find((candidate) => isConfinedPath(projects, candidate));
  const prompt = path ? await readFirstMessage(path) : null;
  return prompt && truncateText(prompt, LIMITS.maxPromptOrOutputBytes);
}
