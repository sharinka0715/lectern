import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseDirectoryTrust } from '../src/core/trust-screen';
import { classifySessionScreen } from '../src/core/screen';
import { t } from '../src/shared/i18n';

// Native Claude Code 2.1.326 startup layout. Only the fixture path is replaced.
const captured = `
────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 Accessing workspace:

 /example/project

 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source
 project, or work from your team). If not, take a moment to review what's in this folder first.

 Claude Code'll be able to read, edit, and execute files here.

 Security guide

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
`;

test('native trust chooser exposes the exact directory and its default No focus without authorizing an action', () => {
  const dialog = parseDirectoryTrust(captured);
  assert.ok(dialog);
  assert.equal(dialog.cwd, '/example/project');
  assert.equal(dialog.scope, 'unspecified');
  assert.equal(dialog.focused, 'exit');
  assert.equal(dialog.acceptLabel, 'Yes, I trust this folder');
  assert.equal(dialog.cancelLabel, 'No, exit');
  assert.equal(dialog.acceptIndex, 1);
  assert.equal(dialog.cancelIndex, 0);
  assert.equal(dialog.acceptOrdinal, undefined);
  assert.equal(dialog.cancelOrdinal, undefined);
  assert.equal(dialog.confirmKey, 'Enter');
  assert.equal(dialog.cancelKey, 'Escape');
  assert.ok(dialog.signature.includes('/example/project'));
});

test('native home-directory notice reports session-only scope solely from its explicit text', () => {
  const home = captured.replace('/example/project', '/Users/example').replace('files here.',
    'files here. This is your home folder, so Yes lasts for this session\n only.');
  const dialog = parseDirectoryTrust(home);
  assert.ok(dialog);
  assert.equal(dialog.cwd, '/Users/example');
  assert.equal(dialog.scope, 'session');
  assert.equal(dialog.focused, 'exit');
  assert.equal(dialog.acceptIndex, 1);
  assert.equal(parseDirectoryTrust(captured.replace('/example/project', '/Users/example'))?.scope, 'unspecified');
  assert.notEqual(dialog.signature, parseDirectoryTrust(captured.replace('/example/project', '/Users/example'))?.signature);
  assert.equal(parseDirectoryTrust(home.replace('this session\n only', 'all future sessions')), undefined);
});

test('trust selection, option ordering and observed ordinals are independent of approval', () => {
  const focused = captured.replace('❯ No, exit', '  No, exit').replace('  Yes, I trust', '❯ Yes, I trust');
  assert.equal(parseDirectoryTrust(focused)?.focused, 'trust');
  assert.notEqual(parseDirectoryTrust(focused)?.signature, parseDirectoryTrust(captured)?.signature);
  const numbered = captured.replace('❯ No, exit\n   Yes, I trust this folder', '❯ 1. Yes, I trust this directory\n   2. No, exit');
  const dialog = parseDirectoryTrust(numbered);
  assert.ok(dialog);
  assert.equal(dialog.acceptIndex, 0);
  assert.equal(dialog.cancelIndex, 1);
  assert.equal(dialog.acceptOrdinal, 1);
  assert.equal(dialog.cancelOrdinal, 2);
  assert.equal(dialog.focused, 'trust');
});

test('trust parser preserves literal directory strings for backend comparison and rejects clipped or relative paths', () => {
  for (const cwd of ['/Users/example', '/tmp/a project/中文', '/tmp/nonbreaking\u00a0space', 'C:\\Users\\example', '\\\\host\\share\\folder']) {
    assert.equal(parseDirectoryTrust(captured.replace('/example/project', cwd))?.cwd, cwd);
  }
  for (const cwd of ['~/project', 'relative/path', '/example/\n project']) {
    assert.equal(parseDirectoryTrust(captured.replace('/example/project', cwd)), undefined);
  }
  assert.notEqual(parseDirectoryTrust(captured.replace('/example/project', '/different/path'))?.signature, parseDirectoryTrust(captured)?.signature);
});

test('generic permissions, partial trust text, ambiguous focus and unrelated overlays never become a trust action', () => {
  for (const altered of [
    'Do you trust this folder?\n❯ 1. Yes\n  2. No\nEnter to confirm · Esc to cancel',
    captured.replace('Accessing workspace:', 'Allow filesystem access?'),
    captured.replace("Claude Code'll be able to read, edit, and execute files here.", ''),
    captured.replace('Quick safety check:', 'Permission required:'),
    captured.replace('Security guide', 'Account access guide'),
    captured.replace('❯ No, exit', '  No, exit'),
    captured.replace('  Yes, I trust', '❯ Yes, I trust'),
    captured.replace('No, exit', 'No, keep running'),
    captured.replace('Enter to confirm · Esc to cancel', '3. Always allow\nEnter to confirm · Esc to cancel'),
    captured.replace('Enter to confirm · Esc to cancel', 'Enter to continue'),
    captured + 'Approve external account change? [Y/n]',
    captured + '────────────\n❯ draft\n────────────',
    '⏺ Here is an example:\n```text\n' + captured,
  ]) assert.equal(parseDirectoryTrust(altered), undefined, altered);
});

test('ANSI styling, tmux padding and wrapped safety prose preserve the same trust observation', () => {
  assert.deepEqual(parseDirectoryTrust('\x1b[33m' + captured + '\x1b[0m' + '\n'.repeat(40)), parseDirectoryTrust(captured));
  assert.deepEqual(parseDirectoryTrust(captured.replace('created or one you trust?', 'created or one\n you trust?')), parseDirectoryTrust(captured));
});

test('known project warnings are displayed in full and affect the decision signature', () => {
  const warnings = [
    '⚠ This folder pre-approves 2 tool permissions in .claude/settings.json:', 'Bash(npm test), Read',
    '⚠ This folder adds 1 directory to the workspace in .claude/settings.json:', '/example/extra',
    '⚠ This folder runs commands to mint HTTP headers (headersHelper), declared in .claude/settings.json',
    'These will apply without asking. Only proceed if you trust this configuration.',
  ];
  const frame = captured.replace('Security guide', warnings.join('\n') + '\n Security guide')
    .replace('No, exit', 'No, continue without these permissions');
  const dialog = parseDirectoryTrust(frame);
  assert.equal(dialog?.cancelDecision, 'continue');
  assert.equal(dialog?.focused, 'continue');
  assert.deepEqual(dialog?.warnings, warnings);
  assert.notEqual(parseDirectoryTrust(frame.replace('/example/extra', '/another'))?.signature, dialog?.signature);
  for (const prefix of ['⏺ Example:\n', '⏺ Bash(cat prompt)\n  ⎿ Output:\n', '⏺ Example:\n```\n']) {
    assert.equal(parseDirectoryTrust(prefix + frame), undefined);
  }
  for (const changed of [frame.replace(warnings[3], ''), frame.replace(warnings[0], 'A new warning'), frame.replace(warnings[5], 'Always allow this directory')]) {
    assert.equal(parseDirectoryTrust(changed), undefined);
  }
});

// Claude Code 2.1.327 (Linux) and 2.1.328 (macOS) captures. Only the paths are replaced.
// A folder with .claude/settings*.json or .mcp.json adds "Trusting this folder loads …",
// which used to hide the trust card entirely (HOME with user settings, most projects).
const loadsFrame = (cwd: string, extra: string, home = false) => `────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 Accessing workspace:

 ${cwd}

 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source
 project, or work from your team). If not, take a moment to review what's in this folder first.

 Claude Code'll be able to read, edit, and execute files here.${home ? ' This is your home folder, so Yes lasts for this session\n only.' : ''}
${extra}
 Security guide

 ❯ No, exit
   Yes, I trust this folder

 Enter to confirm · Esc to cancel
`;

test('settings and MCP disclosures of newer Claude Code still produce the trust card, shown verbatim', () => {
  const home = parseDirectoryTrust(loadsFrame('/home/example', '\n Trusting this folder loads .claude/settings.json (sets environment variables).\n', true));
  assert.equal(home?.scope, 'session');
  assert.equal(home?.disclosure, 'Trusting this folder loads .claude/settings.json (sets environment variables).');
  assert.equal(home?.warnings, undefined);
  const hooks = parseDirectoryTrust(loadsFrame('/example/hooks', '\n Trusting this folder loads .claude/settings.local.json (runs commands).\n'));
  assert.equal(hooks?.scope, 'unspecified');
  assert.equal(hooks?.disclosure, 'Trusting this folder loads .claude/settings.local.json (runs commands).');
  const all = parseDirectoryTrust(loadsFrame('/example/all', `
 ⚠ This folder pre-approves 2 tool permissions in .claude/settings.json:
   Bash(ls:*) and Read(/tmp/**)

 ⚠ This folder adds 1 directory to the workspace in .claude/settings.json:
   /tmp

 These will apply without asking. Only proceed if you trust this configuration.

 Trusting this folder loads .claude/settings.json (runs commands and sets environment variables) and .mcp.json here or
 above (MCP servers).
`));
  assert.deepEqual(all?.warnings, ['⚠ This folder pre-approves 2 tool permissions in .claude/settings.json:', 'Bash(ls:*) and Read(/tmp/**)',
    '⚠ This folder adds 1 directory to the workspace in .claude/settings.json:', '/tmp', 'These will apply without asking. Only proceed if you trust this configuration.']);
  assert.equal(all?.disclosure, 'Trusting this folder loads .claude/settings.json (runs commands and sets environment variables) and .mcp.json here or above (MCP servers).');
  assert.equal(all?.focused, 'exit');
  // The disclosure is part of what the user approves.
  assert.notEqual(parseDirectoryTrust(loadsFrame('/example/hooks', '\n Trusting this folder loads .claude/settings.json (runs commands).\n'))?.signature, hooks?.signature);
});

test('a malformed or misplaced disclosure is not a trust card', () => {
  for (const extra of [
    '\n Trusting this folder loads .claude/settings.json (runs commands)\n', // no closing period
    '\n Trusting this folder loads ❯ Yes\n',
    '\n Trusting this folder loads .claude/settings.json.\n ⚠ This folder adds 1 directory to the workspace in .claude/settings.json:\n /tmp\n These will apply without asking. Only proceed if you trust this configuration.\n',
    '\n Something else loads .claude/settings.json (runs commands).\n',
  ]) assert.equal(parseDirectoryTrust(loadsFrame('/example/project', extra)), undefined, extra);
});

// Claude Code 2.1.345 (npm stable) and 2.1.347 (latest) in the matrix sandbox, sampled by
// scripts/cc-matrix/probe-trust.mjs; only the sandbox's root is replaced (/tmp/ccm-sandbox).
const sample = (version: string, name: string) => readFileSync(new URL(`./fixtures/trust-${version}/${name}`, import.meta.url), 'utf8');
const SANDBOX = '/tmp/ccm-sandbox';
const REPOSITORY_NOTE = 'Saying yes trusts that whole repository, including anything added there later, and its settings can run commands.';
const HOME_REPOSITORY_NOTE = "This repository holds your home folder. Saying yes trusts every folder in it, including anything added later, but not other repositories. This repository's settings can run commands.";
type Expected = { cwd: string; root?: string; kind?: 'repository' | 'home-repository'; note?: string; scope?: 'session'; warnings?: number; disclosure?: string };
const supported: Record<string, Expected> = {
  'plain.txt': { cwd: 'plain' }, 'repo-root.txt': { cwd: 'repo-root' }, 'forged-worktree.txt': { cwd: 'wt-f-forged' },
  'repo-sub.txt': { cwd: 'repo-sub/packages/app', root: 'repo-sub', kind: 'repository', note: REPOSITORY_NOTE },
  'repo-sub.ansi': { cwd: 'repo-sub/packages/app', root: 'repo-sub', kind: 'repository', note: REPOSITORY_NOTE },
  'home.txt': { cwd: 'home', scope: 'session' }, 'home-repo.txt': { cwd: 'home-repo', scope: 'session' },
  'home-repo-sub.txt': { cwd: 'home-repo-sub/projects/app', root: 'home-repo-sub', kind: 'home-repository', note: HOME_REPOSITORY_NOTE },
  'worktree-linked.txt': { cwd: 'wt-b-linked', root: 'wt-b-main', kind: 'repository', note: REPOSITORY_NOTE },
  'bare-worktree.txt': { cwd: 'bare-wt', root: 'bare.git', kind: 'repository', note: REPOSITORY_NOTE },
  'warnings.txt': { cwd: 'warnings', warnings: 5, disclosure: 'Trusting this folder loads .claude/settings.json.' },
  'warnings-in-repo-sub.txt': { cwd: 'warn-in-repo/packages/app', root: 'warn-in-repo', kind: 'repository', note: REPOSITORY_NOTE, warnings: 5, disclosure: 'Trusting this folder loads .claude/settings.json.' },
  'hooks-only.txt': { cwd: 'hooks-only', warnings: 1, disclosure: 'Trusting this folder loads .claude/settings.json (runs commands).' },
  'env-only.txt': { cwd: 'env-only', disclosure: 'Trusting this folder loads .claude/settings.json (sets environment variables).' },
  'mcp-only.txt': { cwd: 'mcp-only', disclosure: 'Trusting this folder loads .mcp.json here or above (MCP servers).' },
  'everything.txt': { cwd: 'everything', warnings: 6, disclosure: 'Trusting this folder loads .claude/settings.json (runs commands and sets environment variables) and .mcp.json here or above (MCP servers).' },
  'narrow-50.txt': { cwd: 'narrow-50' },
  'narrow-repo-sub-60.txt': { cwd: 'narrow-repo/packages/app', root: 'narrow-repo', kind: 'repository', note: REPOSITORY_NOTE },
  'short-16.txt': { cwd: 'short-16' }, 'short-12.txt': { cwd: 'short-12' },
  // A short window keeps only a heading of its own: "Trust the whole repository:", "Trust repo and home folder:".
  'short-repo-sub-12.txt': { cwd: 'short-repo-12/packages/app', root: 'short-repo-12', kind: 'repository' },
  'short-home-repo-sub-16.txt': { cwd: 'short-home/projects/app', root: 'short-home', kind: 'home-repository' },
  'short-everything-repo-20.txt': { cwd: 'tall-20/packages/app', root: 'tall-20', kind: 'repository', warnings: 6,
    disclosure: 'Trusting this folder loads .claude/settings.json (runs commands and sets environment variables) and .mcp.json here or above (MCP servers).' },
};
const only347: Record<string, Expected> = {
  'automemory.txt': { cwd: 'automemory', warnings: 1, disclosure: 'Trusting this folder loads .claude/settings.json.' },
  'agents.txt': { cwd: 'agents', warnings: 1 }, 'skills.txt': { cwd: 'skills', warnings: 1 },
  'plugins.txt': { cwd: 'plugins', warnings: 1, disclosure: 'Trusting this folder loads .claude/settings.json.' },
  'mcp-approve.txt': { cwd: 'mcp-approve', warnings: 1, disclosure: 'Trusting this folder loads .claude/settings.json and .mcp.json here or above (MCP servers).' },
  'one-liners.txt': { cwd: 'one-liners', warnings: 1, disclosure: 'Trusting this folder loads .claude/settings.json and .mcp.json here or above (MCP servers).' },
};

test('2.1.345 and 2.1.347 trust prompts read in every sampled form: plain, home, repository, worktree, settings, narrow, short', () => {
  for (const version of ['2.1.345', '2.1.347']) {
    for (const [name, expected] of Object.entries({ ...supported, ...(version === '2.1.347' ? only347 : {}) })) {
      const dialog = parseDirectoryTrust(sample(version, name)), label = `${version} ${name}`;
      assert.ok(dialog, label);
      assert.equal(dialog.cwd, `${SANDBOX}/${expected.cwd}`, label);
      assert.equal(dialog.scope, expected.scope ?? 'unspecified', label);
      assert.deepEqual(dialog.reach, expected.root ? { kind: expected.kind, root: `${SANDBOX}/${expected.root}`, ...(expected.note && { note: expected.note }) } : undefined, label);
      assert.equal(dialog.acceptLabel, expected.root ? 'Yes, I trust this folder and its repository' : 'Yes, I trust this folder', label);
      assert.deepEqual([dialog.cancelLabel, dialog.cancelDecision, dialog.focused], ['No, exit', 'exit', 'exit'], label);
      // "No, exit" first and focused: Lectern's Yes is one Down, then Enter.
      assert.deepEqual([dialog.cancelIndex, dialog.acceptIndex, dialog.acceptOrdinal], [0, 1, undefined], label);
      assert.equal(dialog.warnings?.length, expected.warnings, label);
      assert.equal(dialog.disclosure, expected.disclosure, label);
      assert.equal(dialog.blocked, undefined, label);
      assert.deepEqual(classifySessionScreen(sample(version, name)), { status: 'waiting', detail: t('core.waitingTrust') }, label);
    }
    for (const name of ['plain', 'repo-sub']) {
      const focused = parseDirectoryTrust(sample(version, `${name}-yes.txt`));
      assert.equal(focused?.focused, 'trust', `${version} ${name} with Yes focused`);
      assert.deepEqual({ ...focused, focused: 'exit', signature: '' }, { ...parseDirectoryTrust(sample(version, `${name}.txt`)), signature: '' });
    }
  }
});

test('2.1.347 shows "Files here can run code and change settings without asking." before Security guide, wrapped or not', () => {
  const plain = sample('2.1.347', 'plain.txt');
  assert.match(plain, /^ Files here can run code and change settings without asking\. Security guide$/m);
  assert.match(sample('2.1.347', 'narrow-50.txt'), /^ Files here can run code and change settings\n without asking\.\n Security guide$/m);
  // Exactly that sentence, and Security guide still ends it.
  for (const altered of [
    plain.replace(' Security guide\n', '\n'),
    plain.replace('change settings without asking.', 'change settings.'),
    plain.replace('without asking. Security guide', 'without asking. Always allow'),
    plain.replace('Files here can run code and change settings without asking. ', 'Files here are safe. '),
  ]) assert.equal(parseDirectoryTrust(altered), undefined, altered);
  assert.deepEqual(parseDirectoryTrust(plain.replace('Files here can run code and change settings without asking. ', '')), parseDirectoryTrust(sample('2.1.345', 'plain.txt').replaceAll('2.1.345', '2.1.347')));
});

test('the repository Yes needs its block exactly as Claude Code writes it, and the block needs that Yes', () => {
  const repo = sample('2.1.347', 'repo-sub.txt'), short = sample('2.1.347', 'short-repo-sub-12.txt'), home = sample('2.1.347', 'home-repo-sub.txt');
  const root = `${SANDBOX}/repo-sub`;
  for (const altered of [
    repo.replace('Yes, I trust this folder and its repository', 'Yes, I trust this folder'), // a block with the folder's Yes
    sample('2.1.347', 'plain.txt').replace('Yes, I trust this folder', 'Yes, I trust this folder and its repository'), // that Yes alone
    repo.replace('including anything added there later', 'including its subfolders'),
    repo.replace(`\n ${root}\n`, `\n ${root}\n /extra\n`),
    repo.replace(`\n ${root}\n`, `\n ${root.slice(0, 20)}\n ${root.slice(20)}\n`), // a wrapped path
    repo.replace(`\n ${root}\n`, '\n repo-sub\n'), // a relative one
    repo.replace(`\n ${root}\n`, '\n'),
    repo.replace('This folder is part of the repository at:', 'This folder is part of a repository:'),
    short.replace('Trust the whole repository:', 'Trust the whole folder:'),
    short.replace(`${SANDBOX}/short-repo-12\n`, `${SANDBOX}/short-repo-12\n Saying yes trusts more.\n`),
    home.replace('This repository holds your home folder.', 'This repository holds your project.'),
    home.replace("This repository's settings can run commands.", ''),
    // Texts of the program never seen in the sandbox stay in the terminal: worktrees, another No.
    repo.replace('This folder is part of the repository at:', "This folder says it's in a worktree of:")
      .replace(/Saying yes trusts that whole repository,[^]*?commands\./, "Saying yes trusts every worktree listed in the folder above, including ones added later. Their settings, and that folder's git settings, skills, and agents, can run commands.")
      .replace('Yes, I trust this folder and its repository', 'Yes, trust every listed worktree'),
    short.replace('Trust the whole repository:', 'Trust every worktree of:').replace('Yes, I trust this folder and its repository', 'Yes, trust every listed worktree'),
    repo.replace('No, exit', 'No, continue without trusting the repository'),
  ]) assert.equal(parseDirectoryTrust(altered), undefined, altered);
  // What Yes trusts is part of the decision's signature.
  assert.notEqual(parseDirectoryTrust(repo.replace(`\n ${root}\n`, `\n ${SANDBOX}/elsewhere\n`))?.signature, parseDirectoryTrust(repo)?.signature);
  assert.equal(parseDirectoryTrust(repo.replace(`\n ${root}\n`, `\n ${SANDBOX}/elsewhere\n`))?.reach?.root, `${SANDBOX}/elsewhere`);
});

test('2.1.345+ setting warnings: the hooks line and 2.1.347 one-line warnings, exactly, after a closed group only', () => {
  const hooks = sample('2.1.347', 'hooks-only.txt'), lines = sample('2.1.347', 'one-liners.txt'), everything = sample('2.1.347', 'everything.txt');
  assert.deepEqual(parseDirectoryTrust(hooks)?.warnings, ['⚠ This folder configures hooks that can run commands without asking, declared in .claude/settings.json']);
  assert.deepEqual(parseDirectoryTrust(lines)?.warnings, ['⚠ This folder adds agents, configures plugins, pre-approves MCP servers, and changes where memory is saved']);
  assert.equal(parseDirectoryTrust(everything)?.warnings?.at(-1), '⚠ This folder configures hooks that can run commands without asking, declared in .claude/settings.json');
  for (const [name, warning] of [['agents.txt', 'adds agents'], ['skills.txt', 'adds skills or plugins'], ['plugins.txt', 'configures plugins'], ['mcp-approve.txt', 'pre-approves MCP servers'], ['automemory.txt', 'changes where memory is saved']]) {
    assert.deepEqual(parseDirectoryTrust(sample('2.1.347', name))?.warnings, [`⚠ This folder ${warning}`], name);
  }
  const list = 'adds agents, configures plugins, pre-approves MCP servers, and changes where memory is saved';
  for (const changed of ['adds agents and configures plugins', 'changes where memory is saved and adds skills or plugins']) {
    assert.ok(parseDirectoryTrust(lines.replace(list, changed)), changed);
  }
  for (const changed of ['adds agents, configures plugins', 'adds agents, and configures plugins', 'adds agents and adds agents', 'adds rockets', 'adds agents, configures plugins and changes where memory is saved', '']) {
    assert.equal(parseDirectoryTrust(lines.replace(list, changed)), undefined, changed);
  }
  for (const altered of [
    hooks.replace('declared in .claude/settings.json', 'declared in'),
    hooks.replace('that can run commands without asking', 'that never run'),
    everything.replace(' These will apply without asking. Only proceed if you trust this configuration.\n', ''), // the group left open
    everything.replace('⚠ This folder adds 1 directory', '⚠ This folder configures hooks that can run commands without asking, declared in .claude/settings.json\n ⚠ This folder adds 1 directory'),
  ]) assert.equal(parseDirectoryTrust(altered), undefined, altered);
});

test('a window too short for the prompt: 2.1.347 names the folder below it and is read as blocked, never with a Yes', () => {
  for (const [name, cwd, acceptIndex] of [['short-8.txt', 'short-8', -1], ['short-7.txt', 'short-7', -1], ['short-10.txt', 'short-10', 1],
    ['short-repo-sub-10.txt', 'short-repo-10/packages/app', 1], ['short-everything-repo-12.txt', 'tall-12/packages/app', 1]] as const) {
    const dialog = parseDirectoryTrust(sample('2.1.347', name));
    assert.ok(dialog, name);
    assert.deepEqual([dialog.cwd, dialog.blocked, dialog.acceptLabel, dialog.acceptIndex, dialog.cancelIndex, dialog.focused, dialog.cancelDecision],
      [`${SANDBOX}/${cwd}`, 'window-too-short', '', acceptIndex, 0, 'exit', 'exit'], name);
    assert.equal(dialog.reach, undefined, name);
    assert.deepEqual(classifySessionScreen(sample('2.1.347', name)), { status: 'waiting', detail: t('core.waitingTrust') }, name);
  }
  const clipped = sample('2.1.347', 'short-8.txt');
  for (const altered of [
    clipped.replace(` Folder: ${SANDBOX}/short-8`, ''),
    clipped.replace(`Folder: ${SANDBOX}/short-8`, 'Folder: short-8'),
    clipped.replace(`Folder: ${SANDBOX}/short-8`, `Workspace: ${SANDBOX}/short-8`),
    clipped.replace('Files here can run code and change settings without asking. Security guide', 'Files here can run code and change settings without asking.'),
    clipped.replace('No, exit', 'No, continue without these permissions'),
    clipped.replace('❯ No, exit', '  No, exit'),
    clipped.replace('enter to confirm · esc to cancel', 'enter to continue'),
    '⏺ Example:\n```text\n' + clipped,
  ]) assert.equal(parseDirectoryTrust(altered), undefined, altered);
  // Below that nothing of the prompt's text is left, and 2.1.345 does not name the folder: not recognized.
  assert.equal(parseDirectoryTrust(sample('2.1.347', 'short-5.txt')), undefined);
  for (const name of ['short-8.txt', 'short-7.txt', 'short-10.txt', 'short-5.txt', 'short-repo-sub-10.txt', 'short-everything-repo-12.txt']) {
    assert.equal(parseDirectoryTrust(sample('2.1.345', name)), undefined, name);
  }
});

test('wrapped key hints or a wrapped folder path are never read as a trust prompt', () => {
  for (const version of ['2.1.345', '2.1.347']) {
    assert.match(sample(version, 'narrow-30.txt'), /enter to confirm · esc to\n cancel/);
    assert.match(sample(version, 'long-path.txt'), /yyyy\n yyyy/);
    for (const name of ['narrow-30.txt', 'long-path.txt']) assert.equal(parseDirectoryTrust(sample(version, name)), undefined, `${version} ${name}`);
  }
});

test('2.1.353 compact trust prompts: folder and repository, wrapped line, negative tamper checks', () => {
  const folder = [
    '────────────────────────────────────────────────────────────────────────────────',
    ' Trust this folder?', '', ' /tmp/ccm/fresh-work', '',
    ' Files here can run code without asking. Learn more', '',
    ' ❯ No, exit', '   Yes, I trust this folder', '',
    ' enter to confirm · esc to cancel',
  ].join('\n');
  const repo = [
    '────────────────────────────────────────────────────────────────────────────────',
    ' Trust this repository?', '', ' /tmp/ccm/trust-repo', '',
    ' Files here can run code without asking. Learn more', '',
    ' ❯ No, exit', '   Yes, I trust this repository', '',
    ' enter to confirm · esc to cancel',
  ].join('\n');
  const f = parseDirectoryTrust(folder);
  assert.ok(f);
  assert.deepEqual([f.cwd, f.acceptLabel, f.cancelLabel, f.focused, f.cancelIndex, f.acceptIndex, f.reach],
    ['/tmp/ccm/fresh-work', 'Yes, I trust this folder', 'No, exit', 'exit', 0, 1, undefined]);
  assert.deepEqual(classifySessionScreen(folder), { status: 'waiting', detail: t('core.waitingTrust') });
  const r = parseDirectoryTrust(repo);
  assert.ok(r);
  assert.deepEqual([r.cwd, r.acceptLabel, r.cancelLabel, r.focused, r.reach],
    ['/tmp/ccm/trust-repo', 'Yes, I trust this repository', 'No, exit', 'exit', { kind: 'repository', root: '/tmp/ccm/trust-repo' }]);
  assert.deepEqual(classifySessionScreen(repo), { status: 'waiting', detail: t('core.waitingTrust') });
  const wrapped = folder.replace('Files here can run code without asking. Learn more', 'Files here can run code\n without asking. Learn more');
  assert.equal(parseDirectoryTrust(wrapped)?.cwd, '/tmp/ccm/fresh-work');
  assert.deepEqual(classifySessionScreen(wrapped), { status: 'waiting', detail: t('core.waitingTrust') });
  for (const altered of [
    folder.replace('Yes, I trust this folder', 'Yes, I trust this repository'),
    repo.replace('Yes, I trust this repository', 'Yes, I trust this folder'),
    folder.replace('Learn more', 'Learn less'),
    folder.replace('/tmp/ccm/fresh-work', 'relative/work'),
    sample('2.1.347', 'plain.txt').replace('Yes, I trust this folder', 'Yes, I trust this repository'),
  ]) assert.equal(parseDirectoryTrust(altered), undefined, altered);
});

test('2.1.348 prints the literal security guide link on a plain terminal, including for repository-wide trust', () => {
  const link = 'Security guide: https://code.claude.com/docs/en/security';
  for (const file of ['plain.txt', 'repo-sub.txt']) {
    const original = sample('2.1.347', file), terminal = original.replace('Security guide', link);
    const expected = parseDirectoryTrust(original);
    assert.ok(expected);
    assert.deepEqual(parseDirectoryTrust(terminal), expected);
    for (const changed of [terminal.replace(link, link + '/unknown'), terminal.replace('code.claude.com', 'other.invalid'),
      terminal.replace('No, exit', 'No, grant trust'), terminal.replace(expected.cwd, 'relative/path')])
      assert.equal(parseDirectoryTrust(changed), undefined);
  }
});
