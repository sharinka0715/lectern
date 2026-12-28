// Non-secret Claude Code account profile reader: reads only oauthAccount.emailAddress,
// organizationName, and planDisplayName from ~/.claude.json on the target machine.
import type { ClaudeAccountProfile } from '../shared/claude-quota';
import type { WorkspaceEndpoint } from '../shared/types';
import type { Transport } from './transport';
import { machineWorkspace } from './accounts';

const CLAUDE_PROFILE_SCRIPT = `
f=""
if [ -n "\${CLAUDE_CONFIG_DIR:-}" ] && [ -r "$CLAUDE_CONFIG_DIR/.claude.json" ]; then
  f="$CLAUDE_CONFIG_DIR/.claude.json"
elif [ -r "$HOME/.claude.json" ]; then
  f="$HOME/.claude.json"
fi
[ -n "$f" ] || exit 0
if command -v node >/dev/null 2>&1; then
  node -e '
    const fs = require("fs");
    try {
      const d = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      const o = d && d.oauthAccount;
      if (o && typeof o === "object") {
        process.stdout.write(JSON.stringify({
          email: typeof o.emailAddress === "string" ? o.emailAddress : "",
          org: typeof o.organizationName === "string" ? o.organizationName : "",
          plan: typeof o.planDisplayName === "string" ? o.planDisplayName : (typeof o.billingType === "string" ? o.billingType : "")
        }));
      }
    } catch {}
  ' "$f" 2>/dev/null
elif command -v python3 >/dev/null 2>&1; then
  python3 -c '
import json, sys
try:
    d = json.load(open(sys.argv[1], "r", encoding="utf-8"))
    o = d.get("oauthAccount") if isinstance(d, dict) else None
    if isinstance(o, dict):
        print(json.dumps({
            "email": o.get("emailAddress") if isinstance(o.get("emailAddress"), str) else "",
            "org": o.get("organizationName") if isinstance(o.get("organizationName"), str) else "",
            "plan": o.get("planDisplayName") if isinstance(o.get("planDisplayName"), str) else (o.get("billingType") if isinstance(o.get("billingType"), str) else ""),
        }), end="")
except Exception:
    pass
' "$f" 2>/dev/null
fi
`;

function cleanField(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max || /[\x00-\x1f\x7f-\x9f]/u.test(trimmed)) return undefined;
  return trimmed;
}

export function parseClaudeProfile(output: string): ClaudeAccountProfile | undefined {
  const raw = output.trim();
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const email = cleanField(parsed.email, 320);
    if (!email || !email.includes('@') || /\s/.test(email)) return undefined;
    const organization = cleanField(parsed.org, 128);
    const plan = cleanField(parsed.plan, 64);
    return { email, ...(organization && { organization }), ...(plan && { plan }) };
  } catch {
    return undefined;
  }
}

export async function readClaudeAccountProfile(
  transport: Pick<Transport, 'run'>,
  endpoint: WorkspaceEndpoint,
): Promise<ClaudeAccountProfile | undefined> {
  const { stdout } = await transport.run(machineWorkspace(endpoint), CLAUDE_PROFILE_SCRIPT, {
    tag: 'claude.profile',
    timeoutMs: 8_000,
    maxBytes: 4_096,
    privateContent: true,
  });
  return parseClaudeProfile(stdout.toString('utf8'));
}
