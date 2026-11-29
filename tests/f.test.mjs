import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";
import { describe, test } from "node:test";
import { promisify } from "node:util";
import { signal } from "@preact/signals-core";
import {
  accumulate,
  create,
  isSignal,
  parseJS,
  stripTypesFromFunctionDeclaration,
} from "../lib/index.js";

const execFileAsync = promisify(execFile);
const REPO_ROOT = new URL("..", import.meta.url).pathname;

describe("reactive template helpers", () => {
  test("isSignal detects @preact/signals-core signals and safely rejects primitives/objects", () => {
    assert.equal(isSignal(signal("hi")), true);
    assert.equal(isSignal(null), false);
    assert.equal(isSignal(undefined), false);
    assert.equal(isSignal("string"), false);
    assert.equal(isSignal(42), false);
    assert.equal(isSignal(true), false);
    assert.equal(isSignal(Symbol("x")), false);
    assert.equal(isSignal({}), false);
    assert.equal(isSignal({ brand: Symbol("other") }), false);
  });

  test("accumulate combines static strings, primitives, and reactive signals", () => {
    const op = signal("sum");
    const acc = accumulate(["Compute ", " of ", " items"], [op, 3]);
    assert.equal(acc.value, "Compute sum of 3 items");
    op.value = "product";
    assert.equal(acc.value, "Compute product of 3 items");
  });

  test("parseJS extracts fenced JS/TS blocks and raw function declarations", () => {
    assert.equal(
      parseJS("```js\nfunction double(x) { return x * 2; }\n```"),
      "function double(x) { return x * 2; }",
    );
    assert.equal(
      parseJS("```javascript\nfunction hi() { return 'hi'; }\n```"),
      "function hi() { return 'hi'; }",
    );
    assert.equal(
      parseJS("function bare(a) { return a; }"),
      "function bare(a) { return a; }",
    );
    assert.equal(parseJS("No code block here"), undefined);
  });

  test("stripTypesFromFunctionDeclaration strips TS annotations while preserving defaults", () => {
    const ts = `interface Pair { a: number; b: number; }
function add(a: number = 1, b: number | string): number { return Number(a) + Number(b); }`;
    const stripped = stripTypesFromFunctionDeclaration(ts);
    assert.equal(
      stripped,
      "function add(a = 1, b) { return Number(a) + Number(b); }",
    );
    assert.equal(stripTypesFromFunctionDeclaration(undefined), undefined);
  });
});

describe("create()", () => {
  test("compiles generated function, updates reactively on prompt changes, and strips TS types", async () => {
    const mode = signal("add");
    const outSignal = signal();
    let lastPromptText = "";

    const fakePrompt = (strings, ...values) => {
      const promptText = accumulate(strings, values);
      lastPromptText = promptText.value;
      return outSignal;
    };

    const f = create(fakePrompt, { model: "test" });
    const pending = f`Write a function to ${mode} two numbers with base ${10}`;
    assert.match(lastPromptText, /Write a function to add two numbers with base 10/);

    // Non-code output should not crash; subsequent valid code resolves
    outSignal.value = "Thinking...";
    outSignal.value = "```ts\nfunction calc(a: number, b: number): number { return a + b; }\n```";

    const calc = await pending;
    assert.equal(calc(3, 4), 7);
    assert.equal(typeof calc.signal.value, "function");

    // Reactive recompilation swaps the underlying implementation
    outSignal.value = "```js\nfunction calc(a, b) { return a * b; }\n```";
    assert.equal(calc(3, 4), 12);
  });
});

describe("built dist/index.js output", () => {
  test("exports create and emits sourcemap after vite build", async () => {
    const distFile = join(REPO_ROOT, "dist", "index.js");
    const mapFile = join(REPO_ROOT, "dist", "index.js.map");
    const needsBuild = await access(distFile)
      .then(() => access(mapFile).then(() => false, () => true))
      .catch(() => true);

    if (needsBuild) {
      await execFileAsync("npm", ["run", "build"], { cwd: REPO_ROOT });
    }

    await access(mapFile);
    const built = await import("../dist/index.js");
    assert.equal(typeof built.create, "function");

    const out = signal("function upper(s) { return s.toUpperCase(); }");
    const f = built.create(() => out, {});
    const upper = await f`Uppercase a string`;
    assert.equal(upper("hello"), "HELLO");
  });
});
