/**
 * Pacing for the Codex preset: keep visible commentary and progress moving
 * without making the native Timeline service a hard dependency.
 *
 * Five duties share one per-session state:
 *  1. commentary — notice when a turn runs through tool batches (or for a
 *     minute) without visible text.
 *  2. checkpoint — every N completed work tools, name unfinished leaves (or
 *     todo items without Timeline) and ask for a `timeline_tasks` (or
 *     `todo_write`) update; an empty tree is reported at once.
 *  3. gate — if the model keeps ignoring checkpoints, hide the ordinary work
 *     tools with `agent.ctx.tools.restrict({ allow: [progressTool] })` for the
 *     next model request instead of denying a call after the fact. Because
 *     restrict cannot hide tools registered directly on the agent (such as
 *     CUA's `cua_run_code`), the outbound request also drops such extra direct
 *     schemas whenever the progress tool itself is a direct schema; PTC
 *     program roots stay because the progress tool lives in their filtered
 *     bindings. The appended gate notice repeats until real progress arrives.
 *     Nothing turns into an error card. Never auto-close or auto-advance a
 *     leaf.
 *  4. progress verification — a no-op or note-only `timeline_tasks` receipt
 *     does not count as progress and does not lift the gate; a Todo list only
 *     counts when its content or status actually changed.
 *  5. turn end — remember what the turn left active, then remind once at the
 *     start of the next turn.
 *
 * When the host has the native Timeline service, `timeline_tasks` is the
 * checkpoint. When Timeline is off, the guard stays available and falls back
 * to the always-available todo list (`todo_write`).
 *
 * Reminders are appended as an extra text block on the latest system message
 * of the outbound request (or a trailing system message when none exists)
 * only: nothing is persisted, no chat message is created, and no user-role
 * message is fabricated. Picking the latest system message keeps the reminder
 * from being buried under newer tool-update system blocks in long sessions.
 *
 * DSH can re-project a turn's runtime-context mid-turn after the original
 * snapshot stops being retained; its `timeline:state` section is cached from
 * turn start and may omit a tree created during that turn. When the outbound
 * request still carries that stale snapshot, append a short authoritative
 * correction with the live active tree to the same system text block.
 *
 * @remove-when `dsh-timeline` ships native pacing that a preset can tune to a
 * few steps (checkpoint reminder, progress gate and per-turn commentary),
 * or `dsh-agent` ships a native turn-pacing hook. Upstream signal: a
 * release/changelog entry for pacing, or source that no longer requires a
 * preset-side reminder. The native maintenance reminder alone does not
 * qualify: it fires every `reminderIterations` (default 24) steps, which is why
 * the checkpoint duty here runs earlier on purpose. Remove this plugin row and
 * file.
 */

export const name = 'codex-guard';

// `timeline` is intentionally absent: the host ships Timeline disabled by
// default, and a required inject would park this plugin (and the preset)
// forever while that service is missing. Read it optionally at call time.
export const inject = ['llm'];

const PATCHED = Symbol.for('dsh-plugin-compat.codex-guard-patched');

/** session id -> state, shared by every guard instance so one patch serves all. */
const REGISTRY = new Map();
const REGISTRY_LIMIT = 256;
/** session -> state, so a disposed session is collectable. */
const STATES = new WeakMap();
const PATCHED_OBJECTS = new WeakSet();

const DEFAULTS = {
  enabled: true,
  reminderSteps: 3,
  gateAfterSteps: 16,
  commentaryMs: 60_000,
  turnStartReminder: true,
};

const SKIP_TOOLS = new Set(['exit_plan_mode', 'ask_user_question', 'compress', 'wait_agent']);

const UNFINISHED = new Set(['pending', 'active', 'paused', 'blocked']);

const EMPTY_TREE_TEXT = 'Timeline tree is empty: call `timeline_tasks` now and write every leaf as `pending` before doing any more work. An empty tree shows 0.00% while real work is happening. Do not wait until the end to write the leaves.';

const COMMENTARY_SHORT = 'This tool batch ran without a visible update. In the same assistant message as your next tool calls, write 1-2 sentences in the user\'s language about what you are doing and what comes next. Do not ask a question in the update.';

function commentaryText(elapsed) {
  const minutes = Math.floor(elapsed / 60_000);
  const seconds = Math.round((elapsed % 60_000) / 1000);
  const spent = minutes > 0 ? `${minutes}m${seconds > 0 ? `${seconds}s` : ''}` : `${seconds}s`;
  return `This turn has gone ${spent} without a visible progress update. In the same assistant message as your next tool calls, give a brief, factual status in the user's language: what is done, what is underway or blocked, or what comes next. Report your current status even if you are still checking or waiting. Do not ask a question in the update.`;
}

function hasVisibleText(parts) {
  if (!Array.isArray(parts)) return false;
  for (const part of parts) {
    if (part?.type === 'text' && typeof part.text === 'string' && part.text.trim().length > 0) return true;
  }
  return false;
}

function timelineOf(ctx) {
  try {
    if (typeof ctx.get === 'function') return ctx.get('timeline');
    return ctx.timeline;
  } catch {
    return undefined;
  }
}

function viewOf(ctx, session) {
  try {
    const state = timelineOf(ctx)?.stateOf?.(session);
    return state?.view ?? (Array.isArray(state?.trees) ? state : undefined);
  } catch {
    return undefined;
  }
}

function activeTree(view) {
  if (!view || !Array.isArray(view.trees)) return undefined;
  return view.trees.find((tree) => tree.id === view.activeTreeId);
}

function unfinishedLeaves(tree) {
  if (!Array.isArray(tree?.tasks)) return [];
  return tree.tasks.filter((task) => UNFINISHED.has(task?.status));
}

function nameLeaves(tasks) {
  const shown = tasks.slice(0, 3).map((task) => `\`${task.id}\` (${task.title})`);
  if (tasks.length > shown.length) shown.push(`and ${tasks.length - shown.length} more`);
  return shown.join(', ');
}

/** Unfinished leaves of the selected tree. Non-selected stale trees do not nag. */
function treeWithWork(ctx, session) {
  const view = viewOf(ctx, session);
  if (!view || !Array.isArray(view.trees)) return undefined;
  const selected = activeTree(view);
  if (selected) return unfinishedLeaves(selected).length > 0 ? selected : undefined;
  return view.trees.find((tree) => unfinishedLeaves(tree).length > 0);
}

function unfinishedTodos(todos) {
  return Array.isArray(todos) ? todos.filter((item) => item?.status !== 'completed') : [];
}

function sameTodoList(before, after) {
  return Array.isArray(before)
    && Array.isArray(after)
    && before.length === after.length
    && before.every((item, index) => item?.content === after[index]?.content && item?.status === after[index]?.status);
}

function timelineReceipt(result) {
  const value = result?.value;
  if (value && typeof value === 'object' && Object.hasOwn(value, 'receipt')) return value.receipt;
  if (result && typeof result === 'object' && Object.hasOwn(result, 'receipt')) return result.receipt;
  return undefined;
}

/**
 * A receipt exists only when the tree changed, but a note-only edit also
 * produces one with `after === before`. Only real progress or a status change
 * to done/blocked/paused counts. Hosts/test doubles without a receipt field
 * keep the historical success-only behaviour.
 */
function hasTimelineProgress(result, wasEmpty = false) {
  const receipt = timelineReceipt(result);
  if (receipt === undefined) return true;
  if (receipt === null) return false;
  if (typeof receipt !== 'object') return true;
  if (wasEmpty) return true;
  const before = Number(receipt.before);
  const after = Number(receipt.after);
  if (Number.isFinite(before) && Number.isFinite(after)) {
    if (after > before) return true;
    const tasks = Array.isArray(receipt.tasks) ? receipt.tasks : [];
    return tasks.some((task) => ['done', 'blocked', 'paused'].includes(task?.status));
  }
  return true;
}

function runtimeTimelineState(options) {
  const messages = Array.isArray(options?.messages) ? options.messages : [];
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    const source = message?.source;
    if (message?.role !== 'user' || source?.kind !== 'runtime-context') continue;
    const sections = Array.isArray(source.sections) ? source.sections : [];
    const section = sections.find((item) => item?.name === 'timeline:state' && typeof item.text === 'string');
    if (!section) continue;
    const marker = 'Current Timeline plan (turn-start state, not a new request): ';
    const start = section.text.indexOf(marker);
    if (start < 0) continue;
    const payload = section.text.slice(start + marker.length).split('\n', 1)[0];
    try {
      return JSON.parse(payload);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function timelineSnapshotIsStale(snapshot, view) {
  if (!view || !Array.isArray(view.trees)) return false;
  const liveId = view.activeTreeId ?? null;
  if ((snapshot?.selectedTree ?? null) !== liveId) return true;
  const tree = activeTree(view);
  if (!tree) return false;
  const snapshotTree = Array.isArray(snapshot?.trees)
    ? snapshot.trees.find((item) => item?.id === tree.id)
    : undefined;
  if (!snapshotTree) return true;
  const liveLeaves = unfinishedLeaves(tree);
  if (Number(snapshotTree.unfinished ?? 0) !== liveLeaves.length) return true;
  if (!Array.isArray(snapshotTree.tasks)) return false;
  const liveStatus = new Map(liveLeaves.map((task) => [task.id, task.status]));
  return snapshotTree.tasks.some((task) => (
    !liveStatus.has(task?.id) || liveStatus.get(task.id) !== task?.status
  ));
}

function timelineCorrection(options, state, fallbackCtx) {
  const snapshot = runtimeTimelineState(options);
  if (!snapshot) return '';
  const stateCtx = state.ctx ?? fallbackCtx;
  const view = viewOf(stateCtx, state.session);
  if (!view || !timelineSnapshotIsStale(snapshot, view)) return '';
  const tree = activeTree(view);
  if (!tree) {
    return 'Live Timeline state (authoritative; overrides the turn-start `timeline:state` snapshot in runtime-context): there is no active tree. Use `timeline_pull` before choosing or creating one.';
  }
  const leaves = unfinishedLeaves(tree);
  const detail = leaves.length > 0 ? `unfinished leaves: ${nameLeaves(leaves)}` : 'all leaves are done';
  return `Live Timeline state (authoritative; overrides the turn-start \`timeline:state\` snapshot in runtime-context): active tree is \`${tree.id}\` (${tree.title}) with ${detail}. Do not rely on the stale selected tree or tree list in the runtime-context snapshot.`;
}

function nameTodos(todos) {
  const items = unfinishedTodos(todos);
  const shown = items.slice(0, 3).map((item) => `\`${String(item.content ?? '').slice(0, 80)}\``);
  if (items.length > shown.length) shown.push(`and ${items.length - shown.length} more`);
  return shown.join(', ');
}

function checkpointText(state, tree) {
  const pending = unfinishedLeaves(tree);
  const escalated = state.checkpoints >= 3;
  const head = escalated
    ? `Timeline checkpoint (repeated this turn): ${state.stale} work tools have run since the last timeline update and the tree still has unfinished leaves.`
    : 'Timeline checkpoint: the last non-Timeline tool completed without a `timeline_tasks` update.';
  const body = `Unfinished leaves: ${nameLeaves(pending)}. Before calling any other tool, update the tree with \`timeline_tasks\`: advance one leaf with a factual partial \`done\` count (for example \`[1,3]\`) or mark one finished leaf \`done\`. Close one leaf per \`timeline_tasks\` call (never close several at once); a note alone does not move the progress number. Do not wait until the whole task is finished.`;
  return `${head}\n${body}`;
}

function todoCheckpointText(state) {
  const escalated = state.checkpoints >= 3;
  const head = escalated
    ? `Progress checkpoint (repeated this turn): ${state.stale} tools have run since the last todo update and items remain unfinished.`
    : 'Todo checkpoint: the last non-Timeline tool completed without a `todo_write` update.';
  const body = `Unfinished items: ${nameTodos(state.todos)}. Before calling any other tool, call \`todo_write\` with the complete list: mark finished items \`completed\`, keep the current item \`in_progress\`, and leave the rest \`pending\`. Update progress as each item finishes; do not wait until the end.`;
  return `${head}\n${body}`;
}

function timelineGateNotice(state) {
  if (state.empty) {
    return `Progress gate active: the Timeline tree is still empty after ${state.stale} work tools. Ordinary tools are hidden until you call \`timeline_tasks\` and write every leaf as \`pending\`. Call \`timeline_tasks\` now; do not call any other tool from earlier instructions, even one that may still appear in the tool list.`;
  }
  return `Progress gate active: ${state.stale} work tools have completed since the last timeline update and leaves remain unfinished. Ordinary tools are hidden until you call \`timeline_tasks\` and advance the plan (raise a leaf's \`done\` count, or mark one finished leaf \`done\`); a note alone does not count. Call \`timeline_tasks\` now; do not call any other tool from earlier instructions, even one that may still appear in the tool list.`;
}

function todoGateNotice(state) {
  return `Progress gate active: ${state.stale} tools have completed since the last todo update and items remain unfinished. Ordinary tools are hidden until you call \`todo_write\` with a changed list (mark finished items \`completed\`, keep the current item \`in_progress\`, leave the rest \`pending\`). Call \`todo_write\` now; do not call any other tool from earlier instructions, even one that may still appear in the tool list.`;
}

function toolSchemaName(schema) {
  return schema?.name ?? schema?.function?.name ?? schema?.definition?.name;
}

/**
 * tools.restrict only filters inherited tools; agent-owned program roots such
 * as CUA's cua_run_code can stay in the outbound schema list. When the
 * progress tool itself is a direct schema in the request, keep it as the only
 * direct schema until real progress lifts the gate. PTC requests that carry
 * only a program root leave the root alone because the progress tool lives in
 * its filtered bindings.
 */
function applyGateTools(options, state) {
  const progressTool = state.restrictedTool;
  if (!state.restriction || !progressTool || !Array.isArray(options?.tools)) return options;
  const hasProgress = options.tools.some((schema) => toolSchemaName(schema) === progressTool);
  if (!hasProgress) return options;
  const allowed = options.tools.filter((schema) => toolSchemaName(schema) === progressTool);
  if (allowed.length === options.tools.length) return options;
  return { ...options, tools: allowed };
}

/** Append a reminder text block to the outbound system message; never persists. */
function withReminder(options, text) {
  const messages = Array.isArray(options?.messages) ? [...options.messages] : [];
  let index = -1;
  for (let cursor = messages.length - 1; cursor >= 0; cursor -= 1) {
    if (messages[cursor]?.role === 'system') {
      index = cursor;
      break;
    }
  }
  if (index < 0) {
    messages.push({ role: 'system', content: [{ type: 'text', text }] });
    return { ...options, messages };
  }
  const system = messages[index];
  const content = Array.isArray(system.content)
    ? [...system.content, { type: 'text', text }]
    : [{ type: 'text', text: String(system.content ?? '') }, { type: 'text', text }];
  messages[index] = { ...system, content };
  return { ...options, messages };
}

export function apply(ctx, config = {}) {
  const settings = { ...DEFAULTS, ...config };
  if (settings.enabled === false) return;
  const steps = Math.max(1, Number(settings.reminderSteps) || DEFAULTS.reminderSteps);
  const gateSteps = Math.max(steps + 1, Number(settings.gateAfterSteps) || DEFAULTS.gateAfterSteps);
  const threshold = Math.max(1000, Number(settings.commentaryMs) || DEFAULTS.commentaryMs);
  const now = () => (typeof settings.now === 'function' ? settings.now() : Date.now());

  const stateOf = (session, turn = 0) => {
    if (!session) return undefined;
    const state = STATES.get(session);
    if (state) {
      // Refresh the FIFO position on every hit: a live session evicted by a
      // burst of short-lived ones would otherwise lose its reminders for good.
      if (typeof session.id === 'string') {
        REGISTRY.delete(session.id);
        REGISTRY.set(session.id, state);
      }
      return state;
    }
    const fresh = {
      ctx,
      session,
      settings,
      steps,
      gateSteps,
      threshold,
      turn,
      stale: 0,
      silent: 0,
      checkpoints: 0,
      remindedAt: 0,
      lastCheckpointAt: now(),
      lastVisibleAt: now(),
      shortNotified: false,
      commentary: undefined,
      empty: false,
      leftover: undefined,
      todos: undefined,
      restriction: undefined,
      restrictedTool: undefined,
      gateAnnounced: false,
      nestedProgress: new Set(),
      nestedWork: new Set(),
    };
    STATES.set(session, fresh);
    if (typeof session.id === 'string') {
      REGISTRY.delete(session.id);
      REGISTRY.set(session.id, fresh);
      // Bounded FIFO: sessions never announce disposal, so keep the map from
      // growing with every session this host has ever served.
      if (REGISTRY.size > REGISTRY_LIMIT) REGISTRY.delete(REGISTRY.keys().next().value);
    }
    return fresh;
  };

  const liftRestriction = (state) => {
    if (!state) return;
    const dispose = state.restriction;
    state.restriction = undefined;
    state.restrictedTool = undefined;
    state.gateAnnounced = false;
    if (typeof dispose !== 'function') return;
    try {
      dispose();
    } catch {
      // The agent scope may already be disposed; there is nothing left to lift.
    }
  };

  const resetProgress = (state) => {
    state.stale = 0;
    state.remindedAt = 0;
    state.checkpoints = 0;
    liftRestriction(state);
  };

  const progressToolName = (stateCtx, state) => {
    if (timelineOf(stateCtx)) {
      if (!state.empty && treeWithWork(stateCtx, state.session) === undefined) return undefined;
      return 'timeline_tasks';
    }
    if (unfinishedTodos(state.todos).length === 0) return undefined;
    return 'todo_write';
  };

  const enforceGate = (stateCtx, agent, state) => {
    if (!agent || state.restriction || state.stale < state.gateSteps) return;
    const toolName = progressToolName(stateCtx, state);
    if (!toolName) return;
    let tools;
    try {
      tools = agent.ctx?.tools;
    } catch {
      tools = undefined;
    }
    if (!tools || typeof tools.restrict !== 'function') return;
    // Never install a restriction whose allowed tool is already hidden (for
    // example a worker scope that denies planning tools): that would deadlock.
    // A PTC root only lists `run_code`; its program bindings follow the same
    // visibility restrictions, and restrict() itself validates the name.
    if (typeof tools.getAll === 'function') {
      try {
        const visible = tools.getAll(agent);
        if (!Array.isArray(visible)) return;
        const names = visible.map((tool) => tool?.name ?? tool?.definition?.name);
        if (!names.includes(toolName) && !names.includes('run_code')) return;
      } catch {
        return;
      }
    }
    try {
      state.restriction = tools.restrict({ allow: [toolName] });
      state.restrictedTool = toolName;
      state.gateAnnounced = false;
    } catch (error) {
      state.ctx?.logger?.warn?.(`[codex-guard] could not hide ordinary tools: ${error?.message ?? error}`);
    }
  };

  /** Read and clear everything this request should carry. */
  const takePending = (state) => {
    const parts = [];
    // The LLM patch is installed once per service object and may serve
    // sessions from more than one plugin instance; use the context that owns
    // this state instead of the plugin instance that installed the patch.
    const stateCtx = state.ctx ?? ctx;
    const { settings: own } = state;
    if (own.turnStartReminder && state.leftover && state.leftover.turn < state.turn) {
      const named = state.leftover.leaves.map((task) => `\`${task.id}\` (${task.title})`);
      parts.push(`Last turn ended with active leaves: ${named.join(', ')}. Close them with evidence, or mark them \`blocked\`/\`paused\` with the concrete condition, before starting new work.`);
      state.leftover = undefined;
    }
    if (state.commentary) {
      parts.push(state.commentary);
      state.commentary = undefined;
    }

    const due = state.stale - state.remindedAt >= state.steps;
    const restricted = Boolean(state.restriction);
    const announceGate = restricted && !state.gateAnnounced;
    const timeline = timelineOf(stateCtx);
    if (timeline) {
      if (state.empty) {
        if (!due && !announceGate) return parts.join('\n\n');
        if (due) {
          state.remindedAt = state.stale;
          state.checkpoints += 1;
        }
        parts.push(EMPTY_TREE_TEXT);
        if (restricted) {
          parts.push(timelineGateNotice(state));
          state.gateAnnounced = true;
        }
        return parts.join('\n\n');
      }
      if (!due && !announceGate) return parts.join('\n\n');
      const tree = treeWithWork(stateCtx, state.session);
      if (tree === undefined) {
        resetProgress(state);
        return parts.join('\n\n');
      }
      if (due) {
        state.remindedAt = state.stale;
        state.checkpoints += 1;
      }
      parts.push(checkpointText(state, tree));
      if (restricted) {
        parts.push(timelineGateNotice(state));
        state.gateAnnounced = true;
      }
      return parts.join('\n\n');
    }

    if (unfinishedTodos(state.todos).length === 0) {
      if (restricted) resetProgress(state);
      return parts.join('\n\n');
    }
    if (!due && !announceGate) return parts.join('\n\n');
    if (due) {
      state.remindedAt = state.stale;
      state.checkpoints += 1;
    }
    parts.push(todoCheckpointText(state));
    if (restricted) {
      parts.push(todoGateNotice(state));
      state.gateAnnounced = true;
    }
    return parts.join('\n\n');
  };

  // Duty 1 — commentary and pacing: read the assistant's own batches. A batch
  // with tool calls but no text is silent; two silent batches in a row, or one
  // minute without text, earns one short notice per turn.
  ctx.on('session/event', (session, event) => {
    const type = event?.type;
    const data = event?.data;
    if (type === 'turn/start') {
      const state = stateOf(session, data?.turn ?? 0);
      if (state) {
        state.turn = data?.turn ?? state.turn;
        resetProgress(state);
        state.stale = state.empty ? steps : 0;
        state.todos = undefined;
        state.silent = 0;
        state.shortNotified = false;
        state.commentary = undefined;
        state.nestedProgress.clear();
        state.nestedWork.clear();
        state.lastVisibleAt = now();
        state.lastCheckpointAt = now();
      }
      return;
    }
    if (type !== 'assistant/message') return;
    const state = stateOf(session, data?.turn ?? 0);
    if (!state) return;
    const content = data?.message?.content;
    const at = now();
    if (hasVisibleText(content)) {
      state.lastVisibleAt = at;
      state.silent = 0;
      state.shortNotified = false;
      state.commentary = undefined;
      return;
    }
    const calls = Array.isArray(content) ? content.filter((part) => part?.type === 'tool-call') : [];
    if (calls.length === 0) return;
    // Tree state is cleared by `tools/post-execute` on success only: a failed
    // `timeline_tasks` must keep the reminder alive.
    state.silent += 1;
    const elapsed = at - state.lastVisibleAt;
    // One long reminder per `commentaryMs` of silence: without the spacing
    // check every consecutive silent batch would repeat it.
    const spaced = at - state.lastCheckpointAt >= state.threshold;
    if (elapsed >= state.threshold && spaced) {
      state.commentary = commentaryText(elapsed);
      state.lastCheckpointAt = at;
      state.shortNotified = true;
    } else if (state.silent >= 2 && !state.shortNotified) {
      state.commentary = COMMENTARY_SHORT;
      state.shortNotified = true;
    }
  });

  // Duty 2 — checkpoints: count completed work tools; each successful progress
  // write resets the count, a delivered reminder does not.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    const agent = exec?.agent;
    if (!agent) return decision;
    const state = stateOf(agent.session);
    if (!state) return decision;
    const stateCtx = state.ctx ?? ctx;
    if (result?.isError) {
      // A failed progress write keeps the checkpoint alive: the next main
      // request repeats the reminder and the gate notice so the model can
      // correct the progress call without re-fetching the tool list.
      if (!exec.parent && exec.token != null) {
        state.nestedProgress.delete(exec.token);
        state.nestedWork.delete(exec.token);
      }
      if (exec.name === 'timeline_tasks' || exec.name === 'timeline_tree' || exec.name === 'todo_write') {
        state.remindedAt = 0;
        state.gateAnnounced = false;
      }
      return decision;
    }

    if (exec.name === 'todo_write') {
      const todos = result?.value?.todos ?? result?.todos ?? exec.arguments?.todos;
      const changed = Array.isArray(todos) && !sameTodoList(state.todos, todos);
      if (Array.isArray(todos)) state.todos = todos;
      if (!timelineOf(stateCtx) && changed) {
        resetProgress(state);
        if (exec.parent?.token != null) state.nestedProgress.add(exec.parent.token);
      }
      else if (!timelineOf(stateCtx) && Array.isArray(todos)) {
        state.remindedAt = 0;
        state.gateAnnounced = false;
      }
      return decision;
    }

    if (exec.name === 'timeline_tree') {
      // Nested calls inside a PTC `run_code` also change the plan.
      const created = result?.tree ?? result?.value?.tree ?? activeTree(viewOf(stateCtx, agent.session));
      state.empty = Array.isArray(created?.tasks) && created.tasks.length === 0;
      resetProgress(state);
      state.stale = state.empty ? steps : 0;
      return decision;
    }
    if (exec.name === 'timeline_tasks') {
      if (!hasTimelineProgress(result, state.empty)) {
        state.remindedAt = 0;
        state.gateAnnounced = false;
        return decision;
      }
      resetProgress(state);
      state.empty = false;
      if (exec.parent?.token != null) state.nestedProgress.add(exec.parent.token);
      return decision;
    }
    // Nested progress writes and work tools inside a PTC run_code belong to
    // that program: the outer run_code must not also count as another work
    // tool, but nested work tools are counted individually like raw calls.
    if (!exec.parent && exec.token != null) {
      const nestedProgress = state.nestedProgress.delete(exec.token);
      const nestedWork = state.nestedWork.delete(exec.token);
      if (nestedProgress || nestedWork) return decision;
    }

    if (exec.name?.startsWith('timeline_') || SKIP_TOOLS.has(exec.name)) return decision;

    const countWork = () => {
      if (timelineOf(stateCtx)) {
        if (state.empty || treeWithWork(stateCtx, agent.session) !== undefined) {
          state.stale += 1;
          if (state.restriction) state.gateAnnounced = false;
          enforceGate(stateCtx, agent, state);
        } else {
          resetProgress(state);
        }
        return;
      }
      if (unfinishedTodos(state.todos).length > 0) {
        state.stale += 1;
        if (state.restriction) state.gateAnnounced = false;
        enforceGate(stateCtx, agent, state);
      } else {
        resetProgress(state);
      }
    };
    if (exec.parent) {
      if (exec.parent.token != null) state.nestedWork.add(exec.parent.token);
    }
    countWork();
    return decision;
  }, { global: true });

  // Duty 5 — turn end: remember what the turn left active. No message, no close.
  ctx.on('agent/turn-stopping', ({ agent, turn }) => {
    if (!agent?.session) return;
    const state = stateOf(agent.session, turn ?? 0);
    liftRestriction(state);
    const stateCtx = state.ctx ?? ctx;
    const tree = treeWithWork(stateCtx, agent.session);
    if (!tree) return;
    const leaves = unfinishedLeaves(tree);
    if (leaves.length === 0) return;
    state.leftover = { turn: turn ?? 0, leaves };
  });

  // Release any visibility restriction when this plugin instance is disposed
  // or its agent goes away; stale restrictions would hide tools forever.
  const releaseOwn = () => {
    for (const state of REGISTRY.values()) {
      if (state.ctx === ctx) liftRestriction(state);
    }
  };
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => releaseOwn, 'codex-guard: progress gate');
  }
  ctx.on('agent/disposed', ({ agent }) => {
    const state = agent?.session ? STATES.get(agent.session) : undefined;
    if (state && state.ctx === ctx) liftRestriction(state);
  }, { global: true });

  // Delivery — append the pending reminder to the outbound main request for
  // this session. Not persisted, so the chat shows nothing.
  const install = (target) => {
    if (!target) return false;
    const descriptor = Object.getOwnPropertyDescriptor(target, 'prepareCall');
    if (!descriptor || typeof descriptor.value !== 'function') return false;
    if (target[PATCHED]) return true;
    const original = descriptor.value;
    const patched = async function (callConfig, signal, configure) {
      const prepared = await original.call(this, callConfig, signal, configure);
      if (!prepared || typeof prepared.stream !== 'function') return prepared;
      const stream = prepared.stream.bind(prepared);
      const wrapped = Object.create(Object.getPrototypeOf(prepared));
      Object.assign(wrapped, prepared);
      return Object.assign(wrapped, {
        stream: (options) => {
          // Timeline's own report request carries the session id too; only the
          // main request may consume a pending reminder.
          if (options?.purpose !== undefined) return stream(options);
          const sessionId = options?.sessionId;
          const state = typeof sessionId === 'string' ? REGISTRY.get(sessionId) : undefined;
          if (state && typeof sessionId === 'string') {
            REGISTRY.delete(sessionId);
            REGISTRY.set(sessionId, state);
          }
          const correction = state ? timelineCorrection(options, state, ctx) : '';
          const reminder = state ? takePending(state) : '';
          const text = [correction, reminder].filter(Boolean).join('\n\n');
          const gated = state ? applyGateTools(options, state) : options;
          return text ? stream(withReminder(gated, text)) : stream(gated);
        },
      });
    };
    try {
      Object.defineProperty(target, 'prepareCall', { ...descriptor, value: patched });
      Object.defineProperty(target, PATCHED, { value: true, configurable: true });
      return true;
    } catch {
      return false;
    }
  };

  const tryPatch = () => {
    try {
      const llm = ctx.llm;
      if (!llm) return false;
      const original = llm[Symbol.for('cordis.original')] ?? llm;
      if (PATCHED_OBJECTS.has(original)) return true;
      const ok = install(original) || install(Object.getPrototypeOf(original));
      if (ok) PATCHED_OBJECTS.add(original);
      return ok;
    } catch {
      return false;
    }
  };

  if (!tryPatch()) {
    ctx.on('internal/service', () => tryPatch());
  }
}
