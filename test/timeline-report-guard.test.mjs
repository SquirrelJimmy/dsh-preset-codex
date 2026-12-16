import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  apply,
  filterTimelineReports,
  replayTimelineHistory,
  resolveTimelineBudget,
  truncateTimelineRequest,
} from '../plugins/timeline-report-guard.js';

const settings = {
  contextWindow: 600,
  budgetRatio: 0.5,
  reserveTokens: 0,
  charsPerToken: 1,
  maxChars: 1_000,
};

const text = (role, value, extra = {}) => ({
  role,
  content: [{ type: 'text', text: value }],
  ...extra,
});

const timelineEvent = (type, seq, data = {}, extra = {}) => ({
  type: `plugin:timeline/${type}`,
  seq,
  time: seq,
  ignorable: true,
  data: { version: 1, sessionId: 's1', ...data },
  ...extra,
});

const treeEvent = (seq, treeId = 'tree-a', extra = {}) => timelineEvent('tree', seq, {
  callId: `call-${seq}`,
  tree: { id: treeId, createdAt: seq, updatedAt: seq, tasks: [] },
  ...extra,
});

const reportEvent = (seq, reportId, extra = {}) => timelineEvent('report', seq, {
  report: {
    id: reportId,
    level: 0,
    start: seq,
    end: seq,
    policy: 'checkpoint',
    children: [],
    source: 'model',
    toolCount: 0,
    covered: 0,
    contextSeq: seq,
    summary: reportId,
  },
  ...extra,
});

const report = (id) => ({ id, level: 0, start: 0, end: 1, summary: id });

const stateWithReports = (reports, overrides = {}) => ({
  sessionId: 's1',
  inherited: 0,
  view: { activeTreeId: 'tree-b', trees: [], annotations: [], reports, error: null },
  ...overrides,
});

test('under budget returns the original request object', () => {
  const request = {
    purpose: 'timeline-report',
    messages: [text('system', 'sys'), text('user', 'short')],
  };
  assert.equal(truncateTimelineRequest(request, { settings }), request);
});

test('over budget keeps system messages and the newest complete turn', () => {
  const request = {
    purpose: 'timeline-report',
    messages: [
      text('system', 'sys'),
      text('user', 'old user'),
      text('assistant', 'old assistant'),
      text('user', 'new user'),
      text('assistant', 'new assistant'),
    ],
  };
  const result = truncateTimelineRequest(request, { settings });

  assert.equal(result.messages[0].role, 'system');
  assert.equal(result.messages[1].role, 'user');
  assert.match(result.messages[1].content[0].text, /2 earlier message\(s\) omitted/);
  assert.deepEqual(
    result.messages.slice(2).map((message) => message.content[0].text),
    ['new user', 'new assistant'],
  );
});

test('a tool call and its result stay in the same kept turn', () => {
  const call = text('assistant', 'call', {
    tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read', arguments: '{}' } }],
  });
  const resultMessage = text('tool', 'result', { tool_call_id: 'call-1' });
  const request = {
    purpose: 'timeline-report',
    messages: [
      text('system', 'sys'),
      text('user', 'old user'),
      call,
      resultMessage,
      text('user', 'new user'),
      text('assistant', 'new assistant'),
    ],
  };
  const result = truncateTimelineRequest(request, { settings });
  const kept = result.messages.slice(2);

  assert.deepEqual(kept.map((message) => message.role), ['user', 'assistant']);
  assert.equal(kept[0].content[0].text, 'new user');
  assert.ok(!JSON.stringify(result).includes('call-1'));
});

test('budget follows the model context window', () => {
  const small = resolveTimelineBudget(
    { contextWindow: 128_000 },
    { budgetRatio: 0.8, reserveTokens: 32_768, charsPerToken: 3.5 },
  );
  const large = resolveTimelineBudget(
    { contextWindow: 1_000_000 },
    { budgetRatio: 0.8, reserveTokens: 32_768, charsPerToken: 3.5 },
  );

  assert.ok(small.charBudget > 0);
  assert.ok(large.charBudget > small.charBudget);
  assert.equal(large.inputTokens, 767_232);
});

test('system-only overflow still returns a bounded notice instead of throwing', () => {
  const request = {
    purpose: 'timeline-report',
    messages: [
      text('system', 's'.repeat(2_000)),
      text('user', 'new user'),
    ],
  };
  const result = truncateTimelineRequest(request, { settings });

  assert.equal(result.messages.length, 2);
  assert.equal(result.messages[0].role, 'system');
  assert.match(result.messages[1].content[0].text, /1 earlier message\(s\) omitted/);
});

test('charsPerToken can be lowered for CJK-heavy sessions', () => {
  const wide = resolveTimelineBudget(
    { contextWindow: 1_000_000 },
    { budgetRatio: 0.8, reserveTokens: 32_768, charsPerToken: 3.5 },
  );
  const narrow = resolveTimelineBudget(
    { contextWindow: 1_000_000 },
    { budgetRatio: 0.8, reserveTokens: 32_768, charsPerToken: 1.5 },
  );

  assert.ok(narrow.charBudget < wide.charBudget);
});

test('apply only wraps timeline-report streams and can be disabled', async () => {
  const makeLlm = () => ({
    prepareCall: async () => ({
      context: { contextWindow: 600 },
      stream: (options) => options,
    }),
  });

  const enabled = makeLlm();
  apply({ get: () => enabled }, settings);
  const prepared = await enabled.prepareCall({}, undefined, () => ({}));
  const timeline = prepared.stream({
    purpose: 'timeline-report',
    messages: [
      text('system', 'sys'),
      text('user', 'old user'),
      text('assistant', 'old assistant'),
      text('user', 'new user'),
      text('assistant', 'new assistant'),
    ],
  });
  assert.ok(timeline.messages.length < 5);
  assert.match(timeline.messages[1].content[0].text, /earlier message\(s\) omitted/);

  const normal = { purpose: undefined, messages: [text('user', 'hello')] };
  assert.equal(prepared.stream(normal), normal);
  const firstPrepareCall = enabled.prepareCall;
  apply({ get: () => enabled }, settings);
  assert.equal(enabled.prepareCall, firstPrepareCall);

  const disabled = makeLlm();
  apply({ get: () => disabled }, { ...settings, enabled: false });
  const untouched = await disabled.prepareCall({}, undefined, () => ({}));
  const request = { purpose: 'timeline-report', messages: [text('user', 'hello')] };
  assert.equal(untouched.stream(request), request);
});

test('budget follows prepared.context, the field a real PreparedLlmCall has', async () => {
  const llm = {
    prepareCall: async () => ({
      // Both a stray model field and the settings fallback are large; only the
      // prepared route context (600) can make this request overflow.
      model: { contextWindow: 1_000_000 },
      context: { contextWindow: 600 },
      stream: (options) => options,
    }),
  };
  apply({ get: () => llm }, { ...settings, contextWindow: 1_000_000 });
  const prepared = await llm.prepareCall({}, undefined, () => ({}));
  const timeline = prepared.stream({
    purpose: 'timeline-report',
    messages: [
      text('system', 'sys'),
      text('user', 'old user'),
      text('assistant', 'old assistant'),
      text('user', 'new user'),
      text('assistant', 'new assistant'),
    ],
  });
  assert.ok(timeline.messages.length < 5, '600-token window must truncate, not fall back to 1M');
});

test('两个 Context 各自走自己的 prepareCall', async () => {
  const proto = {};
  const make = (tag) => Object.assign(Object.create(proto), {
    tag,
    prepareCall: async function () {
      return { tag: this.tag, context: { contextWindow: 600 }, stream: (options) => options };
    },
  });
  const first = make('first');
  const second = make('second');
  apply({ get: () => first }, settings);
  apply({ get: () => second }, settings);
  const prepared = await second.prepareCall({}, undefined, () => ({}));
  assert.equal(prepared.tag, 'second', 'second Context must not run the first instance');
});

test('report history only keeps reports generated since the active tree activated', () => {
  const events = [
    treeEvent(10, 'tree-a'),
    reportEvent(20, 'r1'),
    treeEvent(30, 'tree-b'),
    reportEvent(40, 'r2'),
    // A task update re-emits the active tree but must not move the boundary.
    treeEvent(50, 'tree-b'),
    reportEvent(60, 'r3'),
  ];
  const state = stateWithReports([report('r1'), report('r2'), report('r3')]);
  const history = replayTimelineHistory(events, { sessionId: 's1', inherited: 0 });
  const filtered = filterTimelineReports(state, history);

  assert.deepEqual(filtered.view.reports.map((item) => item.id), ['r2', 'r3']);
  assert.equal(filtered.view.activeTreeId, 'tree-b');
});

test('selecting the same tree keeps its reports; selecting another tree starts a new boundary', () => {
  const sameTree = [
    treeEvent(10, 'tree-a'),
    reportEvent(20, 'r1'),
    timelineEvent('select', 30, { callId: 'call-30', treeId: 'tree-a' }),
    reportEvent(40, 'r2'),
  ];
  const kept = filterTimelineReports(
    stateWithReports([report('r1'), report('r2')], {
      view: { activeTreeId: 'tree-a', trees: [], annotations: [], reports: [report('r1'), report('r2')], error: null },
    }),
    replayTimelineHistory(sameTree, { sessionId: 's1' }),
  );
  assert.deepEqual(kept.view.reports.map((item) => item.id), ['r1', 'r2']);

  const switched = [
    treeEvent(10, 'tree-a'),
    reportEvent(20, 'r1'),
    treeEvent(30, 'tree-b'),
    reportEvent(40, 'r2'),
    timelineEvent('select', 50, { callId: 'call-50', treeId: 'tree-a' }),
    reportEvent(60, 'r3'),
  ];
  const switchedState = stateWithReports([report('r1'), report('r2'), report('r3')], {
    view: { activeTreeId: 'tree-a', trees: [], annotations: [], reports: [report('r1'), report('r2'), report('r3')], error: null },
  });
  const filtered = filterTimelineReports(switchedState, replayTimelineHistory(switched, { sessionId: 's1' }));
  assert.deepEqual(filtered.view.reports.map((item) => item.id), ['r3']);
});

test('removing the active tree falls back in array order and advances the boundary', () => {
  const events = [
    treeEvent(10, 'tree-a'),
    reportEvent(20, 'r1'),
    treeEvent(30, 'tree-b'),
    reportEvent(40, 'r2'),
    timelineEvent('remove', 50, { treeId: 'tree-b' }),
    reportEvent(60, 'r3'),
  ];
  const state = stateWithReports([report('r1'), report('r2'), report('r3')], {
    view: { activeTreeId: 'tree-a', trees: [], annotations: [], reports: [report('r1'), report('r2'), report('r3')], error: null },
  });
  const filtered = filterTimelineReports(state, replayTimelineHistory(events, { sessionId: 's1' }));
  assert.deepEqual(filtered.view.reports.map((item) => item.id), ['r3']);

  const empty = [
    treeEvent(10, 'tree-a'),
    reportEvent(20, 'r1'),
    timelineEvent('remove', 30, { treeId: 'tree-a' }),
  ];
  const cleared = filterTimelineReports(
    stateWithReports([report('r1')], {
      view: { activeTreeId: null, trees: [], annotations: [], reports: [report('r1')], error: null },
    }),
    replayTimelineHistory(empty, { sessionId: 's1' }),
  );
  assert.deepEqual(cleared.view.reports, []);
});

test('removing a non-active tree does not move the activation boundary', () => {
  const events = [
    treeEvent(10, 'tree-a'),
    treeEvent(20, 'tree-b'),
    timelineEvent('select', 30, { callId: 'call-30', treeId: 'tree-a' }),
    reportEvent(40, 'r1'),
    timelineEvent('remove', 50, { treeId: 'tree-b' }),
    reportEvent(60, 'r2'),
  ];
  const state = stateWithReports([report('r1'), report('r2')], {
    view: { activeTreeId: 'tree-a', trees: [], annotations: [], reports: [report('r1'), report('r2')], error: null },
  });
  const filtered = filterTimelineReports(state, replayTimelineHistory(events, { sessionId: 's1' }));
  assert.deepEqual(filtered.view.reports.map((item) => item.id), ['r1', 'r2']);
});

test('inherited tree records activate while inherited reports stay ignored', () => {
  const events = [
    treeEvent(10, 'tree-a', { sessionId: 's1' }),
    reportEvent(20, 'r1', { sessionId: 's1' }),
    reportEvent(110, 'r2', { sessionId: 's2' }),
  ];
  const state = stateWithReports([report('r1'), report('r2')], {
    sessionId: 's2',
    inherited: 100,
    view: { activeTreeId: 'tree-a', trees: [], annotations: [], reports: [report('r1'), report('r2')], error: null },
  });
  const filtered = filterTimelineReports(state, replayTimelineHistory(events, { sessionId: 's2', inherited: 100 }));
  assert.deepEqual(filtered.view.reports.map((item) => item.id), ['r2']);
});

test('a prepared import activates the imported tree only when import-ready arrives', () => {
  const events = [
    treeEvent(10, 'tree-a'),
    reportEvent(20, 'r1'),
    timelineEvent('import', 30, {
      callId: 'import-1',
      tree: { id: 'tree-b', createdAt: 30, updatedAt: 30, tasks: [] },
      annotations: [],
      prepared: true,
    }),
    reportEvent(40, 'r2'),
    timelineEvent('import-ready', 50, { callId: 'import-1' }),
    reportEvent(60, 'r3'),
  ];
  const state = stateWithReports([report('r1'), report('r2'), report('r3')], {
    view: { activeTreeId: 'tree-b', trees: [], annotations: [], reports: [report('r1'), report('r2'), report('r3')], error: null },
  });
  const filtered = filterTimelineReports(state, replayTimelineHistory(events, { sessionId: 's1' }));
  assert.deepEqual(filtered.view.reports.map((item) => item.id), ['r3']);
});

test('apply wraps timeline.stateOf and incrementally follows appended session events', () => {
  const events = [treeEvent(10, 'tree-a'), reportEvent(20, 'r1')];
  const session = { snapshotEvents: () => events };
  const state = stateWithReports([report('r1')], {
    view: { activeTreeId: 'tree-a', trees: [], annotations: [], reports: [report('r1')], error: null },
  });
  const timeline = { stateOf: () => state };
  apply({ get: (name) => (name === 'timeline' ? timeline : null) }, settings);

  assert.deepEqual(timeline.stateOf(session).view.reports.map((item) => item.id), ['r1']);

  events.push(treeEvent(30, 'tree-b'), reportEvent(40, 'r2'));
  state.view = {
    activeTreeId: 'tree-b',
    trees: [],
    annotations: [],
    reports: [report('r1'), report('r2')],
    error: null,
  };
  assert.deepEqual(timeline.stateOf(session).view.reports.map((item) => item.id), ['r2']);

  const patched = timeline.stateOf;
  apply({ get: (name) => (name === 'timeline' ? timeline : null) }, settings);
  assert.equal(timeline.stateOf, patched);
});

test('apply injects both llm and timeline when services are not ready yet', () => {
  const injected = [];
  const ctx = {
    get: () => undefined,
    inject: (deps, callback) => injected.push({ deps, callback }),
  };
  apply(ctx, settings);
  assert.deepEqual(injected.map((item) => item.deps), [['llm'], ['timeline']]);

  const events = [treeEvent(10, 'tree-a'), reportEvent(20, 'r1')];
  const session = { snapshotEvents: () => events };
  const timeline = {
    stateOf: () => stateWithReports([report('r1')], {
      view: { activeTreeId: 'tree-a', trees: [], annotations: [], reports: [report('r1')], error: null },
    }),
  };
  injected.find((item) => item.deps[0] === 'timeline').callback({ timeline });
  assert.deepEqual(timeline.stateOf(session).view.reports.map((item) => item.id), ['r1']);
});
