/**
 * Keep Timeline's native report pipeline, but cap the side request it builds
 * from the main conversation. Timeline intentionally bypasses compression for
 * `timeline-report` requests, so a very large session can otherwise exceed the
 * model context before the request leaves the host. Also filter the session's
 * report history to reports generated since the active tree's activation, so
 * stopped trees' summaries do not leak into new reports or rollups.
 *
 * The Codex preset controller can override the report request's reasoning
 * effort and max output tokens without changing Timeline's profile entry.
 *
 * @remove-when `dsh-timeline` budgets the `timeline-report` side request from
 * the model context window, shares the session compression budget, or filters
 * report history by the active tree. Upstream signal: a `dsh-timeline`
 * release/changelog entry for side-request overflow or report history, or
 * source that no longer sends the full main conversation or mixes trees'
 * reports. Remove this plugin row and file.
 */

import { getActiveControls } from './preset-controls.js';

export const name = 'timeline-report-guard';

export const inject = ['llm'];

const PATCHED = Symbol.for('dsh-plugin-compat.timeline-patched');
const PATCHED_OBJECTS = new WeakSet();
const TIMELINE_PATCHED = Symbol.for('dsh-plugin-compat.timeline-report-history-patched');
const TIMELINE_PATCHED_OBJECTS = new WeakSet();

const DEFAULTS = {
  enabled: true,
  contextWindow: 1_000_000,
  budgetRatio: 0.8,
  reserveTokens: 32_768,
  charsPerToken: 1.5,
  maxChars: 2_500_000,
};

const EFFORT_ORDER = ['off', 'low', 'medium', 'high', 'max'];

function isTimelineReportCall(callConfig, configure) {
  if (typeof configure !== 'function' || !callConfig || typeof callConfig !== 'object') return false;
  if (callConfig.maxTokens !== undefined || callConfig.purpose !== undefined) return false;
  const keys = Object.keys(callConfig);
  return keys.length === 2 && keys.includes('provider') && keys.includes('model');
}

function resolveSupportedEffort(model, requested) {
  const efforts = model?.reasoning?.efforts;
  if (!Array.isArray(efforts) || efforts.length === 0) return undefined;
  const supported = new Set(efforts.map((item) => item?.id).filter(Boolean));
  if (supported.has(requested)) return requested;
  const requestedIndex = EFFORT_ORDER.indexOf(requested);
  if (requestedIndex >= 0) {
    for (let index = requestedIndex; index >= 0; index -= 1) {
      if (supported.has(EFFORT_ORDER[index])) return EFFORT_ORDER[index];
    }
  }
  return undefined;
}

function applyReportControls(base, model, controls) {
  const result = { ...(base ?? {}) };
  if (controls.reportReasoningEffort !== 'inherit') {
    const effort = resolveSupportedEffort(model, controls.reportReasoningEffort);
    if (effort !== undefined) result.reasoningEffort = effort;
  }
  if (controls.reportMaxTokens > 0) {
    result.maxTokens = controls.reportMaxTokens;
  }
  return result;
}

function newHistory() {
  return {
    activeTreeId: null,
    activationSeq: null,
    reportSeqs: new Map(),
    treeIds: [],
    preparedImport: null,
    seenTimeline: false,
  };
}

function applyTimelineEvent(history, event, { sessionId, inherited }) {
  if (!event || typeof event !== 'object') return;
  if (event.type === 'session/end-seed' && event.data?.inherited === true) {
    history.preparedImport = null;
    return;
  }
  if (event.ignorable !== true) return;
  const type = event.type;
  if (typeof type !== 'string' || !type.startsWith('plugin:timeline/')) return;
  if (!Number.isFinite(event.seq)) return;
  const data = event.data;
  if (!data || typeof data !== 'object' || data.version !== 1) return;
  const isInherited = Number.isFinite(inherited) && event.seq < inherited;
  if (type === 'plugin:timeline/report' || type === 'plugin:timeline/failure') {
    if (isInherited) return;
  }
  if (!isInherited && sessionId !== undefined && data.sessionId !== sessionId) return;

  history.seenTimeline = true;
  if (type === 'plugin:timeline/tree') {
    const treeId = data.tree?.id;
    if (typeof treeId !== 'string') return;
    if (!history.treeIds.includes(treeId)) history.treeIds.push(treeId);
    if (history.activeTreeId !== treeId) {
      history.activeTreeId = treeId;
      history.activationSeq = event.seq;
    }
    return;
  }
  if (type === 'plugin:timeline/select') {
    const treeId = data.treeId;
    if (typeof treeId !== 'string' || !history.treeIds.includes(treeId)) return;
    if (history.activeTreeId !== treeId) {
      history.activeTreeId = treeId;
      history.activationSeq = event.seq;
    }
    return;
  }
  if (type === 'plugin:timeline/remove') {
    const treeId = data.treeId;
    const index = history.treeIds.indexOf(treeId);
    if (typeof treeId !== 'string' || index < 0) return;
    history.treeIds.splice(index, 1);
    if (history.activeTreeId === treeId) {
      history.activeTreeId = history.treeIds[index] ?? history.treeIds.at(-1) ?? null;
      history.activationSeq = event.seq;
    }
    return;
  }
  if (type === 'plugin:timeline/import') {
    const treeId = data.tree?.id;
    if (typeof treeId !== 'string') return;
    if (data.prepared === true) {
      history.preparedImport = { callId: data.callId, treeId };
      return;
    }
    if (!history.treeIds.includes(treeId)) history.treeIds.push(treeId);
    if (history.activeTreeId !== treeId) {
      history.activeTreeId = treeId;
      history.activationSeq = event.seq;
    }
    return;
  }
  if (type === 'plugin:timeline/import-ready') {
    const prepared = history.preparedImport;
    if (!prepared || prepared.callId !== data.callId) return;
    history.preparedImport = null;
    if (!history.treeIds.includes(prepared.treeId)) history.treeIds.push(prepared.treeId);
    if (history.activeTreeId !== prepared.treeId) {
      history.activeTreeId = prepared.treeId;
      history.activationSeq = event.seq;
    }
    return;
  }
  if (type === 'plugin:timeline/report') {
    const id = data.report?.id;
    if (typeof id === 'string') history.reportSeqs.set(id, event.seq);
  }
}

export function replayTimelineHistory(events, { sessionId, inherited = 0 } = {}) {
  const history = newHistory();
  if (!Array.isArray(events)) return history;
  for (const event of events) applyTimelineEvent(history, event, { sessionId, inherited });
  return history;
}

export function filterTimelineReports(state, history) {
  if (
    !history?.seenTimeline ||
    !state?.view ||
    !Array.isArray(state.view.reports) ||
    state.view.reports.length === 0
  ) return state;
  const reports = history.activeTreeId === null
    ? []
    : state.view.reports.filter((report) => {
      const seq = history.reportSeqs.get(report?.id);
      return Number.isFinite(seq) && Number.isFinite(history.activationSeq) && seq >= history.activationSeq;
    });
  if (reports.length === state.view.reports.length) return state;
  return { ...state, view: { ...state.view, reports } };
}

export function apply(ctx, config = {}) {
  const settings = { ...DEFAULTS, ...config };
  if (settings.enabled === false) return;
  const historyCache = new WeakMap();

  const historyFor = (session, state) => {
    if (!session || typeof session.snapshotEvents !== 'function') return null;
    let events;
    try {
      events = session.snapshotEvents();
    } catch {
      return null;
    }
    if (!Array.isArray(events)) return null;
    const sessionId = state?.sessionId;
    const inherited = Number.isFinite(state?.inherited) ? state.inherited : 0;
    let cached = historyCache.get(session);
    const valid = cached &&
      cached.sessionId === sessionId &&
      cached.inherited === inherited &&
      cached.processed <= events.length &&
      (cached.processed === 0 || events[cached.processed - 1] === cached.lastEvent);
    if (!valid) {
      cached = { sessionId, inherited, processed: 0, lastEvent: null, history: newHistory() };
      historyCache.set(session, cached);
    }
    for (let index = cached.processed; index < events.length; index += 1) {
      applyTimelineEvent(cached.history, events[index], { sessionId, inherited });
    }
    cached.processed = events.length;
    cached.lastEvent = events.length > 0 ? events[events.length - 1] : null;
    return cached.history;
  };

  const patchTimeline = (timeline) => {
    if (!timeline || typeof timeline.stateOf !== 'function') return false;
    const original = timeline[Symbol.for('cordis.original')] ?? timeline;
    if (original[TIMELINE_PATCHED] || TIMELINE_PATCHED_OBJECTS.has(original)) return true;
    const stateOf = original.stateOf;
    const patched = function (session) {
      const state = stateOf.call(this, session);
      if (!state?.view || !Array.isArray(state.view.reports) || state.view.reports.length === 0) return state;
      const history = historyFor(session, state);
      return history ? filterTimelineReports(state, history) : state;
    };
    let installed = false;
    for (const target of [original, Object.getPrototypeOf(original)]) {
      if (!target) continue;
      const descriptor = Object.getOwnPropertyDescriptor(target, 'stateOf');
      if (!descriptor) continue;
      try {
        Object.defineProperty(target, 'stateOf', { ...descriptor, value: patched });
        installed = true;
      } catch {
        // A frozen service keeps its original implementation.
      }
    }
    if (!installed) return false;
    TIMELINE_PATCHED_OBJECTS.add(original);
    try {
      Object.defineProperty(original, TIMELINE_PATCHED, { value: true, configurable: true });
    } catch {
      // The WeakSet above still prevents a second patch in this module.
    }
    return true;
  };

  const patch = (llm) => {
    if (!llm || typeof llm.prepareCall !== 'function') return false;
    const original = llm[Symbol.for('cordis.original')] ?? llm;
    if (original[PATCHED] || PATCHED_OBJECTS.has(original)) return true;

    // Keep the raw function and forward `this`: binding it to this one instance
    // would make every other Context run this instance's call path.
    const prepareCall = original.prepareCall;
    const patched = async function (callConfig, signal, configure) {
      const controls = getActiveControls();
      const effectiveConfigure = isTimelineReportCall(callConfig, configure)
        ? (baseControls, model) => applyReportControls(configure(baseControls, model), model, controls)
        : configure;
      const prepared = await prepareCall.call(this, callConfig, signal, effectiveConfigure);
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
  if (!patch(llm) && typeof ctx.inject === 'function') {
    ctx.inject(['llm'], (child) => patch(child.llm));
  }

  let timeline;
  try {
    timeline = typeof ctx.get === 'function' ? ctx.get('timeline') : ctx.timeline;
  } catch {
    // Timeline may be absent or not visible before its async host init.
  }
  if (!patchTimeline(timeline) && typeof ctx.inject === 'function') {
    ctx.inject(['timeline'], (child) => patchTimeline(child.timeline));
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
