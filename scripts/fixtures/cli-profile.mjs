import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

export function benchmarkPrompt(agent, index, reconnect = false) {
  const label = agent === 'claude' ? 'ccm:ssh' : reconnect && agent === 'codex' ? 'cx:recover' : agent;
  return `${label} benchmark ${index} 多轮会话${index % 3 === 1 ? ' 🐾' : ''}`;
}

// These PIDs belong to our own loopback fixture. Read just the pane process
// (no command lines, child processes or production hosts). Non-Linux runs
// still report timings and the shared test process's resource usage.
export function profilePane(pid, agent) {
  if (process.platform !== 'linux') return () => ({});
  let hz, start;
  try {
    hz = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8', timeout: 15000 }));
  } catch { /* optional */ }
  return () => {
    if (!(hz > 0)) return { paneStatsUnavailable: true };
    let stat, status;
    try {
      stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      status = readFileSync(`/proc/${pid}/status`, 'utf8');
    } catch { return { paneStatsUnavailable: true }; }
    // Field 3 is state. The parenthesized program name can contain spaces.
    const end = stat.lastIndexOf(')');
    const fields = stat.slice(end + 2).split(' ');
    const [user, system, born] = [14, 15, 22].map(i => Number(fields[i - 3]));
    start ??= born;
    assert.equal(born, start, 'a replacement process must not inherit the same pane PID');
    const rss = Number(/^VmRSS:\s+(\d+) kB/m.exec(status)?.[1]);
    if (!Number.isFinite(user + system + born + rss)) return { paneStatsUnavailable: true };
    const name = stat.slice(stat.indexOf('(') + 1, end);
    return { paneCpuMs: Math.round(1000 * (user + system) / hz), paneRssMiB: Math.round(rss / 1024),
      paneNameMatchesCli: name.toLowerCase().includes(agent) };
  };
}
