// Speed tests: unusual files that used to make some languages very slow (or stop with
// "Maximum call stack size exceeded") must now colour quickly, with no text lost.
// Run with `npm test`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { LANGUAGES, type LanguageId } from "../src/export/languages";

/** Each input repeats its pattern this many times (around 100,000 to 300,000 characters). */
const REPEATS = 100000;
/** How deep the nesting inputs go. Far past every tokenizer's nesting cap. */
const DEPTH = 30000;
/** Each input must be coloured within this time. Before 1.30.1 the slow ones took 4 to 20 seconds. */
const TIME_LIMIT_MS = 2000;

const repeat = (pattern: string, times = REPEATS): string => pattern.repeat(times);
const nested = (open: string, close: string): string => repeat(open, DEPTH) + "x" + repeat(close, DEPTH);

const CASES: [LanguageId, string, string][] = [
  // Searches that ran to the end of the line or file once for every character.
  ["csharp", "a long run of $", repeat("$")],
  ["swift", "a long run of #", repeat("#")],
  ["swift", "a long run of quotes", repeat('"')],
  ["asm", "a line full of quotes", "'" + repeat("\\'a")],
  ["sql", "a line full of [", repeat("(") + repeat("[") + repeat("{")],
  ["dart", "one very long line of words", repeat("ab ")],
  ["dart", "one very long line of on and show", "import 'a' " + repeat("show on x ")],
  ["shell", "unclosed ${", repeat("${") + "}"],
  ["shell", "unclosed backticks and ${", "`" + repeat("${`")],
  ["r", "a long run of %", repeat("%")],
  // Strings nested inside their own interpolation holes, closed and unclosed.
  ["javascript", "nested template strings", nested("`${", "}`")],
  ["javascript", "unclosed nested template strings", "`" + repeat("${`", DEPTH)],
  ["javascriptreact", "nested JSX tags", "x = " + repeat("<a>", DEPTH)],
  ["typescriptreact", "nested JSX braces", nested("<a>{", "}</a>")],
  ["csharp", "nested interpolated strings", nested('$"{', '}"')],
  ["csharp", "unclosed interpolated strings", repeat('$"{')],
  ["kotlin", "nested string templates", nested('"${', '}"')],
  ["kotlin", "unclosed string templates", repeat('"${"', DEPTH)],
  ["dart", "nested string interpolation", nested('"${', '}"')],
  ["dart", "unclosed string interpolation", repeat("\"${'", DEPTH)],
  ["swift", "nested string interpolation", nested('"\\(', ')"')],
  ["swift", "unclosed string interpolation", repeat('"\\("', DEPTH)],
  ["python", "nested f-strings", nested('f"{', '}"')],
  ["python", "unclosed f-strings", repeat('f"{"', DEPTH)],
];

for (const [language, description, source] of CASES) {
  test(`speed: ${LANGUAGES[language].label} colours ${description} quickly, with no text lost`, () => {
    const start = Date.now();
    const lines = LANGUAGES[language].tokenize(source);
    const elapsed = Date.now() - start;
    assert.ok(elapsed < TIME_LIMIT_MS, `took ${elapsed} ms (limit ${TIME_LIMIT_MS} ms)`);
    const text = lines.map((line) => line.map((token) => token.text).join("")).join("\n");
    assert.equal(text.length, source.length);
    assert.ok(text === source, "the coloured text differs from the source");
  });
}
