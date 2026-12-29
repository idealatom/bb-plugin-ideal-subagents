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

/** One run of an agent. */
interface Turn {
  prompt: string | null;
  startedAt: string;
  finishedAt: string | null;
  /** Latest report of each of the turn's tasks; they add up. */
  usage: Map<string, Usage>;
  finalOutput: string | null;
  /** The agent handed its result back itself, which nothing overrides. */
  handedBack: boolean;
}

/** Where Claude Code keeps what an agent was told and did. */
export interface ClaudeTranscript {
  sessionId: string;
  agentId: string;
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
  /** Never empty: a call or a task makes the agent known. */
  turns: Turn[];
  transcript: ClaudeTranscript | null;
  handbackDrafts: Map<string, string>;
  /** Background runs still going; they outlive the call that launched them. */
  liveTaskIds: Set<string>;
  /** The latest steps, as many as a detail shows. */
  steps: Map<string, SubagentStep>;
  stepCount: number;
  toolCallCount: number;
  latestActivity: string;
}

/** A call that launched or resumed an agent, as that agent's turn. */
interface Call {
  agent: Agent;
  turn: Turn;
}

function latestTurn({ turns }: Agent): Turn {
  return turns.at(-1)!;
}

function run(agent: Agent): void {
  if (agent.status !== "running") agent.latestActivity = "Running…";
  agent.status = "running";
  latestTurn(agent).finishedAt = null;
}

function settle(
  agent: Agent,
  status: "completed" | "failed",
  at: string | null,
): void {
  agent.status = status;
  latestTurn(agent).finishedAt = at;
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

function setPrompt(turn: Turn, prompt: string | undefined): void {
  if (!prompt?.trim()) return;
  turn.prompt = truncateText(prompt, LIMITS.maxPromptOrOutputBytes);
}

function setOutput(turn: Turn, output: string | undefined): void {
  if (!output?.trim()) return;
  turn.finalOutput = truncateText(output, LIMITS.maxPromptOrOutputBytes);
}

function recordUsage(
  { usage }: Turn,
  taskId: string,
  durationMs: number | undefined,
  tokens: number | undefined,
): void {
  const known = usage.get(taskId);
  usage.set(taskId, {
    durationMs: asCount(durationMs) ?? known?.durationMs ?? null,
    tokens: asCount(tokens) ?? known?.tokens ?? null,
  });
}

/** The sum of what is known; null when nothing is. */
function sumKnown(values: readonly (number | null)[]): number | null {
  const known = values.filter((value) => value !== null);
  return known.length > 0 ? known.reduce((sum, value) => sum + value) : null;
}

function totalUsage({ usage }: Turn, field: keyof Usage): number | null {
  return sumKnown([...usage.values()].map((report) => report[field]));
}

function durationOf(turn: Turn): number | null {
  return (
    totalUsage(turn, "durationMs") ?? elapsedMs(turn.startedAt, turn.finishedAt)
  );
}

function openStep(
  { agent, turn }: Call,
  key: string,
  at: string,
  status: SubagentToolCallStatus,
): SubagentStep {
  let step = agent.steps.get(key);
  if (!step) {
    agent.stepCount += 1;
    step = {
      index: agent.stepCount,
      turnIndex: agent.turns.indexOf(turn) + 1,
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
  /** What each SendMessage call says; one to an agent at rest resumes it. */
  private readonly messages = new Map<string, string>();
  private sessionId: string | null = null;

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
      case "thread/identity":
        this.sessionId = data.providerThreadId;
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
   * The agent an item belongs to, and the turn it began in. What an agent does
   * once a message resumed it still comes under the call that launched it, so
   * what begins now is of its latest turn.
   *
   * bb forgets a call's id after 1024 newer items in the thread and gives it a
   * new one that no item has (get-bb/bb#10462). An item that began under the old
   * id and goes on under the new one shows that both are the same call.
   */
  private callOf(itemId: string, parentId = ""): Call | undefined {
    const began = this.callByItem.get(itemId);
    const parent = this.calls.get(parentId);
    if (began && parentId && !parent) this.calls.set(parentId, began);
    return (
      began ??
      (parent && { agent: parent.agent, turn: latestTurn(parent.agent) })
    );
  }

  private applyItem(item: EventItem, at: string, completed: boolean): void {
    const call = this.callOf(item.id, item.parentToolCallId);
    if (completed) this.callByItem.delete(item.id);
    else if (call) this.callByItem.set(item.id, call);
    if (item.type === "toolCall" && item.tool === "SendMessage") {
      const message = asString(item.arguments?.message);
      if (message) this.messages.set(item.id, message);
    }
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
        turns: [],
        transcript: null,
        handbackDrafts: new Map(),
        liveTaskIds: new Set(),
        steps: new Map(),
        stepCount: 0,
        toolCallCount: 0,
        latestActivity: "Running…",
      };
      this.agents.set(id, agent);
    }
    return agent;
  }

  /** The call, which begins another turn of the agent when it is new. */
  private recordCall(agent: Agent, callId: string, startedAt: string): Call {
    let call = this.calls.get(callId);
    if (!call) {
      const turn: Turn = {
        prompt: null,
        startedAt,
        finishedAt: null,
        usage: new Map(),
        finalOutput: null,
        handedBack: false,
      };
      setPrompt(turn, this.messages.get(callId));
      agent.turns.push(turn);
      call = { agent, turn };
      this.calls.set(callId, call);
    }
    return call;
  }

  private setThinking({ agent }: Call, step: SubagentStep, text: string): void {
    step.thinking = truncateText(text, LIMITS.maxThinkingBytes);
    agent.latestActivity = "Thinking…";
  }

  private setMessage(
    { agent, turn }: Call,
    step: SubagentStep,
    text: string,
  ): void {
    step.text = truncateText(text, LIMITS.maxPromptOrOutputBytes);
    if (!turn.handedBack) turn.finalOutput = step.text;
    agent.latestActivity = "Responding…";
  }

  private applyDelegation(
    item: ItemOf<"delegation">,
    parent: Agent | null,
    at: string,
  ): void {
    if (parent && parent.depth >= LIMITS.maxNestingDepth) return;

    const { id, childRef, label } = item;
    const agent = this.ensureAgent(childRef, parent, "subagent", label);
    const { turn } = this.recordCall(agent, id, at);
    agent.title = label;
    agent.subagentType = item.presentation?.detail ?? agent.subagentType;

    // A background launch completes its call at once and returns launch
    // metadata, not a result; the agent's own task reports how it went.
    if (agent.liveTaskIds.size > 0) return;
    const status = STATUS[item.status];
    if (status === "running") run(agent);
    else settle(agent, status, at);
    if (!turn.handedBack) setOutput(turn, item.summary);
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
      call = this.recordCall(resumed, item.parentToolCallId, at);
    }
    if (call) {
      if (item.familyId) {
        this.agentByFamily.set(item.familyId, call.agent);
        call.agent.transcript ??= this.sessionId
          ? { sessionId: this.sessionId, agentId: item.familyId }
          : null;
      }
      this.applyOwnTask(call, item, at);
    } else {
      this.applyStandaloneTask(item, isWorkflow, at);
    }
  }

  /** The task that runs an agent some call launched. */
  private applyOwnTask(
    { agent, turn }: Call,
    item: ItemOf<"backgroundTask">,
    at: string,
  ): void {
    recordUsage(turn, item.id, item.usage?.durationMs, item.usage?.totalTokens);
    if (!turn.finalOutput && !turn.handedBack) setOutput(turn, item.summary);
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
    );
    const { turn } = this.recordCall(agent, item.id, at);
    agent.subagentType = item.taskType;
    recordUsage(turn, item.id, item.usage?.durationMs, item.usage?.totalTokens);
    followTask(agent, item, at);
    if (!turn.handedBack) setOutput(turn, item.summary);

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
    );
    const startedAt = toIso(worker.startedAt) ?? at;
    const { turn } = this.recordCall(agent, agent.id, startedAt);
    agent.title = worker.label;
    agent.subagentType = worker.agentType ?? agent.subagentType;
    agent.model = worker.model;
    agent.toolCallCount = asCount(worker.toolCalls) ?? agent.toolCallCount;
    setPrompt(turn, worker.promptPreview);
    setOutput(turn, worker.resultPreview ?? worker.error);
    recordUsage(turn, agent.id, worker.durationMs, worker.tokens);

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
    { agent, turn }: Call,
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
        setOutput(turn, result);
        turn.handedBack = true;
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

  /** The transcript to read the agent's first prompt from, until it is known. */
  transcriptToRead(id: string): ClaudeTranscript | null {
    const agent = this.agents.get(id);
    return agent && !agent.turns[0]!.prompt ? agent.transcript : null;
  }

  /** bb's events leave out what a call told the agent it launched. */
  addPrompt(id: string, prompt: string): void {
    const agent = this.agents.get(id);
    if (agent) setPrompt(agent.turns[0]!, prompt);
  }

  /** A copy, which later events leave as it is. */
  detail(id: string): SubagentDetail | null {
    const agent = this.agents.get(id);
    if (!agent) return null;
    return {
      summary: this.summarize(agent),
      turns: agent.turns.map((turn, position) => ({
        index: position + 1,
        prompt: turn.prompt,
        startedAt: turn.startedAt,
        durationMs: durationOf(turn),
        finalOutput: turn.finalOutput,
      })),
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
    const tokens = sumKnown(
      agent.turns.map((turn) => totalUsage(turn, "tokens")),
    );
    const { startedAt, finishedAt } = latestTurn(agent);
    return {
      id: agent.id,
      parentId: agent.parentId,
      source: "bb-events",
      kind: agent.kind,
      title: truncateChars(agent.title, LIMITS.maxTitleChars),
      subagentType: agent.subagentType,
      model: agent.model,
      status: agent.status,
      startedAt,
      finishedAt,
      durationMs: sumKnown(agent.turns.map(durationOf)),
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
