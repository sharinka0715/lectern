// A loopback stand-in for an enterprise model gateway (AGY_LLM_GATEWAY_URL), Gemini format:
// GET /v1beta/models lists two models; POST /v1beta/models/<m>:streamGenerateContent?alt=sse answers.
// Replies are scripted by keyword: the newest typed request (agy wraps it in <USER_REQUEST>) picks a
// plan; a plan is a list of steps, one per model call in that turn (a tool result brings the next).
// A step: { text } | { chunks: [{ text, delay, gate, thought }] } plus optional { calls: [{ name, args }] },
// (`gate`: the chunk waits until the test calls release(gate), as the Codex fake's gates),
// or { status, message } for an HTTP error. A subagent's conversation picks its plan from the message that
// launched or woke it; "$SUBAGENT" in a call's arguments is the subagent launched last. No real model is ever called.
// `tls` (a sign-in with Application Default Credentials, see sandbox.mjs): the server is also the HTTPS proxy agy
// uses, answers the service account's token request, and serves Vertex AI (aiplatform.googleapis.com) with the
// same scripted replies; every other host is refused. agy 1.5.30 first asks Gemini for Google Cloud
// (businessaicode.googleapis.com, fetchDefaultConfig) for its model catalog, and waits for it (`agy models` timed out
// against a refusal): it answers as for a project without that API, 403 SERVICE_DISABLED, on which agy takes its
// default ADC catalog (as 1.5.29 always did).
import { createServer } from 'node:http';
import { TLSSocket } from 'node:tls';
import { gunzipSync } from 'node:zlib';
import { responseGates, responseWait } from '../fixtures/response-waits.mjs';

const model = (id, displayName) => ({ name: `models/${id}`, displayName, supportedGenerationMethods: ['generateContent', 'streamGenerateContent'],
  inputTokenLimit: 1000000, outputTokenLimit: 65536 });
export const MODEL = model('gemini-fake', 'Fake Model');
/** A second model to switch to (/model, the model picker). */
export const OTHER_MODEL = model('gemini-other', 'Other Model');

const usage = { promptTokenCount: 12000, candidatesTokenCount: 5, totalTokenCount: 12005 };
const chunk = (parts, finishReason) => ({ candidates: [{ content: { role: 'model', parts }, index: 0, ...(finishReason && { finishReason }) }], usageMetadata: usage, modelVersion: 'gemini-fake' });
/** Gemini for Google Cloud, as for a project that has not enabled it (a Google API's own error for that). */
const BAIC = 'businessaicode.googleapis.com';
const BAIC_DISABLED = { error: { code: 403, status: 'PERMISSION_DENIED', message: 'Gemini for Google Cloud API has not been used in project fake-project before or it is disabled.',
  details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED', domain: 'googleapis.com', metadata: { service: BAIC, consumer: 'projects/fake-project' } }] } };

/** The request a step answers: the newest typed one, or (a subagent's conversation) the newest message agy
 * handed it ("[Message] … content=<text>"); the step counts the model's turns since. */
function request(contents) {
  // Most requests end in a new prompt. Do not rebuild every preceding
  // message just to extract it. A typed request still beats a later notice.
  let typed, message, step = 0;
  for (let index = contents.length - 1; index >= 0; index--) {
    const content = contents[index];
    if (content.role === 'model') step++;
    if (content.role !== 'user') continue;
    const text = (content.parts ?? []).map(part => part.text ?? '').join('\n');
    if (text.includes('<USER_REQUEST>')) { typed = { text, index, step }; break; }
    if (!message && /\[Message\] timestamp=\S* sender=(?!system\b)/.test(text)) message = { text, index, step };
  }
  const last = typed ?? message;
  if (!last) return { text: '', step: 0 };
  const text = typed ? /<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/.exec(last.text)?.[1] ?? ''
    : /\bcontent=([\s\S]*?)\n?<\/SYSTEM_MESSAGE>/.exec(last.text)?.[1] ?? '';
  // Images and files sent with the request (an image attached in agy's box): their types.
  const media = (contents[last.index].parts ?? []).flatMap(part => part.inlineData ? [part.inlineData.mimeType] : part.fileData ? [part.fileData.mimeType] : []);
  return { text, step: last.step, media };
}
/** "$SUBAGENT" in a call's arguments: the conversation of the subagent launched last in this conversation; "$PARENT" (in a
 * subagent's conversation): the conversation whose message launched or woke it. */
function withSubagent(calls, contents) {
  const all = JSON.stringify(contents);
  const launched = [...all.matchAll(/conversationId\\?"?:\s*\\?"([0-9a-f-]{36})/g)].at(-1)?.[1];
  const parent = [...all.matchAll(/\[Message\] timestamp=\S* sender=([0-9a-f-]{36}) /g)].at(-1)?.[1];
  let text = JSON.stringify(calls);
  if (launched) text = text.replaceAll('$SUBAGENT', launched);
  if (parent) text = text.replaceAll('$PARENT', parent);
  return JSON.parse(text);
}

/** `extraModels`: more models after the two (Model Number 1…n), for a model list long enough to scroll. `modelIds`:
 * models agy knows by id (gemini-4-carbon: it lists "Gemini 4 Carbon (Medium)" and sends it a thinking level), first.
 * `catalogDelay` (ms, with `tls`): the sign-in's model catalog answered that much later, as a Google account's comes
 * from the network after agy has started; `setCatalogDelay` changes it. */
export function startGateway({ port = 0, plans = {}, log = () => {}, extraModels = 0, modelIds = [], tls, catalogDelay = 0, profile = false } = {}) {
  const models = [...modelIds.map(id => model(id, id)), MODEL, OTHER_MODEL, ...Array.from({ length: extraModels }, (_, index) => model(`gemini-m${index + 1}`, `Model Number ${index + 1}`))];
  const requests = [];
  let delay = catalogDelay;
  const gates = responseGates(), sockets = new Set();
  const server = createServer(async (req, res) => {
    const arrived = profile ? Date.now() : undefined;
    // Decoded as a whole: a character split between two chunks would read as two replacement characters.
    // agy 1.5.32+ sends gzip-compressed Vertex AI request bodies (content-encoding: gzip).
    const raw = await new Promise(resolve => { const parts = []; req.on('data', part => parts.push(part)); req.on('end', () => resolve(Buffer.concat(parts))); });
    const encoding = String(req.headers['content-encoding'] ?? '').toLowerCase();
    let payload = raw;
    if (encoding === 'gzip' && raw.length) { try { payload = gunzipSync(raw); } catch { /* fall back to raw */ } }
    const body = payload.toString('utf8');
    if (delay && req.headers.host?.split(':')[0] === BAIC) await responseWait(res, delay);
    if (res.destroyed) return;
    if (req.headers.host?.split(':')[0] === BAIC) { res.writeHead(403, { 'content-type': 'application/json' }); res.end(JSON.stringify(BAIC_DISABLED)); return; }
    if (req.method === 'GET' && req.url.startsWith('/v1beta/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ models })); return; }
    if (req.method === 'POST' && req.url === '/token') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ access_token: 'fake-access-token', token_type: 'Bearer', expires_in: 3600 })); return; }
    if (!/:(?:stream)?[gG]enerateContent\b/.test(req.url)) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: 404, message: 'not faked', status: 'NOT_FOUND' } })); return; }
    let json = {};
    try { json = JSON.parse(body || '{}'); } catch { /* answered as an echo */ }
    const system = (json.systemInstruction?.parts ?? []).map(part => part.text ?? '').join('');
    const { text, step, media = [] } = request(json.contents ?? []);
    const title = system.includes('title generator');
    const key = title ? undefined : Object.keys(plans).find(name => text.includes(name));
    const answer = title ? { text: 'Fake title' } : key ? plans[key][step] ?? { text: `[${key} done]` } : { text: `REPLY to: ${text.slice(0, 60)}` };
    // `thinking`: generationConfig.thinkingConfig, which carries the effort (thinkingLevel LOW/MEDIUM/HIGH).
    requests.push({ at: new Date().toISOString(), url: req.url, title, request: text, step, plan: key, media,
      ...(profile && { arrived, wireBytes: raw.length, bodyBytes: payload.length }),
      ...(json.generationConfig?.thinkingConfig && { thinking: json.generationConfig.thinkingConfig }) });
    log(`gateway ${title ? 'title' : key ?? 'echo'} step ${step}`);
    if (answer.status) { res.writeHead(answer.status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { code: answer.status, message: answer.message ?? 'fake failure', status: 'INTERNAL' } })); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' });
    const send = data => res.write(`data: ${JSON.stringify(data)}\r\n\r\n`);
    for (const part of answer.chunks ?? (answer.text !== undefined ? [{ text: answer.text }] : [])) {
      if (part.gate) await gates.wait(res, part.gate);
      if (part.delay) await responseWait(res, part.delay);
      if (res.destroyed) return;
      send(chunk([part.thought ? { text: part.text, thought: true } : { text: part.text }]));
    }
    if (answer.calls?.length) send(chunk(withSubagent(answer.calls, json.contents ?? []).map(call => ({ functionCall: call }))));
    send(chunk([{ text: '' }], 'STOP'));
    res.end();
  });
  server.on('connection', socket => { sockets.add(socket); socket.once('close', () => sockets.delete(socket)); });
  // CONNECT: only Vertex AI, ended here with the sandbox's certificate; nothing leaves the machine.
  server.on('connect', (req, socket) => {
    if (!tls || !['aiplatform.googleapis.com:443', `${BAIC}:443`].includes(req.url)) { log(`proxy refused ${req.url}`); socket.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return; }
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n', () => server.emit('connection', new TLSSocket(socket, { isServer: true, key: tls.key, cert: tls.cert })));
  });
  return new Promise(resolve => server.listen(port, '127.0.0.1', () => resolve({ port: server.address().port, requests, plans, setCatalogDelay: ms => { delay = ms; },
    release: gates.release, waiting: gates.reached,
    close: () => new Promise(done => {
      gates.close();
      for (const socket of sockets) socket.destroy();
      server.close(done);
    }) })));
}
