import assert from 'node:assert/strict';
import test from 'node:test';

import { apply } from '../plugins/timeline-close-guard.js';

function task(id, status = 'active') {
  return {
    id,
    title: id,
    description: '',
    status,
    done: status === 'done' ? [2, 2] : [0, 2],
    note: '',
    updatedAt: 0,
  };
}

function setup(config = {}) {
  const state = {
    view: {
      activeTreeId: 'tree-1',
      trees: [{
        id: 'tree-1',
        title: 'Tree',
        description: '',
        tasks: [task('active'), task('pending', 'pending')],
        createdAt: 0,
      }],
    },
  };
  const appends = [];
  const steers = [];
  const handlers = {};
  const contexts = [];
  const ctx = {
    systemPrompt: {
      context: (definition) => { contexts.push(definition); },
    },
    timeline: {
      stateOf: () => state,
      append: async (_session, _type, change) => {
        const record = typeof change === 'function' ? change(state) : change;
        if (!record) return;
        appends.push(record);
        state.view.trees = state.view.trees.map((tree) => (
          tree.id === record.tree.id ? record.tree : tree
        ));
      },
    },
    on: (event, handler) => { (handlers[event] ??= []).push(handler); },
    logger: { warn: () => {} },
  };
  apply(ctx, config);
  const agent = {
    session: { id: 'session-1' },
    steer: (message) => { steers.push(message); },
  };
  return {
    state,
    appends,
    steers,
    agent,
    handler: handlers['agent/turn-stopping']?.[0],
    reminder: () => contexts[0]?.text({ agent }) ?? '',
    preExecute: async (name, args = {}, decision = { kind: 'allow' }) => {
      const handler = handlers['tools/pre-execute']?.[0];
      if (!handler) return decision;
      return handler({ agent, name, arguments: args, parent: false }, async () => decision);
    },
    postExecute: async (name, result = {}, decision = { kind: 'accept' }, parent) => {
      const handler = handlers['tools/post-execute']?.[0];
      if (!handler) return decision;
      return handler({ agent, name, parent }, result, async () => decision);
    },
  };
}

const stop = (handler, agent, turn = 1) => {
  if (!handler) return;
  return handler({
    agent,
    turn,
    signal: new AbortController().signal,
  });
};

test('no timeline service: no append and no steer', async () => {
  const handlers = {};
  apply({
    on: (event, handler) => { (handlers[event] ??= []).push(handler); },
    logger: { warn: () => {} },
  }, {});
  const agent = { session: { id: 'session-1' }, steer: () => { throw new Error('must not steer'); } };
  await handlers['agent/turn-stopping'][0](agent, {
    turn: 1,
    signal: new AbortController().signal,
  });
});

test('first stop steers, second stop closes remaining leaves', async () => {
  const { state, appends, steers, agent, handler } = setup();

  await stop(handler, agent);
  assert.equal(steers.length, 1);
  assert.match(steers[0].content[0].text, /active/);
  assert.equal(appends.length, 0);

  await stop(handler, agent);
  assert.equal(appends.length, 1);
  const closed = state.view.trees[0].tasks.find((item) => item.id === 'active');
  assert.equal(closed.status, 'done');
  assert.deepEqual(closed.done, [2, 2]);
  assert.match(closed.note, /auto-closed/);
  assert.match(closed.note, /turn 1/);
});

test('no active leaves: no append and no steer', async () => {
  const { state, appends, steers, agent, handler } = setup();
  state.view.trees[0].tasks[0] = task('done', 'done');

  await stop(handler, agent);
  await stop(handler, agent);
  assert.equal(appends.length, 0);
  assert.equal(steers.length, 0);
});

test('enabled false: guard is inert', async () => {
  const { appends, steers, handler, postExecute } = setup({ enabled: false });

  assert.equal(handler, undefined);
  const decision = await postExecute('bash');
  assert.equal(appends.length, 0);
  assert.equal(steers.length, 0);
  assert.equal(decision.kind, 'accept');
});

test('post-execute leaves a normal system-prompt reminder, not a chat message', async () => {
  const { postExecute, reminder } = setup();
  const decision = { kind: 'accept', value: { ok: true } };

  assert.equal(reminder(), '');
  await postExecute('bash', {}, decision);
  assert.equal(reminder(), '');

  await postExecute('bash', {}, decision);
  assert.match(reminder(), /normal reminder/);
  assert.equal(reminder(), '');

  await postExecute('bash', {}, decision);
  assert.equal(reminder(), '');
});

test('timeline_tasks resets the reminder counter', async () => {
  const { postExecute, reminder } = setup();
  await postExecute('bash');
  await postExecute('timeline_tasks', {});
  assert.equal(reminder(), '');
});

test('empty tree gets an immediate reminder until timeline_tasks', async () => {
  const { state, postExecute, reminder } = setup();
  state.view.trees[0].tasks = [];

  await postExecute('timeline_tree');
  assert.match(reminder(), /empty/i);
  assert.match(reminder(), /timeline_tasks/);

  await postExecute('timeline_tasks');
  assert.equal(reminder(), '');
});

test('first timeline_tasks must create the plan, not finish it', async () => {
  const { state, preExecute } = setup();
  state.view.trees[0].tasks = [];

  const done = await preExecute('timeline_tasks', {
    tasks: [{ id: 'new', title: 'New', status: 'done' }],
  });
  assert.equal(done.kind, 'deny');
  assert.match(done.reason, /first timeline_tasks/);

  const pending = await preExecute('timeline_tasks', {
    tasks: [{ id: 'new', title: 'New', status: 'pending' }],
  });
  assert.equal(pending.kind, 'allow');
});

test('multi-leaf tree cannot jump from zero to one hundred', async () => {
  const { preExecute } = setup();

  const denied = await preExecute('timeline_tasks', {
    tasks: [
      { id: 'active', status: 'done' },
      { id: 'pending', status: 'done' },
    ],
  });
  assert.equal(denied.kind, 'deny');
  assert.match(denied.reason, /0% to 100%/);

  const partial = await preExecute('timeline_tasks', {
    tasks: [{ id: 'active', status: 'done' }],
  });
  assert.equal(partial.kind, 'allow');
});

test('a single-leaf tree may finish in one call', async () => {
  const { state, preExecute } = setup();
  state.view.trees[0].tasks = [task('only')];

  const decision = await preExecute('timeline_tasks', {
    tasks: [{ id: 'only', status: 'done' }],
  });
  assert.equal(decision.kind, 'allow');
});

test('reminder never fabricates a user message', async () => {
  const { postExecute } = setup();
  const decision = { kind: 'accept', value: { ok: true } };
  await postExecute('bash', {}, decision);
  await postExecute('bash', {}, decision);
  const result = await postExecute('bash', {}, decision);
  assert.equal(result.additionalContexts, undefined);
});

test('failed and nested tool results do not count', async () => {
  const { postExecute, reminder } = setup();
  await postExecute('bash', { isError: true });
  await postExecute('bash', {}, { kind: 'accept' }, true);
  assert.equal(reminder(), '');
});
