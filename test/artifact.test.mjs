import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (name) => readFileSync(path.join(root, name), 'utf8');

const pkg = JSON.parse(read('package.json'));
const artifact = read('cordis.patch.yml');

/** 已安装的 dsh 版本；解析不到（如无 dsh 的 CI）时为 undefined。 */
function resolveHostVersion() {
  const configured = process.env.DSH_INSTALL_ROOT ?? process.env.DSH_INSTALL_DIR;
  const anchors = configured === undefined
    ? [import.meta.url, path.resolve(path.dirname(process.execPath), '../lib/dsh-test.cjs')]
    : [path.resolve(configured, 'package.json')];
  for (const anchor of anchors) {
    try {
      const manifest = createRequire(anchor).resolve('@deepseek-ai/dsh/package.json');
      return JSON.parse(readFileSync(manifest, 'utf8')).version;
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND') throw error;
    }
  }
  return undefined;
}

const hostVersion = resolveHostVersion();

/** 预设里挂的插件行，顺序即产物顺序；改动这个列表等于改预设内容。 */
const EXPECTED_PLUGINS = [
  'persona',
  'agent-instructions',
  'time-context',
  'tool-bash',
  'tool-pwsh',
  'tool-fs',
  'tool-fs-search',
  'tool-jobs',
  'tool-schedule',
  'skill-filesystem',
  'tool-skill',
  'command-goal',
  'tool-goal',
  'planning',
  'compaction',
  'delegation',
  'tool-ask-user',
  'tool-todo',
  'codex-guard',
  'timeline-report-guard',
  'tool-web',
  'tool-cordis',
  'present',
  'tool-document',
];

test('产物与源码一致（build --check 通过）', () => {
  const out = execFileSync(process.execPath, ['scripts/build.mjs', '--check'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.match(out, /已是最新/);
});

test('预设声明的必填与可选字段都在', () => {
  assert.match(artifact, /^ {4}- id: preset-codex$/m);
  assert.match(artifact, /^ {6}name: '@deepseek-ai\/dsh-agent-preset'$/m);
  assert.match(artifact, /^ {8}id: codex$/m);
  assert.match(artifact, /^ {8}name: Codex$/m);
  assert.match(artifact, /^ {8}order: \d+$/m);
  assert.match(artifact, /^ {8}description: \S/m);
});

test('插件行与预期清单逐条一致', () => {
  const ids = artifact
    .split('\n')
    .filter((line) => /^ {10}- id: /.test(line))
    .map((line) => line.trim().slice('- id: '.length));
  assert.deepEqual(ids, EXPECTED_PLUGINS);
});

test('persona 占位符已被替换成正文', () => {
  assert.ok(!artifact.includes('__PERSONA_'), '产物里仍有未替换的占位符');
  assert.match(artifact, /## How to work/);
  assert.match(artifact, /Then stop/);
});

test('persona 要求交付物出现即关闭叶子并禁止 final-plan 叶子', () => {
  const source = read('src/persona/prefix.md');
  assert.match(source, /close it with `timeline_tasks` in the same turn/);
  assert.match(source, /Never create a final-answer or final-plan leaf/);
  assert.match(source, /mark it `blocked` with the concrete condition/);
  assert.match(source, /Keep leaf weights at 1/);
  assert.match(source, /mark it `paused` or `blocked` and put the condition in the note/);
  assert.match(source, /Never use `ask_user_question` to ask for permission/);
  assert.match(source, /host may disable it/);
  assert.match(source, /Close at most one leaf per `timeline_tasks` call/);
  assert.doesNotMatch(source, /closing several leaves in a single call is rejected/);
  assert.match(source, /denies every other tool call/);
});

test('五处与 standard 的刻意差异仍在', () => {
  assert.match(artifact, /^ {14}allowParallelInProgress: true$/m);
  assert.match(artifact, /^ {14}reminder:$/m);
  assert.match(artifact, /^ {16}enabled: true$/m);
  assert.match(artifact, /^ {16}intervalSteps: 8$/m);
  assert.match(artifact, /^ {12}name: 'dsh-preset-codex\/plugins\/codex-guard\.js'$/m);
  assert.match(artifact, /^ {12}name: 'dsh-preset-codex\/plugins\/timeline-report-guard\.js'$/m);
  assert.match(artifact, /^ {14}reminderSteps: 3$/m);
  assert.match(artifact, /^ {14}gateAfterSteps: 16$/m);
  assert.match(artifact, /^ {14}budgetRatio: 0\.8$/m);
  assert.match(artifact, /^ {14}charsPerToken: 1\.5$/m);
  assert.doesNotMatch(artifact, /^ {12}name: 'dsh-preset-codex\/plugins\/timeline-close-guard\.js'$/m);
  assert.doesNotMatch(artifact, /^ +name: ['"]?@deepseek-ai\/dsh-plugin-manager\/tools['"]? *$/m);
  assert.doesNotMatch(artifact, /^ +name: ['"]?@deepseek-ai\/dsh-plugin-market\/tools['"]? *$/m);
});

test('本地插件随包发布且可加载', async () => {
  assert.ok(pkg.files.includes('plugins/*.js'));
  assert.ok('./plugins/*.js' in pkg.exports);
  for (const plugin of ['codex-guard', 'timeline-report-guard']) {
    assert.ok(existsSync(path.join(root, `plugins/${plugin}.js`)), `缺少 plugins/${plugin}.js`);
    const mod = await import(`${pkg.name}/plugins/${plugin}.js`);
    assert.equal(typeof mod.apply, 'function', `${plugin} 没有导出 apply`);
    if (plugin === 'codex-guard') {
      assert.deepEqual(mod.inject, ['llm'], 'codex-guard 不能把 timeline 作为必填依赖');
    }
  }
});

test('engines.dsh 跟随已安装的 dsh 版本', (t) => {
  if (hostVersion === undefined) return t.skip('未找到已安装的 dsh，跳过版本范围检查');
  assert.equal(
    pkg.engines.dsh,
    `^${hostVersion}`,
    'engines.dsh 必须跟随已安装的 dsh 版本，否则 bundle 会被整层跳过',
  );
});

test('保持零依赖：不声明 dependencies / optionalDependencies / peerDependencies', () => {
  assert.equal(pkg.dependencies, undefined);
  assert.equal(pkg.optionalDependencies, undefined);
  assert.equal(pkg.peerDependencies, undefined, 'CUA 交给官方组合包后不应再有 peer 依赖');
});

test('locale 覆盖同一组语言，且 meta 字段非空', () => {
  const languages = readdirSync(path.join(root, 'locale'))
    .filter((name) => name.endsWith('.json'))
    .map((name) => path.basename(name, '.json'));
  assert.deepEqual(languages.sort(), ['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh']);

  for (const lang of languages) {
    const meta = JSON.parse(read(`locale/${lang}.json`)).meta;
    assert.equal(typeof meta.title, 'string', `${lang}: meta.title`);
    assert.ok(meta.title.length > 0, `${lang}: meta.title 为空`);
    assert.equal(typeof meta.description, 'string', `${lang}: meta.description`);
    assert.ok(meta.description.length > 0, `${lang}: meta.description 为空`);
  }
});

test('预设卡文案与 locale 文案是同一句话', () => {
  const declared = artifact.match(/^ {8}description: (.+)$/m)[1].trim();
  const zh = JSON.parse(read('locale/zh.json')).meta.description;
  assert.equal(declared, zh);
  assert.equal(pkg.description, zh);
});

test('icon 在 dsh 的上限之内且是合法 SVG', () => {
  const file = path.join(root, 'icon.svg');
  const bytes = statSync(file).size;
  assert.ok(bytes <= 256 * 1024, `icon ${bytes} 字节，超过 256 KiB 上限`);
  const svg = readFileSync(file, 'utf8');
  assert.match(svg, /^<svg[\s>]/);
  assert.match(svg, /viewBox="0 0 64 64"/);
});

test('manifest 声明了 bundle 与格式版本', () => {
  assert.equal(pkg.dsh.manifestVersion, 1);
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.ok(pkg.files.includes('cordis.patch.yml'), 'files 未包含产物');
  assert.ok(statSync(path.join(root, pkg.dsh.bundle.patch)).isFile());
});

test('exports 覆盖 dsh 读取元数据所需的三个入口', () => {
  assert.equal(pkg.exports['./package.json'], './package.json');
  assert.equal(pkg.exports['./icon'], './icon.svg');
  assert.equal(pkg.exports['./locale/*.json'], './locale/*.json');
});

test('发版前会先跑构建校验与测试', () => {
  assert.match(pkg.scripts.prepublishOnly, /build\.mjs --check/);
  assert.match(pkg.scripts.prepublishOnly, /--test/);
});

/** 从产物里取回块标量的正文，用来验证注入没有改写内容。 */
function blockScalar(name) {
  const lines = artifact.split('\n');
  const start = lines.findIndex((line) => new RegExp(`^ *${name}: \\|$`).test(line));
  assert.notEqual(start, -1, `产物里找不到 ${name}: |`);
  const indent = lines[start].match(/^ */)[0].length + 2;
  const body = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === '') {
      body.push('');
      continue;
    }
    if (line.match(/^ */)[0].length < indent) break;
    body.push(line.slice(indent));
  }
  return body.join('\n').replace(/[\s\uFEFF]+$/, '');
}

test('注入的 persona 与源文件逐字一致', () => {
  for (const name of ['prefix', 'suffix']) {
    const source = read(`src/persona/${name}.md`)
      .replace(/\r\n/g, '\n')
      .replace(/[\s\uFEFF]+$/, '');
    assert.equal(blockScalar(name), source, `${name} 注入后与源文件不一致`);
  }
});

const persona = ['prefix', 'suffix'].map((name) => read(`src/persona/${name}.md`)).join('\n');

test('persona 不引用上游专有工具名', () => {
  for (const token of ['apply_patch', 'update_plan', 'multi_tool_use', 'functions.request_user_input_async', 'functions.send_user_message_async', 'functions.send_message_to_user_async', 'functions.exec']) {
    assert.ok(!persona.includes(token), `persona 里仍有上游工具名 ${token}`);
  }
});

test('播报与提问的规则不再互相打架', () => {
  for (const contradiction of ['8–10 words', '8-10 words']) {
    assert.ok(!persona.includes(contradiction), `播报长度又与「1–2 句」冲突：${contradiction}`);
  }
  assert.doesNotMatch(persona, /ask_user_question`?\s*once/, '提问被限成了「只问一次」');
});

test('产物 persona 保留开场可见文本与 60 秒播报规则，提问不承诺可选等待计时', () => {
  const prefix = blockScalar('prefix');
  const sections = prefix.split(/^## /m);
  const progress = sections.find((section) => section.startsWith('Working in the open\n'));
  const permission = sections.find((section) => section.startsWith('Permission and approval\n'));
  assert.ok(progress, '缺少播报小节');
  assert.match(progress, /Every turn that will call a tool must open with a visible text block/i);
  assert.match(progress, /reasoning and tool descriptions do not count/i);
  assert.match(progress, /60 seconds[^\n]*progress|60 seconds[^\n]*visible update/i);
  assert.ok(permission, '缺少提问与审批小节');
  assert.match(permission, /ask_user_question/);
  assert.match(permission, /\b(?:keep|leave)\b[^.\n]*\bpending\b/i);
  assert.doesNotMatch(permission, /\b\d+\s*(?:seconds?|minutes?)\b|\b(?:wait|waiting)\s+(?:a little|briefly|longer)\b/i);
});

test('persona 规定大范围读取和隐私敏感目录先申请', () => {
  assert.match(persona, /Read-scope approval \(local rule\)/);
  assert.match(persona, /privacy-sensitive directory/);
  assert.match(persona, /ask_user_question/);
  assert.match(persona, /Never start from `\/`/);
});
