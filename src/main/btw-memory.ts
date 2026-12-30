import { randomUUID } from 'node:crypto';
import { showsQuestion, type BtwPanel } from '../core/btw-screen';
import type { BtwExchange, BtwState } from '../shared/btw';

/** The side questions (/btw) of a conversation's Claude Code process, as Lectern asked or read them. */
export interface BtwMemory {
  pane: string;
  pid: number;
  exchanges: BtwExchange[];
  /** Lectern's side panel is shown. */
  open: boolean;
  busy?: BtwState['busy'];
  /** The answer is being read off Claude Code's panel. */
  reading?: boolean;
  /** Reads of an answer that failed, and polls that did not see the panel of one being answered. */
  failures?: number;
  missing?: number;
  /** In-flight single-step /btw request (Antigravity / Codex) so closing the panel cancels it. */
  abort?: AbortController;
}
/** How many side questions Lectern keeps per conversation. */
const KEPT = 50;
/** Polls without the panel before an answer being waited for counts as dropped (closed in the terminal). */
const MISSING_POLLS = 2;

export const btwPending = (memory: BtwMemory | undefined) => memory?.exchanges.find(e => e.status === 'asking' || e.status === 'answering');

// The controller mutates exchange fields, but replaces whole answers. Never
// expose a live exchange to the wire cache or walk an answer on every poll.
const projected = new WeakMap<BtwMemory, BtwState>();
function sameExchange(a: BtwExchange, b: BtwExchange) {
  return a.id === b.id && a.at === b.at && a.question === b.question && a.status === b.status
    && a.answer === b.answer && a.error === b.error && a.native === b.native && a.forked === b.forked;
}

export function btwState(memory: BtwMemory | undefined): BtwState | undefined {
  if (!memory) return;
  const previous = projected.get(memory);
  if (previous && previous.open === memory.open && previous.busy === memory.busy
      && previous.exchanges.length === memory.exchanges.length
      && previous.exchanges.every((e, i) => sameExchange(e, memory.exchanges[i]))) return previous;
  const state = { exchanges: memory.exchanges.map(exchange => ({ ...exchange })), open: memory.open,
    ...(memory.busy && { busy: memory.busy }) };
  projected.set(memory, state);
  return state;
}

/** The memory for this pane and process. Another process has its own list (empty): what Lectern read stays, but cannot be forked. */
export function btwFor(memories: Map<string, BtwMemory>, key: string, pane: string, pid: number, create: boolean): BtwMemory | undefined {
  let memory = memories.get(key);
  if (memory && (memory.pane !== pane || memory.pid !== pid)) {
    memory.abort?.abort();
    for (const exchange of memory.exchanges) {
      exchange.native = false;
      if (exchange.status === 'asking' || exchange.status === 'answering') exchange.status = 'cancelled';
    }
    Object.assign(memory, { pane, pid, busy: undefined, reading: false, failures: 0, missing: 0, abort: undefined });
  }
  if (!memory && create) memories.set(key, memory = { pane, pid, exchanges: [], open: false });
  return memory;
}

export function addBtw(memory: BtwMemory, question: string, status: BtwExchange['status'], native?: boolean): BtwExchange {
  const exchange: BtwExchange = { id: randomUUID(), question, status, at: Date.now(), ...(native && { native }) };
  memory.exchanges = [...memory.exchanges, exchange].slice(-KEPT);
  memory.open = true;
  memory.failures = memory.missing = 0;
  return exchange;
}

/**
 * What a poll's frame says about the side question waited for: its panel still answering (`wait`),
 * the answer shown (`read`), or the panel gone for good (the exchange is cancelled here). A panel
 * nobody waits for (typed in the terminal, or left open when Lectern quit) is taken on as one.
 */
export function observeBtw(memory: BtwMemory, panel: BtwPanel | undefined): { exchange?: BtwExchange; next?: 'wait' | 'read' } {
  let exchange = btwPending(memory);
  // A new question shows answering or answered; the newest one Lectern already has, reopened in the
  // terminal with a bare /btw to browse, is left to the user there.
  const newest = memory.exchanges.at(-1);
  const reopened = !!panel && !panel.answering && newest?.status === 'done' && newest.native === true && showsQuestion(panel, newest.question);
  if (!exchange && panel && !reopened && panel.selected === panel.questions.length - 1) exchange = addBtw(memory, panel.questions[panel.selected], 'answering', true);
  if (!exchange || exchange.status !== 'answering' || memory.reading) return { exchange };
  if (!panel) {
    if ((memory.missing = (memory.missing ?? 0) + 1) >= MISSING_POLLS) exchange.status = 'cancelled';
    return { exchange };
  }
  memory.missing = 0;
  return { exchange, next: panel.answering ? 'wait' : 'read' };
}
