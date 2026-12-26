import {
  LIMITS,
  capList,
  sortChildSubagents,
  sortSubagents,
  truncateChars,
  type SubagentDetail,
  type SubagentKind,
  type SubagentStatus,
  type SubagentStep,
  type SubagentSummary,
  type SubagentToolCallStatus,
} from "../types.js";
import {
  readReasoning,
  readStatus,
  readToolArguments,
  readToolOutput,
  summarizeTool,
  type EventItem,
} from "./bb-event-items.js";
import {
  Clipper,
  asCount,
  asNumber,
  asRecord,
  asString,
  elapsedMs,
  toIso,
} from "./shared.js";

/** The part of a bb thread event row this reads. */
export interface ThreadEvent {
  seq: number;
  type: string;
  createdAt: number;
  data: unknown;
}

const SHELL_TASK_TYPES = new Set([
  "local_bash",
  "bash",
  "shell",
  "command",
  "terminal",
]);

/** The call that launched the agent this event belongs to. */
function parentCallIdOf(
  data: Record<string, unknown>,
  item: EventItem | null,
): string | null {
  return asString(data.parentToolCallId) ?? asString(item?.parentToolCallId);
}

export function extractProviderThreadId(
  events: readonly ThreadEvent[],
): string | null {
  let first: string | null = null;
  for (const event of events) {
    const id = asString(asRecord(event.data)?.providerThreadId);
    if (id !== null && event.type === "thread/identity") return id;
    first ??= id;
  }
  return first;
}

interface Usage {
  durationMs: number | null;
  input: number | null;
  output: number | null;
  cacheRead: number | null;
}

interface Agent {
  id: string;
  parentId: string | null;
  depth: number;
  kind: SubagentKind;
  title: string;
  subagentType: string | null;
  model: string | null;
  status: SubagentStatus;
  startedAt: string | null;
  finishedAt: string | null;
  /** Latest report of each item; an agent's items add up. */
  usage: Map<string, Usage>;
  reportedToolCalls: number;
  prompt: string | null;
  finalOutput: string | null;
  /** Calls whose result the agent handed back itself, which nothing overrides. */
  handedBack: Set<string>;
  handbackDrafts: Map<string, string>;
  turnCount: number;
  /** Background runs still going; they outlive the call that launched them. */
  liveTaskIds: Set<string>;
  callIds: Set<string>;
  steps: Map<string, SubagentStep>;
  latestActivity: string | null;
  clip: Clipper;
}

/** A call that launched or resumed an agent, as that agent's turn. */
interface Call {
  id: string;
  agent: Agent;
  turnIndex: number;
}

interface ItemEvent {
  item: EventItem;
  itemId: string;
  parentCallId: string | null;
  at: string | null;
  started: boolean;
  completed: boolean;
}

export interface ReducedThreadEvents {
  summaries: SubagentSummary[];
  details: Map<string, SubagentDetail>;
  truncated: boolean;
}

function settle(
  agent: Agent,
  status: "completed" | "failed",
  at: string | null,
): void {
  agent.status = status;
  agent.finishedAt = at ?? agent.finishedAt;
  agent.latestActivity = status === "failed" ? "Failed" : "Completed";
}

function setPrompt(agent: Agent, prompt: string | null): void {
  if (prompt === null || agent.prompt !== null) return;
  agent.prompt = agent.clip.text(prompt, LIMITS.maxPromptOrOutputBytes);
}

function setOutput(agent: Agent, output: string | null): void {
  if (output === null) return;
  agent.finalOutput = agent.clip.text(output, LIMITS.maxPromptOrOutputBytes);
}

function recordUsage(agent: Agent, source: string, raw: unknown): void {
  const usage = asRecord(raw);
  if (!usage) return;
  const previous = agent.usage.get(source);
  const read = (field: keyof Usage, ...names: string[]): number | null => {
    const name = names.find((key) => asNumber(usage[key]) !== null);
    return name ? asCount(usage[name]) : (previous?.[field] ?? null);
  };
  agent.usage.set(source, {
    durationMs: read("durationMs", "durationMs"),
    input: read("input", "inputTokens", "input_tokens", "input", "totalTokens"),
    output: read("output", "outputTokens", "output_tokens", "output"),
    cacheRead: read(
      "cacheRead",
      "cacheReadTokens",
      "cache_read_tokens",
      "cacheRead",
    ),
  });
}

function totalUsage(agent: Agent, field: keyof Usage): number | null {
  let total: number | null = null;
  for (const { [field]: value } of agent.usage.values()) {
    if (value !== null) total = (total ?? 0) + value;
  }
  return total;
}

function openStep(
  agent: Agent,
  key: string,
  turnIndex: number,
  at: string | null,
  status: SubagentToolCallStatus,
): SubagentStep {
  let step = agent.steps.get(key);
  if (!step) {
    step = {
      index: agent.steps.size + 1,
      turnIndex,
      timestamp: at,
      status,
      model: agent.model,
      thinking: null,
      text: null,
      toolCalls: [],
    };
    agent.steps.set(key, step);
  }
  step.status = status;
  return step;
}

/** Builds up a thread's subagents from its events, in order. */
export class SubagentReducer {
  private readonly agents = new Map<string, Agent>();
  private readonly calls = new Map<string, Call>();
  /** An agent keeps its familyId when a later message resumes it. */
  private readonly agentByFamily = new Map<string, Agent>();
  private readonly reasoningStartedAt = new Map<string, string>();

  apply(event: ThreadEvent): void {
    const data = asRecord(event.data);
    if (!data) return;
    const item = asRecord(data.item);
    const at = toIso(event.createdAt);
    const parentCallId = parentCallIdOf(data, item);
    const parentCall = this.calls.get(parentCallId ?? "");

    if (!item) {
      if (parentCall) this.applyDelta(parentCall, event.type, data, at);
      return;
    }

    const itemId = asString(item.id);
    if (itemId === null) return;
    const itemEvent: ItemEvent = {
      item,
      itemId,
      parentCallId,
      at,
      started: event.type === "item/started",
      completed: event.type === "item/completed",
    };
    if (item.type === "delegation") {
      this.applyDelegation(itemEvent, parentCall?.agent ?? null);
    } else if (item.type === "backgroundTask") {
      this.applyTask(itemEvent, parentCall);
    } else if (!parentCall) {
      return;
    } else if (item.type === "reasoning") {
      this.applyReasoning(parentCall, itemEvent);
    } else if (item.type === "agentMessage") {
      this.applyMessage(parentCall, itemEvent);
    } else {
      this.applyToolCall(parentCall, itemEvent);
    }
  }

  private ensureAgent(
    id: string,
    parent: Agent | null,
    kind: SubagentKind,
    title: string,
    startedAt: string | null,
  ): Agent {
    let agent = this.agents.get(id);
    if (!agent) {
      agent = {
        id,
        parentId: parent?.id ?? null,
        depth: parent ? parent.depth + 1 : 0,
        kind,
        title,
        subagentType: null,
        model: null,
        status: "running",
        startedAt,
        finishedAt: null,
        usage: new Map(),
        reportedToolCalls: 0,
        prompt: null,
        finalOutput: null,
        handedBack: new Set(),
        handbackDrafts: new Map(),
        turnCount: 0,
        liveTaskIds: new Set(),
        callIds: new Set(),
        steps: new Map(),
        latestActivity: null,
        clip: new Clipper(),
      };
      this.agents.set(id, agent);
    }
    return agent;
  }

  private startTurn(agent: Agent, callId: string): Call {
    agent.turnCount += 1;
    const call = { id: callId, agent, turnIndex: agent.turnCount };
    this.calls.set(callId, call);
    return call;
  }

  private recordCall(agent: Agent, callId: string): void {
    if (agent.callIds.has(callId)) return;
    agent.callIds.add(callId);
    this.startTurn(agent, callId);
  }

  private applyDelta(
    call: Call,
    eventType: string,
    data: Record<string, unknown>,
    at: string | null,
  ): void {
    const { agent, turnIndex } = call;
    const itemId = asString(data.itemId);
    const delta = typeof data.delta === "string" ? data.delta : "";
    if (itemId === null || delta === "") return;

    if (eventType.startsWith("item/reasoning/")) {
      const step = openStep(agent, `reason:${itemId}`, turnIndex, at, "running");
      this.setThinking(agent, step, (step.thinking ?? "") + delta);
    } else if (eventType === "item/agentMessage/delta") {
      const step = openStep(agent, `msg:${itemId}`, turnIndex, at, "running");
      this.setMessage(call, step, (step.text ?? "") + delta);
    }
  }

  private setThinking(agent: Agent, step: SubagentStep, text: string): void {
    step.thinking = agent.clip.text(text, LIMITS.maxThinkingBytes);
    agent.latestActivity = "Thinking…";
  }

  private setMessage(call: Call, step: SubagentStep, text: string): void {
    const { agent } = call;
    step.text = agent.clip.text(text, LIMITS.maxPromptOrOutputBytes);
    if (!agent.handedBack.has(call.id)) agent.finalOutput = step.text;
    agent.latestActivity = "Responding…";
  }

  private applyDelegation(
    { item, itemId, at }: ItemEvent,
    parent: Agent | null,
  ): void {
    if (parent && parent.depth >= LIMITS.maxNestingDepth) return;

    const presentation = asRecord(item.presentation);
    const title = asString(item.label) ?? asString(presentation?.title);
    const agent = this.ensureAgent(
      asString(item.childRef) ?? itemId,
      parent,
      "subagent",
      title ?? "Subagent",
      at,
    );
    agent.title = title ?? agent.title;
    this.recordCall(agent, itemId);
    agent.subagentType =
      asString(item.subagentType) ??
      asString(presentation?.detail) ??
      agent.subagentType;
    agent.model = asString(item.model) ?? agent.model;
    setPrompt(agent, asString(item.prompt));
    recordUsage(agent, `delegation:${itemId}`, item.usage);

    // A background launch completes its call at once and returns launch
    // metadata, not a result; the agent's own task reports how it went.
    if (agent.liveTaskIds.size > 0) return;
    const status = readStatus(item.status);
    if (status === "completed" || status === "failed") {
      settle(agent, status, at);
    } else if (status === "running") {
      agent.status = "running";
      agent.finishedAt = null;
      agent.latestActivity ??= "Running…";
    }
    if (!agent.handedBack.has(itemId)) {
      setOutput(agent, asString(item.summary) ?? asString(item.output));
    }
  }

  private applyTask(event: ItemEvent, parentCall: Call | undefined): void {
    const { item, parentCallId, at } = event;
    const taskType = (asString(item.taskType) ?? "").toLowerCase();
    const isShell = SHELL_TASK_TYPES.has(taskType);
    const familyId = isShell ? null : asString(item.familyId);

    let call = parentCall;
    const resumed = this.agentByFamily.get(familyId ?? "");
    if (!call && resumed && parentCallId !== null) {
      resumed.startedAt = at ?? resumed.startedAt;
      call = this.startTurn(resumed, parentCallId);
    }

    if (call) {
      if (familyId !== null) this.agentByFamily.set(familyId, call.agent);
      if (!isShell) this.applyOwnTask(call, event);
    } else if (/agent|workflow/u.test(taskType)) {
      this.applyStandaloneTask(event, taskType.includes("workflow"));
    }
  }

  /** The task that runs an agent some call launched. */
  private applyOwnTask({ id, agent }: Call, { item, itemId, at }: ItemEvent): void {
    recordUsage(agent, `task:${itemId}`, item.usage);
    agent.model = asString(item.model) ?? agent.model;
    if (!agent.finalOutput && !agent.handedBack.has(id)) {
      setOutput(agent, asString(item.summary));
    }
    const status = readStatus(item.taskStatus ?? item.status);
    if (status === "running") {
      agent.liveTaskIds.add(itemId);
      agent.status = "running";
      agent.finishedAt = null;
    } else if (status !== "unknown") {
      agent.liveTaskIds.delete(itemId);
      if (agent.liveTaskIds.size === 0) settle(agent, status, at);
    }
  }

  /** An agent or a workflow known only by its task. */
  private applyStandaloneTask(
    { item, itemId, at }: ItemEvent,
    isWorkflow: boolean,
  ): void {
    const agent = this.ensureAgent(
      itemId,
      null,
      isWorkflow ? "workflow" : "subagent",
      asString(item.description) ??
        asString(asRecord(item.presentation)?.title) ??
        (isWorkflow ? "Workflow" : "Background agent"),
      at,
    );
    this.recordCall(agent, itemId);
    agent.subagentType = asString(item.taskType) ?? agent.subagentType;
    agent.model = asString(item.model) ?? agent.model;
    recordUsage(agent, `task:${itemId}`, item.usage);

    const status = readStatus(item.taskStatus ?? item.status);
    if (status === "completed" || status === "failed") {
      settle(agent, status, at);
    } else {
      if (status === "running") agent.status = "running";
      agent.finishedAt = null;
      agent.latestActivity = "Running…";
    }
    if (!agent.handedBack.has(itemId)) setOutput(agent, asString(item.summary));

    const workers = asRecord(item.workflow)?.agents;
    if (!Array.isArray(workers)) return;
    workers.forEach((raw: unknown, position) => {
      const worker = asRecord(raw);
      if (worker) this.applyWorker(agent, worker, position, at);
    });
  }

  private applyWorker(
    workflow: Agent,
    worker: Record<string, unknown>,
    position: number,
    at: string | null,
  ): void {
    const id =
      asString(worker.id) ??
      asString(worker.agentId) ??
      `${workflow.id}:agent:${Math.round(asNumber(worker.index) ?? position)}`;
    const title = asString(worker.label) ?? asString(worker.name) ?? id;
    const agent = this.ensureAgent(
      id,
      workflow,
      "subagent",
      title,
      toIso(worker.startedAt) ?? at,
    );
    agent.title = title;
    agent.subagentType = asString(worker.agentType) ?? agent.subagentType;
    agent.model = asString(worker.model) ?? agent.model;
    agent.reportedToolCalls =
      asCount(worker.toolCalls) ?? agent.reportedToolCalls;
    setPrompt(agent, asString(worker.promptPreview));
    setOutput(
      agent,
      asString(worker.resultPreview) ??
        asString(worker.error) ??
        asString(worker.summary) ??
        asString(worker.output),
    );
    recordUsage(agent, `worker:${id}`, {
      ...asRecord(worker.tokens),
      durationMs: worker.durationMs,
    });

    const status = readStatus(worker.state ?? worker.status);
    if (status === "completed" || status === "failed") {
      settle(agent, status, null);
    } else if (status === "running") {
      agent.status = "running";
      agent.latestActivity = "Running…";
    }
  }

  private applyReasoning(call: Call, event: ItemEvent): void {
    const { item, itemId, at, started, completed } = event;
    if (started && at) this.reasoningStartedAt.set(itemId, at);

    const text = readReasoning(item);
    const step = this.openTextStep(call, event, `reason:${itemId}`, text);
    if (!step) return;
    this.setThinking(call.agent, step, text!);
    if (completed) {
      const ms = elapsedMs(this.reasoningStartedAt.get(itemId) ?? null, at);
      if (ms !== null) step.thinkingMs = ms;
    }
  }

  private applyMessage(call: Call, event: ItemEvent): void {
    const text = asString(event.item.text) ?? asString(event.item.content);
    const step = this.openTextStep(call, event, `msg:${event.itemId}`, text);
    if (step) this.setMessage(call, step, text!);
  }

  /** The step of a thought or a message; one that never got text has none. */
  private openTextStep(
    { agent, turnIndex }: Call,
    { at, completed }: ItemEvent,
    key: string,
    text: string | null,
  ): SubagentStep | null {
    if (text !== null) {
      const status = completed ? "completed" : "running";
      return openStep(agent, key, turnIndex, at, status);
    }
    const step = agent.steps.get(key);
    if (step && completed) step.status = "completed";
    return null;
  }

  private applyToolCall(call: Call, event: ItemEvent): void {
    const { agent, turnIndex } = call;
    const { item, itemId, at, completed } = event;
    const name = asString(item.tool) ?? asString(item.type);
    if (name === null) return;
    const reported = readStatus(
      item.status ?? (completed ? "completed" : "running"),
    );
    const status = reported === "unknown" ? "completed" : reported;

    const summary =
      (name === "SubagentHandback" &&
        this.applyHandback(call, itemId, readToolArguments(item), status)) ||
      summarizeTool(item);
    const output = readToolOutput(item);
    const outputPreview =
      output && agent.clip.text(output, LIMITS.maxToolOutputBytes);
    const exitCode = asNumber(item.exitCode);

    const step = openStep(agent, `tool:${itemId}`, turnIndex, at, status);
    const [known] = step.toolCalls;
    if (known) {
      known.status = status;
      known.summary = summary || known.summary;
      known.outputPreview = outputPreview ?? known.outputPreview;
      known.exitCode = exitCode ?? known.exitCode;
      known.durationMs = elapsedMs(step.timestamp, at) ?? known.durationMs;
    } else {
      step.toolCalls.push({
        id: itemId,
        name,
        summary,
        status,
        durationMs: null,
        outputPreview,
        exitCode,
      });
    }
    agent.latestActivity = summary ? `${name} ${summary}` : name;
  }

  /**
   * A Claude Code agent hands its result back through a tool; the message is
   * the final output once that call succeeds. Returns the message's first line.
   */
  private applyHandback(
    { id, agent }: Call,
    itemId: string,
    args: Record<string, unknown> | null,
    status: SubagentToolCallStatus,
  ): string | null {
    const message = asString(args?.message);
    if (status === "running") {
      if (message) agent.handbackDrafts.set(itemId, message);
    } else {
      const result = message ?? agent.handbackDrafts.get(itemId) ?? null;
      agent.handbackDrafts.delete(itemId);
      if (status === "completed" && result !== null) {
        setOutput(agent, result);
        agent.handedBack.add(id);
      }
    }
    const firstLine = message?.trim().split(/\r?\n/u)[0]!.trim();
    return firstLine
      ? truncateChars(firstLine, LIMITS.maxToolSummaryChars)
      : null;
  }

  snapshot(): ReducedThreadEvents {
    const agents = [...this.agents.values()];
    const childrenOf = new Map<string | null, SubagentSummary[]>();
    const summaries = agents.map((agent) => {
      const summary = summarize(agent);
      const siblings = childrenOf.get(summary.parentId);
      if (siblings) siblings.push(summary);
      else childrenOf.set(summary.parentId, [summary]);
      return summary;
    });

    const details = new Map<string, SubagentDetail>();
    agents.forEach(({ id, prompt, finalOutput, steps, clip }, position) => {
      const summary = summaries[position]!;
      const children = childrenOf.get(id) ?? [];
      summary.childCount = children.length;
      summary.runningChildCount = children.filter(
        (child) => child.status === "running",
      ).length;
      details.set(id, {
        summary,
        prompt,
        finalOutput,
        steps: clip.list([...steps.values()], LIMITS.maxSteps, true),
        children: clip.list(sortChildSubagents(children), LIMITS.maxChildren),
        truncated: clip.truncated,
      });
    });

    const topLevel = capList(
      sortSubagents(childrenOf.get(null) ?? []),
      LIMITS.maxTopLevel,
    );
    return {
      summaries: topLevel.items,
      details,
      truncated: topLevel.truncated,
    };
  }
}

function summarize(agent: Agent): SubagentSummary {
  const input = totalUsage(agent, "input");
  const output = totalUsage(agent, "output");
  const cacheRead = totalUsage(agent, "cacheRead");
  let toolCallCount = 0;
  for (const step of agent.steps.values()) toolCallCount += step.toolCalls.length;
  return {
    id: agent.id,
    parentId: agent.parentId,
    source: "bb-events",
    kind: agent.kind,
    title: truncateChars(agent.title, LIMITS.maxTitleChars),
    subagentType: agent.subagentType,
    model: agent.model,
    status: agent.status,
    startedAt: agent.startedAt,
    finishedAt: agent.finishedAt,
    durationMs:
      totalUsage(agent, "durationMs") ??
      elapsedMs(agent.startedAt, agent.finishedAt),
    stepCount: agent.steps.size,
    toolCallCount: Math.max(toolCallCount, agent.reportedToolCalls),
    childCount: 0,
    runningChildCount: 0,
    latestActivity:
      agent.latestActivity &&
      truncateChars(agent.latestActivity, LIMITS.maxActivityChars),
    tokens:
      input === null && output === null && cacheRead === null
        ? null
        : { input, output, cacheRead },
    callIds: [...agent.callIds],
  };
}
