// A real Codex CLI in a sandbox against the loopback fake (scripts/codex-matrix/), set up and torn down in the right
// order for tests: the fake (with its throwaway CA for the 'chatgpt' sign-in), the sandbox, its variables over
// process.env (for a Backend: the tmux server and every pane inherit them), optionally an isolated tmux server.
import { startFakeCodex, type FakeCodex, type FakeCodexOptions } from '../../scripts/codex-matrix/fake-codex.mjs';
import { codexSandbox, findCodex, stopCodexServer, type CodexSandbox, type CodexSandboxOptions } from '../../scripts/codex-matrix/sandbox.mjs';
import { isolateTmux } from './private-tmux';

/** The codex under test (CODEX_BIN, PATH, npm's global install). */
export const codexBinary = findCodex();
/** For `test(..., { skip: skipWithoutCodex })`: skip where codex is not installed (and on Windows, which Lectern
 * reaches only over SSH). */
export const skipWithoutCodex: string | false = process.platform === 'win32' ? 'not on Windows'
  : !codexBinary && 'codex is not installed';

export interface CodexWorld {
  fake: FakeCodex;
  sandbox: CodexSandbox;
  /** The isolated tmux server (`tmux: name`), e.g. for a Backend's tmux command. */
  tmux?: ReturnType<typeof isolateTmux>;
  /** Stop codex (the isolated server's panes, the sandbox's own server, a daemon), delete the sandbox, close the fake,
   * put process.env back. Returns the PIDs that had to be signalled (expected: none). */
  cleanup(): Promise<number[]>;
}

/** `fake`: startFakeCodex options (`tls` follows the sign-in); `tmux`: a socket label for isolateTmux; `apply: false`
 * keeps process.env as it is (codex then runs only in the sandbox's own tmux server, sandbox.start()). */
export async function codexWorld({ fake: fakeOptions = {}, tmux: label, apply = true, ...options }:
  Omit<CodexSandboxOptions, 'fake'> & { fake?: FakeCodexOptions; tmux?: string; apply?: boolean } = {}): Promise<CodexWorld> {
  const fake = await startFakeCodex({ ...(options.mode === 'chatgpt' && { tls: true as const }), ...fakeOptions });
  let sandbox: CodexSandbox;
  try { sandbox = codexSandbox({ fake, binary: codexBinary, ...options }); }
  catch (error) { await fake.close(); throw error; }
  const restore = apply ? sandbox.apply() : () => {};
  const tmux = label ? isolateTmux(label) : undefined;
  return {
    fake, sandbox, tmux,
    async cleanup() {
      try {
        const signalled = tmux ? await stopCodexServer(tmux) : [];
        tmux?.cleanup();
        return [...signalled, ...await sandbox.remove()];
      } finally {
        await fake.close();
        restore();
      }
    },
  };
}

/** Poll `read` (every 250 ms) until it gives a value. */
export async function until<T>(read: () => Promise<T | undefined> | T | undefined, what: string, timeoutMs = 20_000): Promise<T> {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}
