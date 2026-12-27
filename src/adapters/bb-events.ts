import {
  LIMITS,
  sortChildSubagents,
  sortSubagents,
  truncateChars,
  truncateText,
  type SubagentDetail,
  type SubagentKind,
  type SubagentStatus,
  type SubagentStep,
  type SubagentSummary,
  type SubagentToolCallStatus,
} from "../types.js";
import {
  STATUS,
  readReasoning,
  readToolOutput,
  summarizeTool,
  type EventItem,
  type ItemOf,
  type ThreadEvent,
  type WorkflowWorker,
} from "./bb-event-items.js";
import { asCount, asString, elapsedMs, toIso } from "./shared.js";

interface Usage {
  durationMs: number | null;
  tokens: number | null;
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
  startedAt: string;
  finishedAt: string | null;
  /** Latest report of each of the agent's tasks; they add up. */
  usage: Map<string, Usage>;
  prompt: string | null;
  finalOutput: string | null;
  /** Calls whose result the agent handed back itself, which nothing overrides. */
  handedBack: Set<string>;
  handbackDrafts: Map<string, string>;
  /** Background runs still going; they outlive the call that launched them. */
  liveTaskIds: Set<string>;
  turnCount: number;
  /** The latest steps, as many as a detail shows. */
  steps: Map<string, SubagentStep>;
  stepCount: number;
  toolCallCount: number;
  latestActivity: string;
}

/** A call that launched or resumed an agent, as that agent's turn. */
interface Call {
  id: string;
  agent: Agent;
  turnIndex: number;
}

function run(agent: Agent): void {
  if (agent.status !== "running") agent.latestActivity = "Running…";
  agent.status = "running";
  agent.finishedAt = null;
}

function settle(
  agent: Agent,
  status: "completed" | "failed",
  at: string | null,
): void {
  agent.status = status;
  agent.finishedAt = at ?? agent.finishedAt;
  agent.latestActivity = status === "failed" ? "Failed" : "Completed";
  for (const step of agent.steps.values()) {
    for (const part of [step, ...step.toolCalls]) {
      if (part.status === "running") part.status = status;
    }
  }
}

/** Goes by what a background task that runs the agent says of itself. */
function followTask(
  agent: Agent,
  { id, taskStatus }: ItemOf<"backgroundTask">,
  at: string,
): void {
  const status = STATUS[taskStatus];
  if (status === "running") {
    agent.liveTaskIds.add(id);
    run(agent);
  } else {
    agent.liveTaskIds.delete(id);
    if (agent.liveTaskIds.size === 0) settle(agent, status, at);
  }
}

function setOutput(agent: Agent, output: string | undefined): void {
  if (!output?.trim()) return;
  agent.finalOutput = truncateText(output, LIMITS.maxPromptOrOutputBytes);
}

function recordUsage(
  agent: Agent,
  taskId: string,
  durationMs: number | undefined,
  tokens: number | undefined,
): void {
  const known = agent.usage.get(taskId);
  agent.usage.set(taskId, {
    durationMs: asCount(durationMs) ?? known?.durationMs ?? null,
    tokens: asCount(tokens) ?? known?.tokens ?? null,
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
  { agent, turnIndex }: Call,
  key: string,
  at: string,
  status: SubagentToolCallStatus,
): SubagentStep {
  let step = agent.steps.get(key);
  if (!step) {
    agent.stepCount += 1;
    step = {
      index: agent.stepCount,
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
  for (const [oldKey, old] of agent.steps) {
    if (agent.steps.size <= LIMITS.maxSteps) break;
    // Its end is yet to come, and has to find it.
    if (old.status === "running") continue;
    agent.steps.delete(oldKey);
  }
  return step;
}

/** Builds up a thread's subagents from its events, in order. */
export class SubagentReducer {
  private readonly agents = new Map<string, Agent>();
  private readonly calls = new Map<string, Call>();
  /** The call that each item still open began under. */
  private readonly callByItem = new Map<string, Call>();
  /** An agent keeps its familyId when a later message resumes it. */
  private readonly agentByFamily = new Map<string, Agent>();
  private readonly reasoningStartedAt = new Map<string, string>();

  apply({ type, data, createdAt }: ThreadEvent): void {
    const at = new Date(createdAt).toISOString();
    switch (type) {
      case "item/reasoning/summaryTextDelta":
      case "item/reasoning/textDelta":
      case "item/agentMessage/delta": {
        const call = this.callOf(data.itemId, data.parentToolCallId);
        if (!call || data.delta === "") return;
        if (type === "item/agentMessage/delta") {
          const step = openStep(call, `msg:${data.itemId}`, at, "running");
          this.setMessage(call, step, (step.text ?? "") + data.delta);
        } else {
          const step = openStep(call, `reason:${data.itemId}`, at, "running");
          this.setThinking(call, step, (step.thinking ?? "") + data.delta);
        }
        return;
      }
      case "item/started":
      case "item/completed":
      case "item/delegation/progress":
      case "item/delegation/completed":
      case "item/backgroundTask/progress":
      case "item/backgroundTask/completed":
        this.applyItem(data.item, at, type === "item/completed");
        return;
      case "turn/completed":
        if (data.status === "interrupted") this.interrupt(at);
    }
  }

  /** Ends the agents that an interrupted turn stopped: they never say so. */
  private interrupt(at: string): void {
    for (const agent of this.agents.values()) {
      if (agent.status !== "running" || this.isInBackground(agent)) continue;
      settle(agent, "failed", at);
    }
  }

  /** Whether a background task runs the agent or one above it, turn or no turn. */
  private isInBackground({ liveTaskIds, parentId }: Agent): boolean {
    const parent = this.agents.get(parentId ?? "");
    return liveTaskIds.size > 0 || (!!parent && this.isInBackground(parent));
  }

  /**
   * The call that an item belongs to: the one it began under. bb forgets a
   * call's id after 1024 newer items in the thread and gives it a new one that
   * no item has (get-bb/bb#10462). An item that began under the old id and goes
   * on under the new one shows that both are the same agent's.
   */
  private callOf(itemId: string, parentId: string | undefined): Call | undefined {
    const began = this.callByItem.get(itemId);
    if (began && parentId) this.recordCall(began.agent, parentId);
    return began ?? this.calls.get(parentId ?? "");
  }

  private applyItem(item: EventItem, at: string, completed: boolean): void {
    const call = this.callOf(item.id, item.parentToolCallId);
    if (completed) this.callByItem.delete(item.id);
    else if (call) this.callByItem.set(item.id, call);
    if (item.type === "delegation") {
      this.applyDelegation(item, call?.agent ?? null, at);
    } else if (item.type === "backgroundTask") {
      this.applyTask(item, call, at);
    } else if (!call) {
      return;
    } else if (item.type === "reasoning") {
      this.applyReasoning(call, item, at, completed);
    } else if (item.type === "agentMessage") {
      const key = `msg:${item.id}`;
      const step = this.openTextStep(call, key, item.text, at, completed);
      if (step) this.setMessage(call, step, item.text);
    } else {
      this.applyToolCall(call, item, at, completed);
    }
  }

  private ensureAgent(
    id: string,
    parent: Agent | null,
    kind: SubagentKind,
    title: string,
    startedAt: string,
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
        prompt: null,
        finalOutput: null,
        handedBack: new Set(),
        handbackDrafts: new Map(),
        liveTaskIds: new Set(),
        turnCount: 0,
        steps: new Map(),
        stepCount: 0,
        toolCallCount: 0,
        latestActivity: "Running…",
      };
      this.agents.set(id, agent);
    }
    return agent;
  }

  private recordCall(agent: Agent, callId: string): Call {
    let call = this.calls.get(callId);
    if (!call) {
      agent.turnCount += 1;
      call = { id: callId, agent, turnIndex: agent.turnCount };
      this.calls.set(callId, call);
    }
    return call;
  }

  private setThinking({ agent }: Call, step: SubagentStep, text: string): void {
    step.thinking = truncateText(text, LIMITS.maxThinkingBytes);
    agent.latestActivity = "Thinking…";
  }

  private setMessage(call: Call, step: SubagentStep, text: string): void {
    const { agent } = call;
    step.text = truncateText(text, LIMITS.maxPromptOrOutputBytes);
    if (!agent.handedBack.has(call.id)) agent.finalOutput = step.text;
    agent.latestActivity = "Responding…";
  }

  private applyDelegation(
    item: ItemOf<"delegation">,
    parent: Agent | null,
    at: string,
  ): void {
    if (parent && parent.depth >= LIMITS.maxNestingDepth) return;

    const { id, childRef, label } = item;
    const agent = this.ensureAgent(childRef, parent, "subagent", label, at);
    this.recordCall(agent, id);
    agent.title = label;
    agent.subagentType = item.presentation?.detail ?? agent.subagentType;

    // A background launch completes its call at once and returns launch
    // metadata, not a result; the agent's own task reports how it went.
    if (agent.liveTaskIds.size > 0) return;
    const status = STATUS[item.status];
    if (status === "running") run(agent);
    else settle(agent, status, at);
    if (!agent.handedBack.has(id)) setOutput(agent, item.summary);
  }

  private applyTask(
    item: ItemOf<"backgroundTask">,
    parentCall: Call | undefined,
    at: string,
  ): void {
    const isWorkflow = item.taskType.includes("workflow");
    // The rest are shell commands.
    if (!isWorkflow && !item.taskType.includes("agent")) return;

    let call = parentCall;
    const resumed = this.agentByFamily.get(item.familyId ?? "");
    if (!call && resumed && item.parentToolCallId) {
      resumed.startedAt = at;
      call = this.recordCall(resumed, item.parentToolCallId);
    }
    if (call) {
      if (item.familyId) this.agentByFamily.set(item.familyId, call.agent);
      this.applyOwnTask(call, item, at);
    } else {
      this.applyStandaloneTask(item, isWorkflow, at);
    }
  }

  /** The task that runs an agent some call launched. */
  private applyOwnTask(
    { id, agent }: Call,
    item: ItemOf<"backgroundTask">,
    at: string,
  ): void {
    recordUsage(agent, item.id, item.usage?.durationMs, item.usage?.totalTokens);
    if (!agent.finalOutput && !agent.handedBack.has(id)) {
      setOutput(agent, item.summary);
    }
    followTask(agent, item, at);
  }

  /** An agent or a workflow known only by its task. */
  private applyStandaloneTask(
    item: ItemOf<"backgroundTask">,
    isWorkflow: boolean,
    at: string,
  ): void {
    const agent = this.ensureAgent(
      item.id,
      null,
      isWorkflow ? "workflow" : "subagent",
      item.description,
      at,
    );
    this.recordCall(agent, item.id);
    agent.subagentType = item.taskType;
    recordUsage(agent, item.id, item.usage?.durationMs, item.usage?.totalTokens);
    followTask(agent, item, at);
    if (!agent.handedBack.has(item.id)) setOutput(agent, item.summary);

    for (const worker of item.workflow?.agents ?? []) {
      this.applyWorker(agent, worker, at);
    }
  }

  private applyWorker(workflow: Agent, worker: WorkflowWorker, at: string): void {
    const agent = this.ensureAgent(
      `${workflow.id}:agent:${worker.index}`,
      workflow,
      "subagent",
      worker.label,
      toIso(worker.startedAt) ?? at,
    );
    agent.title = worker.label;
    agent.subagentType = worker.agentType ?? agent.subagentType;
    agent.model = worker.model;
    agent.toolCallCount = asCount(worker.toolCalls) ?? agent.toolCallCount;
    agent.prompt ??= worker.promptPreview
      ? truncateText(worker.promptPreview, LIMITS.maxPromptOrOutputBytes)
      : null;
    setOutput(agent, worker.resultPreview ?? worker.error);
    recordUsage(agent, agent.id, worker.durationMs, worker.tokens);

    const status = STATUS[worker.state];
    if (status === "running") run(agent);
    else settle(agent, status, null);
  }

  private applyReasoning(
    call: Call,
    item: ItemOf<"reasoning">,
    at: string,
    completed: boolean,
  ): void {
    const startedAt = this.reasoningStartedAt.get(item.id) ?? null;
    if (completed) this.reasoningStartedAt.delete(item.id);
    else this.reasoningStartedAt.set(item.id, at);
    const text = readReasoning(item);
    const key = `reason:${item.id}`;
    const step = this.openTextStep(call, key, text, at, completed);
    if (!step) return;
    this.setThinking(call, step, text);
    if (completed) step.thinkingMs = elapsedMs(startedAt, at);
  }

  /** The step of a thought or a message; one that never got text has none. */
  private openTextStep(
    call: Call,
    key: string,
    text: string,
    at: string,
    completed: boolean,
  ): SubagentStep | null {
    if (text.trim() !== "") {
      return openStep(call, key, at, completed ? "completed" : "running");
    }
    const step = call.agent.steps.get(key);
    if (step && completed) step.status = "completed";
    return null;
  }

  private applyToolCall(
    call: Call,
    item: EventItem,
    at: string,
    completed: boolean,
  ): void {
    const { agent } = call;
    const name = item.type === "toolCall" ? item.tool : item.type;
    const status =
      "status" in item
        ? STATUS[item.status]
        : completed
          ? "completed"
          : "running";
    const handback =
      item.type === "toolCall" && item.tool === "SubagentHandback"
        ? this.applyHandback(call, item)
        : null;
    const summary = handback ?? summarizeTool(item);
    const output = readToolOutput(item);
    const outputPreview =
      output && truncateText(output, LIMITS.maxToolOutputBytes);
    const exitCode =
      item.type === "commandExecution" ? (item.exitCode ?? null) : null;

    const step = openStep(call, `tool:${item.id}`, at, status);
    const [known] = step.toolCalls;
    if (known) {
      known.status = status;
      known.summary = summary || known.summary;
      known.outputPreview = outputPreview ?? known.outputPreview;
      known.exitCode = exitCode ?? known.exitCode;
      known.durationMs = elapsedMs(step.timestamp, at) ?? known.durationMs;
    } else {
      agent.toolCallCount += 1;
      step.toolCalls.push({
        id: item.id,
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
    item: ItemOf<"toolCall">,
  ): string | null {
    const message = asString(item.arguments?.message);
    const status = STATUS[item.status];
    if (status === "running") {
      if (message) agent.handbackDrafts.set(item.id, message);
    } else {
      const result = message ?? agent.handbackDrafts.get(item.id);
      agent.handbackDrafts.delete(item.id);
      if (status === "completed" && result) {
        setOutput(agent, result);
        agent.handedBack.add(id);
      }
    }
    const firstLine = message?.trim().split(/\r?\n/u)[0]!.trim();
    return firstLine
      ? truncateChars(firstLine, LIMITS.maxToolSummaryChars)
      : null;
  }

  /** The agents the thread launched itself. */
  list(): SubagentSummary[] {
    return sortSubagents(this.summariesUnder(null)).slice(0, LIMITS.maxTopLevel);
  }

  /** The agent that a call in the thread launched or resumed, or `id` itself. */
  agentIdOf(id: string): string {
    return this.calls.get(id)?.agent.id ?? id;
  }

  /** A copy, which later events leave as it is. */
  detail(id: string): SubagentDetail | null {
    const agent = this.agents.get(id);
    if (!agent) return null;
    return {
      summary: this.summarize(agent),
      prompt: agent.prompt,
      finalOutput: agent.finalOutput,
      steps: structuredClone([...agent.steps.values()]),
      children: sortChildSubagents(this.summariesUnder(id)).slice(
        0,
        LIMITS.maxChildren,
      ),
    };
  }

  private childrenOf(id: string | null): Agent[] {
    return [...this.agents.values()].filter(({ parentId }) => parentId === id);
  }

  private summariesUnder(id: string | null): SubagentSummary[] {
    return this.childrenOf(id).map((agent) => this.summarize(agent));
  }

  private summarize(agent: Agent): SubagentSummary {
    const children = this.childrenOf(agent.id);
    const tokens = totalUsage(agent, "tokens");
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
      stepCount: agent.stepCount,
      toolCallCount: agent.toolCallCount,
      childCount: children.length,
      runningChildCount: children.filter(({ status }) => status === "running")
        .length,
      latestActivity: truncateChars(
        agent.latestActivity,
        LIMITS.maxActivityChars,
      ),
      tokens:
        tokens === null
          ? null
          : { input: null, output: null, cacheRead: null, total: tokens },
    };
  }
}
