import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { codexCommandPolicy, codexMatchingCommands, codexMatchingSkills, codexPromptless } from '../src/shared/codex-commands';
import { CLI_COMMANDS, sendableCommand } from '../src/shared/cli-commands';
import { codexSkillItems, codexSkillsScript } from '../src/codex/skills';
import { applyCompletion, completionAt } from '../src/renderer/completion-input';

const kind = (text: string) => codexCommandPolicy(text).kind;
const message = (text: string) => { const policy = codexCommandPolicy(text); return policy.kind === 'block' ? policy.message : ''; };

test('codex commands: routed, sent, terminal-only and unknown names (0.177.3 SlashCommand)', () => {
  assert.deepEqual(codexCommandPolicy('/model'), { kind: 'route', name: 'model', target: 'model' });
  assert.deepEqual(codexCommandPolicy('/fork'), { kind: 'route', name: 'fork', target: 'fork' });
  assert.deepEqual(codexCommandPolicy('/side what is this'), { kind: 'route', name: 'side', target: 'btw' });
  assert.deepEqual(codexCommandPolicy('/btw what is this'), { kind: 'route', name: 'btw', target: 'btw' });
  assert.deepEqual(codexCommandPolicy('/goal'), { kind: 'route', name: 'goal', target: 'goal' });
  for (const text of ['/compact', '/clear', '/new', '/init', '/plan', '/plan draft it', '/stop', '/clean', '/rename A title', '/review the last commit',
    '/goal write tests', '/goal clear', '/goal PAUSE', '/goal resume', '/goooal write tests'])
    assert.equal(kind(text), 'send', text);
  // Bare /review and /rename open Codex's own panels; /goal edit its goal editor; Claude Code's clear words would set a goal.
  assert.match(message('/review'), /\/review/);
  assert.match(message('/rename'), /\/rename/);
  assert.match(message('/goal edit'), /\/goal edit/);
  assert.match(message('/goal stop'), /\/goal clear/);
  assert.match(message(`/goal ${'x'.repeat(4001)}`), /4000/);
  assert.equal(kind(`/goal ${'字'.repeat(4000)}`), 'send');
  for (const name of ['permissions', 'resume', 'status', 'diff', 'ps', 'statusline', 'title', 'quit', 'exit', 'copy', 'agents', 'subagents', 'skills', 'fast', 'cwd'])
    assert.match(message(`/${name}`), /终端|terminal/, name);
  // Codex matches names exactly and refuses others: so does Lectern, before anything is typed (and a skill is $name).
  for (const text of ['/foo', '/Compact', '/my-skill do it']) assert.match(message(text), /\$/, text);
  assert.throws(() => sendableCommand('codex', '/foo'), /Codex CLI/);
  assert.equal(sendableCommand('codex', '/compact'), undefined);
  assert.equal(sendableCommand('codex', '$my-skill do it'), undefined);
  assert.equal(kind('/tmp/a.txt is here'), 'text');
  assert.equal(kind(' /compact'), 'send');
});

test('codex commands: what writes no prompt; the / list and the $ list', () => {
  for (const text of ['/compact', '/rename x', '/goal x', '/clear', '/new', '/stop', '/init', '/plan go', '/review x']) assert.equal(codexPromptless(text), true, text);
  for (const text of ['hello', '/tmp/x', '$skill do it']) assert.equal(codexPromptless(text), false, text);
  const skills = [{ value: 'proj-skill', kind: 'skill' as const, source: 'project' as const }];
  const all = codexMatchingCommands('', skills).map(item => item.value);
  assert.deepEqual(all.slice(0, 7), ['compact', 'model', 'fork', 'side', 'goal', 'plan', 'review']);
  assert.ok(all.includes('proj-skill') && all.includes('clear') && !all.includes('permissions') && !all.includes('btw'));
  assert.deepEqual(codexMatchingCommands('re', skills).map(item => item.value), ['review', 'rename']);
  assert.deepEqual(codexMatchingCommands('proj', skills).map(item => item.value), ['proj-skill']);
  assert.deepEqual(codexMatchingSkills('pro', skills), skills);
  assert.equal(CLI_COMMANDS.codex.skills?.sigil, '$');
  assert.equal(CLI_COMMANDS.claude.skills, undefined);
});

test('codex skills: read from `codex debug prompt-input` (sandbox sample), each with where it comes from', () => {
  const output = readFileSync(path.join(import.meta.dirname, 'fixtures/codex/skills/prompt-input.txt'), 'utf8');
  assert.deepEqual(codexSkillItems(output).map(item => `${item.value}:${item.source}`), ['imagegen:builtin', 'openai-docs:builtin',
    'skill-creator:builtin', 'skill-installer:builtin', 'proj-skill:project', 'repo-skill:project', 'home-skill:user', 'user-skill:user']);
  assert.ok(codexSkillItems(output).every(item => item.kind === 'skill'));
  // A folder below the repository that holds the skills, descriptions shown, a plugin's, a name Codex could not mention.
  const instructions = ['<skills_instructions>', '### Skill roots', '- `r0` = `/home/user/project/.agents/skills`', '### Available skills',
    '- repo: Does a thing (with parens). (file: r0/repo/SKILL.md)', '- tools:lint: Lints. (file: /home/user/.codex/plugins/cache/x/tools/1.0/skills/lint/SKILL.md)',
    '- bad name: x (file: r0/bad/SKILL.md)', '</skills_instructions>'].join('\n');
  const json = JSON.stringify([{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: instructions }] }]);
  assert.deepEqual(codexSkillItems(`/home/user\0/home/user/project/sub\0${json}`).map(item => `${item.value}:${item.source}`), ['repo:project', 'tools:lint:plugin']);
  assert.deepEqual(codexSkillItems(`/home/user\0/home/user\0[]`), []);
  assert.throws(() => codexSkillItems('/home/user\0/x\0not json'), /Codex CLI/);
  assert.match(codexSkillsScript('codex', '~/my project'), /^cd "\$HOME"\/'my project' \|\| exit 1\n.*\n'codex' debug prompt-input 2>\/dev\/null$/);
});

test('codex skills in the box: `$` opens the list where a word starts, and a pick inserts $name', () => {
  assert.deepEqual(completionAt('use $pro', 8, 8, '$'), { kind: 'skill', prefix: 'pro', start: 4, end: 8 });
  assert.deepEqual(completionAt('$', 1, 1, '$'), { kind: 'skill', prefix: '', start: 0, end: 1 });
  assert.equal(completionAt('costs 5$', 8, 8, '$'), undefined);
  assert.equal(completionAt('use $pro', 8, 8), undefined);
  const item = { value: 'proj-skill', kind: 'skill' as const, source: 'project' as const };
  assert.deepEqual(applyCompletion('use $pro now', completionAt('use $pro now', 8, 8, '$')!, item), { text: 'use $proj-skill now', caret: 16 });
  // From the / list: the slash token becomes the skill's mention.
  assert.deepEqual(applyCompletion('/proj', completionAt('/proj', 5, 5, '$')!, item), { text: '$proj-skill ', caret: 12 });
});
