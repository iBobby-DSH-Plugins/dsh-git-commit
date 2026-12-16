import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from '../lib/core/git.js';
import { GitCommitService } from '../lib/core/service.js';
import { InstructionStore } from '../lib/core/store.js';
import { ModelConcurrency } from '../lib/core/model-concurrency.js';
import { DEFAULT_IGNORED_SUBREPOSITORY_DIRS, DEFAULT_MODEL_CONCURRENCY, modelConcurrencyKey } from '../lib/protocol.js';

const model = (name, provider = 'fixture') => ({ provider, model: name });
const host = {
  get: () => undefined,
  llm: { resolveModelInfo: async () => ({ reasoning: { efforts: [{ id: 'off' }] } }) },
};
const deferred = () => Promise.withResolvers();

async function repo(root) {
  await mkdir(root, { recursive: true });
  await git(root, ['init', '-b', 'main']);
  await git(root, ['config', 'core.hooksPath', join(root, '.git', 'hooks')]);
  await git(root, ['config', 'user.name', 'Fixture']);
  await git(root, ['config', 'user.email', 'fixture@example.invalid']);
  await writeFile(join(root, 'file.txt'), 'initial\n');
  await git(root, ['add', 'file.txt']);
  await git(root, ['commit', '-m', 'initial']);
  return root;
}

async function fixture(run, options = {}) {
  const base = await realpath(await mkdtemp(join(tmpdir(), 'dgc-workspace-')));
  const store = new InstructionStore(join(base, 'settings.json'));
  const service = new GitCommitService(host, { store, notifier: null, ...options });
  try { await run(base, service); }
  finally { service.close(); await rm(base, { recursive: true, force: true }); }
}

test('recursive preview finds independent roots with duplicate names, but not links, submodules or linked worktrees', async () => fixture(async (base, service) => {
  const main = await repo(join(base, 'projects'));
  const source = await repo(join(base, 'source'));
  await Promise.all([
    repo(join(main, 'area-a', 'shared')),
    repo(join(main, 'area-b', 'shared')),
    repo(join(main, 'single', 'deep', 'only')),
  ]);
  await git(main, ['-c', 'protocol.file.allow=always', 'submodule', 'add', source, 'module']);
  await git(main, ['worktree', 'add', '-b', 'linked', join(main, 'linked')]);
  await symlink(source, join(main, 'symlink'), 'dir');
  const inventory = await service.workspaceRepositories({ cwd: main });
  assert.equal(inventory.includeSubrepositories, true);
  const preview = await service.workspaceRepositories({ cwd: main, discover: true });
  assert.deepEqual(inventory, preview);
  assert.equal(preview.root, main);
  assert.equal(preview.scanError, undefined);
  assert.deepEqual(preview.children.map(({ name, relativePath }) => [name, relativePath]), [
    ['shared', 'area-a/shared'], ['shared', 'area-b/shared'], ['only', 'single/deep/only'],
  ]);
}));

test('non-Git workspace inclusion defaults on and persists explicit opt-outs without exclusions', async () => fixture(async (base, service) => {
  const plain = join(base, 'parent');
  const child = await repo(join(plain, 'area', 'repo'));
  assert.equal((await service.settings({ cwd: plain })).includeSubrepositories, true);
  const inventory = await service.workspaceRepositories({ cwd: plain });
  assert.equal(inventory.root, null);
  assert.deepEqual(inventory.children.map(entry => entry.root), [child]);
  await writeFile(join(child, 'file.txt'), 'changed from non-Git workspace\n');
  assert.equal((await service.commit({ cwd: child, workspaceCwd: plain, batch: true, message: 'test: non-Git workspace batch' })).success, true);

  const disabled = await service.saveSettings({ cwd: plain, patch: { includeSubrepositories: false } });
  assert.equal(disabled.includeSubrepositories, false);
  assert.deepEqual(disabled.excludedSubrepositoryPaths, []);
  assert.equal((await new InstructionStore(join(base, 'settings.json')).get(null, { directory: plain })).includeSubrepositories, false);
  assert.equal((await service.settings({ cwd: child })).includeSubrepositories, true, 'the child workspace has its own default');
  assert.deepEqual((await service.workspaceRepositories({ cwd: plain })).children, []);
  assert.deepEqual((await service.workspaceRepositories({ cwd: plain, discover: true })).children.map(entry => entry.root), [child]);
  assert.match((await service.commit({ cwd: child, workspaceCwd: plain, batch: true, message: 'test: disabled batch' })).error, /not enabled/);
  await service.saveSettings({ cwd: plain, patch: { includeSubrepositories: true } });
  assert.deepEqual((await service.workspaceRepositories({ cwd: plain })).children.map(entry => entry.root), [child]);
}));

test('workspace checkbox edits preserve independent paths, preview unchecked roots, and gate grouped operations', async () => fixture(async (base, service) => {
  const main = await repo(join(base, 'workspace'));
  const [unchecked, selected] = await Promise.all([
    repo(join(main, 'area-a', 'tool')), repo(join(main, 'area-b', 'tool')),
  ]);
  // Existing v1 settings used a boolean and keep all children selected until individually unchecked.
  await writeFile(join(base, 'settings.json'), JSON.stringify({ version: 1, workspaces: { [main]: true } }));
  assert.equal((await service.settings({ cwd: main })).includeSubrepositories, true);
  assert.deepEqual((await service.settings({ cwd: main })).excludedSubrepositoryPaths, []);
  await Promise.all(['area-a/tool', 'area-b/tool'].map(path =>
    service.saveSettings({ cwd: main, patch: { subrepositorySelection: { [path]: false } } })));
  assert.deepEqual((await service.workspaceRepositories({ cwd: main })).children, []);
  await service.saveSettings({ cwd: main, patch: { includeSubrepositories: false } });
  assert.equal((await service.settings({ cwd: main })).includeSubrepositories, false);
  await service.saveSettings({ cwd: main, patch: { includeSubrepositories: true, subrepositorySelection: { 'area-b/tool': true } } });
  assert.deepEqual((await service.settings({ cwd: main })).excludedSubrepositoryPaths, ['area-a/tool']);
  assert.deepEqual((await service.settings({ cwd: unchecked })).excludedSubrepositoryPaths, []);
  assert.deepEqual((await service.workspaceRepositories({ cwd: main, discover: true })).children.map(child => child.root), [unchecked, selected]);
  assert.deepEqual((await service.workspaceRepositories({ cwd: main })).children.map(child => child.root), [selected]);
  await assert.rejects(service.saveSettings({ cwd: main, patch: { subrepositorySelection: { '../outside': false } } }), /workspace-relative path/);

  await writeFile(join(unchecked, 'file.txt'), 'modified\n');
  assert.match((await service.commit({ cwd: unchecked, workspaceCwd: main, batch: true, message: 'test: excluded root' })).error, /not selected/);
  assert.equal((await service.commit({ cwd: main, workspaceCwd: main, batch: true, message: 'test: main skips nested roots' })).status, 'skipped');
  assert.equal((await service.commit({ cwd: unchecked, message: 'test: direct commit still works' })).success, true);
}));

test('ignored directory names prune any depth and protect grouped staging without changing explicit staging', async () => fixture(async (base, service) => {
  const main = await repo(join(base, 'workspace'));
  const own = 'areas/cache';
  await mkdir(join(main, own), { recursive: true });
  await writeFile(join(main, own, 'tracked'), 'original\n');
  await git(main, ['add', '--', own + '/tracked']);
  await git(main, ['commit', '-m', 'track a file in a future ignored directory']);
  const [ignored, decoy, scratch, dependency] = await Promise.all([
    repo(join(main, own, 'repo')),
    repo(join(main, 'cache-copy', 'repo')),
    repo(join(main, 'areas', '.agent-work', 'scratch')),
    repo(join(main, 'areas', 'node_modules', 'dependency')),
  ]);
  await mkdir(join(main, own, 'invalid'), { recursive: true });
  await writeFile(join(main, own, 'invalid', '.git'), 'invalid git marker\n');
  const preview = () => service.workspaceRepositories({ cwd: main, discover: true });
  const group = () => service.workspaceRepositories({ cwd: main });
  const save = patch => service.saveSettings({ cwd: main, patch });
  const baseline = await preview();
  assert.deepEqual(baseline.ignoredSubrepositoryDirs, DEFAULT_IGNORED_SUBREPOSITORY_DIRS);
  assert.deepEqual(baseline.children.map(child => child.root), [ignored, decoy]);
  assert.match(baseline.scanError, /^areas\/cache\/invalid: fatal: invalid gitfile format/);
  assert.equal(baseline.scanErrorKind, undefined, 'an unrecognized failure stays a plain reason');
  await save({ subrepositorySelection: { 'areas/cache/repo': false } });
  assert.deepEqual((await save({ ignoredSubrepositoryDirs: [' .agent-work ', 'cache', 'cache'] })).ignoredSubrepositoryDirs, ['.agent-work', 'cache']);
  const pruned = await preview();
  assert.deepEqual(pruned.children.map(child => child.root), [dependency, decoy], 'explicit rules replace the defaults and match names, not prefixes');
  assert.equal(pruned.scanError, undefined, 'the invalid .git under the ignored directory is not visited');
  assert.deepEqual((await new InstructionStore(join(base, 'settings.json')).get(main)).ignoredSubrepositoryDirs, ['.agent-work', 'cache']);
  assert.deepEqual((await service.settings({ cwd: ignored })).ignoredSubrepositoryDirs, DEFAULT_IGNORED_SUBREPOSITORY_DIRS, 'rules are workspace-local');
  for (const invalid of [['areas/cache'], ['..'], ['cache\\repo'], [2]])
    await assert.rejects(save({ ignoredSubrepositoryDirs: invalid }), /directory name/);

  await writeFile(join(main, own, 'tracked'), 'ignore this worktree edit\n');
  await writeFile(join(main, 'file.txt'), 'ordinary edit\n');
  const grouped = { cwd: main, workspaceCwd: main };
  const status = await service.status(grouped);
  assert.deepEqual([status.additions, status.deletions], [1, 1]);
  assert.match((await service.commit({ cwd: ignored, workspaceCwd: main, message: 'test: deny ignored target' })).error, /no longer a repository/);
  assert.equal((await service.status({ cwd: ignored })).isRepository, true, 'opening it directly is unaffected');
  const result = await service.commit({ ...grouped, message: 'test: commit ordinary edit' });
  assert.equal(result.success, true, result.error);
  assert.equal(await git(main, ['show', 'HEAD:' + own + '/tracked']), 'original\n');
  await git(main, ['add', '--', own + '/tracked']);
  const explicit = await service.commit({ ...grouped, message: 'test: commit explicitly staged file' });
  assert.equal(explicit.success, true, explicit.error);
  assert.equal(explicit.scope, 'staged');
  assert.equal(await git(main, ['show', 'HEAD:' + own + '/tracked']), 'ignore this worktree edit\n');

  await save({ ignoredSubrepositoryDirs: [] });
  assert.deepEqual((await preview()).children.map(child => child.root), [scratch, ignored, dependency, decoy]);
  assert.deepEqual((await group()).children.map(child => child.root), [scratch, dependency, decoy], 'checkbox choice survives hiding and showing');
  await save({ ignoredSubrepositoryDirs: null, includeSubrepositories: false });
  assert.deepEqual((await group()).children, []);
  assert.deepEqual((await preview()).children.map(child => child.root), [ignored, decoy]);
}));

test('expanded defaults prune common trees and a workspace can opt tracked vendor files and nested repositories back in', async () => fixture(async (base, service) => {
  const main = await repo(join(base, 'workspace'));
  const tracked = ['packages/vendor/maintained.txt', 'packages/build/template.txt'];
  for (const directory of ['packages/vendor', 'packages/build']) await mkdir(join(main, directory), { recursive: true });
  for (const path of tracked) await writeFile(join(main, path), 'original\n');
  await git(main, ['add', '--', ...tracked]);
  await git(main, ['commit', '-m', 'track maintained vendor and build files']);
  const child = await repo(join(main, 'packages/vendor/tool'));
  for (const path of tracked) await writeFile(join(main, path), 'original\nupdated\n');

  const preview = () => service.workspaceRepositories({ cwd: main, discover: true });
  const scope = { cwd: main, workspaceCwd: main };
  const defaults = (await preview()).ignoredSubrepositoryDirs;
  assert.deepEqual(defaults, [
    '.agent-work', 'node_modules', '.pnpm-store', '.venv', '.uv-cache', '__pycache__',
    '.svelte-kit', '.wrangler', '.cache', 'target', '.build', 'build', 'dist', 'out', 'vendor',
    'git-worktree', 'worktrees', '.worktrees',
  ]);
  assert.deepEqual((await preview()).children, []);
  assert.equal((await service.status(scope)).hasChanges, false);

  const override = defaults.filter(name => name !== 'vendor');
  await service.saveSettings({ cwd: main, patch: { ignoredSubrepositoryDirs: override } });
  assert.deepEqual((await new InstructionStore(join(base, 'settings.json')).get(main)).ignoredSubrepositoryDirs, override);
  assert.deepEqual((await service.settings({ cwd: child })).ignoredSubrepositoryDirs, defaults, 'the nested workspace keeps its own defaults');
  assert.deepEqual((await preview()).children.map(entry => entry.root), [child]);
  assert.equal((await service.status(scope)).additions, 1, 'vendor files are counted but build files remain excluded');
  const result = await service.commit({ ...scope, message: 'test: include maintained vendor files' });
  assert.equal(result.success, true, result.error);
  assert.equal(await git(main, ['show', 'HEAD:' + tracked[0]]), 'original\nupdated\n');
  assert.equal(await git(main, ['show', 'HEAD:' + tracked[1]]), 'original\n');

  await service.saveSettings({ cwd: main, patch: { ignoredSubrepositoryDirs: null } });
  const restored = await preview();
  assert.deepEqual(restored.ignoredSubrepositoryDirs, defaults);
  assert.deepEqual(restored.children, []);
}));

test('default ignore rules prune uv cache git placeholders before Git confirms them', async () => fixture(async (base, service) => {
  const main = await repo(join(base, 'workspace'));
  const cache = join(main, '.uv-cache', 'sdists-v9');
  await mkdir(cache, { recursive: true });
  await writeFile(join(cache, '.git'), '');
  await writeFile(join(cache, '.gitignore'), '*');
  const preview = await service.workspaceRepositories({ cwd: main, discover: true });
  assert.ok(preview.ignoredSubrepositoryDirs.includes('.uv-cache'));
  assert.deepEqual(preview.children, []);
  assert.equal(preview.scanError, undefined, 'the empty .git placeholder is not a subrepository failure');
}));

test('group staging excludes nested roots under ignored directories without a partial add failure', async () => fixture(async (base, service) => {
  const main = await repo(join(base, 'workspace'));
  const nested = 'ignored/tool[1]';
  await mkdir(join(main, nested), { recursive: true });
  await writeFile(join(main, '.gitignore'), '/ignored/\n');
  await writeFile(join(main, nested, 'legacy.txt'), 'tracked before becoming a nested repo\n');
  await git(main, ['add', '.gitignore']);
  await git(main, ['add', '-f', '--', ':(literal)' + nested + '/legacy.txt']);
  await git(main, ['commit', '-m', 'track a file below the ignored directory']);
  const child = await repo(join(main, nested));
  await writeFile(join(child, 'legacy.txt'), 'belongs to the nested root now\n');
  await writeFile(join(main, 'file.txt'), 'main edit\n');

  const workspace = await service.workspaceRepositories({ cwd: main });
  assert.deepEqual(workspace.children.map(({ relativePath }) => relativePath), [nested]);
  const status = await service.status({ cwd: main, workspaceCwd: main });
  assert.deepEqual([status.branch, status.additions, status.deletions], ['main', 1, 1]);
  const result = await service.commit({ cwd: main, workspaceCwd: main, message: 'test: commit only the main edit' });
  assert.equal(result.success, true, result.error);
  assert.equal(result.scope, 'all');
  assert.equal(await git(main, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD']), 'file.txt\n');
  assert.equal(await git(main, ['show', 'HEAD:' + nested + '/legacy.txt']), 'tracked before becoming a nested repo\n');
  assert.equal(await git(main, ['diff', '--cached', '--name-only']), '');
}));

test('group commits resolve each target independently and do not automatically stage an embedded Git root', async () => {
  const seen = new Map();
  const selections = new Map();
  await fixture(async (base, service) => {
    const main = await repo(join(base, 'projects'));
    const [child, overridden, failed, clean] = await Promise.all([
      repo(join(main, 'nest', 'repo[1]')), repo(join(main, 'overridden')),
      repo(join(main, 'failed')), repo(join(main, 'clean')),
    ]);
    await service.saveSettings({ cwd: main, patch: {
      includeSubrepositories: true, model: model('global'), repositoryModel: model('parent'),
      globalInstruction: 'global rule', repositoryInstruction: 'parent rule', inheritGlobal: false,
    } });
    await service.saveSettings({ cwd: overridden, patch: {
      repositoryModel: model('explicit'), repositoryInstruction: 'own rule', inheritGlobal: true,
    } });
    await Promise.all([main, child, overridden, failed].map(root => writeFile(join(root, 'file.txt'), 'changed\n')));
    const results = await Promise.all([main, child, overridden, failed, clean].map(cwd =>
      service.commit({ cwd, workspaceCwd: main, batch: true, sessionId: 'requesting-session' })));
    assert.deepEqual(results.map(x => x.status), ['success', 'success', 'success', 'failure', 'skipped'], JSON.stringify(results));
    assert.match(results[3].error, /fixture model failure/);
    assert.deepEqual((await git(main, ['ls-tree', '-r', '--name-only', 'HEAD'])).trim().split('\n'), ['file.txt']);
    assert.equal((await service.commit({ cwd: main, workspaceCwd: main, batch: true })).status, 'skipped', 'nested worktrees alone do not make the main repository dirty');
    assert.equal((await git(failed, ['diff', '--cached', '--name-only'])).trim(), 'file.txt');
    assert.equal(seen.get(child).repositoryInstruction, 'parent rule');
    assert.equal(seen.get(child).inheritGlobal, false);
    assert.equal(selections.get(child), 'parent');
    assert.equal(seen.get(overridden).repositoryInstruction, 'own rule');
    assert.equal(seen.get(overridden).inheritGlobal, true);
    assert.equal(selections.get(overridden), 'explicit');
    assert.equal(seen.has(clean), false);
    await writeFile(join(child, 'file.txt'), 'standalone\n');
    assert.equal((await service.commit({ cwd: child })).success, true);
    assert.equal(selections.get(child), 'global');
    assert.equal(seen.get(child).repositoryInstruction, '');
    assert.equal(seen.get(child).inheritGlobal, true);
    const outside = await repo(join(base, 'outside'));
    assert.match((await service.commit({ cwd: outside, workspaceCwd: main, message: 'test: outside' })).error, /no longer a repository/);
    await service.saveSettings({ cwd: main, patch: { includeSubrepositories: false } });
    assert.match((await service.commit({ cwd: child, workspaceCwd: main, message: 'test: disabled' })).error, /not enabled/);
  }, {
    generator: async (snapshot, settings, ask) => {
      seen.set(snapshot.root, settings);
      if (snapshot.root.endsWith('/failed')) throw new Error('fixture model failure');
      selections.set(snapshot.root, await ask({ system: '', prompt: '', maxTokens: 50, purpose: 'generate' }));
      return 'test: commit fixture changes';
    },
    callModel: async ({ selection }) => selection.model,
  });
});

test('model limits share actual provider/model across sessions, explicit repos and global inheritance', { timeout: 15000 }, async () => {
  const entered = new Map();
  const release = new Map();
  const allStarted = deferred();
  const count = new Map();
  const peaks = new Map();
  const targetNames = ['global-inherit', 'global-explicit', 'nonglobal-a', 'nonglobal-b', 'other-provider'];
  for (const name of targetNames) release.set(name, deferred());
  await fixture(async (base, service) => {
    const roots = await Promise.all(targetNames.map(name => repo(join(base, name))));
    const limits = Object.fromEntries([model('global'), model('specific'), model('specific', 'other')].map(item => [modelConcurrencyKey(item), 1]));
    await service.saveSettings({ patch: { model: model('global'), modelConcurrency: limits } });
    for (const [idx, selection] of [[1, model('global')], [2, model('specific')], [3, model('specific')], [4, model('specific', 'other')]])
      await service.saveSettings({ cwd: roots[idx], patch: { repositoryModel: selection } });
    await assert.rejects(service.saveSettings({ patch: { modelConcurrency: { [modelConcurrencyKey(model('global'))]: 0 } } }), /positive safe integer/);
    assert.deepEqual((await service.settings({ cwd: roots[3] })).modelConcurrency, limits);
    await Promise.all(roots.map(root => writeFile(join(root, 'file.txt'), 'changed\n')));
    const commits = roots.map((cwd, idx) => service.commit({ cwd, sessionId: targetNames[idx] }));
    try {
      await allStarted.promise;
      assert.equal(entered.size, 3);
      assert.equal(count.size, 3, 'another provider with the same model ID has independent slots');
    } finally {
      for (const item of release.values()) item.resolve();
    }
    assert.deepEqual((await Promise.all(commits)).map(x => x.status), Array(5).fill('success'));
    assert.deepEqual([...peaks.values()], [1, 1, 1]);
  }, {
    generator: async (_snapshot, _settings, ask) => {
      await ask({ system: '', prompt: '', maxTokens: 50, purpose: 'generate' });
      return 'test: commit with shared limit';
    },
    callModel: async ({ sessionId, selection }) => {
      const key = modelConcurrencyKey(selection);
      const active = (count.get(key) ?? 0) + 1;
      count.set(key, active);
      peaks.set(key, Math.max(active, peaks.get(key) ?? 0));
      entered.set(sessionId, key);
      if (count.size === 3) allStarted.resolve();
      await release.get(sessionId).promise;
      count.set(key, count.get(key) - 1);
      return 'test: message';
    },
  });
});

test('model slots default to four, react to changed limits and remove aborted waiters', async () => {
  const queue = new ModelConcurrency();
  const release = deferred();
  const abort = new AbortController();
  const started = [];
  const run = (id, signal) => queue.run('same', DEFAULT_MODEL_CONCURRENCY, signal, async () => {
    started.push(id);
    await release.promise;
  });
  const calls = [1, 2, 3, 4, 5].map(id => run(id));
  const cancelled = assert.rejects(run(6, abort.signal), /cancelled/);
  await Promise.resolve();
  assert.deepEqual(started, [1, 2, 3, 4]);
  abort.abort(new Error('cancelled'));
  queue.setLimit('same', 5);
  await Promise.resolve();
  assert.deepEqual(started, [1, 2, 3, 4, 5]);
  release.resolve();
  await Promise.all([...calls, cancelled]);
  queue.close();
});
