import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { convertPlugin } from '../dist/convert.js';
import { PI } from '../dist/targets.js';

const FIXTURE = path.join(import.meta.dirname, 'fixtures', 'fixture-forge');
const CLI = path.join(import.meta.dirname, '..', 'dist', 'index.js');
const SPEC = { ns: 'fixture-forge', nonSkillDirs: ['shared'], aliases: {} };

function convert() {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skill-bundler-pi-'));
  const r = convertPlugin(FIXTURE, PI, out, undefined, SPEC);
  const bundle = path.join(out, 'fixture-forge');
  const foo = fs.readFileSync(path.join(bundle, 'fixture-forge-foo', 'SKILL.md'), 'utf8');
  return { r, foo, out, bundle };
}

test('pi conversion passes all gates', () => {
  const { r } = convert();
  assert.deepEqual(r.violations, [], 'no gate violations');
});

test('pi bundle is rootless with prefixed sibling skills', () => {
  const { r, out, bundle } = convert();
  assert.ok(!fs.existsSync(path.join(bundle, 'SKILL.md')), 'no root SKILL.md');
  assert.ok(fs.existsSync(path.join(bundle, 'fixture-forge', 'SKILL.md')), 'orchestrator skill');
  assert.ok(fs.existsSync(path.join(bundle, 'fixture-forge-foo', 'SKILL.md')), 'sub-skill');
  assert.deepEqual(r.skills, ['fixture-forge-foo']);
});

test('pi cross-refs use prefixed skill IDs and no colon namespace', () => {
  const { foo } = convert();
  assert.ok(foo.includes('spec-forge-prd'), 'cross-plugin ref uses prefixed ID');
  assert.ok(foo.includes('fixture-forge-foo'), 'self ref uses prefixed ID');
  assert.ok(!/\b(?:spec|fixture)-forge:[a-z]/.test(foo), 'no colon namespace remains');
});

test('pi tool remap leaves no Claude-only tool token', () => {
  const { foo } = convert();
  assert.ok(!/AskUserQuestion/.test(foo));
});

test('pi warns about unadapted Claude subagent calls (no built-in subagent)', () => {
  const { foo, r } = convert();
  assert.equal(r.subagents, 0);
  assert.ok(foo.includes('Task(subagent_type="general-purpose")'), 'call preserved for manual review');
  assert.ok(
    r.warnings.some((w) => w.includes('unadapted Claude subagent call')),
    'warning surfaced',
  );
});

test('pi commands become flat Markdown prompt templates with argument-hint', () => {
  const { r, out } = convert();
  const cmd = path.join(out, 'commands', 'fixture-forge-foo.md');
  assert.ok(fs.existsSync(cmd), 'command emitted at commands/<ns>-<cmd>.md');
  const text = fs.readFileSync(cmd, 'utf8');
  assert.equal(r.commands, 1, 'one command converted');
  assert.match(text, /^description: /m, 'description kept');
  assert.match(text, /^argument-hint: <target>$/m, 'argument-hint kept');
  assert.ok(!/allowed-tools/.test(text), 'allowed-tools dropped');
  assert.ok(text.includes('$ARGUMENTS'), '$ARGUMENTS preserved');
  assert.ok(text.includes('fixture-forge-foo'), 'slash ref rewritten to prefixed ID');
  assert.ok(text.includes('Shared Discipline'), 'include inlined into the command');
  assert.ok(!/@\.\.\/skills\/shared/.test(text), 'no dangling include remains');
});

test('pi bundle metadata records target, skills, and owned flat command files', () => {
  const { bundle } = convert();
  const metadata = JSON.parse(fs.readFileSync(path.join(bundle, '.agent-skill-bundler.json'), 'utf8'));
  assert.equal(metadata.target, 'pi');
  assert.equal(metadata.namespace, 'fixture-forge');
  assert.deepEqual(metadata.skills, ['fixture-forge', 'fixture-forge-foo']);
  assert.equal(metadata.commands, 1);
  assert.deepEqual(metadata.commandFiles, ['fixture-forge-foo.md']);
});

test('CLI install and verify work for Pi under ~/.pi/agent', () => {
  const { bundle } = convert();
  const fakeHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skill-bundler-pi-home-'));
  try {
    execFileSync(process.execPath, [CLI, 'install', bundle, '--home', fakeHome], {
      encoding: 'utf8',
    });
    assert.ok(
      fs.existsSync(path.join(fakeHome, '.pi', 'agent', 'skills', 'fixture-forge', 'fixture-forge', 'SKILL.md')),
      'orchestrator installed under skills/<ns>',
    );
    assert.ok(
      fs.existsSync(path.join(fakeHome, '.pi', 'agent', 'skills', 'fixture-forge', 'fixture-forge-foo', 'SKILL.md')),
      'sub-skill installed under skills/<ns>',
    );
    assert.ok(
      fs.existsSync(path.join(fakeHome, '.pi', 'agent', 'prompts', 'fixture-forge-foo.md')),
      'prompt template installed flat under prompts/',
    );

    const verifyOut = execFileSync(process.execPath, [CLI, 'verify', bundle], {
      encoding: 'utf8',
    });
    assert.match(verifyOut, /verify fixture-forge \(pi\): expected 2, discovered 2/);
    assert.match(verifyOut, /Pi skill layout and frontmatter validated/);
  } finally {
    fs.rmSync(fakeHome, { recursive: true, force: true });
  }
});

test('pi command includes resolve nested includes and rewrite installed shared paths', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skill-bundler-pi-includes-'));
  try {
    const plugin = path.join(root, 'demo');
    const out = path.join(root, 'out');
    const put = (rel, text) => {
      const file = path.join(plugin, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    };
    put('.claude-plugin/plugin.json', JSON.stringify({ name: 'demo' }));
    put(
      'skills/a/SKILL.md',
      '---\ndescription: Skill A.\n---\nUse references/guide.md.\n\n@../shared/guide.md\n\nSee ../shared/guide.md.\n',
    );
    put('skills/a/references/guide.md', 'Skill reference.\n');
    put('skills/shared/guide.md', 'The shared guide.\n');
    put('commands/run.md', '---\ndescription: Run A.\n---\n@../skills/a/SKILL.md\n');
    const r = convertPlugin(plugin, PI, out);
    assert.deepEqual(r.violations, []);
    const command = fs.readFileSync(path.join(out, 'commands', 'demo-run.md'), 'utf8');
    assert.ok(command.includes('The shared guide.'), 'nested include inlined');
    assert.ok(!/@\.\.\/shared/.test(command), 'no unresolved @ include remains');
    assert.ok(
      command.includes('~/.pi/agent/skills/demo/demo-shared/guide.md'),
      'shared path rewritten to explicit installed prompt-template location',
    );
    assert.ok(
      command.includes('~/.pi/agent/skills/demo/demo-a/references/guide.md'),
      'inlined skill resource path rewritten to installed skill location',
    );
    assert.ok(!command.includes('../skills/'), 'no cwd-dependent ../skills path remains');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

function makePlugin(root, ns) {
  const plugin = path.join(root, ns);
  const put = (rel, text) => {
    const file = path.join(plugin, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  };
  put('.claude-plugin/plugin.json', JSON.stringify({ name: ns }));
  put('skills/a/SKILL.md', '---\ndescription: Skill A.\n---\nBody.\n');
  return { plugin, put };
}

test('pi conversion reports cross-plugin flat command filename collisions without deleting', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skill-bundler-pi-collide-'));
  try {
    const out = path.join(root, 'out');
    const demo = makePlugin(root, 'demo');
    demo.put('commands/run.md', '---\ndescription: Run demo.\n---\nRun demo.\n');
    const demoRun = makePlugin(root, 'demo-run');
    demoRun.put('commands/other.md', '---\ndescription: Other.\n---\nOther.\n');
    demoRun.put('commands/demo-run.md', '---\ndescription: Collide.\n---\nCollide.\n');

    assert.deepEqual(convertPlugin(demo.plugin, PI, out).violations, []);
    const r = convertPlugin(demoRun.plugin, PI, out);

    assert.ok(r.violations.some((v) => v.includes('conflicts with a prompt template owned by plugin "demo"')));
    assert.ok(
      fs.readFileSync(path.join(out, 'commands', 'demo-run.md'), 'utf8').includes('Run demo.'),
      'existing plugin command is preserved',
    );
    const metadata = JSON.parse(
      fs.readFileSync(path.join(out, 'demo-run', '.agent-skill-bundler.json'), 'utf8'),
    );
    assert.deepEqual(metadata.commandFiles, ['demo-run-other.md']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pi reinstall removes stale prompt templates after commands are deleted', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skill-bundler-pi-reinstall-'));
  try {
    const out = path.join(root, 'out');
    const home = path.join(root, 'home');
    const demo = makePlugin(root, 'demo');
    demo.put('commands/one.md', '---\ndescription: One.\n---\nOne.\n');
    demo.put('commands/two.md', '---\ndescription: Two.\n---\nTwo.\n');
    convertPlugin(demo.plugin, PI, out);
    const bundle = path.join(out, 'demo');
    execFileSync(process.execPath, [CLI, 'install', bundle, '--home', home], { encoding: 'utf8' });
    const prompts = path.join(home, '.pi', 'agent', 'prompts');
    assert.ok(fs.existsSync(path.join(prompts, 'demo-one.md')));
    assert.ok(fs.existsSync(path.join(prompts, 'demo-two.md')));

    fs.rmSync(path.join(demo.plugin, 'commands', 'two.md'));
    convertPlugin(demo.plugin, PI, out);
    execFileSync(process.execPath, [CLI, 'install', bundle, '--home', home], { encoding: 'utf8' });

    assert.ok(fs.existsSync(path.join(prompts, 'demo-one.md')));
    assert.ok(!fs.existsSync(path.join(prompts, 'demo-two.md')), 'stale prompt template removed');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pi verify and install reject a bundle whose metadata declares a missing prompt template', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skill-bundler-pi-missing-cmd-'));
  try {
    const out = path.join(root, 'out');
    const demo = makePlugin(root, 'demo');
    demo.put('commands/run.md', '---\ndescription: Run.\n---\nRun.\n');
    convertPlugin(demo.plugin, PI, out);
    const bundle = path.join(out, 'demo');
    fs.rmSync(path.join(out, 'commands', 'demo-run.md'));

    for (const cmd of ['verify', 'install']) {
      const args = [CLI, cmd, bundle, ...(cmd === 'install' ? ['--home', path.join(root, 'home')] : [])];
      assert.throws(
        () => execFileSync(process.execPath, args, { encoding: 'utf8', stdio: 'pipe' }),
        (error) => error.status === 1 && /missing command file: commands\/demo-run\.md/.test(error.stderr),
      );
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('pi conversion rejects skills without a non-empty description', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skill-bundler-pi-nodesc-'));
  try {
    const plugin = path.join(root, 'demo');
    const put = (rel, text) => {
      const file = path.join(plugin, rel);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
    };
    put('.claude-plugin/plugin.json', JSON.stringify({ name: 'demo' }));
    put('skills/a/SKILL.md', '# No frontmatter\n');
    const r = convertPlugin(plugin, PI, path.join(root, 'out'));
    assert.ok(r.violations.some((v) => v.includes('missing required non-empty frontmatter description')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('recursive include cycles are reported instead of expanding repeatedly', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skill-bundler-include-cycle-'));
  try {
    const plugin = makePlugin(root, 'demo');
    plugin.put('commands/run.md', '---\ndescription: Run.\n---\n@loop.md\n');
    plugin.put('commands/loop.md', '@loop.md\n');
    const r = convertPlugin(plugin.plugin, PI, path.join(root, 'out'));
    assert.ok(r.violations.some((v) => v.includes('include cycle detected')));
    const command = fs.readFileSync(path.join(root, 'out', 'commands', 'demo-run.md'), 'utf8');
    assert.ok((command.match(/inlined: loop\.md/g) ?? []).length <= 2, 'cycle does not keep expanding');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verify/install infer pi from a target-named path when metadata is absent', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-skill-bundler-pi-path-'));
  try {
    const out = path.join(root, 'apcore-pi');
    const home = path.join(root, 'home');
    const demo = makePlugin(root, 'demo');
    demo.put('commands/run.md', '---\ndescription: Run.\n---\nRun.\n');
    convertPlugin(demo.plugin, PI, out);
    const bundle = path.join(out, 'demo');
    fs.rmSync(path.join(bundle, '.agent-skill-bundler.json'));

    const verifyOut = execFileSync(process.execPath, [CLI, 'verify', bundle], { encoding: 'utf8' });
    assert.match(verifyOut, /verify demo \(pi\): expected 2, discovered 2/);
    execFileSync(process.execPath, [CLI, 'install', bundle, '--home', home], { encoding: 'utf8' });
    assert.ok(fs.existsSync(path.join(home, '.pi', 'agent', 'skills', 'demo', 'demo', 'SKILL.md')));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
