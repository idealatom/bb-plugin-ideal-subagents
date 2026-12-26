import {
  LIMITS,
  capList,
  sortChildSubagents,
  sortSubagents,
  truncateChars,
  type SubagentDetail,
  type SubagentStatus,
  type SubagentStep,
  type SubagentSummary,
  type SubagentTokens,
  type SubagentToolCall,
  type SubagentToolCallStatus,
} from "../types.js";
import {
  agyBrainRoot,
  isConversationId,
  messagesPath,
  outputsAfter,
  readArgument,
  readCalls,
  readConfined,
  readFullTranscript,
  readMessageArgument,
  readMessages,
  readTranscript,
  transcriptPath,
  type Call,
  type Message,
  type SubagentCall,
  type TranscriptLine,
  type WorkflowCall,
} from "./agy-transcript.js";
import {
  Clipper,
  asCount,
  asString,
  elapsedMs,
  emptyList,
  isConfinedPath,
  statusOfUnfinished,
  type HostListResult,
} from "./shared.js";

interface AgyAdapterOptions {
  brainRoot?: string;
  parentThreadActive?: boolean;
}

interface Source {
  brainRoot: string;
  parentThreadActive: boolean;
}

/** An agent or a workflow at its place in the thread's tree. */
interface Node<Kind extends Call = Call> {
  call: Kind;
  /** The message that reported its end. */
  message: Message | undefined;
  depth: number;
  /** Conversations above it, which it cannot have launched. */
  ancestors: readonly string[];
}

interface Built {
  detail: SubagentDetail;
  watchPaths: string[];
}

/** What the conversation `id` launched. */
function launchedBy(
  { brainRoot }: Source,
  id: string,
  lines: readonly TranscriptLine[],
  depth: number,
  ancestors: readonly string[],
): Node[] {
  const parentId = depth > 1 ? id : null;
  const calls = readCalls(brainRoot, parentId, lines).filter(
    (call) => !ancestors.includes(call.id),
  );
  if (calls.length === 0) return [];
  const messages = readMessages(brainRoot, id);
  return calls.map((call) => ({
    call,
    message: messages.get(call.sender),
    depth,
    ancestors,
  }));
}

function belowSubagent(
  source: Source,
  { call, depth, ancestors }: Node<SubagentCall>,
  lines: readonly TranscriptLine[],
): Node[] {
  return depth < LIMITS.maxNestingDepth
    ? launchedBy(source, call.id, lines, depth + 1, [...ancestors, call.id])
    : [];
}

function isWorkflow(node: Node): node is Node<WorkflowCall> {
  return node.call.kind === "workflow";
}

function nodesBelow(source: Source, node: Node): Node[] {
  if (isWorkflow(node)) {
    return readWorkflowLog(source, node, new Clipper()).workers;
  }
  const subagent = node as Node<SubagentCall>;
  const lines = readTranscript(source.brainRoot, subagent.call.logPath);
  return belowSubagent(source, subagent, lines);
}

function build(source: Source, node: Node): Built {
  return isWorkflow(node)
    ? buildWorkflow(source, node)
    : buildSubagent(source, node as Node<SubagentCall>);
}

/** Looks through a whole level before it reads the transcripts below it. */
function findNode(source: Source, nodes: Node[], id: string): Node | null {
  const here = nodes.find(({ call }) => call.id === id);
  if (here) return here;
  for (const node of nodes) {
    const below = findNode(source, nodesBelow(source, node), id);
    if (below) return below;
  }
  return null;
}

function summarizeArguments(args: Record<string, unknown> | undefined): string {
  if (!args) return "";
  const names = [
    "Path",
    "path",
    "CommandLine",
    "Query",
    "query",
    "Role",
    "Description",
    "Url",
    "url",
  ];
  const [value] = names.flatMap((name) => readArgument(args[name]) ?? []);
  const summary =
    value ??
    Object.entries(args)
      .slice(0, 3)
      .map(([name, raw]) => `${name}=${readArgument(raw) ?? String(raw)}`)
      .join(", ");
  return truncateChars(summary, LIMITS.maxToolSummaryChars);
}

function readToolStatus(output: TranscriptLine | undefined): SubagentToolCallStatus {
  if (!output || output.status === "RUNNING") return "running";
  return output.status === "ERROR" || output.status === "FAILED"
    ? "failed"
    : "completed";
}

/** An output starts with when the call was created and completed. */
function readToolOutput(output: TranscriptLine | undefined): {
  text: string | null;
  durationMs: number | null;
} {
  const content = output?.content?.replace(/\r\n/gu, "\n") ?? "";
  const timeOf = (label: string) =>
    new RegExp(`${label} At:\\s*([^\\r\\n]+)`, "u").exec(content)?.[1] ?? null;
  return {
    text: asString(
      content.replace(/^(?:(?:Created|Completed) At:.*(?:\n|$))+/u, "").trim(),
    ),
    durationMs: elapsedMs(timeOf("Created"), timeOf("Completed")),
  };
}

interface Progress {
  steps: SubagentStep[];
  model: string | null;
  tokens: SubagentTokens | null;
  /** The last thing the agent said. */
  lastText: string | null;
  /** The last message it sent to its parent. */
  sentMessage: string | null;
  lastAt: string | null;
  latestActivity: string | null;
}

function readProgress(
  { brainRoot }: Source,
  call: SubagentCall,
  lines: readonly TranscriptLine[],
  clip: Clipper,
): Progress {
  const progress: Progress = {
    steps: [],
    model: call.model,
    tokens: null,
    lastText: null,
    sentMessage: null,
    lastAt: call.startedAt,
    latestActivity: null,
  };
  let turnIndex = 1;
  let fullTranscript: Map<number, TranscriptLine> | undefined;

  const readToolCall = (
    line: TranscriptLine,
    lineIndex: number,
    position: number,
    output: TranscriptLine | undefined,
  ): SubagentToolCall => {
    const { name = "tool", args } = line.tool_calls![position] ?? {};
    const stepIndex = line.step_index ?? lineIndex;
    const status = readToolStatus(output);
    let summary = summarizeArguments(args);
    let { text, durationMs } = readToolOutput(output);
    if (name === "send_message") {
      let { text: message, cut } = readMessageArgument(args);
      if (cut || line.truncated_fields?.includes("tool_calls")) {
        fullTranscript ??= readFullTranscript(brainRoot, call.logPath);
        const full = fullTranscript.get(stepIndex)?.tool_calls?.[position];
        message = readMessageArgument(full?.args).text ?? message;
      }
      if (message) {
        progress.sentMessage = message;
        const firstLine = message.trim().split(/\r?\n/u)[0]!.trim();
        summary = truncateChars(firstLine, LIMITS.maxToolSummaryChars);
        if (status !== "failed") text = message;
      }
    }
    return {
      id: `${stepIndex}-tc-${position}`,
      name,
      summary,
      status,
      durationMs,
      outputPreview: text && clip.text(text, LIMITS.maxToolOutputBytes),
    };
  };

  lines.forEach((line, lineIndex) => {
    progress.lastAt = line.created_at ?? progress.lastAt;
    if (line.type === "USER_INPUT" && progress.lastText !== null) turnIndex += 1;
    if (line.type !== "PLANNER_RESPONSE") return;

    progress.model = line.model ?? progress.model;
    const input = asCount(line.input_tokens);
    const output = asCount(line.output_tokens);
    const cacheRead = asCount(line.cache_read_tokens);
    if (input !== null || output !== null || cacheRead !== null) {
      progress.tokens = {
        input: (progress.tokens?.input ?? 0) + (input ?? 0),
        output: (progress.tokens?.output ?? 0) + (output ?? 0),
        cacheRead: (progress.tokens?.cacheRead ?? 0) + (cacheRead ?? 0),
      };
    }

    const thinking = asString(line.thinking);
    const text = asString(line.content);
    const outputs = outputsAfter(lines, lineIndex);
    const step: SubagentStep = {
      index: (line.step_index ?? progress.steps.length) + 1,
      turnIndex,
      timestamp: line.created_at ?? null,
      status: "completed",
      model: progress.model,
      thinking: thinking && clip.text(thinking.trim(), LIMITS.maxThinkingBytes),
      text: text && clip.text(text.trim(), LIMITS.maxPromptOrOutputBytes),
      toolCalls: (line.tool_calls ?? []).map((_, position) =>
        readToolCall(line, lineIndex, position, outputs[position]),
      ),
    };
    const status = line.status?.toUpperCase();
    if (status === "ERROR" || status === "FAILED") {
      step.status = "failed";
    } else if (
      status === "RUNNING" ||
      step.toolCalls.some((toolCall) => toolCall.status === "running")
    ) {
      step.status = "running";
    }
    progress.steps.push(step);

    if (step.thinking) progress.latestActivity = "Thinking…";
    if (step.text) {
      progress.lastText = step.text;
      progress.latestActivity = "Responding…";
    }
    const lastCall = step.toolCalls.at(-1);
    if (lastCall) {
      progress.latestActivity = `${lastCall.name} ${lastCall.summary}`.trim();
    }
  });
  return progress;
}

const CLOSING_LINE_MAX_CHARS = 300;

/**
 * An agent usually sends its report as a message and then closes with a short
 * line such as "Review complete and sent". The parent's copy is never cut.
 */
function chooseOutput(
  { lastText, sentMessage }: Progress,
  message: Message | undefined,
): string | null {
  const report = [message?.content, sentMessage].find(
    (text) =>
      text &&
      (lastText === null ||
        text.length > lastText.length ||
        (sentMessage !== null && lastText.length < CLOSING_LINE_MAX_CHARS)),
  );
  return report?.trim() ?? lastText;
}

function buildSubagent(source: Source, node: Node<SubagentCall>): Built {
  const { call, message } = node;
  const clip = new Clipper();
  const lines = readTranscript(source.brainRoot, call.logPath);
  const progress = readProgress(source, call, lines, clip);
  const { steps } = progress;
  const output = chooseOutput(progress, message);
  const children = belowSubagent(source, node, lines).map((child) =>
    build(source, child),
  );
  const childSummaries = children.map(({ detail }) => detail.summary);

  const last = steps.at(-1);
  const saidItsLast =
    last?.status === "completed" && last.toolCalls.length === 0 && output !== null;
  const status: SubagentStatus =
    call.failed || last?.status === "failed"
      ? "failed"
      : message || saidItsLast
        ? "completed"
        : source.parentThreadActive
          ? "running"
          : statusOfUnfinished(call.logPath);
  const ended = status === "completed" || status === "failed";
  const finishedAt = ended ? (message?.timestamp ?? progress.lastAt) : null;

  return {
    detail: {
      summary: {
        id: call.id,
        parentId: call.parentId,
        source: "agy",
        kind: "subagent",
        title: truncateChars(call.title, LIMITS.maxTitleChars),
        subagentType: call.subagentType,
        model: progress.model,
        status,
        startedAt: call.startedAt,
        finishedAt,
        durationMs: elapsedMs(call.startedAt, finishedAt),
        stepCount: steps.length,
        toolCallCount: steps.reduce((sum, step) => sum + step.toolCalls.length, 0),
        childCount: childSummaries.length,
        runningChildCount: childSummaries.filter(
          (child) => child.status === "running",
        ).length,
        latestActivity: describeActivity(status, progress.latestActivity),
        tokens: progress.tokens,
      },
      prompt:
        call.prompt && clip.text(call.prompt, LIMITS.maxPromptOrOutputBytes),
      finalOutput: output && clip.text(output, LIMITS.maxPromptOrOutputBytes),
      steps: clip.list(steps, LIMITS.maxSteps, true),
      children: clip.list(sortChildSubagents(childSummaries), LIMITS.maxChildren),
      truncated: clip.truncated,
    },
    watchPaths: [call.logPath, ...children.flatMap((child) => child.watchPaths)],
  };
}

function describeActivity(
  status: SubagentStatus,
  latest: string | null,
): string | null {
  if (status === "completed") return "Completed";
  if (status === "failed") return "Failed";
  return latest && truncateChars(latest, LIMITS.maxActivityChars);
}

/** "- [agent:research] Batch 1: done (3f2a…): All clean" */
const WORKER_LINE_RE =
  /^-\s+\[agent:([^\]]+)\]\s+(.+?):\s+(done|running|failed|error)\s+\(([0-9a-f-]{8,64})\)(?::\s*(.*))?$/iu;

interface WorkflowLog {
  steps: SubagentStep[];
  workers: Node<SubagentCall>[];
  /** What follows the line "Output:". */
  output: string | null;
  failed: boolean;
}

function readWorkflowLog(
  { brainRoot }: Source,
  { call, depth, ancestors }: Node<WorkflowCall>,
  clip: Clipper,
): WorkflowLog {
  const text = readConfined(brainRoot, call.logPath) ?? "";
  const [progress = "", ...output] = text.split(/^[ \t]*Output:[ \t]*\r?$/mu);
  const steps: SubagentStep[] = [];
  const workers = new Map<string, Node<SubagentCall>>();
  let failed = false;

  for (const raw of progress.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === "") continue;
    const worker = WORKER_LINE_RE.exec(line);
    if (worker) {
      const [, subagentType, title, state, id, preview] = worker;
      const logPath = transcriptPath(brainRoot, id!);
      if (!isConversationId(id!)) continue;
      if (!isConfinedPath(brainRoot, logPath, { mayBeMissing: true })) continue;
      const word = state!.toLowerCase();
      workers.set(id!, {
        call: {
          kind: "subagent",
          id: id!,
          sender: id!,
          logPath,
          parentId: call.id,
          title: title!.trim(),
          subagentType: subagentType!.trim(),
          model: null,
          prompt: null,
          startedAt: call.startedAt,
          failed: word === "failed" || word === "error",
        },
        message:
          word === "done"
            ? { timestamp: null, content: asString(preview) }
            : undefined,
        depth: depth + 1,
        ancestors,
      });
      continue;
    }
    failed ||= /^(?:error|traceback|failed):/iu.test(line);
    steps.push({
      index: steps.length + 1,
      turnIndex: 1,
      timestamp: null,
      status: failed ? "failed" : "completed",
      model: null,
      thinking: null,
      text: clip.text(line.replace(/^-\s+/u, ""), LIMITS.maxThinkingBytes),
      toolCalls: [],
    });
  }
  return {
    steps,
    workers: [...workers.values()],
    output: asString(output.join("Output:"))?.trim() ?? null,
    failed,
  };
}

/** A worker as its workflow's log has it; its own transcript is not read. */
function summarizeWorker({ call, message }: Node<SubagentCall>): SubagentSummary {
  const status = call.failed ? "failed" : message ? "completed" : "running";
  return {
    id: call.id,
    parentId: call.parentId,
    source: "agy",
    kind: "subagent",
    title: truncateChars(call.title, LIMITS.maxTitleChars),
    subagentType: call.subagentType,
    model: null,
    status,
    startedAt: call.startedAt,
    finishedAt: null,
    durationMs: null,
    stepCount: 0,
    toolCallCount: 0,
    childCount: 0,
    runningChildCount: 0,
    latestActivity: describeActivity(status, "Running…"),
    tokens: null,
  };
}

function buildWorkflow(source: Source, node: Node<WorkflowCall>): Built {
  const { call, message } = node;
  const clip = new Clipper();
  const log = readWorkflowLog(source, node, clip);
  const output = log.output ?? message?.content ?? null;
  const workers = log.workers.map(summarizeWorker);
  const status: SubagentStatus = log.failed
    ? "failed"
    : message || output !== null
      ? "completed"
      : source.parentThreadActive
        ? "running"
        : statusOfUnfinished(call.logPath);
  const finishedAt = message?.timestamp ?? null;

  return {
    detail: {
      summary: {
        id: call.id,
        parentId: call.parentId,
        source: "agy",
        kind: "workflow",
        title: truncateChars(call.title, LIMITS.maxTitleChars),
        subagentType: "workflow",
        model: null,
        status,
        startedAt: call.startedAt,
        finishedAt,
        durationMs: elapsedMs(call.startedAt, finishedAt),
        stepCount: log.steps.length,
        toolCallCount: 0,
        childCount: workers.length,
        runningChildCount: workers.filter(({ status }) => status === "running")
          .length,
        latestActivity: describeActivity(
          status,
          log.steps.at(-1)?.text ?? "Running…",
        ),
        tokens: null,
      },
      prompt: call.scriptPath && `Workflow script: ${call.scriptPath}`,
      finalOutput:
        output && clip.text(output.trim(), LIMITS.maxPromptOrOutputBytes),
      steps: clip.list(log.steps, LIMITS.maxSteps, true),
      children: clip.list(sortChildSubagents(workers), LIMITS.maxChildren),
      truncated: clip.truncated,
    },
    watchPaths: [call.logPath],
  };
}

function launchedByThread(source: Source, threadId: string): Node[] {
  const path = transcriptPath(source.brainRoot, threadId);
  const lines = readTranscript(source.brainRoot, path);
  return launchedBy(source, threadId, lines, 1, [threadId]);
}

export async function listAgySubagents(
  providerThreadId: string,
  { brainRoot = agyBrainRoot(), parentThreadActive = false }: AgyAdapterOptions = {},
): Promise<HostListResult> {
  const transcript = transcriptPath(brainRoot, providerThreadId);
  if (
    !isConversationId(providerThreadId) ||
    !isConfinedPath(brainRoot, transcript)
  ) {
    return emptyList();
  }
  const source = { brainRoot, parentThreadActive };
  const built = launchedByThread(source, providerThreadId).map((node) =>
    build(source, node),
  );
  const { items, truncated } = capList(
    sortSubagents(built.map(({ detail }) => detail.summary)),
    LIMITS.maxTopLevel,
  );
  return {
    summaries: items,
    truncated,
    watchPaths: [
      transcript,
      messagesPath(brainRoot, providerThreadId),
      ...built.flatMap(({ watchPaths }) => watchPaths),
    ],
    warning: null,
  };
}

export async function getAgySubagentDetail(
  providerThreadId: string,
  subagentId: string,
  { brainRoot = agyBrainRoot(), parentThreadActive = false }: AgyAdapterOptions = {},
): Promise<SubagentDetail | null> {
  if (!isConversationId(providerThreadId)) return null;
  const source = { brainRoot, parentThreadActive };
  const roots = launchedByThread(source, providerThreadId);
  const node = findNode(source, roots, subagentId);
  return node && build(source, node).detail;
}
