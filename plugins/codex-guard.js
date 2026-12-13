/**
 * Pacing for the Codex preset: turn the native Timeline service into a
 * checkpoint the model actually reads, without adding messages to the chat.
 *
 * Three duties share one per-session state:
 *  1. commentary — notice when a turn runs through tool batches (or for a
 *     minute) without visible text.
 *  2. checkpoint — every N non-Timeline tools, name the unfinished leaves and
 *     ask for a `timeline_tasks` update; an empty tree is reported at once.
 *  3. turn end — remember what the turn left active, then remind once at the
 *     start of the next turn.
 *
 * Every reminder is appended to the system message of the next model request
 * for that session only. Nothing is persisted, no message is sent, no tool is
 * denied, and no `user`-role message is ever created.
 *
 * @remove-when `dsh-timeline` ships native pacing that a preset can tune to a
 * few steps (checkpoint reminder and per-turn commentary), or `dsh-agent`
 * ships a native turn-pacing hook. Upstream signal: a release/changelog entry
 * for pacing, or source that no longer requires a preset-side reminder. The
 * native maintenance reminder alone does not qualify: it fires every
 * `reminderIterations` (default 24) steps, which is why the checkpoint duty
 * here runs earlier on purpose. Remove this plugin row and file.
 */

export const name = 'codex-guard';

export const inject = ['timeline', 'llm'];

const PATCHED = Symbol.for('dsh-plugin-compat.codex-guard-patched');

/** session id -> state, shared by every guard instance so one patch serves all. */
const REGISTRY = new Map();
const REGISTRY_LIMIT = 256;
/** session -> state, so a disposed session is collectable. */
const STATES = new WeakMap();
const PATCHED_OBJECTS = new WeakSet();

const DEFAULTS = {
  enabled: true,
  reminderSteps: 2,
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

function unfinishedLeaves(tree) {
  if (!Array.isArray(tree?.tasks)) return [];
  return tree.tasks.filter((task) => UNFINISHED.has(task?.status));
}

function nameLeaves(tasks) {
  const shown = tasks.slice(0, 3).map((task) => `\`${task.id}\` (${task.title})`);
  if (tasks.length > shown.length) shown.push(`and ${tasks.length - shown.length} more`);
  return shown.join(', ');
}

function viewOf(ctx, session) {
  try {
    return ctx.timeline.stateOf(session)?.view;
  } catch {
    return undefined;
  }
}

/** The selected tree, else any tree that still has unfinished work. */
function treeWithWork(ctx, session) {
  const view = viewOf(ctx, session);
  if (!view || !Array.isArray(view.trees)) return undefined;
  const selected = view.trees.find((tree) => tree.id === view.activeTreeId);
  if (selected && unfinishedLeaves(selected).length > 0) return selected;
  return view.trees.find((tree) => unfinishedLeaves(tree).length > 0);
}

function checkpointText(state, tree) {
  const pending = unfinishedLeaves(tree);
  const escalated = state.checkpoints >= 3;
  const head = escalated
    ? 'Timeline checkpoint (repeated this turn): earlier checkpoints were not applied and the tree still has unfinished leaves.'
    : 'Timeline checkpoint: the last non-Timeline tool completed without a `timeline_tasks` update.';
  const body = `Unfinished leaves: ${nameLeaves(pending)}. Before the next tool call, advance one leaf with a partial \`done\` count (for example \`[1,3]\`) or mark it \`done\` if complete. Close one leaf per \`timeline_tasks\` call; a note alone does not move the progress number.`;
  return `${head}\n${body}`;
}

/** Append reminder text to the system message of one request; never persists. */
function withReminder(options, text) {
  const messages = Array.isArray(options?.messages) ? [...options.messages] : [];
  const index = messages.findIndex((message) => message?.role === 'system');
  if (index < 0) return { ...options, messages: [{ role: 'system', content: [{ type: 'text', text }] }, ...messages] };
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
        threshold,
        turn,
        stale: 0,
        silent: 0,
        checkpoints: 0,
        lastCheckpointAt: now(),
        lastVisibleAt: now(),
        shortNotified: false,
        commentary: undefined,
        empty: false,
        leftover: undefined,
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

  /** Read and clear everything this request should carry. */
  const takePending = (state) => {
    const parts = [];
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
    if (state.empty) {
      parts.push(EMPTY_TREE_TEXT);
      return parts.join('\n\n');
    }
    if (state.stale < state.steps) return parts.join('\n\n');
    const tree = treeWithWork(state.ctx, state.session);
    if (tree === undefined) {
      state.stale = 0;
      return parts.join('\n\n');
    }
    state.stale = 0;
    state.checkpoints += 1;
    parts.push(checkpointText(state, tree));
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
        state.stale = 0;
        state.checkpoints = 0;
        state.silent = 0;
        state.shortNotified = false;
        state.commentary = undefined;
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

  // Duty 2 — leaf pacing: count successful non-Timeline tools, reset on a tree update.
  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    const agent = exec?.agent;
    if (!agent || exec.parent) return decision;
    const state = stateOf(agent.session);
    if (exec.name === 'timeline_tree' && !result?.isError) {
      const created = result?.tree ?? result?.value?.tree ?? treeWithWork(ctx, agent.session);
      state.empty = Array.isArray(created?.tasks) && created.tasks.length === 0;
      state.stale = state.empty ? steps : 0;
      return decision;
    }
    if (exec.name === 'timeline_tasks' && !result?.isError) {
      state.stale = 0;
      state.empty = false;
      return decision;
    }
    if (exec.name?.startsWith('timeline_') || SKIP_TOOLS.has(exec.name) || result?.isError) return decision;
    if (treeWithWork(ctx, agent.session) === undefined) {
      state.stale = 0;
      return decision;
    }
    state.stale += 1;
    return decision;
  }, { global: true });

  // Duty 3 — turn end: remember what the turn left active. No message, no close.
  ctx.on('agent/turn-stopping', ({ agent, turn }) => {
    if (!agent?.session) return;
    const tree = treeWithWork(ctx, agent.session);
    if (!tree) return;
    const leaves = unfinishedLeaves(tree);
    if (leaves.length === 0) return;
    const state = stateOf(agent.session, turn ?? 0);
    state.leftover = { turn: turn ?? 0, leaves };
  });

  // Delivery — append the pending reminder to the next request's system
  // message for this session. Not persisted, so the chat shows nothing.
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
          const state = typeof options?.sessionId === 'string' ? REGISTRY.get(options.sessionId) : undefined;
          const text = state ? takePending(state) : '';
          return text ? stream(withReminder(options, text)) : stream(options);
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
