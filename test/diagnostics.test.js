import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DiagnosticLog } from '../lib/core/diagnostics.js';
import { GitCommitService } from '../lib/core/service.js';
import { InstructionStore } from '../lib/core/store.js';
import { git } from '../lib/core/git.js';

const base = fileURLToPath(new URL('../.agent-work/tmp/diagnostic-fixture/', import.meta.url));
async function fixture(t) {
  await mkdir(base, { recursive: true });
  const profile = await mkdtemp(join(base, 'profile-'));
  assert.equal(join(profile, '..') + '/', base);
  t.after(() => rm(profile, { recursive: true, force: true }));
  return profile;
}
const parse = data => data.trim().split('\n').map(line => JSON.parse(line));
const finish = kind => ({ type: 'finish', reason: { kind } });
const text = (text, index = 0) => ({ type: 'text-delta', index, text });

async function host(t, stream) {
  const profile = await fixture(t);
  const root = join(profile, 'repo');
  await mkdir(root);
  await git(root, ['init', '-b', 'main']);
  await git(root, ['config', 'user.name', 'Fixture']);
  await git(root, ['config', 'user.email', 'fixture@example.invalid']);
  await git(root, ['config', 'core.hooksPath', join(root, '.git', 'hooks')]);
  await git(root, ['config', 'commit.gpgsign', 'false']);
  await writeFile(join(root, 'base.txt'), 'base\n');
  await git(root, ['add', '.']);
  await git(root, ['commit', '-m', 'initial']);
  const store = new InstructionStore(join(profile, 'settings.json'));
  await store.save(null, { model: { provider: 'fixture', model: 'model/example' } });
  const path = join(profile, 'errors.jsonl');
  const writeErrors = [];
  const diagnostics = new DiagnosticLog(path, error => writeErrors.push(error));
  const service = new GitCommitService({ llm: { resolveModelInfo: async () => ({}), stream } }, { store, notifier: null, diagnostics });
  t.after(() => service.close());
  return { service, root, path, store, writeErrors };
}

test('upstream invalid response preserves received blocks and failure facts after a successful retry', async t => {
  let calls = 0;
  const { service, root, path, writeErrors } = await host(t, async function* (options) {
    assert.equal(options.purpose, 'git-commit.generate');
    if (++calls === 1) {
      yield { type: 'reasoning-delta', index: 0, text: 'First reasoning line\nSecond reasoning line\nAuthorization: Bearer abc' };
      yield { type: 'reasoning-delta', index: 0, text: 'DEF_123' };
      yield text('first line\n', 1);
      yield text('last line', 1);
      yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 4 } };
      yield { type: 'finish', reason: { kind: 'error', failure: {
        code: 'INVALID_RESPONSE', status: 502, requestId: 'fixture-request-a',
        message: 'Model produced an invalid response\npassword=fixturePasswordDoNotLog',
      } }, replayState: { response: 'private replay must stay out' } };
      return;
    }
    yield text('fix: save test change');
    yield finish('stop');
  });
  await writeFile(join(root, 'change.txt'), 'sentinel only present in the prompt\n');
  const result = await service.commit({ cwd: root, sessionId: 'session-private' });
  assert.equal(result.success, true, result.error);
  assert.equal(calls, 2);
  assert.deepEqual(writeErrors, []);
  const log = await readFile(path, 'utf8');
  const [model, retry] = parse(log);
  assert.equal(parse(log).length, 2);
  assert.equal(model.operation, 'model');
  assert.equal(model.stage, 'generate');
  assert.equal(model.model, 'model/example');
  assert.equal(model.attempt, 1);
  assert.equal(model.reason, 'invalid_response');
  assert.equal(model.modelResponse.code, 'INVALID_RESPONSE');
  assert.equal(model.modelResponse.providerRequestId, 'fixture-request-a');
  assert.equal(model.modelResponse.status, 502);
  assert.equal(model.modelResponse.usage.outputTokens, 4);
  assert.equal(model.modelResponse.blocks[0].type, 'reasoning');
  assert.match(model.modelResponse.blocks[0].text, /First reasoning line\nSecond reasoning line/);
  assert.deepEqual(model.modelResponse.blocks[1], { type: 'text', text: 'first line\nlast line' });
  assert.equal(model.commitId, retry.commitId);
  assert.equal(model.repositoryKey, retry.repositoryKey);
  assert.equal(retry.willRetry, true);
  assert.doesNotMatch(log, /abcDEF_123|fixturePasswordDoNotLog|sentinel only present|private replay|session-private|fix: save test change/);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test('invalid classifier and empty final content are separately logged without changing Git safety', async t => {
  const { service, root, path, store } = await host(t, async function* (options) {
    if (options.purpose === 'git-commit.classify') {
      yield text('not JSON\nclassifier final line');
      yield finish('stop');
    } else {
      yield { type: 'reasoning-delta', index: 0, text: 'reasoning without final text' };
      yield finish('max-tokens');
    }
  });
  await store.save(null, { retryCount: 0 });
  await writeFile(join(root, 'large.txt'), 'one changed line ' + 'x'.repeat(61000) + '\n');
  const result = await service.commit({ cwd: root });
  assert.equal(result.success, false);
  assert.equal((await git(root, ['log', '-1', '--format=%s'])).trim(), 'initial');
  assert.equal((await git(root, ['diff', '--cached', '--name-only'])).trim(), 'large.txt');
  const [classifier, generation, commit] = parse(await readFile(path, 'utf8'));
  assert.equal(classifier.reason, 'invalid_classification_json');
  assert.equal(classifier.stage, 'classify');
  assert.equal(classifier.modelResponse.blocks[0].text, 'not JSON\nclassifier final line');
  assert.equal(generation.stage, 'generate');
  assert.equal(generation.reason, 'empty_text');
  assert.equal(generation.modelResponse.finish, 'max-tokens');
  assert.equal(generation.modelResponse.blocks[0].text, 'reasoning without final text');
  assert.equal(commit.willRetry, false);
});

test('diagnostics rotate only between complete JSONL entries and a failed sink stays advisory', async t => {
  const profile = await fixture(t);
  const path = join(profile, 'events.jsonl');
  const warnings = [];
  const log = new DiagnosticLog(path, error => warnings.push(error), 128);
  const line = 'response-prefix\n' + 'large '.repeat(100) + '\nresponse-tail';
  await Promise.all([
    log.record({ operation: 'model', stage: 'generate', reason: 'missing_finish', response: { blocks: () => [{ type: 'text', text: line }] } }),
    log.record({ operation: 'push', stage: 'execution', reason: 'git_failed' }),
  ]);
  assert.equal(parse(await readFile(path + '.1', 'utf8'))[0].modelResponse.blocks[0].text, line);
  assert.equal(parse(await readFile(path, 'utf8'))[0].operation, 'push');
  const broken = new DiagnosticLog(profile, error => warnings.push(error));
  await broken.record({ operation: 'status', stage: 'host', reason: 'request_failed' });
  await broken.record({ operation: 'status', stage: 'host', reason: 'request_failed' });
  assert.equal(warnings.length, 1);
});

test('dirty merge preflight is retained with its stage and no mutation', async t => {
  const { service, root, path } = await host(t, () => assert.fail('merge should not call model'));
  await git(root, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
  await git(root, ['switch', '-c', 'feature']);
  await writeFile(join(root, 'untracked.txt'), 'local changes');
  const result = await service.mergeAndDelete({ cwd: root });
  assert.equal(result.success, false);
  assert.equal((await git(root, ['branch', '--show-current'])).trim(), 'feature');
  const [entry] = parse(await readFile(path, 'utf8'));
  assert.equal(entry.stage, 'preflight');
  assert.equal(entry.reason, 'dirty_worktree');
  assert.equal(entry.merged, false);
  assert.equal(entry.deleted, false);
});
