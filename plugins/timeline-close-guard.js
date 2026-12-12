/**
 * Keep the selected Timeline tree honest while a turn runs and when it closes.
 * Every successful non-Timeline tool step adds a system-prompt reminder until
 * the model updates the tree; the tool itself is never denied and no chat
 * message is fabricated. The first `timeline_tasks` after a tree must create
 * the plan, not finish it, and a multi-leaf tree cannot jump from 0% to 100%
 * in one batch; those two protocol violations are denied with a real error.
 * A turn cannot close with active leaves: the first stop forces one more step,
 * and a second stop closes the remaining leaves with an explicit review note
 * instead of leaving a silent `0% active` tree.
 *
 * @remove-when `dsh-timeline` or `dsh-agent` enforces leaf closure at turn end,
 * rejects a first-batch completion or a 0%→100% jump, and exposes a native
 * partial-progress/checkpoint path. Upstream signal: a release that blocks or
 * closes active leaves at turn stop, validates pacing, or adds a native
 * turn-stop close/checkpoint. Remove this plugin row and file, plus the
 * persona close/partial rules.
 */

import { randomUUID } from 'node:crypto';

export const name = 'timeline-close-guard';

export const inject = ['timeline', 'systemPrompt'];

const DEFAULTS = {
  enabled: true,
  autoClose: true,
  reminderSteps: 2,
};

function activeLeaves(tree) {
  const parents = new Set(tree.tasks.map((task) => task.parent).filter(Boolean));
  return tree.tasks.filter((task) => task.status === 'active' && !parents.has(task.id));
}

function recordFor(ctx, agent, treeId) {
  try {
    const state = ctx.timeline.stateOf(agent.session);
    const id = treeId ?? state?.activeTreeId ?? state?.selected ?? state?.view?.activeTreeId;
    const trees = state?.trees ?? state?.view?.trees ?? [];
    return trees.find((tree) => tree.id === id);
  } catch {
    return undefined;
  }
}

function selectedRecord(ctx, agent) {
  return recordFor(ctx, agent);
}

function patchIsComplete(patch) {
  if (!patch || typeof patch !== 'object') return false;
  if (patch.status === 'done') return true;
  const done = patch.done;
  return Array.isArray(done)
    && done.length === 2
    && Number.isFinite(done[0])
    && Number.isFinite(done[1])
    && done[0] >= done[1];
}

function projectedStatus(patch, before) {
  if (typeof patch.status === 'string') return patch.status;
  if (!Array.isArray(patch.done)) return before?.status ?? 'pending';
  const [done, total] = patch.done;
  if (done >= total) return 'done';
  return done > 0 ? 'active' : 'pending';
}

function projectTasks(tasks, patches) {
  const map = new Map(tasks.map((task) => [task.id, task]));
  for (const patch of patches) {
    if (!patch || typeof patch !== 'object' || typeof patch.id !== 'string') continue;
    const before = map.get(patch.id);
    const done = Array.isArray(patch.done) ? patch.done : before?.done ?? [0, 1];
    map.set(patch.id, {
      ...before,
      ...patch,
      id: patch.id,
      status: projectedStatus(patch, before),
      done,
    });
  }
  return [...map.values()];
}

function leafStats(tasks) {
  const parents = new Set(tasks.map((task) => task.parent).filter(Boolean));
  const leaves = tasks.filter((task) => !parents.has(task.id) && task.status !== 'retired');
  return {
    total: leaves.length,
    done: leaves.filter((task) => task.status === 'done').length,
  };
}

function pacingViolation(ctx, exec) {
  if (exec?.name !== 'timeline_tasks' || !exec.agent) return undefined;
  const args = exec.arguments;
  if (!args || typeof args !== 'object') return undefined;
  const patches = args.tasks;
  if (!Array.isArray(patches) || patches.length === 0) return undefined;
  const treeId = typeof args.tree === 'string' && args.tree.trim() ? args.tree.trim() : undefined;
  const record = recordFor(ctx, exec.agent, treeId);
  if (!record || !Array.isArray(record.tasks)) return undefined;

  if (record.tasks.length === 0) {
    if (patches.some(patchIsComplete)) {
      return 'Timeline protocol: the first timeline_tasks after timeline_tree must create the plan, not finish it. Write the new leaves as pending (or active), then mark progress in later calls. This batch creates a done leaf.';
    }
    return undefined;
  }

  const before = leafStats(record.tasks);
  const after = leafStats(projectTasks(record.tasks, patches));
  if (before.total > 1 && before.done === 0 && after.total > 0 && after.done === after.total) {
    return 'Timeline protocol: this timeline_tasks batch would move a multi-leaf tree from 0% to 100% in one call. Complete at least one leaf first, then finish the rest in a later batch; progress must move before the final close.';
  }
  return undefined;
}

function appendNote(note, addition) {
  const next = note ? `${note} ${addition}` : addition;
  return next.length <= 400 ? next : `${next.slice(0, 399)}…`;
}

function closeRecord(sessionId, tree, leaves, turn) {
  const now = Date.now();
  const closing = new Set(leaves.map((task) => task.id));
  return {
    version: 1,
    sessionId,
    callId: `timeline-close-guard:${turn}:${randomUUID()}`,
    tree: {
      ...tree,
      tasks: tree.tasks.map((task) => (
        closing.has(task.id)
          ? {
              ...task,
              status: 'done',
              done: [task.done[1], task.done[1]],
              updatedAt: now,
              note: appendNote(task.note, `[timeline-close-guard] auto-closed at turn ${turn}; verify.`),
            }
          : task
      )),
      lastTaskUpdate: now,
    },
  };
}

export function apply(ctx, config = {}) {
  const settings = { ...DEFAULTS, ...config };
  if (settings.enabled === false) return;
  const steered = new WeakMap();
  const activity = new WeakMap();
  const selectedTree = (agent) => {
    try {
      const view = ctx.timeline.stateOf(agent.session).view;
      const tree = view.trees.find((item) => item.id === view.activeTreeId);
      return tree && activeLeaves(tree).length > 0 ? tree : undefined;
    } catch {
      return undefined;
    }
  };

  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next();
    if (decision.kind !== 'allow') return decision;
    let reason;
    try {
      reason = pacingViolation(ctx, exec);
    } catch {
      reason = undefined;
    }
    return reason ? { kind: 'deny', reason } : decision;
  }, { global: true });

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const decision = await next();
    const agent = exec?.agent;
    if (!agent || exec.parent) return decision;
    if (exec.name === 'timeline_tree' && !result?.isError) {
      const record = selectedRecord(ctx, agent)
        ?? result?.tree
        ?? result?.value?.tree;
      const state = activity.get(agent) ?? { stale: 0, empty: false };
      state.empty = Array.isArray(record?.tasks) && record.tasks.length === 0;
      state.stale = state.empty ? settings.reminderSteps : 0;
      activity.set(agent, state);
      return decision;
    }
    if (exec.name === 'timeline_tasks' && !result?.isError) {
      const state = activity.get(agent);
      if (state) {
        state.stale = 0;
        state.empty = false;
      }
      return decision;
    }
    if (exec.name?.startsWith('timeline_') || result?.isError) return decision;
    if (!selectedTree(agent)) {
      const state = activity.get(agent);
      if (state) state.stale = 0;
      return decision;
    }
    const state = activity.get(agent) ?? { stale: 0 };
    state.stale += 1;
    activity.set(agent, state);
    return decision;
  }, { global: true });

  ctx.systemPrompt?.context?.({
    name: 'timeline-close-guard:checkpoint',
    order: 120,
    required: true,
    interpolate: false,
    text: ({ agent }) => {
      if (!agent?.session) return '';
      const state = activity.get(agent);
      if (state?.empty) {
        return 'Timeline tree is empty: call `timeline_tasks` now and write every leaf as `pending` before doing any more work. An empty tree shows 0.00% while real work is happening. Do not wait until the end to write the leaves.';
      }
      if (!state || state.stale < settings.reminderSteps) return '';
      if (!selectedTree(agent)) {
        state.stale = 0;
        return '';
      }
      state.stale = 0;
      return 'Timeline checkpoint: the last non-Timeline tool completed without a `timeline_tasks` update. The tool already ran; this is a normal reminder, not a failure, so do not retry it. Before the next tool call, advance the active leaf with a partial `done` count (for example `[1,3]`) or mark it `done` if complete. A note alone does not move the progress number.';
    },
  });

  const handleTurnStopping = async (agent, { turn, signal }) => {
    if (signal?.aborted) return;
    const timeline = ctx.timeline;
    if (!timeline || typeof timeline.stateOf !== 'function') return;

    const state = timeline.stateOf(agent.session);
    const tree = state?.view?.trees?.find((item) => item.id === state.view.activeTreeId);
    if (!tree) return;
    const leaves = activeLeaves(tree);
    if (leaves.length === 0) return;

    if (steered.get(agent) !== turn) {
      steered.set(agent, turn);
      const names = leaves.map((task) => `\`${task.id}\` (${task.title})`).join(', ');
      try {
        agent.steer({
          id: randomUUID(),
          role: 'user',
          content: [{
            type: 'text',
            text: `Timeline still has active leaf/leaves: ${names}. Before this turn closes, call \`timeline_tasks\` to mark each finished leaf \`done\`, or \`paused\`/\`blocked\` with the concrete condition. Do not end with an active leaf; the close guard will auto-close it and flag it for review.`,
          }],
          source: { kind: 'user' },
        });
        return;
      } catch (error) {
        ctx.logger?.warn?.(error);
      }
    }

    if (settings.autoClose === false) return;
    try {
      await timeline.append(agent.session, 'plugin:timeline/tree', (latest) => {
        const current = latest.view.trees.find((item) => item.id === tree.id);
        if (!current) return undefined;
        const remaining = activeLeaves(current);
        if (remaining.length === 0) return undefined;
        return closeRecord(agent.session.id, current, remaining, turn);
      });
    } catch (error) {
      ctx.logger?.warn?.(error);
    }
  };

  ctx.on('agent/turn-stopping', function (payload) {
    const agent = payload?.agent ?? (this?.session ? this : undefined);
    if (!agent) return;
    return handleTurnStopping(agent, payload);
  });
}
