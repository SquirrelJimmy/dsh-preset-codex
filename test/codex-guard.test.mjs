import assert from 'node:assert/strict';
import test from 'node:test';

import { apply, inject } from '../plugins/codex-guard.js';

function task(id, status = 'active', title = id.toUpperCase()) {
  return {
    id,
    title,
    description: '',
    status,
    done: status === 'done' ? [1, 1] : [0, 1],
    note: '',
    updatedAt: 0,
  };
}

function makeTree(tasks, id = 'tree-1', title = 'T') {
  return { id, title, description: '', tasks, createdAt: 0 };
}

function receipt(overrides = {}) {
  return {
    before: 0,
    after: 0.5,
    total: 1,
    tasks: [],
    ...overrides,
  };
}

function setup({
  trees = [],
  activeTreeId = 'tree-1',
  config = {},
  timeline = true,
  visibleTools,
  getAllThrows = false,
} = {}) {
  const view = { activeTreeId, trees };
  const handlers = new Map();
  const handlerOptions = new Map();
  const captured = [];
  const steers = [];
  const restrictions = [];
  const cleanups = [];
  const warned = [];
  let clock = 0;
  const service = timeline === true ? { stateOf: () => ({ view }) } : timeline || undefined;
  const llm = {
    prepareCall: async () => ({
      model: { provider: 'fixture', id: 'fixture' },
      stream: (options) => {
        captured.push(options);
        return (async function* () {})();
      },
    }),
  };
  const ctx = {
    get: (name) => (name === 'timeline' ? service : undefined),
    llm,
    on: (event, handler, options) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      if (options) handlerOptions.set(`${event}:${list.length - 1}`, options);
    },
    effect: (fn) => {
      const dispose = fn();
      if (typeof dispose === 'function') cleanups.push(dispose);
      return () => { dispose?.(); };
    },
    logger: { warn: (message) => warned.push(String(message)) },
  };
  apply(ctx, { ...config, now: () => clock });
  const agent = {
    session: { id: 'session-1' },
    steer: (message) => steers.push(message),
  };
  const defaultVisible = timeline === true
    ? ['bash', 'timeline_tree', 'timeline_tasks', 'timeline_pull', 'timeline_read', 'timeline_reply']
    : ['bash', 'todo_write'];
  const visible = [...(visibleTools ?? defaultVisible)];
  agent.ctx = {
    tools: {
      restrict: (filter) => {
        const record = { filter, disposed: false };
        restrictions.push(record);
        return () => { record.disposed = true; };
      },
      getAll: () => {
        if (getAllThrows) throw new Error('root unavailable');
        return visible.map((name) => ({ name }));
      },
    },
  };
  const tool = (name, id = 'call-1', extra = {}) => ({
    name, callId: id, agent, parent: undefined, arguments: {}, toolStep: undefined, ...extra,
  });
  const session = (event) => {
    for (const handler of handlers.get('session/event') ?? []) handler(agent.session, event);
  };
  const post = async (exec, outcome = {}) => {
    const list = handlers.get('tools/post-execute') ?? [];
    let decision = { kind: 'accept' };
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const next = async () => decision;
      decision = await list[index](exec, outcome, next);
    }
    return decision;
  };
  const pre = async (exec, base = { kind: 'allow' }) => {
    const list = handlers.get('tools/pre-execute') ?? [];
    let decision = base;
    for (let index = list.length - 1; index >= 0; index -= 1) {
      const next = async () => decision;
      decision = await list[index](exec, next);
    }
    return decision;
  };
  const gate = (name = 'bash', extra = {}) => pre({ ...tool(name, `gate-${name}`), ...extra });
  const stop = (turn) => {
    for (const handler of handlers.get('agent/turn-stopping') ?? []) handler({ agent, turn });
  };
  const request = async (extra = {}) => {
    captured.length = 0;
    const prepared = await llm.prepareCall({}, undefined, undefined);
    const options = {
      sessionId: agent.session.id,
      messages: [{ role: 'system', content: [{ type: 'text', text: 'base' }] }],
      ...extra,
    };
    for await (const _ of prepared.stream(options)) {
      // drain
    }
    return captured[0];
  };
  const promptWith = async (extra = {}) => {
    const outbound = await request(extra);
    const system = outbound?.messages?.find((message) => message?.role === 'system');
    const content = Array.isArray(system?.content) ? system.content : [];
    return content.slice(1).map((part) => part?.text ?? '').join('\n');
  };
  const prompt = () => promptWith();
  return {
    view, handlers, handlerOptions, captured, steers, agent, restrictions, warned,
    session, tool, pre, gate, post, stop, prompt, promptWith, request,
    disposeAgent: () => {
      for (const handler of handlers.get('agent/disposed') ?? []) handler({ agent });
    },
    cleanup: () => {
      for (const dispose of cleanups) dispose();
    },
    tick: (ms) => { clock += ms; },
    start: (turn) => session({ type: 'turn/start', time: clock, data: { turn } }),
    assistant: (turn, step, content) => session({
      type: 'assistant/message',
      time: clock,
      data: { turn, step, message: { content } },
    }),
  };
}

const call = (id, name = 'bash') => ({ type: 'tool-call', id, name });

test('inject 只依赖 llm；Timeline 关闭时仍可启动、播报并降级到 todo 提醒', async () => {
  assert.deepEqual(inject, ['llm']);
  const fixture = setup({ timeline: false, config: { reminderSteps: 2 } });
  fixture.start(1);
  fixture.assistant(1, 1, [call('c1')]);
  fixture.assistant(1, 2, [call('c2')]);
  assert.match(await fixture.prompt(), /without a visible update/);

  await fixture.post(fixture.tool('bash', 'b1'));
  await fixture.post(fixture.tool('bash', 'b2'));
  assert.equal(await fixture.prompt(), '', '没有 todo 清单时不产生进度提醒');

  const todos = [
    { content: '分析现状', status: 'in_progress' },
    { content: '写测试', status: 'pending' },
  ];
  await fixture.post(fixture.tool('todo_write', 'w1'), { value: { todos } });
  await fixture.post(fixture.tool('bash', 'b3'));
  assert.equal(await fixture.prompt(), '');
  await fixture.post(fixture.tool('bash', 'b4'));
  const text = await fixture.prompt();
  assert.match(text, /Todo checkpoint/);
  assert.match(text, /分析现状/);
  assert.match(text, /todo_write/);
  assert.equal(await fixture.prompt(), '');

  // PTC 里的 todo_write 是嵌套调用，也必须更新状态。
  const nested = [
    { content: '嵌套任务', status: 'in_progress' },
  ];
  await fixture.post(
    fixture.tool('todo_write', 'w2', { parent: {}, arguments: { todos: nested } }),
    { value: { todos: nested } },
  );
  await fixture.post(fixture.tool('bash', 'b5'));
  await fixture.post(fixture.tool('bash', 'b6'));
  assert.match(await fixture.prompt(), /嵌套任务/);
});

test('全 pending 的树也会在第二个非 Timeline 工具后提醒，且只出现一次', async () => {
  const fixture = setup({ trees: [makeTree([task('a', 'pending')])], config: { reminderSteps: 2 } });
  await fixture.post(fixture.tool('bash', 'c1'));
  assert.equal(await fixture.prompt(), '', '第一步不该提醒');
  await fixture.post(fixture.tool('bash', 'c2'));
  const text = await fixture.prompt();
  assert.match(text, /Timeline checkpoint/);
  assert.match(text, /`a` \(A\)/);
  assert.equal(await fixture.prompt(), '', '同一提醒只投递一次');
});

test('空树用实时视图识别并立即提醒；失败调用保留提醒，成功才清掉', async () => {
  const fixture = setup({ trees: [makeTree([])] });
  await fixture.post(fixture.tool('timeline_tree', 'tt'), {
    content: JSON.stringify({ activeTree: 'tree-1', trees: [{ id: 'tree-1', title: 'T' }] }),
  });
  assert.match(await fixture.prompt(), /Timeline tree is empty/);
  await fixture.post(fixture.tool('timeline_tasks', 't1'), { isError: true });
  assert.match(await fixture.prompt(), /Timeline tree is empty/, '失败的调用不能清掉提醒');
  await fixture.post(fixture.tool('timeline_tasks', 't1b'), {
    value: { content: '{"tree":{},"progress":{}}', receipt: null },
  });
  assert.match(await fixture.prompt(), /Timeline tree is empty/, '没有产生回执的空写入不能清掉提醒');
  await fixture.post(fixture.tool('timeline_tasks', 't2'), {});
  assert.equal(await fixture.prompt(), '');
});

test('相同 todo 清单的写入不算进展；超期后 pre-execute 只允许 todo_write，改动后才解除', async () => {
  const todos = [
    { content: '分析现状', status: 'in_progress' },
    { content: '写测试', status: 'pending' },
  ];
  const fixture = setup({ timeline: false, config: { reminderSteps: 2, gateAfterSteps: 4 } });
  await fixture.post(fixture.tool('todo_write', 'w1'), { value: { todos } });
  await fixture.post(fixture.tool('bash', 'b1'));
  await fixture.post(fixture.tool('bash', 'b2'));
  assert.match(await fixture.prompt(), /Todo checkpoint/);
  await fixture.post(fixture.tool('todo_write', 'w2'), { value: { todos: [...todos] } });
  await fixture.post(fixture.tool('bash', 'b3'));
  await fixture.post(fixture.tool('bash', 'b4'));
  const denied = await fixture.gate('bash');
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.reason, 'Progress gate active: call `todo_write` now.');
  assert.ok(denied.reason.length < 80, 'deny 原因保持一句话');
  assert.equal((await fixture.gate('todo_write')).kind, 'allow');
  assert.equal(fixture.restrictions.length, 0, '门禁不能再调用 tools.restrict');
  const gateText = await fixture.prompt();
  assert.match(gateText, /Progress gate active/);
  assert.match(gateText, /todo_write/);

  await fixture.post(fixture.tool('todo_write', 'w3'), { value: { todos: [...todos] } });
  assert.equal((await fixture.gate('bash')).kind, 'deny', '未改动的 todo 不能解除门禁');
  assert.match(await fixture.prompt(), /Progress gate active/);

  const updated = [
    { content: '分析现状', status: 'completed' },
    { content: '写测试', status: 'in_progress' },
  ];
  await fixture.post(fixture.tool('todo_write', 'w4'), { value: { todos: updated } });
  assert.equal((await fixture.gate('bash')).kind, 'allow');
  assert.equal(await fixture.prompt(), '');
});

test('提醒点名未完成叶子并要求每次只关一条，投递提醒不会重置进度计数', async () => {
  const fixture = setup({
    trees: [makeTree([task('a'), task('b', 'pending')])],
    config: { reminderSteps: 2 },
  });
  await fixture.post(fixture.tool('bash', 'c1'));
  await fixture.post(fixture.tool('bash', 'c2'));
  const text = await fixture.prompt();
  assert.match(text, /`a` \(A\), `b` \(B\)/);
  assert.match(text, /Before calling any other tool/);
  assert.match(text, /Close one leaf per `timeline_tasks` call \(never close several at once\)/);
  assert.match(text, /a note alone does not move the progress number/);
  await fixture.post(fixture.tool('bash', 'c3'));
  assert.equal(await fixture.prompt(), '', '提醒后没有进展时应继续累计');
  await fixture.post(fixture.tool('bash', 'c4'));
  assert.match(await fixture.prompt(), /Timeline checkpoint/);
});

test('连续忽略提醒时超期后 pre-execute 拒绝普通工具，真实进展才解除', async () => {
  const fixture = setup({
    trees: [makeTree([task('a', 'active')])],
    config: { reminderSteps: 2, gateAfterSteps: 6 },
  });
  const reminders = [];
  for (let index = 1; index <= 6; index += 1) {
    await fixture.post(fixture.tool('bash', `c${index}`));
    reminders.push(await fixture.prompt());
  }
  assert.deepEqual(reminders.map((item) => item.length > 0), [false, true, false, true, false, true]);
  assert.match(reminders[1], /Timeline checkpoint/);
  assert.match(reminders[5], /repeated this turn/);
  assert.match(reminders[5], /Progress gate active/);
  assert.match(reminders[5], /every other tool call is denied/);

  const denied = await fixture.gate('bash');
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.reason, 'Progress gate active: call `timeline_tasks` now.');
  assert.ok(denied.reason.length < 80, 'deny 原因保持一句话');
  assert.equal((await fixture.gate('timeline_tasks')).kind, 'allow');
  assert.equal((await fixture.gate('run_code')).kind, 'allow');
  assert.equal(fixture.restrictions.length, 0);

  await fixture.post(fixture.tool('timeline_tasks', 't1'), { isError: true });
  assert.equal((await fixture.gate('bash')).kind, 'deny', '失败的进度调用不能解除限制');
  assert.match(await fixture.prompt(), /Progress gate active/);

  await fixture.post(fixture.tool('timeline_tasks', 't2'), {
    value: { receipt: receipt({ before: 0, after: 0, tasks: [{ id: 'a', status: 'active' }] }) },
  });
  assert.equal((await fixture.gate('bash')).kind, 'deny', '只改备注的 receipt 不能解除限制');
  assert.match(await fixture.prompt(), /Progress gate active/);

  await fixture.post(fixture.tool('timeline_tasks', 't3'), {
    value: { receipt: receipt({ before: 0, after: 0.5, tasks: [{ id: 'a', status: 'active' }] }) },
  });
  assert.equal((await fixture.gate('bash')).kind, 'allow', '有效进展解除限制');
  assert.equal(await fixture.prompt(), '');
});

test('默认配置保留 3 次提醒并在 16 次工作工具后才进入门禁', async () => {
  const fixture = setup({
    trees: [makeTree([task('a', 'active')])],
  });
  for (let index = 1; index <= 15; index += 1) {
    await fixture.post(fixture.tool('bash', `d${index}`));
    await fixture.prompt();
  }
  assert.equal((await fixture.gate('bash')).kind, 'allow', '默认阈值 16 之前不能进入门禁');
  await fixture.post(fixture.tool('bash', 'd16'));
  assert.equal((await fixture.gate('bash')).kind, 'deny');
  assert.match(await fixture.prompt(), /Progress gate active/);
});

test('提醒追加到最新的 system 消息，避免被后续 system 更新覆盖；被拒绝的绕过工具会触发下一请求重复门禁', async () => {
  const fixture = setup({
    trees: [makeTree([task('a', 'active')])],
    config: { reminderSteps: 2, gateAfterSteps: 3 },
  });
  for (let index = 1; index <= 3; index += 1) await fixture.post(fixture.tool('bash', `g${index}`));
  assert.equal((await fixture.gate('bash')).kind, 'deny');

  const firstGate = await fixture.request({
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'old prompt snapshot' }] },
      { role: 'user', content: [{ type: 'text', text: 'task' }] },
      { role: 'system', content: [{ type: 'text', text: 'The earlier instructions from tool:read no longer apply.' }] },
    ],
  });
  assert.equal(firstGate.messages.length, 3, '不新增 user 或 assistant 消息');
  assert.equal(firstGate.messages[0].content.length, 1, '不能改写已过时的第一条 system 消息');
  assert.equal(firstGate.messages[2].role, 'system');
  assert.match(firstGate.messages[2].content[1].text, /Progress gate active/);
  assert.match(firstGate.messages[2].content[1].text, /every other tool call is denied/);

  const bypass = await fixture.gate('cua_run_code');
  assert.equal(bypass.kind, 'deny');
  assert.equal(bypass.reason, 'Progress gate active: call `timeline_tasks` now.');
  const repeated = await fixture.request({
    messages: [
      { role: 'system', content: [{ type: 'text', text: 'latest system update' }] },
      { role: 'user', content: [{ type: 'text', text: 'task' }] },
    ],
  });
  assert.equal(repeated.messages.length, 2);
  assert.match(repeated.messages[0].content[1].text, /Progress gate active/);

  const fallback = setup({
    trees: [makeTree([task('a', 'pending')])],
    config: { reminderSteps: 2 },
  });
  await fallback.post(fallback.tool('bash', 'f1'));
  await fallback.post(fallback.tool('bash', 'f2'));
  const noSystem = await fallback.request({
    messages: [{ role: 'user', content: [{ type: 'text', text: 'task' }] }],
  });
  assert.equal(noSystem.messages.length, 2);
  assert.equal(noSystem.messages[1].role, 'system');
  assert.match(noSystem.messages[1].content[0].text, /Timeline checkpoint/);
});

test('门禁期间工具 schema 保持稳定，pre-execute 拒绝普通工具并放行进度工具与 PTC 根入口', async () => {
  const fixture = setup({
    trees: [makeTree([task('a', 'active')])],
    config: { reminderSteps: 2, gateAfterSteps: 3 },
  });
  for (let index = 1; index <= 3; index += 1) await fixture.post(fixture.tool('bash', `g${index}`));
  const denied = await fixture.gate('bash');
  assert.equal(denied.kind, 'deny');
  assert.equal(denied.reason, 'Progress gate active: call `timeline_tasks` now.');
  assert.ok(denied.reason.length < 80, 'deny 原因保持一句话');
  assert.equal((await fixture.gate('cua_run_code')).kind, 'deny');
  assert.equal((await fixture.gate('timeline_tasks')).kind, 'allow');
  assert.equal((await fixture.gate('run_code')).kind, 'allow');
  assert.equal(fixture.restrictions.length, 0);

  const tools = [{ name: 'cua_run_code' }, { name: 'bash' }, { name: 'timeline_tasks' }];
  const gated = await fixture.request({ tools });
  assert.deepEqual(gated.tools, tools, '门禁不能增删或改写出站工具 schema');

  const ptc = await fixture.request({ tools: [{ name: 'run_code' }] });
  assert.deepEqual(ptc.tools, [{ name: 'run_code' }], 'PTC 根入口保持在 schema 中');

  await fixture.post(fixture.tool('timeline_tasks', 't1'), {
    value: { receipt: receipt({ before: 0, after: 0.5, tasks: [{ id: 'a', status: 'active' }] }) },
  });
  assert.equal((await fixture.gate('bash')).kind, 'allow');
  const restored = await fixture.request({ tools });
  assert.deepEqual(restored.tools, tools);
});

test('receipt：进度相同但叶子变为 done 算进展；空树首批写入算进展', async () => {
  const done = setup({
    trees: [makeTree([task('a', 'active')])],
    config: { reminderSteps: 2, gateAfterSteps: 4 },
  });
  for (let index = 1; index <= 4; index += 1) await done.post(done.tool('bash', `c${index}`));
  assert.equal((await done.gate('bash')).kind, 'deny');
  await done.post(done.tool('timeline_tasks', 't1'), {
    value: { receipt: receipt({ before: 0.5, after: 0.5, tasks: [{ id: 'a', status: 'done' }] }) },
  });
  assert.equal((await done.gate('bash')).kind, 'allow');

  const empty = setup({
    trees: [makeTree([])],
    config: { reminderSteps: 1, gateAfterSteps: 2 },
  });
  await empty.post(empty.tool('timeline_tree', 'tt'), {
    tree: makeTree([]),
  });
  await empty.post(empty.tool('bash', 'c1'));
  await empty.post(empty.tool('bash', 'c2'));
  assert.equal((await empty.gate('bash')).kind, 'deny');
  assert.match(await empty.prompt(), /Progress gate active/);
  await empty.post(empty.tool('timeline_tasks', 't1'), {
    value: { receipt: receipt({ before: 0, after: 0, tasks: [{ id: 'a', status: 'pending' }] }) },
  });
  assert.equal((await empty.gate('bash')).kind, 'allow', '空树写入全部 pending 叶子即算建立计划');
  assert.equal(await empty.prompt(), '');
});

test('PTC 中嵌套的 timeline_tasks 也会更新进度并清掉提醒', async () => {
  const fixture = setup({ trees: [makeTree([task('a', 'pending')])], config: { reminderSteps: 2 } });
  await fixture.post(fixture.tool('bash', 'b1'));
  await fixture.post(fixture.tool('bash', 'b2'));
  assert.match(await fixture.prompt(), /Timeline checkpoint/);
  const nested = fixture.tool('timeline_tasks', 'n1', {
    parent: {},
    arguments: { tasks: [{ id: 'a', status: 'done' }] },
  });
  await fixture.post(nested, {
    value: { receipt: receipt({ before: 0, after: 1, tasks: [{ id: 'a', status: 'done' }] }) },
  });
  assert.equal(await fixture.prompt(), '');
  await fixture.post(fixture.tool('bash', 'b3'));
  await fixture.post(fixture.tool('bash', 'b4'));
  assert.match(await fixture.prompt(), /Timeline checkpoint/, '嵌套进展后必须重新累计两格');
});

test('PTC 嵌套工作工具逐个计数，外层 run_code 不重复计数，嵌套进展会清零', async () => {
  const fixture = setup({
    trees: [makeTree([task('a', 'pending')])],
    config: { reminderSteps: 2, gateAfterSteps: 4 },
  });
  const outer = (token) => fixture.tool('run_code', `outer-${token}`, { token });
  const nested = (name, id, token) => fixture.tool(name, id, { parent: { token } });

  await fixture.post(nested('bash', 'c1', 'p1'));
  await fixture.post(nested('bash', 'c2', 'p1'));
  assert.match(await fixture.prompt(), /Timeline checkpoint/);
  await fixture.post(outer('p1'));
  assert.equal((await fixture.gate('bash')).kind, 'allow', '外层 run_code 不能重复计数');

  await fixture.post(nested('bash', 'c3', 'p2'));
  await fixture.post(nested('bash', 'c4', 'p2'));
  assert.equal((await fixture.gate('bash')).kind, 'deny', '嵌套工作工具与 raw 工具同样累计到门禁');
  assert.match(await fixture.prompt(), /Progress gate active/);
  assert.equal((await fixture.pre(nested('bash', 'probe', 'p2'))).kind, 'deny');
  assert.equal((await fixture.pre(nested('timeline_tasks', 'probe-t', 'p2'))).kind, 'allow');
  assert.equal((await fixture.pre(outer('p2'))).kind, 'allow');

  await fixture.post(nested('timeline_tasks', 't1', 'p3'), {
    value: { receipt: receipt({ before: 0, after: 0.5, tasks: [{ id: 'a', status: 'active' }] }) },
  });
  await fixture.post(outer('p3'));
  assert.equal((await fixture.gate('bash')).kind, 'allow', '嵌套进展解除门禁');
  assert.equal(await fixture.prompt(), '');

  await fixture.post(outer('p4'));
  await fixture.post(outer('p5'));
  assert.match(await fixture.prompt(), /Timeline checkpoint/, '纯 run_code 仍按一次工作工具计数');
});

test('进度工具不可见或工具列表不可读时不会进入死锁门禁；上游拒绝决定保持不变', async () => {
  const hidden = setup({
    trees: [makeTree([task('a', 'active')])],
    visibleTools: ['bash'],
    config: { reminderSteps: 2, gateAfterSteps: 4 },
  });
  for (let index = 1; index <= 4; index += 1) await hidden.post(hidden.tool('bash', `c${index}`));
  assert.equal((await hidden.gate('bash')).kind, 'allow');
  assert.equal(hidden.restrictions.length, 0);
  const text = await hidden.prompt();
  assert.match(text, /Timeline checkpoint/);
  assert.doesNotMatch(text, /Progress gate active/);

  const noList = setup({
    trees: [makeTree([task('a', 'active')])],
    getAllThrows: true,
    config: { reminderSteps: 2, gateAfterSteps: 4 },
  });
  for (let index = 1; index <= 4; index += 1) await noList.post(noList.tool('bash', `c${index}`));
  assert.equal((await noList.gate('bash')).kind, 'allow');
  assert.equal(noList.restrictions.length, 0);

  const upstream = setup({
    trees: [makeTree([task('a', 'active')])],
    config: { reminderSteps: 2, gateAfterSteps: 4 },
  });
  for (let index = 1; index <= 4; index += 1) await upstream.post(upstream.tool('bash', `c${index}`));
  const policy = { kind: 'deny', reason: 'existing policy' };
  assert.deepEqual(await upstream.pre(upstream.tool('bash', 'policy'), policy), policy);
  assert.equal((await upstream.gate('bash')).kind, 'deny');
});

test('只跟踪活动树：切到新树后不再追着旧的未完成树提醒', async () => {
  const fixture = setup({
    activeTreeId: 'tree-2',
    trees: [
      makeTree([task('old', 'active')], 'tree-1', '旧树'),
      makeTree([task('new', 'done')], 'tree-2', '新树'),
    ],
  });
  await fixture.post(fixture.tool('bash', 'c1'));
  await fixture.post(fixture.tool('bash', 'c2'));
  assert.equal(await fixture.prompt(), '');
  assert.equal((await fixture.gate('bash')).kind, 'allow');
});

test('Timeline 关闭时 todo 提醒、超期拒绝与完成状态生效', async () => {
  const fixture = setup({ timeline: false, config: { reminderSteps: 2, gateAfterSteps: 6 } });
  const todos = [
    { content: '设计', status: 'in_progress' },
    { content: '实现', status: 'pending' },
  ];
  await fixture.post(fixture.tool('todo_write', 'w0'), { value: { todos } });
  const reminders = [];
  for (let index = 1; index <= 6; index += 1) {
    await fixture.post(fixture.tool('bash', `c${index}`));
    reminders.push(await fixture.prompt());
  }
  assert.match(reminders[1], /Todo checkpoint/);
  assert.equal(reminders[0], '');
  assert.match(reminders[5], /repeated this turn/);
  assert.match(reminders[5], /Progress gate active/);
  assert.equal((await fixture.gate('bash')).kind, 'deny');
  assert.equal((await fixture.gate('todo_write')).kind, 'allow');
  assert.equal(fixture.restrictions.length, 0);

  const updated = [
    { content: '设计', status: 'completed' },
    { content: '实现', status: 'in_progress' },
  ];
  await fixture.post(fixture.tool('todo_write', 'w1'), { value: { todos: updated } });
  assert.equal((await fixture.gate('bash')).kind, 'allow');
  assert.equal(await fixture.prompt(), '');

  const done = [
    { content: '设计', status: 'completed' },
    { content: '实现', status: 'completed' },
  ];
  await fixture.post(fixture.tool('todo_write', 'w2'), { value: { todos: done } });
  await fixture.post(fixture.tool('bash', 'c9'));
  await fixture.post(fixture.tool('bash', 'c10'));
  assert.equal(await fixture.prompt(), '', '全部完成后不再提醒');
});

test('Timeline 开启时 todo_write 不替代 timeline_tasks 进度', async () => {
  const fixture = setup({ trees: [makeTree([task('a', 'pending')])], config: { reminderSteps: 2 } });
  await fixture.post(fixture.tool('bash', 'c1'));
  await fixture.post(fixture.tool('todo_write', 'w1'), {
    value: { todos: [{ content: '替代不了时间线', status: 'in_progress' }] },
  });
  assert.equal(await fixture.prompt(), '');
  await fixture.post(fixture.tool('bash', 'c2'));
  assert.match(await fixture.prompt(), /Timeline checkpoint/);
});

test('报告等旁路请求不消费提醒；提醒只追加到本次主请求的 system 消息，不产生 user 消息', async () => {
  const fixture = setup({ trees: [makeTree([task('a', 'pending')])], config: { reminderSteps: 2 } });
  await fixture.post(fixture.tool('bash', 'c1'));
  await fixture.post(fixture.tool('bash', 'c2'));

  const bypass = await fixture.request({ purpose: 'timeline-report' });
  assert.equal(bypass.messages.length, 1, '旁路请求不得带上提醒');
  assert.equal(bypass.messages[0].content.length, 1, '旁路请求不改系统消息');
  assert.equal(bypass.messages[0].content[0].text, 'base');

  const outbound = await fixture.request();
  assert.equal(outbound.messages.length, 1, '不追加任何 user 或 assistant 消息');
  assert.equal(outbound.messages[0].role, 'system');
  assert.equal(outbound.messages[0].content.length, 2, '提醒只作为 system 消息的额外 text 块');
  assert.equal(outbound.messages[0].content[0].text, 'base');
  assert.match(outbound.messages[0].content[1].text, /^Timeline checkpoint/);
  assert.equal(outbound.messages.some((message) => message.role === 'user'), false);

  const next = await fixture.request();
  assert.equal(next.messages.length, 1, '提醒只投递一次且不落库');
  assert.equal(next.messages[0].content.length, 1);
});

test('轮末只记录、不 steer、不写树；下一轮提醒遗留叶子一次', async () => {
  const fixture = setup({ trees: [makeTree([task('a')])] });
  assert.deepEqual([...fixture.handlers.keys()].sort(), [
    'agent/disposed', 'agent/turn-stopping', 'session/event', 'tools/post-execute', 'tools/pre-execute',
  ]);
  assert.equal(fixture.handlerOptions.get('tools/post-execute:0')?.global, true);
  assert.equal(fixture.handlerOptions.get('tools/pre-execute:0')?.global, true);
  assert.equal(fixture.handlers.has('agent/pre-step'), false);
  assert.equal(fixture.handlers.has('tools/execute'), false);
  fixture.stop(1);
  assert.deepEqual(fixture.steers, []);
  fixture.start(2);
  assert.match(await fixture.prompt(), /Last turn ended with active leaves: `a` \(A\)/);
  assert.equal(await fixture.prompt(), '', '同一个遗留项不该重复提醒');
});

test('门禁在轮末、下一轮开始、agent/disposed 与插件卸载时都会解除', async () => {
  const fixture = setup({
    trees: [makeTree([task('a', 'active')])],
    config: { reminderSteps: 2, gateAfterSteps: 4 },
  });
  let calls = 0;
  const triggerGate = async () => {
    for (let index = 1; index <= 4; index += 1) {
      calls += 1;
      await fixture.post(fixture.tool('bash', `g${calls}`));
    }
    assert.equal((await fixture.gate('bash')).kind, 'deny');
    assert.equal(fixture.restrictions.length, 0);
  };

  await triggerGate();
  fixture.stop(1);
  assert.equal((await fixture.gate('bash')).kind, 'allow', '轮末解除');

  await triggerGate();
  fixture.start(2);
  assert.equal((await fixture.gate('bash')).kind, 'allow', '新 turn 解除');

  await triggerGate();
  fixture.disposeAgent();
  assert.equal((await fixture.gate('bash')).kind, 'allow', 'agent/disposed 解除');

  await triggerGate();
  fixture.cleanup();
  assert.equal((await fixture.gate('bash')).kind, 'allow', '插件卸载解除');
});

test('连续沉默批次只给一次短提示，超时沉默给一次长提示', async () => {
  const fixture = setup();
  fixture.start(1);
  fixture.assistant(1, 1, [call('c1')]);
  assert.equal(await fixture.prompt(), '', '一个沉默批次还不够');
  fixture.assistant(1, 2, [call('c2')]);
  assert.match(await fixture.prompt(), /without a visible update/);
  assert.equal(await fixture.prompt(), '', '短提示只出现一次');

  fixture.assistant(1, 3, [{ type: 'text', text: 'Working on it.' }, call('c3')]);
  fixture.tick(61_000);
  fixture.assistant(1, 4, [call('c4')]);
  assert.match(await fixture.prompt(), /This turn has gone 1m1s without a visible progress update/);
  assert.equal(await fixture.prompt(), '');
});

test('长提醒之间至少隔一个 commentaryMs', async () => {
  const fixture = setup();
  fixture.start(1);
  fixture.assistant(1, 1, [call('c1')]);
  fixture.assistant(1, 2, [call('c2')]);
  await fixture.prompt();
  fixture.tick(61_000);
  fixture.assistant(1, 3, [call('c3')]);
  assert.match(await fixture.prompt(), /This turn has gone 1m1s without a visible progress update/);
  fixture.tick(5_000);
  fixture.assistant(1, 4, [call('c4')]);
  assert.equal(await fixture.prompt(), '', '60 秒内不再重复长提醒');
  fixture.tick(61_000);
  fixture.assistant(1, 5, [call('c5')]);
  assert.match(await fixture.prompt(), /This turn has gone 2m7s without a visible progress update/);
});

test('同一个工具只计一次，reminderSteps: 2 需要两个工具', async () => {
  const fixture = setup({ trees: [makeTree([task('a', 'pending')])], config: { reminderSteps: 2 } });
  fixture.start(1);
  fixture.assistant(1, 1, [call('c1')]);
  await fixture.post(fixture.tool('bash', 'c1'));
  assert.equal(await fixture.prompt(), '', '批次和工具结果不能各算一次');
  fixture.assistant(1, 2, [call('c2')]);
  await fixture.post(fixture.tool('bash', 'c2'));
  assert.match(await fixture.prompt(), /Timeline checkpoint/);
});

test('重投影的陈旧 turn-start timeline:state 快照会被实时 active tree 纠正', async () => {
  const fixture = setup({
    activeTreeId: 'tree-2',
    trees: [makeTree([task('a', 'active', 'Leaf A')], 'tree-2', 'New Tree')],
  });
  fixture.start(1);
  const snapshot = {
    selectedTree: 'tree-1',
    trees: [{ id: 'tree-1', title: 'Old Tree', status: 'done', tasks: [] }],
  };
  const runtime = {
    role: 'user',
    content: [{ type: 'text', text: 'The following information describes your current session.' }],
    source: {
      kind: 'runtime-context',
      form: 'snapshot',
      sections: [{
        name: 'timeline:state',
        text: `Current Timeline plan (turn-start state, not a new request): ${JSON.stringify(snapshot)}\nAddress open discussions.`,
      }],
    },
  };
  const system = { role: 'system', content: [{ type: 'text', text: 'base' }] };
  const outbound = await fixture.request({ messages: [system, runtime] });
  const systemOut = outbound.messages.find((message) => message.role === 'system');
  const extra = systemOut.content.slice(1).map((part) => part.text).join('\n');
  assert.match(extra, /Live Timeline state/);
  assert.match(extra, /tree-2/);
  assert.match(extra, /New Tree/);
  assert.equal(outbound.messages.length, 2);
  assert.equal(outbound.messages[1], runtime);
  assert.equal(runtime.source.sections[0].text.includes('Live Timeline state'), false);

  const live = {
    selectedTree: 'tree-2',
    trees: [{
      id: 'tree-2',
      title: 'New Tree',
      status: 'active',
      unfinished: 1,
      tasks: [{ id: 'a', status: 'active' }],
    }],
  };
  const fresh = {
    ...runtime,
    source: {
      ...runtime.source,
      sections: [{
        name: 'timeline:state',
        text: `Current Timeline plan (turn-start state, not a new request): ${JSON.stringify(live)}`,
      }],
    },
  };
  const clean = await fixture.request({ messages: [system, fresh] });
  assert.equal(
    clean.messages.find((message) => message.role === 'system').content.length,
    1,
    '匹配实时状态时不追加纠正',
  );
});
