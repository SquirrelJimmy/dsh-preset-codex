/**
 * Keep Timeline's native report pipeline, but cap the side request it builds
 * from the main conversation. Timeline intentionally bypasses compression for
 * `timeline-report` requests, so a very large session can otherwise exceed the
 * model context before the request leaves the host.
 *
 * @remove-when `dsh-timeline` budgets the `timeline-report` side request from
 * the model context window, or shares the session compression budget. Upstream
 * signal: a `dsh-timeline` release/changelog entry for side-request overflow,
 * or source that no longer sends the full main conversation. Remove this
 * plugin row and file.
 */

export const name = 'timeline-report-guard';

export const inject = ['llm'];

const PATCHED = Symbol.for('dsh-plugin-compat.timeline-patched');
const PATCHED_OBJECTS = new WeakSet();

const DEFAULTS = {
  enabled: true,
  contextWindow: 1_000_000,
  budgetRatio: 0.8,
  reserveTokens: 32_768,
  charsPerToken: 1.5,
  maxChars: 2_500_000,
};

export function apply(ctx, config = {}) {
  const settings = { ...DEFAULTS, ...config };
  if (settings.enabled === false) return;

  const patch = (llm) => {
    if (!llm || typeof llm.prepareCall !== 'function') return false;
    const original = llm[Symbol.for('cordis.original')] ?? llm;
    if (original[PATCHED] || PATCHED_OBJECTS.has(original)) return true;

    // Keep the raw function and forward `this`: binding it to this one instance
    // would make every other Context run this instance's call path.
    const prepareCall = original.prepareCall;
    const patched = async function (callConfig, signal, configure) {
      const prepared = await prepareCall.call(this, callConfig, signal, configure);
      if (!prepared || typeof prepared.stream !== 'function') return prepared;
      const stream = prepared.stream.bind(prepared);
      const wrapped = Object.create(Object.getPrototypeOf(prepared));
      Object.assign(wrapped, prepared);
      return Object.assign(wrapped, {
        stream: (options) => (
          options && options.purpose === 'timeline-report' && Array.isArray(options.messages)
            // `PreparedLlmCall.context` is the route's LlmModelContext; the
            // prepared call itself has no `model` field.
            ? stream(truncateTimelineRequest(options, { route: prepared.context, settings }))
            : stream(options)
        ),
      });
    };

    let installed = false;
    for (const target of [original, Object.getPrototypeOf(original)]) {
      if (!target) continue;
      const descriptor = Object.getOwnPropertyDescriptor(target, 'prepareCall');
      if (!descriptor) continue;
      try {
        Object.defineProperty(target, 'prepareCall', { ...descriptor, value: patched });
        installed = true;
      } catch {
        // A frozen service keeps its original implementation.
      }
    }
    if (!installed) return false;
    PATCHED_OBJECTS.add(original);
    try {
      Object.defineProperty(original, PATCHED, { value: true, configurable: true });
    } catch {
      // The WeakSet above still prevents a second patch in this module.
    }
    return true;
  };

  let llm;
  try {
    llm = typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm;
  } catch {
    // The service may not be visible before its async host init.
  }
  if (patch(llm)) return;
  if (typeof ctx.inject === 'function') {
    ctx.inject(['llm'], (child) => patch(child.llm));
  }
}

export function truncateTimelineRequest(options, { route, settings = {} } = {}) {
  const messages = Array.isArray(options?.messages) ? options.messages : [];
  const limits = resolveTimelineBudget(route, settings);
  if (totalChars(messages) <= limits.charBudget) return options;

  const system = messages.filter((message) => message?.role === 'system');
  const rest = messages.filter((message) => message?.role !== 'system');
  const systemChars = totalChars(system);
  const firstUser = rest.findIndex((message) => message?.role === 'user');

  // Drop any leading assistant/tool remnants when truncating: a tool result
  // without its call is worse than no result at all.
  const turns = firstUser < 0 ? [] : splitTurns(rest.slice(firstUser));
  let used = systemChars;
  const kept = [];
  for (let index = turns.length - 1; index >= 0; index--) {
    const size = totalChars(turns[index]);
    if (used + size > limits.charBudget) break;
    kept.unshift(...turns[index]);
    used += size;
  }

  if (kept.length === rest.length) return options;

  const omitted = rest.length - kept.length;
  const notice = {
    role: 'user',
    content: [{
      type: 'text',
      text: `[timeline-report-guard] ${omitted} earlier message(s) omitted to fit the model context window. Report from the remaining record.`,
    }],
  };
  return { ...options, messages: [...system, notice, ...kept] };
}

export function resolveTimelineBudget(route, settings = {}) {
  const contextWindow = positive(route?.contextWindow, positive(settings.contextWindow, DEFAULTS.contextWindow));
  const ratio = clamp(number(settings.budgetRatio, DEFAULTS.budgetRatio), 0.1, 0.95);
  const reserveTokens = Math.max(0, number(settings.reserveTokens, DEFAULTS.reserveTokens));
  const charsPerToken = Math.max(1, number(settings.charsPerToken, DEFAULTS.charsPerToken));
  const maxChars = Math.max(1_000, number(settings.maxChars, DEFAULTS.maxChars));
  const inputTokens = Math.max(0, Math.floor(contextWindow * ratio) - reserveTokens);
  return {
    contextWindow,
    inputTokens,
    charBudget: Math.min(maxChars, Math.floor(inputTokens * charsPerToken)),
  };
}

function splitTurns(messages) {
  const turns = [];
  let current = [];
  for (const message of messages) {
    if (message?.role === 'user' && current.length > 0) {
      turns.push(current);
      current = [];
    }
    current.push(message);
  }
  if (current.length > 0) turns.push(current);
  return turns;
}

function totalChars(messages) {
  return messages.reduce((total, message) => total + approximateChars(message), 0);
}

function approximateChars(message) {
  try {
    return JSON.stringify(message).length;
  } catch {
    return 0;
  }
}

function number(value, fallback) {
  return Number.isFinite(value) ? value : fallback;
}

function positive(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
