import type { Processor } from 'unified';

type Code = number | null;
type State = (code: Code) => State | undefined;
type Token = { type: string };
type Event = ['enter' | 'exit', Token, TokenizeContext];
type Construct = {
  name?: string;
  tokenize: (this: TokenizeContext, effects: Effects, ok: State, nok: State) => State;
  resolveAll?: ResolveAll;
};
type ResolveAll = (events: Event[], context: TokenizeContext) => Event[];
type Effects = {
  enter(type: string): Token;
  exit(type: string): Token;
  consume(code: Code): void;
  attempt(construct: Construct, ok: State, nok?: State): State;
  check(construct: Construct, ok: State, nok?: State): State;
};
type TokenizeContext = {
  events: Event[];
  interrupt?: boolean;
  now(): { line: number };
  parser: {
    lazy: Record<number, boolean>;
    constructs: { disable: { null: string[] } };
  };
};

const isLineEnding = (code: Code) => code !== null && code < -2;
const isSpace = (code: Code) => code === -2 || code === -1 || code === 32;
const isLineEndingOrSpace = (code: Code) => code !== null && (code < 0 || code === 32);
const isVarStart = (code: Code) => code !== null && (
  (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95 || code === 123
);
const isForbiddenSingleDollarPrev = (code: Code) => isSpace(code) || code === 34 || code === 40 || code === 123 || (
  code !== null && ((code >= 0x2018 && code <= 0x201f) || code === 0x2026 || (code >= 0x3000 && code <= 0x303f) || (code >= 0xff01 && code <= 0xff0f) || (code >= 0xff1a && code <= 0xff20) || (code >= 0xff3b && code <= 0xff40) || (code >= 0xff5b && code <= 0xff65))
);

function consumeSpaces(effects: Effects, ok: State, type: string, max?: number): State {
  const limit = max ? max - 1 : Infinity;
  let size = 0;
  const prefix: State = code => {
    if (isSpace(code) && size++ < limit) {
      effects.consume(code);
      return prefix;
    }
    effects.exit(type);
    return ok(code);
  };
  return code => {
    if (!isSpace(code)) return ok(code);
    effects.enter(type);
    return prefix(code);
  };
}

/** Lookahead construct: succeeds iff a closing backtick run of exact length `target` exists on this line. */
function closingBackticks(target: number): Construct {
  return {
    tokenize(effects, ok, nok) {
      let run = 0;
      const scan: State = code => {
        if (code === null || isLineEnding(code)) return nok(code);
        if (code === 96) {
          run = 1;
          effects.consume(code);
          return ticks;
        }
        effects.consume(code);
        return scan;
      };
      const ticks: State = code => {
        if (code === 96) {
          run++;
          effects.consume(code);
          return ticks;
        }
        return run === target ? ok(code) : scan(code);
      };
      return scan;
    },
  };
}

/** Lookahead: succeeds iff a same-line matching closing `$` run exists (respecting Pandoc single-`$` rules so `| $5 | $10 |` stays two cells). */
function closingDollars(target: number): Construct {
  return {
    tokenize(effects, ok, nok) {
      let run = 0;
      let prev: Code = null;
      let hasContent = false;
      const start: State = code => {
        if (code === null || isLineEnding(code)) return nok(code);
        if (target === 1 && isSpace(code)) return nok(code);
        return scan(code);
      };
      const scan: State = code => {
        if (code === null || isLineEnding(code)) return nok(code);
        if (code === 92) {
          hasContent = true;
          effects.consume(code);
          return esc;
        }
        if (code === 36) {
          run = 1;
          effects.consume(code);
          return dollars;
        }
        if (!isSpace(code)) hasContent = true;
        prev = code;
        effects.consume(code);
        return scan;
      };
      const esc: State = code => {
        if (code === null || isLineEnding(code)) return nok(code);
        prev = code;
        effects.consume(code);
        return scan;
      };
      const dollars: State = code => {
        if (code === 36) {
          run++;
          effects.consume(code);
          return dollars;
        }
        if (run === target && hasContent && (target >= 2 || (!isForbiddenSingleDollarPrev(prev) && !isVarStart(code)))) return ok(code);
        prev = 36;
        return scan(code);
      };
      return start;
    },
  };
}

/** Lookahead: succeeds iff a same-line unescaped `\)` or `\]` closes this LaTeX span. */
function closingLatexMath(closeCode: number): Construct {
  return {
    tokenize(effects, ok, nok) {
      let hasContent = false;
      const scan: State = code => {
        if (code === null || isLineEnding(code)) return nok(code);
        if (code === 92) {
          effects.consume(code);
          return afterBs;
        }
        if (!isSpace(code)) hasContent = true;
        effects.consume(code);
        return scan;
      };
      const afterBs: State = code => {
        if (code === null || isLineEnding(code)) return nok(code);
        if (code === closeCode && hasContent) {
          effects.consume(code);
          return ok;
        }
        if (!isSpace(code)) hasContent = true;
        effects.consume(code);
        return scan;
      };
      return scan;
    },
  };
}

/** Consumes cell data, keeping `|` inside same-line matched code spans and inline math as cell content. */
function makeRowData(effects: Effects, onBreak: State, respectCodeSpans: boolean): State {
  const data: State = code => {
    if (code === null || code === 124 || isLineEndingOrSpace(code)) {
      effects.exit('data');
      return onBreak(code);
    }
    if (respectCodeSpans && code === 96) {
      let openSize = 1;
      effects.consume(code);
      const openTicks: State = next => {
        if (next === 96) {
          openSize++;
          effects.consume(next);
          return openTicks;
        }
        return effects.check(closingBackticks(openSize), inCode(openSize), data)(next);
      };
      return openTicks;
    }
    if (respectCodeSpans && code === 36) {
      let openSize = 1;
      effects.consume(code);
      const openDollars: State = next => {
        if (next === 36) {
          openSize++;
          effects.consume(next);
          return openDollars;
        }
        return effects.check(closingDollars(openSize), inDollars(openSize), data)(next);
      };
      return openDollars;
    }
    effects.consume(code);
    return code === 92 ? escape : data;
  };
  const escape: State = code => {
    // Keep `|` inside same-line `\(...\)` or `\[...\]` as cell data too.
    if (respectCodeSpans && (code === 40 || code === 91)) {
      const closeCode = code === 40 ? 41 : 93;
      effects.consume(code);
      return effects.check(closingLatexMath(closeCode), inLatexMath(closeCode), data);
    }
    // Escaped `\`, `|`, `$`, or `` ` `` stays literal data (so `\` ` or `\$` never opens a span).
    if (code === 92 || code === 124 || (respectCodeSpans && (code === 96 || code === 36))) {
      effects.consume(code);
      return data;
    }
    return data(code);
  };
  const inCode = (target: number): State => {
    let run = 0;
    const body: State = code => {
      if (code === null || isLineEnding(code)) return data(code);
      if (code === 96) {
        run = 1;
        effects.consume(code);
        return ticks;
      }
      effects.consume(code);
      return body;
    };
    const ticks: State = code => {
      if (code === 96) {
        run++;
        effects.consume(code);
        return ticks;
      }
      return run === target ? data(code) : body(code);
    };
    return body;
  };
  const inDollars = (target: number): State => {
    let run = 0;
    let prev: Code = null;
    const body: State = code => {
      if (code === null || isLineEnding(code)) return data(code);
      if (code === 92) {
        effects.consume(code);
        return esc;
      }
      if (code === 36) {
        run = 1;
        effects.consume(code);
        return dollars;
      }
      prev = code;
      effects.consume(code);
      return body;
    };
    const esc: State = code => {
      if (code === null || isLineEnding(code)) return data(code);
      prev = code;
      effects.consume(code);
      return body;
    };
    const dollars: State = code => {
      if (code === 36) {
        run++;
        effects.consume(code);
        return dollars;
      }
      if (run === target && (target >= 2 || (!isForbiddenSingleDollarPrev(prev) && !isVarStart(code)))) return data(code);
      prev = 36;
      return body(code);
    };
    return body;
  };
  const inLatexMath = (closeCode: number): State => {
    const body: State = code => {
      if (code === null || isLineEnding(code)) return data(code);
      if (code === 92) {
        effects.consume(code);
        return afterBs;
      }
      effects.consume(code);
      return body;
    };
    const afterBs: State = code => {
      if (code === null || isLineEnding(code)) return data(code);
      effects.consume(code);
      return code === closeCode ? data : body;
    };
    return body;
  };
  return data;
}

function makeHeadConstruct(respectCodeSpans: boolean): Construct {
  return {
    tokenize(effects, ok, nok) {
      const self = this;
      let size = 0;
      let sizeB = 0;
      let seen = false;

      const headRowBreak: State = code => {
        if (code === null) return nok(code);
        if (isLineEnding(code)) {
          if (sizeB > 1) {
            sizeB = 0;
            self.interrupt = true;
            effects.exit('tableRow');
            effects.enter('lineEnding');
            effects.consume(code);
            effects.exit('lineEnding');
            return headDelimiterStart;
          }
          return nok(code);
        }
        if (isSpace(code)) return consumeSpaces(effects, headRowBreak, 'whitespace')(code);
        sizeB += 1;
        if (seen) {
          seen = false;
          size += 1;
        }
        if (code === 124) {
          effects.enter('tableCellDivider');
          effects.consume(code);
          effects.exit('tableCellDivider');
          seen = true;
          return headRowBreak;
        }
        effects.enter('data');
        return headRowData(code);
      };
      const headRowData = makeRowData(effects, headRowBreak, respectCodeSpans);

      const headDelimiterStart: State = code => {
        self.interrupt = false;
        if (self.parser.lazy[self.now().line]) return nok(code);
        effects.enter('tableDelimiterRow');
        seen = false;
        if (isSpace(code)) {
          const max = self.parser.constructs.disable.null.includes('codeIndented') ? undefined : 4;
          return consumeSpaces(effects, headDelimiterBefore, 'linePrefix', max)(code);
        }
        return headDelimiterBefore(code);
      };
      const headDelimiterBefore: State = code => {
        if (code === 45 || code === 58) return headDelimiterValueBefore(code);
        if (code === 124) {
          seen = true;
          effects.enter('tableCellDivider');
          effects.consume(code);
          effects.exit('tableCellDivider');
          return headDelimiterCellBefore;
        }
        return nok(code);
      };
      const headDelimiterCellBefore: State = code =>
        isSpace(code) ? consumeSpaces(effects, headDelimiterValueBefore, 'whitespace')(code) : headDelimiterValueBefore(code);
      const headDelimiterValueBefore: State = code => {
        if (code === 58) {
          sizeB += 1;
          seen = true;
          effects.enter('tableDelimiterMarker');
          effects.consume(code);
          effects.exit('tableDelimiterMarker');
          return headDelimiterLeftAlignmentAfter;
        }
        if (code === 45) {
          sizeB += 1;
          return headDelimiterLeftAlignmentAfter(code);
        }
        if (code === null || isLineEnding(code)) return headDelimiterCellAfter(code);
        return nok(code);
      };
      const headDelimiterLeftAlignmentAfter: State = code => {
        if (code === 45) {
          effects.enter('tableDelimiterFiller');
          return headDelimiterFiller(code);
        }
        return nok(code);
      };
      const headDelimiterFiller: State = code => {
        if (code === 45) {
          effects.consume(code);
          return headDelimiterFiller;
        }
        if (code === 58) {
          seen = true;
          effects.exit('tableDelimiterFiller');
          effects.enter('tableDelimiterMarker');
          effects.consume(code);
          effects.exit('tableDelimiterMarker');
          return headDelimiterRightAlignmentAfter;
        }
        effects.exit('tableDelimiterFiller');
        return headDelimiterRightAlignmentAfter(code);
      };
      const headDelimiterRightAlignmentAfter: State = code =>
        isSpace(code) ? consumeSpaces(effects, headDelimiterCellAfter, 'whitespace')(code) : headDelimiterCellAfter(code);
      const headDelimiterCellAfter: State = code => {
        if (code === 124) return headDelimiterBefore(code);
        if (code === null || isLineEnding(code)) {
          if (!seen || size !== sizeB) return nok(code);
          effects.exit('tableDelimiterRow');
          effects.exit('tableHead');
          return ok(code);
        }
        return nok(code);
      };

      return code => {
        effects.enter('tableHead');
        effects.enter('tableRow');
        if (code === 124) return headRowBreak(code);
        seen = true;
        sizeB += 1;
        return headRowBreak(code);
      };
    },
  };
}

const codeSpanHead = makeHeadConstruct(true);
const strictHead = makeHeadConstruct(false);

function tokenizeCodeSpanTable(this: TokenizeContext, effects: Effects, ok: State, nok: State): State {
  const self = this;

  const bodyRowBreak: State = code => {
    if (code === 124) {
      effects.enter('tableCellDivider');
      effects.consume(code);
      effects.exit('tableCellDivider');
      return bodyRowBreak;
    }
    if (code === null || isLineEnding(code)) {
      effects.exit('tableRow');
      return ok(code);
    }
    if (isSpace(code)) return consumeSpaces(effects, bodyRowBreak, 'whitespace')(code);
    effects.enter('data');
    return bodyRowData(code);
  };
  const bodyRowData = makeRowData(effects, bodyRowBreak, true);

  return code => {
    let index = self.events.length - 1;
    while (index > -1) {
      const type = self.events[index][1].type;
      if (type === 'lineEnding' || type === 'linePrefix') index--;
      else break;
    }
    const tail = index > -1 ? self.events[index][1].type : null;
    if (tail === 'tableHead' || tail === 'tableRow') {
      if (self.parser.lazy[self.now().line]) return nok(code);
      effects.enter('tableRow');
      return bodyRowBreak(code);
    }
    // Prefer code-span-aware header splitting; fall back to strict GFM if two cells hold lone stray backticks.
    return effects.attempt(codeSpanHead, ok, next => effects.attempt(strictHead, ok, nok)(next))(code);
  };
}

function findGfmTableResolver(extensions: unknown[]): ResolveAll | undefined {
  for (const ext of extensions) {
    const flowNull = (ext as { flow?: { null?: unknown } } | null | undefined)?.flow?.null;
    const list = Array.isArray(flowNull) ? flowNull : flowNull ? [flowNull] : [];
    for (const item of list) {
      const construct = item as { name?: string; resolveAll?: ResolveAll } | null | undefined;
      if (construct?.name === 'table' && typeof construct.resolveAll === 'function') return construct.resolveAll;
    }
  }
  return undefined;
}

/**
 * Remark plugin extending GFM tables so unescaped `|` inside same-line backtick code spans
 * (e.g. `` `|Δyaw|` ``, `` `string | null` ``, `` `cmd1 | cmd2` ``) stays inside its cell
 * instead of splitting columns and breaking the table.
 */
export function codeSpanTable(this: Processor) {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  const extensions = data.micromarkExtensions ?? (data.micromarkExtensions = []);
  const resolveAll = findGfmTableResolver(extensions);
  if (!resolveAll) return;
  extensions.push({
    disable: { null: ['table'] },
    flow: { null: { name: 'codeSpanTable', tokenize: tokenizeCodeSpanTable, resolveAll } },
  });
}
