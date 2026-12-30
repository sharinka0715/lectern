// Collect just the data needed for the suite summary. The complete log stays on disk.
// stdout and stderr can interleave in the middle of a UTF-8 character or an annotation.
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';

export function stepOutput(e2e) {
  let notRun;
  const notes = new Set(), counts = new Map(), annotations = [];
  const channels = new Map();
  const line = text => {
    // Standalone probes may exit 0 on a missing binary. A suite must not
    // claim the entire selected scenario passed if it never started.
    if (e2e && text.startsWith(`SKIP ${e2e}:`)) notRun = text.trimEnd();
    if (text.startsWith('NOTE: ')) notes.add(text.slice(6).trim());
    if (text.startsWith('::error')) annotations.push(text.trimEnd());
    const summary = /^ℹ (tests|pass|fail|skipped|cancelled|todo) (\d+)\s*$/.exec(text);
    if (summary) counts.set(summary[1], Number(summary[2]));
  };
  function write(name, chunk) {
    if (!channels.has(name)) channels.set(name, { decoder: new StringDecoder('utf8'), pending: '' });
    const channel = channels.get(name);
    const text = typeof chunk === 'string' ? chunk : channel.decoder.write(chunk);
    const parts = text.split('\n');
    parts[0] = channel.pending + parts[0];
    // A fixture can print megabytes of diagnostics without a newline.
    channel.pending = parts.pop().slice(0, 16_384);
    for (const part of parts) line(part);
    return text;
  }
  function finish() {
    for (const { pending, decoder } of channels.values()) line(pending + decoder.end());
    const count = key => counts.get(key) ?? '?';
    const unit = !counts.has('tests') ? '' : [
      `${count('tests')} tests: ${count('pass')} passed`, `${count('fail')} failed`, `${count('skipped')} skipped`,
      ...(counts.get('cancelled') ? [`${count('cancelled')} cancelled`] : []),
      ...(counts.get('todo') ? [`${count('todo')} todo`] : []),
    ].join(', ');
    return { unit, notes: [...notes], annotations, ...(notRun && { notRun }) };
  }
  return { write, finish };
}

// Node can report an empty test file as a passing test named after the file.
// Collect real per-file totals from the reporter independently of log formatting.
// Older runtimes without file summary events supply individual test results.
export function unitFilesReporter() {
  const summaries = [], tests = new Map();
  function observe({ type, data }) {
    if (!data?.file || !['test:summary', 'test:pass', 'test:fail'].includes(type)) return;
    const file = path.relative(process.cwd(), data.file).split(path.sep).join('/');
    if (type === 'test:summary') {
      const { tests, passed, failed, skipped, cancelled, todo } = data.counts;
      summaries.push({ file, tests, passed, failed, skipped, cancelled, todo, ms: Math.round(data.duration_ms) });
    } else if (data.details?.type !== 'suite' && path.resolve(data.name) !== path.resolve(data.file)) {
      const stats = tests.get(file) ?? { file, tests: 0, passed: 0, failed: 0, skipped: 0, cancelled: 0, todo: 0 };
      if (data.skip || data.todo) {
        const reason = data.skip || data.todo;
        (stats.omitted ??= []).push({ name: data.name, kind: data.skip ? 'skip' : 'todo',
          ...(typeof reason === 'string' && { reason }) });
      }
      stats.tests++;
      stats[data.skip ? 'skipped' : data.todo ? 'todo' : type === 'test:pass' ? 'passed' : 'failed']++;
      tests.set(file, stats);
    }
  }
  // File counts are authoritative, while names and reasons only appear
  // in the individual results. Read both after the last event arrived.
  const files = () => summaries.length ? summaries.map(row => {
    const omitted = tests.get(row.file)?.omitted;
    return omitted ? { ...row, omitted } : row;
  }) : [...tests.values()];
  return { observe, files };
}

export function unitReportProblem(expected, actual) {
  if (!Array.isArray(actual)) return 'Invalid unit file report';
  const missing = new Set(expected);
  for (const row of actual) {
    if (!missing.delete(row?.file)) return `Unexpected or repeated unit file: ${row?.file}`;
    if (!Number.isSafeInteger(row.tests) || row.tests < 1) return `No tests in ${row.file}`;
    if (row.failed || row.cancelled) return `Failed or cancelled tests in ${row.file}`;
    const counts = [row.passed, row.skipped, row.todo, row.failed, row.cancelled];
    if (counts.some(n => !Number.isSafeInteger(n) || n < 0) || row.passed + row.skipped + row.todo !== row.tests) {
      return `Inconsistent test counts in ${row.file}`;
    }
  }
  if (missing.size) return `No test results for ${[...missing].slice(0, 5).join(', ')} (${missing.size} missing)`;
  if (!actual.some(row => row.passed)) return 'No unit tests ran (all skipped or marked todo)';
}
