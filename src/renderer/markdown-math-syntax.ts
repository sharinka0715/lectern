import type { Processor } from 'unified';

type Code = number | null;
type State = (code: Code) => State | undefined;
type Token = { type: string; end?: unknown };
type Event = ['enter' | 'exit', Token, TokenizeContext];
type Construct = {
  name?: string;
  concrete?: boolean;
  partial?: boolean;
  previous?: (this: TokenizeContext, code: Code) => boolean;
  tokenize: (this: TokenizeContext, effects: Effects, ok: State, nok: State) => State;
  resolve?: (events: Event[], context: TokenizeContext) => Event[];
};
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
  sliceSerialize(token: Token, expandTabs?: boolean): string;
  parser: {
    lazy: Record<number, boolean>;
    constructs: { disable: { null: string[] } };
  };
};

const isLineEnding = (code: Code) => code !== null && code < -2;
const isSpace = (code: Code) => code === -2 || code === -1 || code === 32;
const isLineEndingOrSpace = (code: Code) => code !== null && (code < 0 || code === 32);
const isAsciiLetter = (code: Code) => code !== null && ((code >= 65 && code <= 90) || (code >= 97 && code <= 122));

/** Display math environments natively supported by KaTeX 0.19 in displayMode. */
const DISPLAY_MATH_ENVS = new Set([
  'equation', 'equation*', 'align', 'align*', 'alignat', 'alignat*',
  'gather', 'gather*', 'aligned', 'alignedat', 'gathered',
  'cases', 'dcases', 'rcases', 'drcases', 'split',
  'matrix', 'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix',
  'array', 'CD',
]);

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

function makeNonLazyContinuation(): Construct {
  return {
    partial: true,
    tokenize(effects, ok, nok) {
      const self = this;
      const start: State = code => {
        if (code === null) return ok(code);
        effects.enter('lineEnding');
        effects.consume(code);
        effects.exit('lineEnding');
        return lineStart;
      };
      const lineStart: State = code => (self.parser.lazy[self.now().line] ? nok(code) : ok(code));
      return start;
    },
  };
}

const nonLazyContinuation = makeNonLazyContinuation();

function lineIndent(ctx: TokenizeContext): number {
  const tail = ctx.events[ctx.events.length - 1];
  return tail && tail[1].type === 'linePrefix' ? tail[2].sliceSerialize(tail[1], true).length : 0;
}

/** Lookahead construct: succeeds iff only optional horizontal spaces precede EOL/EOF after `\]`. */
const closingBracketAtLineEnd: Construct = {
  partial: true,
  tokenize(effects, ok, nok) {
    const start: State = code => {
      if (code !== 92) return nok(code);
      effects.consume(code);
      return bracket;
    };
    const bracket: State = code => {
      if (code !== 93) return nok(code);
      effects.consume(code);
      return trailing;
    };
    const trailing: State = code => {
      if (isSpace(code)) {
        effects.consume(code);
        return trailing;
      }
      return code === null || isLineEnding(code) ? ok(code) : nok(code);
    };
    return start;
  },
};

/**
 * Flow construct on `\` (92) for standard LaTeX display math `\[ ... \]` (single-line or
 * multi-line, interrupting paragraphs without blank lines) and standalone `\begin{env}...\end{env}`.
 */
const latexBracketFlow: Construct = {
  name: 'latexBracketFlow',
  concrete: true,
  tokenize(effects, ok, nok) {
    const self = this;
    const initialSize = lineIndent(self);
    let hasContent = false;
    let inValue = false;

    const exitValue = () => {
      if (inValue) {
        effects.exit('mathFlowValue');
        inValue = false;
      }
    };

    const start: State = code => {
      if (code !== 92) return nok(code);
      effects.enter('mathFlow');
      effects.enter('mathFlowFence');
      effects.consume(code);
      return openBracket;
    };

    const openBracket: State = code => {
      if (code !== 91) return nok(code);
      effects.consume(code);
      effects.exit('mathFlowFence');
      return afterOpen;
    };

    const afterOpen: State = code => {
      if (code === null) return nok(code);
      if (isLineEnding(code)) return nextLine(code);
      if (code === 92) return effects.check(closingBracketAtLineEnd, closeFence, enterChunk)(code);
      return enterChunk(code);
    };

    const enterChunk: State = code => {
      effects.enter('mathFlowValue');
      inValue = true;
      return chunk(code);
    };

    const chunk: State = code => {
      if (code === null) {
        exitValue();
        return nok(code);
      }
      if (isLineEnding(code)) {
        exitValue();
        return nextLine(code);
      }
      if (code === 92) {
        return effects.check(closingBracketAtLineEnd, closeBeforeFence, escaped)(code);
      }
      if (!isSpace(code)) hasContent = true;
      effects.consume(code);
      return chunk;
    };

    const escaped: State = code => {
      hasContent = true;
      effects.consume(code); // consume '\'
      return afterBackslash;
    };

    const afterBackslash: State = code => {
      if (code === null || isLineEnding(code)) {
        exitValue();
        return code === null ? nok(code) : nextLine(code);
      }
      // Reject unescaped nested `\[` inside an unclosed `\[` block so a later real `\[...\]` still parses.
      if (code === 91) {
        exitValue();
        return nok(code);
      }
      if (!isSpace(code)) hasContent = true;
      effects.consume(code); // keep '\\' (and any '\x') paired so '\\]' is never read as '\]'
      return chunk;
    };

    const nextLine: State = code =>
      effects.attempt(nonLazyContinuation, lineStart, nok)(code);

    const lineStart: State = code => {
      if (code === null) return nok(code);
      const max = initialSize > 0 ? initialSize + 1 : undefined;
      return max ? consumeSpaces(effects, lineAfterPrefix, 'linePrefix', max)(code) : lineAfterPrefix(code);
    };

    const lineAfterPrefix: State = code => {
      // Blank lines terminate paragraphs in TeX; disallow them so an unclosed `\[` never swallows later blocks.
      if (code === null || isLineEnding(code)) return nok(code);
      if (isSpace(code)) return effects.attempt(closingLineOnly, finishClosed, enterChunk)(code);
      if (code === 92) return effects.check(closingBracketAtLineEnd, closeFence, enterChunk)(code);
      return enterChunk(code);
    };

    const closingLineOnly: Construct = {
      partial: true,
      tokenize(subEffects, subOk, subNok) {
        const max = self.parser.constructs.disable.null.includes('codeIndented') ? undefined : 4;
        return consumeSpaces(subEffects, checkClose, 'linePrefix', max);
        function checkClose(code: Code): State | undefined {
          if (code !== 92) return subNok(code);
          return subEffects.check(closingBracketAtLineEnd, consumeClose, subNok)(code);
        }
        function consumeClose(code: Code): State | undefined {
          subEffects.enter('mathFlowFence');
          subEffects.consume(code); // '\'
          return c2 => {
            subEffects.consume(c2); // ']'
            return consumeSpaces(subEffects, doneClose, 'whitespace');
          };
        }
        function doneClose(code: Code): State | undefined {
          subEffects.exit('mathFlowFence');
          return subOk(code);
        }
      },
    };

    const closeBeforeFence: State = code => {
      exitValue();
      return closeFence(code);
    };

    const closeFence: State = code => {
      if (!hasContent) return nok(code);
      effects.enter('mathFlowFence');
      effects.consume(code); // '\'
      return c2 => {
        effects.consume(c2); // ']'
        return consumeSpaces(effects, finishFence, 'whitespace');
      };
    };

    const finishFence: State = code => {
      effects.exit('mathFlowFence');
      return finishClosed(code);
    };

    const finishClosed: State = code => {
      if (!hasContent) return nok(code);
      effects.exit('mathFlow');
      return ok(code);
    };

    return start;
  },
};

/**
 * Flow construct on `\` (92) for standalone KaTeX environments (`\begin{align}...\end{align}`,
 * `\begin{equation}...\end{equation}`, etc.) written without outer `$$` or `\[...\]`.
 */
const latexEnvFlow: Construct = {
  name: 'latexEnvFlow',
  concrete: true,
  tokenize(effects, ok, nok) {
    const self = this;
    const initialSize = lineIndent(self);
    const beginPrefix = '\\begin{';
    let prefixIdx = 0;
    let envName = '';
    let depth = 1;
    let inValue = false;

    const exitValue = () => {
      if (inValue) {
        effects.exit('mathFlowValue');
        inValue = false;
      }
    };

    const start: State = code => {
      if (code !== 92) return nok(code);
      effects.enter('mathFlow');
      // Empty opening fence triggers mdast-util-math's exitMathFlowFence to start buffering.
      effects.enter('mathFlowFence');
      effects.exit('mathFlowFence');
      effects.enter('mathFlowValue');
      inValue = true;
      return matchBegin(code);
    };

    const matchBegin: State = code => {
      if (code !== beginPrefix.charCodeAt(prefixIdx)) {
        exitValue();
        return nok(code);
      }
      effects.consume(code);
      prefixIdx++;
      if (prefixIdx === beginPrefix.length) return readEnvName;
      return matchBegin;
    };

    const readEnvName: State = code => {
      if (isAsciiLetter(code) || (code === 42 && envName.length > 0)) {
        envName += String.fromCharCode(code!);
        effects.consume(code);
        return code === 42 ? expectCloseBrace : readEnvName;
      }
      return expectCloseBrace(code);
    };

    const expectCloseBrace: State = code => {
      if (code !== 125 || !DISPLAY_MATH_ENVS.has(envName)) {
        exitValue();
        return nok(code);
      }
      effects.consume(code);
      return scanBody;
    };

    const makeTagMatcher = (kind: 'begin' | 'end'): Construct => ({
      partial: true,
      tokenize(subEffects, subOk, subNok) {
        const target = `\\${kind}{${envName}}`;
        let idx = 0;
        const step: State = code => {
          if (code !== target.charCodeAt(idx)) return subNok(code);
          subEffects.consume(code);
          idx++;
          return idx === target.length ? subOk : step;
        };
        return step;
      },
    });

    let matchNestedBegin: Construct | undefined;
    let matchEnd: Construct | undefined;

    const scanBody: State = code => {
      if (!matchNestedBegin) {
        matchNestedBegin = makeTagMatcher('begin');
        matchEnd = makeTagMatcher('end');
      }
      if (code === null) {
        exitValue();
        return nok(code);
      }
      if (isLineEnding(code)) {
        exitValue();
        return effects.attempt(nonLazyContinuation, afterLineBreak, nok)(code);
      }
      if (code === 92) {
        return effects.attempt(matchEnd!, onEndTag, c =>
          effects.attempt(matchNestedBegin!, onNestedBegin, onOtherBackslash)(c))(code);
      }
      effects.consume(code);
      return scanBody;
    };

    const onNestedBegin: State = code => {
      depth++;
      return scanBody(code);
    };

    const onEndTag: State = code => {
      depth--;
      if (depth > 0) return scanBody(code);
      exitValue();
      return trailingAfterEnd(code);
    };

    const onOtherBackslash: State = code => {
      effects.consume(code);
      return c2 => {
        if (c2 === null || isLineEnding(c2)) {
          exitValue();
          return c2 === null ? nok(c2) : effects.attempt(nonLazyContinuation, afterLineBreak, nok)(c2);
        }
        effects.consume(c2);
        return scanBody;
      };
    };

    const afterLineBreak: State = code => {
      if (code === null) return nok(code);
      const max = initialSize > 0 ? initialSize + 1 : undefined;
      return max ? consumeSpaces(effects, enterBodyLine, 'linePrefix', max)(code) : enterBodyLine(code);
    };

    const enterBodyLine: State = code => {
      if (code === null || isLineEnding(code)) return nok(code);
      effects.enter('mathFlowValue');
      inValue = true;
      return scanBody(code);
    };

    const trailingAfterEnd: State = code => {
      if (isSpace(code)) {
        effects.consume(code);
        return trailingAfterEnd;
      }
      if (code === null || isLineEnding(code)) {
        effects.exit('mathFlow');
        return ok(code);
      }
      return nok(code);
    };

    return start;
  },
};

/**
 * Flow construct on `$` (36) for single-line `$$ ... $$` occupying its own line (even directly
 * after a paragraph line or inside a list item, where remark-math's mathFlow rejects a closing
 * `$$` on the opening line and falls back to inline math).
 */
const tightDoubleDollarFlow: Construct = {
  name: 'tightDoubleDollarFlow',
  concrete: true,
  tokenize(effects, ok, nok) {
    let openSize = 0;
    let hasContent = false;
    let inValue = false;

    const exitValue = () => {
      if (inValue) {
        effects.exit('mathFlowValue');
        inValue = false;
      }
    };

    const start: State = code => {
      if (code !== 36) return nok(code);
      effects.enter('mathFlow');
      effects.enter('mathFlowFence');
      effects.enter('mathFlowFenceSequence');
      return countOpen(code);
    };

    const countOpen: State = code => {
      if (code === 36) {
        openSize++;
        effects.consume(code);
        return countOpen;
      }
      if (openSize < 2 || code === null || isLineEnding(code)) return nok(code);
      effects.exit('mathFlowFenceSequence');
      effects.exit('mathFlowFence');
      effects.enter('mathFlowValue');
      inValue = true;
      return body(code);
    };

    const closeCandidate: Construct = {
      partial: true,
      tokenize(subEffects, subOk, subNok) {
        let count = 0;
        const step: State = code => {
          if (code === 36) {
            count++;
            subEffects.consume(code);
            return step;
          }
          if (count !== openSize) return subNok(code);
          return trail(code);
        };
        const trail: State = code => {
          if (isSpace(code)) {
            subEffects.consume(code);
            return trail;
          }
          return code === null || isLineEnding(code) ? subOk(code) : subNok(code);
        };
        return step;
      },
    };

    const body: State = code => {
      if (code === null || isLineEnding(code)) {
        exitValue();
        return nok(code);
      }
      if (code === 92) {
        hasContent = true;
        effects.consume(code);
        return escaped;
      }
      if (code === 36) {
        return effects.check(closeCandidate, closeAtEnd, dollarInBody)(code);
      }
      if (!isSpace(code)) hasContent = true;
      effects.consume(code);
      return body;
    };

    const escaped: State = code => {
      if (code === null || isLineEnding(code)) {
        exitValue();
        return nok(code);
      }
      effects.consume(code);
      return body;
    };

    const dollarInBody: State = code => {
      if (code === 36) {
        hasContent = true;
        effects.consume(code);
        return dollarInBody;
      }
      return body(code);
    };

    const closeAtEnd: State = code => {
      exitValue();
      if (!hasContent) return nok(code);
      effects.enter('mathFlowFence');
      effects.enter('mathFlowFenceSequence');
      let remaining = openSize;
      const consumeClose: State = c => {
        if (remaining > 0 && c === 36) {
          remaining--;
          effects.consume(c);
          return consumeClose;
        }
        effects.exit('mathFlowFenceSequence');
        return consumeSpaces(effects, done, 'whitespace')(c);
      };
      return consumeClose(code);
    };

    const done: State = code => {
      effects.exit('mathFlowFence');
      effects.exit('mathFlow');
      return ok(code);
    };

    return start;
  },
};

/** Same padding-space resolution as micromark-extension-math's resolveMathText. */
function resolveMathText(events: Event[]): Event[] {
  let tailExitIndex = events.length - 4;
  let headEnterIndex = 3;
  if (
    headEnterIndex < tailExitIndex
    && (events[headEnterIndex][1].type === 'lineEnding' || events[headEnterIndex][1].type === 'space')
    && (events[tailExitIndex][1].type === 'lineEnding' || events[tailExitIndex][1].type === 'space')
  ) {
    let i = headEnterIndex;
    while (++i < tailExitIndex) {
      if (events[i][1].type === 'mathTextData') {
        events[tailExitIndex][1].type = 'mathTextPadding';
        events[headEnterIndex][1].type = 'mathTextPadding';
        headEnterIndex += 2;
        tailExitIndex -= 2;
        break;
      }
    }
  }
  let index = headEnterIndex - 1;
  let enter: number | undefined;
  tailExitIndex++;
  while (++index <= tailExitIndex) {
    if (enter === undefined) {
      if (index !== tailExitIndex && events[index][1].type !== 'lineEnding') enter = index;
    } else if (index === tailExitIndex || events[index][1].type === 'lineEnding') {
      events[enter][1].type = 'mathTextData';
      if (index !== enter + 2) {
        events[enter][1].end = events[index - 1][1].end;
        events.splice(enter + 2, index - enter - 2);
        tailExitIndex -= index - enter - 2;
        index = enter + 2;
      }
      enter = undefined;
    }
  }
  return events;
}

/**
 * Inline construct on `\` (92) for standard LaTeX `\( ... \)` and inline `\[ ... \]`.
 * Preserves nested `(...)`/`[...]`, `\|`, and `\\` line breaks verbatim without letting
 * CommonMark characterEscape eat backslashes first.
 */
const latexMathText: Construct = {
  name: 'latexMathText',
  resolve: resolveMathText,
  tokenize(effects, ok, nok) {
    let openCode = 0;
    let closeCode = 0;
    let hasContent = false;

    const start: State = code => {
      if (code !== 92) return nok(code);
      effects.enter('mathText');
      effects.enter('mathTextSequence');
      effects.consume(code);
      return openDelim;
    };

    const openDelim: State = code => {
      if (code !== 40 && code !== 91) return nok(code);
      openCode = code;
      closeCode = code === 40 ? 41 : 93;
      effects.consume(code);
      effects.exit('mathTextSequence');
      return between;
    };

    const closingPair: Construct = {
      partial: true,
      tokenize(subEffects, subOk, subNok) {
        return code => {
          if (code !== 92) return subNok(code);
          subEffects.consume(code);
          return c2 => (c2 === closeCode ? (subEffects.consume(c2), subOk) : subNok(c2));
        };
      },
    };

    const between: State = code => {
      if (code === null) return nok(code);
      if (code === 32) {
        effects.enter('space');
        effects.consume(code);
        effects.exit('space');
        return between;
      }
      if (isLineEnding(code)) {
        effects.enter('lineEnding');
        effects.consume(code);
        effects.exit('lineEnding');
        return between;
      }
      if (code === 92) {
        return effects.check(closingPair, closeSeq, enterData)(code);
      }
      return enterData(code);
    };

    const enterData: State = code => {
      effects.enter('mathTextData');
      return data(code);
    };

    const data: State = code => {
      if (code === null || code === 32 || isLineEnding(code)) {
        effects.exit('mathTextData');
        return between(code);
      }
      if (code === 92) {
        return effects.check(closingPair, exitAndClose, consumeBackslash)(code);
      }
      hasContent = true;
      effects.consume(code);
      return data;
    };

    const consumeBackslash: State = code => {
      hasContent = true;
      effects.consume(code);
      return c2 => {
        if (c2 === openCode) {
          effects.exit('mathTextData');
          return nok(c2);
        }
        if (c2 === null || c2 === 32 || isLineEnding(c2)) {
          effects.exit('mathTextData');
          return between(c2);
        }
        effects.consume(c2); // keeps '\\)' / '\\]' intact as '\\' + ')' / ']'
        return data;
      };
    };

    const exitAndClose: State = code => {
      effects.exit('mathTextData');
      return closeSeq(code);
    };

    const closeSeq: State = code => {
      if (!hasContent) return nok(code);
      effects.enter('mathTextSequence');
      effects.consume(code); // '\'
      return c2 => {
        effects.consume(c2); // ')' or ']'
        effects.exit('mathTextSequence');
        effects.exit('mathText');
        return ok;
      };
    };

    return start;
  },
};

/**
 * Backslash-aware `$ ... $` / `$$ ... $$` inline math construct on `$` (36) so escaped `\$`
 * inside a formula (e.g. `$\text{cost} = \$5 + x$`) never closes the formula prematurely, while
 * `\\$` (a LaTeX newline immediately before closing `$`) still closes cleanly.
 */
const escapedDollarMathText: Construct = {
  name: 'escapedDollarMathText',
  resolve: resolveMathText,
  previous(code) {
    return code !== 36 || this.events[this.events.length - 1]?.[1].type === 'characterEscape';
  },
  tokenize(effects, ok, nok) {
    let sizeOpen = 0;
    let size = 0;
    let token: Token;

    const start: State = code => {
      effects.enter('mathText');
      effects.enter('mathTextSequence');
      return sequenceOpen(code);
    };

    const sequenceOpen: State = code => {
      if (code === 36) {
        effects.consume(code);
        sizeOpen++;
        return sequenceOpen;
      }
      effects.exit('mathTextSequence');
      return between(code);
    };

    const between: State = code => {
      if (code === null) return nok(code);
      if (code === 36) {
        token = effects.enter('mathTextSequence');
        size = 0;
        return sequenceClose(code);
      }
      if (code === 32) {
        effects.enter('space');
        effects.consume(code);
        effects.exit('space');
        return between;
      }
      if (isLineEnding(code)) {
        effects.enter('lineEnding');
        effects.consume(code);
        effects.exit('lineEnding');
        return between;
      }
      effects.enter('mathTextData');
      return data(code);
    };

    const data: State = code => {
      if (code === null || code === 32 || code === 36 || isLineEnding(code)) {
        effects.exit('mathTextData');
        return between(code);
      }
      if (code === 92) {
        effects.consume(code);
        return afterBackslash;
      }
      effects.consume(code);
      return data;
    };

    const afterBackslash: State = code => {
      // Pair '\\' and '\$' inside math data so '\$' stays literal and '\\$' still closes math.
      if (code === 92 || code === 36) {
        effects.consume(code);
        return data;
      }
      return data(code);
    };

    const sequenceClose: State = code => {
      if (code === 36) {
        effects.consume(code);
        size++;
        return sequenceClose;
      }
      if (size === sizeOpen) {
        effects.exit('mathTextSequence');
        effects.exit('mathText');
        return ok(code);
      }
      token.type = 'mathTextData';
      return data(code);
    };

    return start;
  },
};

/**
 * Remark plugin extending remark-math for all three harnesses' LaTeX habits:
 * - Codex / GPT: `\( ... \)` inline math and `\[ ... \]` single-line/multi-line display math
 * - Claude Code & Antigravity: tight single-line `$$ ... $$` on its own line as display math,
 *   and `\$` inside `$ ... $`
 * - Standalone KaTeX display environments (`\begin{align}...\end{align}`, etc.)
 */
export function latexMathSyntax(this: Processor) {
  const data = this.data() as { micromarkExtensions?: unknown[] };
  const extensions = data.micromarkExtensions ?? (data.micromarkExtensions = []);
  extensions.push({
    flow: {
      [36]: tightDoubleDollarFlow,
      [92]: [latexBracketFlow, latexEnvFlow],
    },
    text: {
      [36]: escapedDollarMathText,
      [92]: latexMathText,
    },
  });
}
