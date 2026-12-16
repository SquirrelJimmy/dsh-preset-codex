window.__ModuleLoader__.load({
  id: 'dsh-preset-codex',
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;

    const React = require('react');
    const { useCallback, useEffect, useMemo, useRef, useState } = React;

    const NAMESPACE = 'codex-preset-controls';
    const MAX_TOKENS = 32768;

    const EFFORT_OPTIONS = [
      {
        id: 'inherit',
        label: '继承默认',
        hint: '沿用 Timeline 自身设置，不覆盖',
        detail: '未单独配置时使用当前模型的默认推理档位。',
      },
      {
        id: 'off',
        label: '关闭',
        hint: '不分配推理 token',
        detail: '报告直接输出正文，适合只需要短摘要的场景。',
      },
      {
        id: 'low',
        label: '低',
        hint: '少量推理，响应快',
        detail: '适合常规进度摘要，正文空间较充足。',
      },
      {
        id: 'medium',
        label: '中',
        hint: '平衡推理与正文长度',
        detail: '适合需要归纳较多任务状态的报告。',
      },
      {
        id: 'high',
        label: '高',
        hint: '更多推理，正文更短',
        detail: '建议同时提高最大输出 token，避免正文被截断。',
      },
      {
        id: 'max',
        label: '最大',
        hint: '最高推理强度',
        detail: '4096 token 可能全部耗尽在推理上，正文为空。',
      },
    ];

    const QUICK_TOKENS = [4096, 8192, 16384, 32768];

    function hasUserField(snapshot, field) {
      const user = snapshot && snapshot.user;
      return Boolean(user && typeof user === 'object' && Object.prototype.hasOwnProperty.call(user, field));
    }

    function formatTokens(value) {
      return value > 0 ? String(value) : '默认（4096）';
    }

    const FormContext = React.createContext(null);

    function SectionEntry() {
      const ctx = React.useContext(FormContext);
      const form = useMemo(() => ctx.configForms.get(NAMESPACE), [ctx]);
      const [snapshot, setSnapshot] = useState(() => form.getSnapshot());
      useEffect(() => {
        setSnapshot(form.getSnapshot());
        return form.subscribe(() => setSnapshot(form.getSnapshot()));
      }, [form]);
      return React.createElement(ControlsPanel, { form, snapshot });
    }

    function ControlsPanel({ form, snapshot }) {
      const value = snapshot.value || {};
      const status = snapshot.status;
      const ready = status === 'ready';
      const writable = ready && snapshot.writable;

      const [effort, setEffort] = useState(value.reportReasoningEffort || 'inherit');
      const [draftTokens, setDraftTokens] = useState(String(value.reportMaxTokens || 0));
      const [editingTokens, setEditingTokens] = useState(false);
      const [tokenError, setTokenError] = useState('');
      const [busy, setBusy] = useState('');
      const [notice, setNotice] = useState('');
      const [error, setError] = useState('');
      const tokensInput = useRef(null);

      useEffect(() => {
        setEffort(value.reportReasoningEffort || 'inherit');
      }, [value.reportReasoningEffort]);

      useEffect(() => {
        if (!editingTokens) setDraftTokens(String(value.reportMaxTokens || 0));
      }, [value.reportMaxTokens, editingTokens]);

      const applyResult = useCallback((accepted, successText) => {
        if (accepted) {
          setError('');
          setNotice(successText);
          return true;
        }
        setNotice('');
        setError('保存被拒绝，请检查设置是否可写。');
        return false;
      }, []);

      const saveEffort = useCallback(async (next) => {
        if (!writable || busy) return;
        setEffort(next);
        setBusy('effort');
        setError('');
        setNotice('');
        try {
          const accepted = await form.set('reportReasoningEffort', next);
          applyResult(accepted, '推理强度已保存，新的 Timeline 报告请求会立即使用。');
        } catch (err) {
          setError(err && err.message ? err.message : '保存失败，请重试。');
        } finally {
          setBusy('');
        }
      }, [applyResult, busy, form, writable]);

      const commitTokens = useCallback(async (raw) => {
        if (!writable || busy) return;
        const text = String(raw).trim();
        if (text === '') {
          setTokenError('请输入 0 到 32768 之间的整数。');
          return;
        }
        const parsed = Number(text);
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_TOKENS) {
          setTokenError('请输入 0 到 32768 之间的整数；0 表示继承默认。');
          return;
        }
        setTokenError('');
        setEditingTokens(false);
        setBusy('tokens');
        setError('');
        setNotice('');
        try {
          const accepted = await form.set('reportMaxTokens', parsed);
          applyResult(accepted, '最大输出 token 已保存，新的 Timeline 报告请求会立即使用。');
        } catch (err) {
          setError(err && err.message ? err.message : '保存失败，请重试。');
        } finally {
          setBusy('');
        }
      }, [applyResult, busy, form, writable]);

      const resetOverrides = useCallback(async () => {
        if (!writable || busy) return;
        setBusy('reset');
        setError('');
        setNotice('');
        try {
          const results = await Promise.all([
            form.unset('reportReasoningEffort'),
            form.unset('reportMaxTokens'),
          ]);
          if (results.every(Boolean)) {
            setNotice('已清除本预设的覆盖值，恢复继承默认。');
            setEditingTokens(false);
            setTokenError('');
          } else {
            setError('部分覆盖值未能清除，请刷新后重试。');
          }
        } catch (err) {
          setError(err && err.message ? err.message : '清除失败，请重试。');
        } finally {
          setBusy('');
        }
      }, [busy, form, writable]);

      const overriddenEffort = hasUserField(snapshot, 'reportReasoningEffort');
      const overriddenTokens = hasUserField(snapshot, 'reportMaxTokens');

      const statusLabel = status === 'loading'
        ? '正在读取配置…'
        : status === 'unavailable'
          ? '配置不可用'
          : snapshot.writable
            ? '已连接'
            : '只读';
      const statusTone = status === 'ready' && snapshot.writable ? 'ok' : status === 'loading' ? 'idle' : 'warn';

      return React.createElement('div', { className: 'codex-controls' },
        React.createElement('style', null, CSS),
        React.createElement('div', { className: 'codex-controls__head' },
          React.createElement('div', { className: 'codex-controls__eyebrow' }, 'CODEX PRESET'),
          React.createElement('div', { className: 'codex-controls__title-row' },
            React.createElement('h1', { className: 'codex-controls__title' }, '预设控制器'),
            React.createElement('span', { className: `codex-controls__status codex-controls__status--${statusTone}` }, statusLabel),
          ),
          React.createElement('p', { className: 'codex-controls__subtitle' },
            '只覆盖当前 Codex 预设的 Timeline 报告请求参数，不会改动 Timeline 的全局配置。设置保存后，新的报告请求立即生效。',
          ),
        ),
        status === 'unavailable'
          ? React.createElement('div', { className: 'codex-controls__banner codex-controls__banner--error' },
              '配置命名空间不可用。请确认预设已随 DSH 重启加载，然后刷新页面。',
            )
          : null,
        !ready && status !== 'unavailable'
          ? React.createElement('div', { className: 'codex-controls__banner' }, '正在同步配置…')
          : null,
        React.createElement('section', { className: 'codex-controls__card' },
          React.createElement('div', { className: 'codex-controls__field-head' },
            React.createElement('div', null,
              React.createElement('h2', { className: 'codex-controls__field-title' }, '报告推理强度'),
              React.createElement('p', { className: 'codex-controls__field-desc' },
                'Timeline 生成阶段报告时使用的 reasoning effort。档位越高，推理占用输出 token 越多。',
              ),
            ),
            overriddenEffort
              ? React.createElement('span', { className: 'codex-controls__badge' }, '已覆盖')
              : React.createElement('span', { className: 'codex-controls__badge codex-controls__badge--muted' }, '默认'),
          ),
          React.createElement('div', { className: 'codex-controls__options', role: 'radiogroup', 'aria-label': '报告推理强度' },
            EFFORT_OPTIONS.map((option) => {
              const selected = effort === option.id;
              return React.createElement('button', {
                key: option.id,
                type: 'button',
                role: 'radio',
                'aria-checked': selected,
                disabled: !writable || Boolean(busy),
                className: `codex-controls__option${selected ? ' codex-controls__option--selected' : ''}`,
                onClick: () => { if (!selected) saveEffort(option.id); },
              },
                React.createElement('span', { className: 'codex-controls__radio', 'aria-hidden': 'true' }),
                React.createElement('span', { className: 'codex-controls__option-body' },
                  React.createElement('span', { className: 'codex-controls__option-label' }, option.label),
                  React.createElement('span', { className: 'codex-controls__option-hint' }, option.hint),
                  React.createElement('span', { className: 'codex-controls__option-detail' }, option.detail),
                ),
              );
            }),
          ),
        ),
        React.createElement('section', { className: 'codex-controls__card' },
          React.createElement('div', { className: 'codex-controls__field-head' },
            React.createElement('div', null,
              React.createElement('h2', { className: 'codex-controls__field-title' }, '报告最大输出 token'),
              React.createElement('p', { className: 'codex-controls__field-desc' },
                '限制单次 Timeline 报告的输出长度。0 表示继承默认（4096）；提高上限可避免推理耗尽全部输出 token。',
              ),
            ),
            overriddenTokens
              ? React.createElement('span', { className: 'codex-controls__badge' }, '已覆盖')
              : React.createElement('span', { className: 'codex-controls__badge codex-controls__badge--muted' }, '默认'),
          ),
          React.createElement('div', { className: 'codex-controls__tokens-row' },
            React.createElement('label', { className: 'codex-controls__input-wrap' },
              React.createElement('span', { className: 'codex-controls__input-label' }, '当前覆盖值'),
              React.createElement('input', {
                ref: tokensInput,
                className: `codex-controls__input${tokenError ? ' codex-controls__input--invalid' : ''}`,
                type: 'number',
                min: 0,
                max: MAX_TOKENS,
                step: 1,
                value: draftTokens,
                disabled: !writable || Boolean(busy),
                'aria-invalid': Boolean(tokenError),
                onFocus: () => setEditingTokens(true),
                onChange: (event) => {
                  setDraftTokens(event.target.value);
                  setTokenError('');
                },
                onBlur: () => {
                  setEditingTokens(false);
                  const parsed = Number(String(draftTokens).trim());
                  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= MAX_TOKENS && parsed !== Number(value.reportMaxTokens || 0)) {
                    commitTokens(draftTokens);
                  } else if (!Number.isInteger(parsed) || parsed < 0 || parsed > MAX_TOKENS) {
                    setTokenError('请输入 0 到 32768 之间的整数；0 表示继承默认。');
                  }
                },
                onKeyDown: (event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    commitTokens(draftTokens);
                  }
                  if (event.key === 'Escape') {
                    setEditingTokens(false);
                    setDraftTokens(String(value.reportMaxTokens || 0));
                    setTokenError('');
                  }
                },
              }),
            ),
            React.createElement('div', { className: 'codex-controls__quick' },
              QUICK_TOKENS.map((amount) => React.createElement('button', {
                key: amount,
                type: 'button',
                className: `codex-controls__quick-btn${Number(value.reportMaxTokens || 0) === amount ? ' codex-controls__quick-btn--active' : ''}`,
                disabled: !writable || Boolean(busy),
                onClick: () => {
                  setDraftTokens(String(amount));
                  setEditingTokens(false);
                  commitTokens(amount);
                },
              }, String(amount))),
            ),
          ),
          tokenError
            ? React.createElement('p', { className: 'codex-controls__error', role: 'alert' }, tokenError)
            : null,
          React.createElement('p', { className: 'codex-controls__effective' },
            '当前生效上限：', React.createElement('strong', null, formatTokens(Number(value.reportMaxTokens || 0))),
            ' tokens',
          ),
        ),
        React.createElement('div', { className: 'codex-controls__footer' },
          React.createElement('div', { className: 'codex-controls__feedback', role: 'status' },
            error
              ? React.createElement('span', { className: 'codex-controls__feedback-error' }, error)
              : notice
                ? React.createElement('span', { className: 'codex-controls__feedback-ok' }, notice)
                : null,
          ),
          React.createElement('button', {
            type: 'button',
            className: 'codex-controls__reset',
            disabled: !writable || Boolean(busy) || (!overriddenEffort && !overriddenTokens),
            onClick: resetOverrides,
          }, busy === 'reset' ? '清除中…' : '恢复默认覆盖'),
        ),
      );
    }

    const CSS = `
.codex-controls {
  --cc-bg: var(--dsw-alias-bg-layer-1, rgba(127, 127, 127, 0.06));
  --cc-bg-soft: var(--dsw-alias-bg-layer-2, rgba(127, 127, 127, 0.1));
  --cc-border: var(--dsw-alias-border-l1, rgba(127, 127, 127, 0.22));
  --cc-text: var(--dsw-alias-label-primary, inherit);
  --cc-muted: var(--dsw-alias-label-secondary, rgba(127, 127, 127, 0.86));
  --cc-accent: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #4f8cff);
  --cc-accent-soft: var(--dsw-alias-interactive-bg-active, rgba(79, 140, 255, 0.12));
  --cc-ok: var(--dsw-alias-state-success-primary, #2f9e66);
  --cc-warn: var(--dsw-alias-state-warn-primary, #c58a1a);
  --cc-error: var(--dsw-alias-state-error-primary, #d04a4a);
  color: var(--cc-text);
  max-width: 860px;
  margin: 0 auto;
  padding: 28px 24px 48px;
  font-size: 14px;
  line-height: 1.55;
}
.codex-controls__head { margin-bottom: 20px; }
.codex-controls__eyebrow {
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--cc-accent);
  margin-bottom: 6px;
}
.codex-controls__title-row { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
.codex-controls__title { margin: 0; font-size: 24px; line-height: 1.25; font-weight: 650; letter-spacing: -0.01em; }
.codex-controls__status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
  font-weight: 600;
  border: 1px solid var(--cc-border);
  background: var(--cc-bg);
}
.codex-controls__status::before { content: ''; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.codex-controls__status--ok { color: var(--cc-ok); }
.codex-controls__status--idle { color: var(--cc-muted); }
.codex-controls__status--warn { color: var(--cc-warn); }
.codex-controls__subtitle { margin: 10px 0 0; color: var(--cc-muted); max-width: 680px; }
.codex-controls__banner {
  border: 1px solid var(--cc-border);
  border-radius: 10px;
  background: var(--cc-bg);
  padding: 12px 14px;
  margin-bottom: 16px;
  color: var(--cc-muted);
}
.codex-controls__banner--error { color: var(--cc-error); border-color: color-mix(in srgb, var(--cc-error) 45%, transparent); }
.codex-controls__card {
  border: 1px solid var(--cc-border);
  border-radius: 14px;
  background: var(--cc-bg);
  padding: 20px;
  margin-bottom: 16px;
  box-shadow: 0 1px 0 rgba(255, 255, 255, 0.03) inset;
}
.codex-controls__field-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; margin-bottom: 14px; }
.codex-controls__field-title { margin: 0; font-size: 16px; font-weight: 650; }
.codex-controls__field-desc { margin: 5px 0 0; color: var(--cc-muted); max-width: 640px; }
.codex-controls__badge {
  flex: none;
  font-size: 11px;
  font-weight: 650;
  color: var(--cc-accent);
  background: var(--cc-accent-soft);
  border: 1px solid color-mix(in srgb, var(--cc-accent) 32%, transparent);
  border-radius: 999px;
  padding: 2px 9px;
}
.codex-controls__badge--muted { color: var(--cc-muted); background: transparent; border-color: var(--cc-border); }
.codex-controls__options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.codex-controls__option {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  text-align: left;
  width: 100%;
  padding: 12px;
  border: 1px solid var(--cc-border);
  border-radius: 10px;
  background: transparent;
  color: inherit;
  font: inherit;
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}
.codex-controls__option:hover:not(:disabled) { background: var(--cc-bg-soft); }
.codex-controls__option:disabled { opacity: 0.55; cursor: not-allowed; }
.codex-controls__option--selected {
  border-color: var(--cc-accent);
  background: var(--cc-accent-soft);
  box-shadow: 0 0 0 1px color-mix(in srgb, var(--cc-accent) 45%, transparent) inset;
}
.codex-controls__radio {
  flex: none;
  width: 14px;
  height: 14px;
  margin-top: 3px;
  border-radius: 50%;
  border: 1.5px solid var(--cc-border);
  position: relative;
}
.codex-controls__option--selected .codex-controls__radio { border-color: var(--cc-accent); }
.codex-controls__option--selected .codex-controls__radio::after {
  content: '';
  position: absolute;
  inset: 2px;
  border-radius: 50%;
  background: var(--cc-accent);
}
.codex-controls__option-body { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.codex-controls__option-label { font-weight: 650; }
.codex-controls__option-hint { font-size: 12px; color: var(--cc-muted); }
.codex-controls__option-detail { font-size: 12px; color: var(--cc-muted); opacity: 0.9; }
.codex-controls__tokens-row { display: flex; align-items: flex-end; gap: 14px; flex-wrap: wrap; }
.codex-controls__input-wrap { display: flex; flex-direction: column; gap: 4px; }
.codex-controls__input-label { font-size: 12px; color: var(--cc-muted); }
.codex-controls__input {
  width: 180px;
  box-sizing: border-box;
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  background: var(--cc-bg-soft);
  color: inherit;
  padding: 8px 10px;
  font: inherit;
  font-variant-numeric: tabular-nums;
}
.codex-controls__input:focus { outline: 2px solid color-mix(in srgb, var(--cc-accent) 55%, transparent); outline-offset: 1px; border-color: var(--cc-accent); }
.codex-controls__input--invalid { border-color: var(--cc-error); }
.codex-controls__quick { display: flex; gap: 8px; flex-wrap: wrap; }
.codex-controls__quick-btn {
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  background: transparent;
  color: inherit;
  padding: 7px 10px;
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
}
.codex-controls__quick-btn:hover:not(:disabled) { background: var(--cc-bg-soft); }
.codex-controls__quick-btn--active { border-color: var(--cc-accent); color: var(--cc-accent); background: var(--cc-accent-soft); }
.codex-controls__quick-btn:disabled { opacity: 0.55; cursor: not-allowed; }
.codex-controls__error { margin: 8px 0 0; color: var(--cc-error); font-size: 12px; }
.codex-controls__effective { margin: 10px 0 0; color: var(--cc-muted); font-size: 12px; }
.codex-controls__effective strong { color: var(--cc-text); }
.codex-controls__footer { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.codex-controls__feedback { min-height: 20px; font-size: 12px; }
.codex-controls__feedback-ok { color: var(--cc-ok); }
.codex-controls__feedback-error { color: var(--cc-error); }
.codex-controls__reset {
  border: 1px solid var(--cc-border);
  border-radius: 8px;
  background: transparent;
  color: inherit;
  padding: 8px 14px;
  font: inherit;
  cursor: pointer;
}
.codex-controls__reset:hover:not(:disabled) { background: var(--cc-bg-soft); }
.codex-controls__reset:disabled { opacity: 0.45; cursor: not-allowed; }
@media (max-width: 640px) {
  .codex-controls { padding: 20px 14px 36px; }
  .codex-controls__options { grid-template-columns: 1fr; }
  .codex-controls__input { width: 100%; }
}
`;

    exports.inject = ['slots', 'configForms'];
    exports.apply = (ctx) => {
      ctx.effect(() => ctx.configForms.whileServed([NAMESPACE], () =>
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({
            name: 'settings.section',
            id: 'codex-preset-controls',
            order: 339,
            label: () => 'Codex 控制器',
          }, () => React.createElement(FormContext.Provider, { value: ctx }, React.createElement(SectionEntry))),
        ),
      ));
    };

    return module.exports;
  },
});
