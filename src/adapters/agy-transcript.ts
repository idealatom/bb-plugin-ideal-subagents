import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { asString, isConfinedPath, parseRecord, parseRecords } from "./shared.js";

/*
 * What Antigravity writes under its brain folder: a transcript and a mailbox
 * per conversation, and a log per workflow.
 */

const SAFE_ID_RE = /^[a-zA-Z0-9_-]{8,128}$/u;
const TASK_ID_RE = /task id:\s*([^\s\r\n]+)/iu;
const TASK_LOG_URI_RE = /Task logs are available at:\s*(file:\/\/[^\s\r\n]+)/iu;

export function isConversationId(id: string): boolean {
  return SAFE_ID_RE.test(id);
}

export function agyBrainRoot(): string {
  const configured = process.env["AGY_APP_DATA_DIR"]?.trim();
  return configured
    ? resolve(configured, "brain")
    : join(homedir(), ".gemini", "antigravity-cli", "brain");
}

export function transcriptPath(brainRoot: string, id: string): string {
  return join(brainRoot, id, ".system_generated", "logs", "transcript.jsonl");
}

export function messagesPath(brainRoot: string, id: string): string {
  return join(brainRoot, id, ".system_generated", "messages");
}

/** The file's text, or null for one that is missing or outside the brain. */
export function readConfined(brainRoot: string, path: string): string | null {
  if (!isConfinedPath(brainRoot, path)) return null;
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

type ToolArguments = Record<string, unknown>;

export interface TranscriptLine {
  step_index?: number;
  type?: string;
  status?: string;
  created_at?: string;
  model?: string;
  input_tokens?: number;
  cache_read_tokens?: number;
  output_tokens?: number;
  thinking?: string;
  content?: string;
  truncated_fields?: string[];
  tool_calls?: { name?: string; args?: ToolArguments }[];
}

export function readTranscript(brainRoot: string, path: string): TranscriptLine[] {
  return parseRecords(readConfined(brainRoot, path) ?? "") as TranscriptLine[];
}

/** The same steps with nothing cut, by step index. */
export function readFullTranscript(
  brainRoot: string,
  path: string,
): Map<number, TranscriptLine> {
  const lines =
    basename(path) === "transcript.jsonl"
      ? readTranscript(brainRoot, join(dirname(path), "transcript_full.jsonl"))
      : [];
  return new Map(lines.map((line, i) => [line.step_index ?? i, line]));
}

/** Outputs of the tools a step called, up to the next step. */
export function outputsAfter(
  lines: readonly TranscriptLine[],
  position: number,
): TranscriptLine[] {
  const outputs: TranscriptLine[] = [];
  for (let i = position + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.type === "PLANNER_RESPONSE" || line.type === "USER_INPUT") break;
    if (line.type === "GENERIC") outputs.push(line);
  }
  return outputs;
}

/** Antigravity passes text arguments quoted as JSON. */
export function readArgument(value: unknown): string | null {
  const text = asString(value)?.trim();
  if (!text) return null;
  if (!text.startsWith('"') || !text.endsWith('"')) return text;
  try {
    const parsed: unknown = JSON.parse(text);
    return typeof parsed === "string" ? parsed : text;
  } catch {
    return text;
  }
}

const UNESCAPED: Record<string, string> = { n: "\n", r: "", t: "\t" };

/** What a send_message call sends; a transcript cuts long messages short. */
export function readMessageArgument(args: ToolArguments | undefined): {
  text: string | null;
  cut: boolean;
} {
  const raw = asString(args?.Message ?? args?.message)?.trim();
  if (!raw) return { text: null, cut: false };
  const text = readArgument(raw)!;
  if (text === raw && raw.startsWith('"')) {
    // Without its closing quote it is no longer JSON.
    const unescaped = raw
      .slice(1)
      .replace(/\\([nrt"\\])/gu, (_, char: string) => UNESCAPED[char] ?? char);
    return { text: unescaped, cut: true };
  }
  return { text, cut: /\.\.\. ?\[truncated\]/u.test(text) };
}

export interface Message {
  timestamp: string | null;
  content: string | null;
}

/** The latest message a conversation got from each sender. */
export function readMessages(brainRoot: string, id: string): Map<string, Message> {
  const latest = new Map<string, Message>();
  const inbox = messagesPath(brainRoot, id);
  for (const dir of [inbox, join(inbox, "undelivered")]) {
    if (!isConfinedPath(brainRoot, dir)) continue;
    let files: string[];
    try {
      files = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of files) {
      if (!name.endsWith(".json") || name === "read.json") continue;
      const message = parseRecord(readConfined(brainRoot, join(dir, name)) ?? "");
      const sender = asString(message?.sender);
      if (!sender) continue;
      const timestamp = asString(message?.timestamp);
      const known = latest.get(sender);
      if (!known || (timestamp && timestamp > (known.timestamp ?? ""))) {
        latest.set(sender, { timestamp, content: asString(message?.content) });
      }
    }
  }
  return latest;
}

export interface SubagentCall {
  kind: "subagent";
  id: string;
  /** Whom the message about its end comes from. */
  sender: string;
  logPath: string;
  parentId: string | null;
  title: string;
  subagentType: string | null;
  model: string | null;
  prompt: string | null;
  startedAt: string | null;
  /** The workflow that ran it says it failed. */
  failed: boolean;
}

export interface WorkflowCall {
  kind: "workflow";
  id: string;
  sender: string;
  logPath: string;
  parentId: string | null;
  title: string;
  scriptPath: string | null;
  startedAt: string | null;
}

export type Call = SubagentCall | WorkflowCall;

function confinedFileUri(brainRoot: string, uri: string): string | null {
  try {
    const path = fileURLToPath(uri);
    return isConfinedPath(brainRoot, path) ? path : null;
  } catch {
    return null;
  }
}

/** What a tool's output says it launched; no call if its log is off limits. */
type Launch = { id: string; call: Call | null } | null;

function readSubagentLaunch(
  brainRoot: string,
  parentId: string | null,
  args: ToolArguments,
  output: string,
  startedAt: string | null,
): Launch {
  const created = parseRecord(
    output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1),
  );
  const id = asString(created?.conversationId);
  if (!id || !isConversationId(id)) return null;

  const uri = asString(created?.logAbsoluteUri);
  const usualPath = transcriptPath(brainRoot, id);
  const logPath = uri
    ? confinedFileUri(brainRoot, uri)
    : isConfinedPath(brainRoot, usualPath, { mayBeMissing: true })
      ? usualPath
      : null;
  if (logPath === null) return { id, call: null };

  const subagentType = readArgument(args.TypeName);
  return {
    id,
    call: {
      kind: "subagent",
      id,
      sender: id,
      logPath,
      parentId,
      title: readArgument(args.Role) ?? subagentType ?? "Subagent",
      subagentType,
      model: readArgument(args.Model),
      prompt: readArgument(args.Prompt),
      startedAt,
      failed: false,
    },
  };
}

function readWorkflowLaunch(
  brainRoot: string,
  parentId: string | null,
  args: ToolArguments,
  output: string,
  startedAt: string | null,
): Launch {
  const uri = TASK_LOG_URI_RE.exec(output)?.[1];
  const sender = TASK_ID_RE.exec(output)?.[1];
  if (!uri || !sender) return null;

  const id = `workflow:${sender}`;
  const logPath = confinedFileUri(brainRoot, uri);
  if (logPath === null) return { id, call: null };
  return {
    id,
    call: {
      kind: "workflow",
      id,
      sender,
      logPath,
      parentId,
      title: readArgument(args.Description) ?? "Workflow",
      scriptPath: readArgument(args.ScriptPath),
      startedAt,
    },
  };
}

const LAUNCH_READERS: Record<string, typeof readSubagentLaunch> = {
  invoke_subagent: readSubagentLaunch,
  run_workflow: readWorkflowLaunch,
};

/** The agents and workflows a conversation launched. */
export function readCalls(
  brainRoot: string,
  parentId: string | null,
  lines: readonly TranscriptLine[],
): Call[] {
  const calls = new Map<string, Call>();
  lines.forEach((line, lineIndex) => {
    if (line.type !== "PLANNER_RESPONSE" || !Array.isArray(line.tool_calls)) {
      return;
    }
    const outputs = outputsAfter(lines, lineIndex);
    const claimed = new Set<number>();
    line.tool_calls.forEach((toolCall, position) => {
      const readLaunch = LAUNCH_READERS[toolCall?.name ?? ""];
      if (!readLaunch) {
        claimed.add(position);
        return;
      }
      // Outputs usually keep the order of the calls, but not always.
      for (const index of new Set([position, ...outputs.keys()])) {
        const output = outputs[index];
        if (typeof output?.content !== "string" || claimed.has(index)) continue;
        const launch = readLaunch(
          brainRoot,
          parentId,
          toolCall?.args ?? {},
          output.content,
          line.created_at ?? output.created_at ?? null,
        );
        if (!launch || calls.has(launch.id)) continue;
        claimed.add(index);
        if (launch.call) calls.set(launch.id, launch.call);
        break;
      }
    });
  });
  return [...calls.values()];
}
