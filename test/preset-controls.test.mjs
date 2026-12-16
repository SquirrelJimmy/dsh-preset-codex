import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

import {
  Config,
  apply as applyControls,
  getActiveControls,
} from '../plugins/preset-controls.js';
import { apply as applyGuard } from '../plugins/timeline-report-guard.js';

const VOLATILE_WRITE = Symbol.for('cosmokit.volatile.write');

const modelInfo = {
  defaultMaxTokens: 32768,
  reasoning: {
    efforts: [
      { id: 'off', name: 'Off' },
      { id: 'low', name: 'Low' },
      { id: 'high', name: 'High' },
      { id: 'max', name: 'Max' },
    ],
  },
};

test('controller schema exposes two volatile fields and validates values', () => {
  assert.equal(Config.type, 'object');
  assert.equal(Config.dict.reportReasoningEffort.meta.volatile, true);
  assert.equal(Config.dict.reportMaxTokens.meta.volatile, true);

  const defaults = Config['~standard'].validate({});
  assert.equal(defaults.value.reportReasoningEffort.get(), 'inherit');
  assert.equal(defaults.value.reportMaxTokens.get(), 0);

  const custom = Config['~standard'].validate({
    reportReasoningEffort: 'high',
    reportMaxTokens: 8192,
  });
  assert.equal(custom.value.reportReasoningEffort.get(), 'high');
  assert.equal(custom.value.reportMaxTokens.get(), 8192);

  const invalid = Config['~standard'].validate({
    reportReasoningEffort: 'bogus',
    reportMaxTokens: 99999,
  });
  assert.equal(invalid.issues.length, 2);
});

test('volatile updates are visible through getActiveControls without remounting', () => {
  const refs = Config['~standard'].validate({}).value;
  applyControls({ effect() {} }, refs);
  try {
    refs.reportReasoningEffort[VOLATILE_WRITE]('low');
    refs.reportMaxTokens[VOLATILE_WRITE](16384);
    assert.deepEqual(getActiveControls(), {
      reportReasoningEffort: 'low',
      reportMaxTokens: 16384,
    });
  } finally {
    applyControls({ effect() {} }, {});
  }
});

test('guard applies controller overrides to timeline-report prepareCall only', async () => {
  applyControls({ effect() {} }, {
    reportReasoningEffort: 'medium',
    reportMaxTokens: 8192,
  });
  try {
    let seenControls;
    const llm = {
      prepareCall: async (callConfig, signal, configure) => {
        seenControls = configure ? configure({ maxTokens: 4096 }, modelInfo) : undefined;
        return { context: { contextWindow: 1_000_000 }, stream: (options) => options };
      },
    };
    applyGuard({ get: (name) => (name === 'llm' ? llm : null) }, { enabled: true });

    await llm.prepareCall({ provider: 'p', model: 'm' }, undefined, (base) => base);
    assert.equal(seenControls.reasoningEffort, 'low', 'unsupported medium falls back to low');
    assert.equal(seenControls.maxTokens, 8192);

    seenControls = undefined;
    await llm.prepareCall({ provider: 'p', model: 'm', maxTokens: 256 }, undefined, (base) => base);
    assert.equal(seenControls.reasoningEffort, undefined, 'non-report configure is untouched');
    assert.equal(seenControls.maxTokens, 4096);

    seenControls = undefined;
    await llm.prepareCall({ provider: 'p', model: 'm' }, undefined, (base) => base);
    applyControls({ effect() {} }, {});
    await llm.prepareCall({ provider: 'p', model: 'm' }, undefined, (base) => base);
    assert.equal(seenControls.reasoningEffort, undefined, 'inherit leaves native effort');
    assert.equal(seenControls.maxTokens, 4096, 'zero leaves native maxTokens');
  } finally {
    applyControls({ effect() {} }, {});
  }
});

test('client bundle registers the Codex controller settings section', () => {
  const source = readFileSync(new URL('../plugins/preset-controls-client.js', import.meta.url), 'utf8');
  let loaded;
  const fakeReact = {
    createContext: (value) => ({ value }),
    createElement: () => null,
    useContext: () => null,
    useState: (value) => [value, () => {}],
    useEffect: () => {},
    useMemo: (factory) => factory(),
    useRef: (value) => ({ current: value }),
    useCallback: (callback) => callback,
  };
  vm.runInNewContext(source, {
    window: { __ModuleLoader__: { load: (entry) => { loaded = entry; } } },
    console,
  });
  assert.ok(loaded, 'bundle registers itself with the module loader');
  assert.equal(loaded.id, 'dsh-preset-codex');

  const client = loaded.factory((id) => {
    assert.equal(id, 'react');
    return fakeReact;
  });
  assert.deepEqual(Array.from(client.inject), ['slots', 'configForms']);

  const registered = [];
  client.apply({
    effect: (callback) => callback(),
    configForms: {
      whileServed: (namespaces, callback) => {
        assert.deepEqual(Array.from(namespaces), ['codex-preset-controls']);
        return callback();
      },
    },
    slots: {
      inject: (name, callback) => {
        assert.equal(name, 'settings.section');
        return callback();
      },
      register: (entry, component) => {
        registered.push({ entry, component });
        return () => {};
      },
    },
  });
  assert.equal(registered.length, 1);
  assert.equal(registered[0].entry.name, 'settings.section');
  assert.equal(registered[0].entry.id, 'codex-preset-controls');
  assert.equal(registered[0].entry.label(), 'Codex 控制器');
  assert.equal(typeof registered[0].component, 'function');
});

test('manifest exposes the host main, client entry and web client metadata', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.main, './plugins/preset-controls.js');
  assert.equal(pkg.exports['.'], './plugins/preset-controls.js');
  assert.equal(pkg.exports['./client'], './plugins/preset-controls-client.js');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.ok(pkg.dsh.client.inject.includes('@deepseek-ai/dsh-client-ui-settings'));
  assert.ok(pkg.files.includes('plugins/*.js'));
});
