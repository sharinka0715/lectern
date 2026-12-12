// A stdio MCP server for Codex CLI's dialogs (MCP_SERVER_TOML in dialog-plans.mjs): tools `echo` (no annotations, so
// Codex 0.177.3 asks to approve each call: "Allow the fake MCP server to run tool "echo"?"), `safe` (read-only, never
// asked) and `form`, which asks the client with elicitation/create (a form of three fields: a boolean, a string, an
// enum; FAKE_MCP_FORM=approve: one boolean) and returns what came back. Newline-delimited JSON-RPC on stdio, no
// dependencies.
import { createInterface } from 'node:readline';
const out = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const pending = new Map();
let seq = 0;
const ask = (method, params) => new Promise(resolve => { const id = `srv-${++seq}`; pending.set(id, resolve); out({ id, method, params }); });
const tools = [
  { name: 'echo', description: 'Echo the text back.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
  { name: 'safe', description: 'A read-only echo.', inputSchema: { type: 'object', properties: { text: { type: 'string' } } }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
  { name: 'form', description: 'Ask the user to fill a form.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } },
];
createInterface({ input: process.stdin }).on('line', async line => {
  let message; try { message = JSON.parse(line); } catch { return; }
  if (message.id !== undefined && !message.method) { pending.get(message.id)?.(message); pending.delete(message.id); return; }
  const { id, method, params } = message;
  if (method === 'initialize') return out({ id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp', version: '1.0.0' } } });
  if (method === 'tools/list') return out({ id, result: { tools } });
  if (method === 'tools/call') {
    const name = params?.name, args = params?.arguments ?? {};
    if (name === 'form') {
      const schema = process.env.FAKE_MCP_FORM === 'approve'
        ? { type: 'object', properties: { confirm: { type: 'boolean', title: 'Confirm', description: 'Approve the pending action.' } }, required: ['confirm'] }
        : { type: 'object', properties: {
            name: { type: 'string', title: 'Name', description: 'What to call it.' },
            size: { type: 'string', title: 'Size', enum: ['small', 'large'], enumNames: ['Small', 'Large'] },
            confirm: { type: 'boolean', title: 'Confirm', description: 'Go ahead?' } }, required: ['name'] };
      const reply = await ask('elicitation/create', { message: 'Please fill in the form.', requestedSchema: schema });
      return out({ id, result: { content: [{ type: 'text', text: `form: ${JSON.stringify(reply.result ?? reply.error)}` }] } });
    }
    return out({ id, result: { content: [{ type: 'text', text: `${name}: ${args.text ?? ''}` }] } });
  }
  if (id !== undefined) out({ id, error: { code: -32601, message: `no method ${method}` } });
});
