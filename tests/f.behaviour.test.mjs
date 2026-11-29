import { describe, test, expect, vi } from "vitest";
import { signal, effect } from "@preact/signals-core";
import {
  create,
  create as createF,
  accumulate,
  buildInstructions,
  compileFunction,
  INSTRUCTIONS,
} from "../lib/index.js";

const tick = () => new Promise((r) => setTimeout(r, 0));

/** A controllable runner where each call returns a deferred. */
function deferredGenerate() {
  const calls = [];
  const generate = vi.fn((text, { signal: abortSignal }) => {
    let resolve;
    let reject;
    const promise = new Promise((res, rej) => {
      resolve = res;
      reject = rej;
    });
    abortSignal.addEventListener("abort", () => reject(abortSignal.reason), {
      once: true,
    });
    calls.push({ text, signal: abortSignal, resolve, reject });
    return promise;
  });
  return { generate, calls };
}

/** Reactive-prompt style fake tag that echoes code from a lookup table. */
function fakeTag(outSignal, onPrompt = () => {}) {
  return (strings, ...values) => {
    const text = accumulate(strings, values);
    effect(() => onPrompt(text.value));
    return outSignal;
  };
}

describe("compilation", () => {
  test("compileFunction returns functions and refuses non-functions", () => {
    expect(compileFunction("function add(a, b) { return a + b; }")(2, 3)).toBe(5);
    expect(() => compileFunction("42")).toThrow(/did not evaluate to a function/);
    expect(() => compileFunction("function (")).toThrow(SyntaxError);
  });

  test("generated code runs in global scope, not f's module scope", () => {
    // Direct eval would expose module locals like `compileFunction`.
    const probe = compileFunction(
      "function probe() { return typeof internalFunc + ':' + typeof settled; }"
    );
    expect(probe()).toBe("undefined:undefined");
  });

  test("generated code runs in strict mode", () => {
    const fn = compileFunction("function f() { return this; }");
    expect(fn()).toBeUndefined();
  });

  test("buildInstructions appends the problem to the system rules", () => {
    expect(buildInstructions("Sum two numbers")).toBe(`${INSTRUCTIONS}Sum two numbers`);
    expect(INSTRUCTIONS).toMatch(/Return a single function/);
  });

  test("compiles fenced TS output from a custom generate() runner", async () => {
    const generate = vi.fn(
      async () => "```ts\nfunction add(a: number, b: number): number { return a + b; }\n```"
    );
    const f = create({ generate });
    const add = await f`Add two numbers`;
    expect(add(2, 2)).toBe(4);
    expect(add.source.value).toBe("function add(a, b) { return a + b; }");
    expect(add.pending.value).toBe(false);
    expect(add.error.value).toBeUndefined();
    expect(generate.mock.calls[0][0]).toBe(buildInstructions("Add two numbers"));
    expect(generate.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    add.dispose();
  });

  test("legacy create(prompt, config) signature still works", async () => {
    const out = signal("function upper(s) { return s.toUpperCase(); }");
    const prompts = [];
    const f = create(fakeTag(out, (t) => prompts.push(t)), "");
    const upper = await f`Uppercase a string`;
    expect(upper("hi")).toBe("HI");
    expect(prompts[0]).toContain("Uppercase a string");
    expect(prompts[0]).not.toContain("undefined");
  });

  test("options-object form accepts { prompt, config }", async () => {
    const out = signal("function one() { return 1; }");
    const f = create({ prompt: fakeTag(out), config: "" });
    expect((await f`one`)()).toBe(1);
  });

  test("create() rejects invalid arguments", () => {
    expect(() => create()).toThrow(TypeError);
    expect(() => create({})).toThrow(/needs either/);
  });
});

describe("reactive updates", () => {
  test("re-generates and swaps the implementation when a signal changes", async () => {
    const op = signal("add");
    const generate = vi.fn(async (text) =>
      text.endsWith("add two numbers")
        ? "function calc(a, b) { return a + b; }"
        : "function calc(a, b) { return a * b; }"
    );
    const f = create({ generate });
    const calc = await f`${op} two numbers`;
    expect(calc(3, 4)).toBe(7);

    const seen = [];
    const stop = effect(() => {
      if (calc.signal.value) seen.push(calc.signal.value(3, 4));
    });
    op.value = "multiply";
    await vi.waitFor(() => expect(calc(3, 4)).toBe(12));
    expect(seen).toEqual([7, 12]);
    stop();
    calc.dispose();
  });

  test("pending is true while regenerating", async () => {
    const { generate, calls } = deferredGenerate();
    const n = signal(1);
    const f = create({ generate });
    const pending = f`n=${n}`;
    await tick();
    calls[0].resolve("function a() { return 1; }");
    const fn = await pending;
    expect(fn.pending.value).toBe(false);
    n.value = 2;
    await tick();
    expect(fn.pending.value).toBe(true);
    calls[1].resolve("function a() { return 2; }");
    await vi.waitFor(() => expect(fn()).toBe(2));
    expect(fn.pending.value).toBe(false);
    fn.dispose();
  });

  test("non-code output (e.g. 'Thinking...') is ignored until code arrives", async () => {
    const out = signal("Thinking...");
    const f = create(fakeTag(out), "");
    const pending = f`thing`;
    out.value = "function thing() { return 'ok'; }";
    expect((await pending)()).toBe("ok");
  });
});

describe("abort safety / stale recompilation guard", () => {
  test("rapid signal changes abort in-flight generate() calls", async () => {
    const { generate, calls } = deferredGenerate();
    const n = signal(0);
    const f = create({ generate });
    const pending = f`return ${n}`;
    await tick();
    for (let i = 1; i <= 4; i++) n.value = i;
    await tick();
    expect(calls).toHaveLength(5);
    expect(calls.slice(0, 4).every((c) => c.signal.aborted)).toBe(true);
    expect(calls[4].signal.aborted).toBe(false);
    calls[4].resolve("function r() { return 4; }");
    const fn = await pending;
    expect(fn()).toBe(4);
    fn.dispose();
  });

  test("a stale slow completion never replaces newer code", async () => {
    const calls = [];
    // Runner that ignores AbortSignal entirely.
    const generate = (text) => new Promise((resolve) => calls.push({ text, resolve }));
    const v = signal("old");
    const f = create({ generate });
    const pending = f`version ${v}`;
    await tick();
    v.value = "new";
    await tick();
    calls[1].resolve("function ver() { return 'new'; }");
    const fn = await pending;
    expect(fn()).toBe("new");
    calls[0].resolve("function ver() { return 'old'; }");
    await tick();
    await tick();
    expect(fn()).toBe("new");
    expect(fn.source.value).toContain("'new'");
    fn.dispose();
  });

  test("a stale async validate() result is discarded", async () => {
    const out = signal();
    const resolvers = [];
    const validate = vi.fn(() => new Promise((resolve) => resolvers.push(resolve)));
    const f = create({ prompt: fakeTag(out), config: "", validate });
    const pending = f`x`;
    out.value = "function x() { return 1; }";
    out.value = "function x() { return 2; }";
    resolvers[1](true);
    const fn = await pending;
    expect(fn()).toBe(2);
    resolvers[0](true);
    await tick();
    expect(fn()).toBe(2);
  });

  test("dispose() aborts the in-flight call, stops reacting and rejects if pending", async () => {
    const { generate, calls } = deferredGenerate();
    const n = signal(1);
    const f = create({ generate });
    const pending = f`n=${n}`;
    await tick();
    // A second instance is disposed via its lifetime AbortSignal before compiling.
    const controller = new AbortController();
    const f2 = create({ generate, signal: controller.signal });
    const pending2 = f2`other`;
    await tick();
    controller.abort();
    await expect(pending2).rejects.toThrow(/disposed/);
    expect(calls[1].signal.aborted).toBe(true);

    calls[0].resolve("function n() { return 1; }");
    const fn = await pending;
    fn.dispose();
    n.value = 2;
    await tick();
    expect(calls).toHaveLength(2);
    expect(fn()).toBe(1);
  });

  test("an already-aborted lifetime signal rejects immediately", async () => {
    const f = create({ generate: async () => "function a() {}", signal: AbortSignal.abort() });
    await expect(f`a`).rejects.toThrow(/disposed/);
  });
});

describe("error handling", () => {
  test("generate() errors reject the first compile", async () => {
    const f = create({
      generate: async () => {
        throw new Error("quota exceeded");
      },
    });
    await expect(f`x`).rejects.toThrow("quota exceeded");
  });

  test("syntax errors reject the first compile", async () => {
    const out = signal("```js\nfunction broken( {\n```");
    const f = create(fakeTag(out), "");
    await expect(f`x`).rejects.toThrow(SyntaxError);
  });

  test("later failures keep the previous implementation and set func.error", async () => {
    const out = signal("function ok() { return 'ok'; }");
    const f = create(fakeTag(out), "");
    const fn = await f`x`;
    out.value = "```js\nfunction broken( {\n```";
    expect(fn()).toBe("ok");
    expect(fn.error.value).toBeInstanceOf(SyntaxError);
    out.value = "function ok() { return 'fixed'; }";
    expect(fn()).toBe("fixed");
    expect(fn.error.value).toBeUndefined();
  });

  test("validate() returning false refuses to run the code", async () => {
    const out = signal("function evil() { return document.cookie; }");
    const validate = vi.fn((code) => !code.includes("document.cookie"));
    const f = create({ prompt: fakeTag(out), config: "", validate });
    await expect(f`x`).rejects.toThrow(/rejected by validate/);
    expect(validate).toHaveBeenCalledWith("function evil() { return document.cookie; }");
  });

  test("custom compile() hook is used and must return a function", async () => {
    const compile = vi.fn(() => () => "sandboxed");
    const f = create({ generate: async () => "function a() {}", compile });
    expect((await f`a`)()).toBe("sandboxed");
    expect(compile).toHaveBeenCalledWith("function a() {}");

    const bad = create({ generate: async () => "function a() {}", compile: () => 1 });
    await expect(bad`a`).rejects.toThrow(/compile\(\) must return a function/);
  });
});

describe("works with reactive-prompt style runners", () => {
  test("AI SDK style generateText runner (prompt + abortSignal)", async () => {
    const generateText = vi.fn(async ({ prompt, abortSignal }) => {
      expect(abortSignal).toBeInstanceOf(AbortSignal);
      expect(prompt).toContain("Double a number");
      return { text: "function double(n) { return n * 2; }" };
    });
    const f = create({
      generate: (text, { signal: abortSignal }) =>
        generateText({ model: "mock", prompt: text, abortSignal }).then((r) => r.text),
    });
    const double = await f`Double a number`;
    expect(double(21)).toBe(42);
    double.dispose();
  });
});

describe("integration with @paulkinlan/reactive-prompt", () => {
  test("compiles code produced by the reactive-prompt chrome tag (mock LanguageModel)", async () => {
    // Mock both the current (self.LanguageModel) and legacy (self.ai.languageModel)
    // shapes so this works against any published reactive-prompt version.
    const original = { LanguageModel: globalThis.LanguageModel, ai: globalThis.ai };
    const create = async () => ({
      prompt: async (text) =>
        text.includes("Sum two numbers")
          ? "```js\nfunction sum(a, b) { return a + b; }\n```"
          : "nope",
      destroy() {},
    });
    globalThis.LanguageModel = { availability: async () => "available", create };
    globalThis.ai = {
      languageModel: {
        capabilities: async () => ({ available: "readily", defaultTopK: 1, defaultTemperature: 0 }),
        create,
      },
    };
    try {
      const { prompt, ChromePromptConfiguration } = await import(
        "@paulkinlan/reactive-prompt/chrome"
      );
      const f = createF(prompt, new ChromePromptConfiguration());
      const sum = await f`Sum two numbers`;
      expect(sum(22, 44)).toBe(66);
    } finally {
      for (const [key, value] of Object.entries(original)) {
        if (value === undefined) delete globalThis[key];
        else globalThis[key] = value;
      }
    }
  });
});
