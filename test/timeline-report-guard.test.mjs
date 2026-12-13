import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  apply,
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
