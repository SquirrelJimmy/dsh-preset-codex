/**
 * Hidden controller settings for the Codex preset.
 *
 * This root-level plugin exposes volatile configuration fields so the Codex
 * controller page can override the preset's Timeline report request budget
 * without editing Timeline's own profile entry. The guard plugin reads the
 * active values on every report call.
 */

export const name = 'preset-controls';

export const REASONING_EFFORTS = Object.freeze([
  'inherit',
  'off',
  'low',
  'medium',
  'high',
  'max',
]);

export const MAX_TOKENS_LIMIT = 32768;

export const DEFAULT_CONTROLS = Object.freeze({
  reportReasoningEffort: 'inherit',
  reportMaxTokens: 0,
});

const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write');

let activeConfig = null;

function createVolatile(initial) {
  let current = initial;
  return Object.freeze({
    get: () => current,
    [VOLATILE_WRITE]: (value) => {
      current = value;
    },
  });
}

function readValue(field, fallback) {
  if (field && typeof field.get === 'function') {
    try {
      const value = field.get();
      return value === undefined ? fallback : value;
    } catch {
      return fallback;
    }
  }
  return field === undefined ? fallback : field;
}

export function normalizeReasoningEffort(value) {
  return REASONING_EFFORTS.includes(value) ? value : DEFAULT_CONTROLS.reportReasoningEffort;
}

export function normalizeMaxTokens(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_CONTROLS.reportMaxTokens;
  }
  if (!Number.isInteger(value) || value < 0 || value > MAX_TOKENS_LIMIT) {
    return DEFAULT_CONTROLS.reportMaxTokens;
  }
  return value;
}

/** Read the live overrides, tolerating both volatile refs and plain test config. */
export function getActiveControls() {
  return {
    reportReasoningEffort: normalizeReasoningEffort(
      readValue(activeConfig?.reportReasoningEffort, DEFAULT_CONTROLS.reportReasoningEffort),
    ),
    reportMaxTokens: normalizeMaxTokens(
      readValue(activeConfig?.reportMaxTokens, DEFAULT_CONTROLS.reportMaxTokens),
    ),
  };
}

const REASONING_VALUES = {
  inherit: 'inherit',
  off: 'off',
  low: 'low',
  medium: 'medium',
  high: 'high',
  max: 'max',
};

function unionField(defaultValue) {
  return {
    type: 'union',
    meta: { default: defaultValue, volatile: true },
    toJSON() {
      const refs = {};
      const list = Object.values(REASONING_VALUES).map((value, index) => {
        const id = index + 2;
        refs[id] = { type: 'const', meta: { required: true }, value };
        return id;
      });
      return {
        uid: 1,
        refs: {
          ...refs,
          1: { type: 'union', meta: { default: defaultValue, volatile: true }, list },
        },
      };
    },
  };
}

function numberField(defaultValue) {
  const node = {
    type: 'number',
    meta: { min: 0, max: MAX_TOKENS_LIMIT, step: 1, default: defaultValue, volatile: true },
  };
  return {
    ...node,
    toJSON() {
      return { uid: 1, refs: { 1: node } };
    },
  };
}

const fieldReasoning = unionField(DEFAULT_CONTROLS.reportReasoningEffort);
const fieldMaxTokens = numberField(DEFAULT_CONTROLS.reportMaxTokens);

export const Config = {
  type: 'object',
  meta: { default: {} },
  dict: {
    reportReasoningEffort: fieldReasoning,
    reportMaxTokens: fieldMaxTokens,
  },
  toJSON() {
    const reasoning = fieldReasoning.toJSON();
    const maxTokens = fieldMaxTokens.toJSON();
    const refs = {
      ...Object.fromEntries(
        Object.entries(reasoning.refs)
          .filter(([id]) => id !== String(reasoning.uid))
          .map(([id, node]) => [Number(id) + 2, node]),
      ),
      1: {
        type: 'object',
        meta: { default: {} },
        dict: {
          reportReasoningEffort: 2,
          reportMaxTokens: 3,
        },
      },
      2: {
        type: 'union',
        meta: { default: DEFAULT_CONTROLS.reportReasoningEffort, volatile: true },
        list: reasoning.refs[reasoning.uid].list.map((id) => Number(id) + 2),
      },
      3: {
        type: 'number',
        meta: {
          min: 0,
          max: MAX_TOKENS_LIMIT,
          step: 1,
          default: DEFAULT_CONTROLS.reportMaxTokens,
          volatile: true,
        },
      },
    };
    void maxTokens;
    return { uid: 1, refs };
  },
  '~standard': {
    version: 1,
    vendor: 'dsh-preset-codex',
    validate(raw) {
      const input = raw && typeof raw === 'object' ? raw : {};
      const effort = input.reportReasoningEffort === undefined
        ? DEFAULT_CONTROLS.reportReasoningEffort
        : input.reportReasoningEffort;
      const maxTokens = input.reportMaxTokens === undefined
        ? DEFAULT_CONTROLS.reportMaxTokens
        : input.reportMaxTokens;

      const issues = [];
      if (!REASONING_EFFORTS.includes(effort)) {
        issues.push({
          message: `reportReasoningEffort must be one of ${REASONING_EFFORTS.join(', ')}`,
          path: ['reportReasoningEffort'],
        });
      }
      if (
        typeof maxTokens !== 'number'
        || !Number.isInteger(maxTokens)
        || maxTokens < 0
        || maxTokens > MAX_TOKENS_LIMIT
      ) {
        issues.push({
          message: `reportMaxTokens must be an integer between 0 and ${MAX_TOKENS_LIMIT}`,
          path: ['reportMaxTokens'],
        });
      }
      if (issues.length > 0) return { issues };

      return {
        value: {
          reportReasoningEffort: createVolatile(effort),
          reportMaxTokens: createVolatile(maxTokens),
        },
      };
    },
  },
};

export function apply(ctx, config = {}) {
  activeConfig = config;
  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      if (activeConfig === config) activeConfig = null;
    });
  }
}
