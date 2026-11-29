# f

Natural language to runnable functions.

```js
const sum = await f`Sum two numbers`;
sum(22, 44); // 66
```

`f` asks an LLM to write a JavaScript function for your description, compiles
it, and hands you back a callable. Interpolate [Preact Signals](https://github.com/preactjs/signals)
into the description and the function is **re-generated and hot-swapped**
whenever they change.

> [!CAUTION]
> **Security boundary: `f` executes model-generated code in your page.**
> The generated function runs with the full privileges of your origin — DOM,
> cookies, `localStorage`, `fetch` with credentials, etc. It is compiled with
> `new Function` in strict mode and global scope (so it cannot reach `f`'s
> internals), but **that is not a sandbox**. Prompt injection via any
> interpolated value (user input, fetched content) can make the model emit
> malicious code.
>
> - Never interpolate untrusted input into an `f` prompt without review.
> - Use `validate(code)` to inspect / approve code before it runs, and
>   `compile(code)` to run it somewhere isolated (a sandboxed
>   `<iframe sandbox="allow-scripts">`, a Worker, or a ShadowRealm).
> - Pages using `f` need a CSP that allows `'unsafe-eval'`; keep that page
>   isolated from sensitive data.
> - Treat it as a prototyping tool, not something to run on production data.

## Quickstart

```bash
npm install @paulkinlan/f @paulkinlan/reactive-prompt @preact/signals-core
```

```js
import { create } from "@paulkinlan/f";
import { prompt, ChromePromptConfiguration } from "@paulkinlan/reactive-prompt/chrome";

// Tell f which reactive prompt (LLM) to use.
const f = create(prompt, new ChromePromptConfiguration());

const sum = await f`Sum two numbers`;
console.log(sum(22, 44)); // run the generated code
```

## Using any model: custom / AI SDK runners

Instead of a reactive-prompt tag you can pass any
`generate(promptText, { signal }) => Promise<string>` function. `f` then owns
the request lifecycle and aborts stale requests for you.

```js
import { create } from "@paulkinlan/f";
import { generateText } from "ai";
import { openai } from "@ai-sdk/openai";

const f = create({
  generate: (text, { signal }) =>
    generateText({ model: openai("gpt-4.1-mini"), prompt: text, abortSignal: signal })
      .then((result) => result.text),
});
```

Any reactive-prompt provider works with the tag form:

| Provider | Import |
| --- | --- |
| Gemini Nano in Chrome | `import { prompt, ChromePromptConfiguration } from "@paulkinlan/reactive-prompt/chrome"` |
| Vercel AI SDK model | `import { prompt, AISDKPromptConfiguration } from "@paulkinlan/reactive-prompt/ai-sdk"` |
| Gemini | `import { prompt, GeminiPromptConfiguration } from "@paulkinlan/reactive-prompt/gemini"` |
| Claude | `import { prompt, ClaudePromptConfiguration } from "@paulkinlan/reactive-prompt/claude"` |
| OpenAI | `import { prompt, OpenAIPromptConfiguration } from "@paulkinlan/reactive-prompt/openai"` |
| Ollama | `import { prompt, OllamaPromptConfiguration } from "@paulkinlan/reactive-prompt/ollama"` |

```js
const f = create(prompt, new GeminiPromptConfiguration({ key }));
```

## Recompiling the function

Prompts can take signals. When a signal changes the function is regenerated
and the new implementation replaces the old one behind the same callable.

```js
import { create } from "@paulkinlan/f";
import { prompt, ChromePromptConfiguration } from "@paulkinlan/reactive-prompt/chrome";
import { signal, effect } from "@preact/signals-core";

const f = create(prompt, new ChromePromptConfiguration());
const count = signal(2);

const sum = await f`Sum ${count} numbers`;
console.log(sum(22, 44));

setTimeout(() => (count.value = 3), 2000);

effect(() => {
  const fn = sum.signal.value; // latest compiled implementation
  if (fn?.length === 3) console.log(fn(1, 2, 3));
});
```

### Rapid changes and stale results

- **Runner mode (`generate`)**: every change aborts the previous request via
  its `AbortSignal`, and only the latest response is compiled. A slow stale
  response that ignores the abort is discarded.
- **Tag mode (`prompt`)**: `@paulkinlan/reactive-prompt` ≥ 0.7 aborts stale
  requests itself; `f` additionally drops pending async `validate()` results
  once the prompt has changed.
- If a regenerated function fails to compile (or is rejected), the previous
  working implementation stays in place and the error is exposed on
  `fn.error`.

## API

### `create(prompt, config?)` / `create(options)`

| Option | Description |
| --- | --- |
| `prompt`, `config` | A reactive-prompt style tag function and its configuration |
| `generate(text, { signal })` | Custom runner (string or promise of string). Use instead of `prompt` |
| `validate(code)` | Return `false` / throw (sync or async) to refuse to run generated code |
| `compile(code)` | Replace the default `new Function` compiler; must return a function |
| `signal` | `AbortSignal` that disposes the function (and rejects if still pending) |

Returns a template tag. ``await f`...` `` resolves with the callable once the
first valid function compiles, or rejects on the first error.

### The returned function

| Property | Description |
| --- | --- |
| `fn(...args)` | Calls the latest compiled implementation |
| `fn.signal` | Signal of the latest compiled implementation |
| `fn.source` | Signal of the latest compiled source code |
| `fn.error` | Signal of the latest generation/compile error (cleared on success) |
| `fn.pending` | Signal: `true` while a new version is being generated |
| `fn.dispose()` | Abort in-flight work and stop reacting to signal changes |

Helpers `parseJS`, `stripTypesFromFunctionDeclaration`, `compileFunction`,
`buildInstructions`, `accumulate` and `isSignal` are also exported.

## Architecture

```mermaid
flowchart LR
  T["f template + signals"] --> A["accumulate: problem text"]
  A --> I["buildInstructions: rules + problem"]
  I --> G{"runner"}
  G -->|"prompt tag"| RP["reactive-prompt (aborts stale)"]
  G -->|"generate()"| RG["f-managed AbortController per change"]
  RP --> O["model output"]
  RG --> O
  O --> P["parseJS + strip TS types"]
  P --> V["validate(code)?"]
  V --> C["compile(code): new Function, strict, global scope"]
  C --> F["callable fn + fn.signal/source/error/pending"]
```

## Development

```bash
npm ci
npm run check   # syntax check
npm test        # Vitest
npm run build   # dist/index.js
npm run dev     # demos in demo/
```
