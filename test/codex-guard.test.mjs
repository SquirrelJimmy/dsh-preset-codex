import assert from 'node:assert/strict';
import test from 'node:test';

import { apply } from '../plugins/codex-guard.js';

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

function setup({ trees = [], activeTreeId = 'tree-1', config = {} } = {}) {
  const view = { activeTreeId, trees };
  const handlers = new Map();
  const captured = [];
  const steers = [];
  let clock = 0;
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
    timeline: { stateOf: () => ({ view }) },
    llm,
    on: (event, handler) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
    },
    logger: { warn() {} },
  };
  apply(ctx, { ...config, now: () => clock });
  const agent = {
    session: { id: 'session-1' },
    steer: (message) => steers.push(message),
  };
  const session = (event) => {
    for (const handler of handlers.get('session/event') ?? []) handler(agent.session, event);
  };
  const result = (exec, outcome = {}) => {
    for (const handler of handlers.get('tools/result') ?? []) handler(exec, outcome);
  };
  const post = async (exec, outcome = {}) => {
    for (const handler of handlers.get('tools/post-execute') ?? []) {
      await handler(exec, outcome, async () => ({ kind: 'accept' }));
    }
  };
  const stop = (turn) => {
    for (const handler of handlers.get('agent/turn-stopping') ?? []) handler({ agent, turn });
  };
  const promptWith = async (extra = {}) => {
    captured.length = 0;
    const prepared = await llm.prepareCall({}, undefined, undefined);
    for await (const _ of prepared.stream({
      sessionId: agent.session.id,
      ...extra,
      messages: [{ role: 'system', content: [{ type: 'text', text: 'base' }] }],
    })) {
      // drain
    }
    const system = captured[0]?.messages?.find((message) => message.role === 'system');
    if (!system) return '';
    return system.content
      .filter((part) => part.text !== 'base')
      .map((part) => part.text)
      .join('\n\n');
  };
  const prompt = () => promptWith();
  return {
    view, handlers, captured, steers, agent,
    session, result, post, stop, prompt, promptWith,
    tick: (ms) => { clock += ms; },
    start: (turn) => session({ type: 'turn/start', time: clock, data: { turn } }),
    assistant: (turn, step, content) => session({
      type: 'assistant/message',
      time: clock,
      data: { turn, step, message: { content } },
    }),
    tool: (name, id = 'call-1') => ({ name, callId: id, agent, parent: undefined }),
  };
}

const call = (id, name = 'bash') => ({ type: 'tool-call', id, name });

test('全 pending 的树也会在第二个非 Timeline 工具后提醒（不再冻结）', async () => {
  const fixture = setup({ trees: [{ id: 'tree-1', title: 'T', description: '', tasks: [task('a', 'pending')], createdAt: 0 }] });
  await fixture.post(fixture.tool('bash', 'c1'));
  assert.equal(await fixture.prompt(), '', '第一步不该提醒');
  await fixture.post(fixture.tool('bash', 'c2'));
  const text = await fixture.prompt();
  assert.match(text, /Timeline checkpoint/);
  assert.match(text, /`a` \(A\)/);
  assert.equal(await fixture.prompt(), '', '提醒只出现一次');
});

test('空树立即提醒，timeline_tasks 之后清掉', async () => {
  const fixture = setup({ trees: [{ id: 'tree-1', title: 'T', description: '', tasks: [], createdAt: 0 }] });
  await fixture.post(fixture.tool('timeline_tree'), { tree: { id: 'tree-1', tasks: [] } });
  assert.match(await fixture.prompt(), /Timeline tree is empty/);
  await fixture.post(fixture.tool('timeline_tasks'), {});
  assert.equal(await fixture.prompt(), '');
});

test('提醒点名未完成叶子，并要求一次只关一条', async () => {
  const fixture = setup({
    trees: [{ id: 'tree-1', title: 'T', description: '', tasks: [task('a'), task('b', 'pending')], createdAt: 0 }],
  });
  await fixture.post(fixture.tool('bash', 'c1'));
  await fixture.post(fixture.tool('bash', 'c2'));
  const text = await fixture.prompt();
  assert.match(text, /`a` \(A\), `b` \(B\)/);
  assert.match(text, /Close one leaf per `timeline_tasks` call/);
  assert.match(text, /do not retry it|a note alone does not move/);
});

test('轮末只记录，不 steer、不写树、不发消息', () => {
  const fixture = setup({ trees: [{ id: 'tree-1', title: 'T', description: '', tasks: [task('a')], createdAt: 0 }] });
  fixture.stop(1);
  assert.deepEqual(fixture.steers, []);
  assert.equal(fixture.handlers.has('tools/pre-execute'), false);
  assert.equal(fixture.handlers.has('agent/pre-step'), false);
  assert.equal(fixture.handlers.has('tools/execute'), false);
});

test('下一轮第一步提醒遗留叶子，只提醒一次', async () => {
  const fixture = setup({ trees: [{ id: 'tree-1', title: 'T', description: '', tasks: [task('a')], createdAt: 0 }] });
  fixture.stop(1);
  fixture.start(2);
  assert.match(await fixture.prompt(), /Last turn ended with active leaves: `a` \(A\)/);
  assert.equal(await fixture.prompt(), '', '同一个遗留项不该重复提醒');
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

test('只注册四个提示钩子，没有消息通道，系统提示只多一段', async () => {
  const fixture = setup({ trees: [{ id: 'tree-1', title: 'T', description: '', tasks: [task('a', 'pending')], createdAt: 0 }] });
  assert.deepEqual(
    [...fixture.handlers.keys()].sort(),
    ['agent/turn-stopping', 'session/event', 'tools/post-execute'],
  );
  await fixture.post(fixture.tool('bash', 'c1'));
  await fixture.post(fixture.tool('bash', 'c2'));
  await fixture.prompt();
  const request = fixture.captured[0];
  assert.equal(request.messages.length, 1, '不得新增消息');
  assert.equal(request.messages[0].content.length, 2, '只在系统提示后追加一段');
  assert.equal(request.messages[0].content[0].text, 'base');
  assert.equal(fixture.steers.length, 0);
});

test('报告等旁路请求不消费待发提醒', async () => {
  const fixture = setup({ trees: [{ id: 'tree-1', title: 'T', description: '', tasks: [task('a', 'pending')], createdAt: 0 }] });
  await fixture.post(fixture.tool('bash', 'c1'));
  await fixture.post(fixture.tool('bash', 'c2'));
  assert.equal(await fixture.promptWith({ purpose: 'timeline-report' }), '', '旁路请求不该拿到提醒');
  assert.match(await fixture.prompt(), /Timeline checkpoint/, '主请求仍应拿到');
});

test('同一个工具只计一次，reminderSteps: 2 需要两个工具', async () => {
  const fixture = setup({ trees: [{ id: 'tree-1', title: 'T', description: '', tasks: [task('a', 'pending')], createdAt: 0 }] });
  fixture.start(1);
  fixture.assistant(1, 1, [call('c1')]);
  await fixture.post(fixture.tool('bash', 'c1'));
  assert.equal(await fixture.prompt(), '', '批次和工具结果不能各算一次');
  fixture.assistant(1, 2, [call('c2')]);
  await fixture.post(fixture.tool('bash', 'c2'));
  assert.match(await fixture.prompt(), /Timeline checkpoint/);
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

test('timeline_tasks 失败时保留提醒，成功后才清掉', async () => {
  const fixture = setup({ trees: [{ id: 'tree-1', title: 'T', description: '', tasks: [], createdAt: 0 }] });
  await fixture.post(fixture.tool('timeline_tree'), { tree: { id: 'tree-1', tasks: [] } });
  assert.match(await fixture.prompt(), /Timeline tree is empty/);
  await fixture.post(fixture.tool('timeline_tasks'), { isError: true });
  assert.match(await fixture.prompt(), /Timeline tree is empty/, '失败的调用不能清状态');
  await fixture.post(fixture.tool('timeline_tasks'), {});
  assert.equal(await fixture.prompt(), '');
});
