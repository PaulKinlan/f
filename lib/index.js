import { signal, effect, untracked } from "@preact/signals-core";

function isSignal(obj) {
  return (
    obj != null &&
    typeof obj === "object" &&
    "brand" in obj &&
    typeof obj.brand === "symbol" &&
    Symbol.keyFor(obj.brand) === "preact-signals"
  );
}

function accumulate(strings, values) {
  const returnSignal = signal();
  effect(() => {
    const result = [strings[0]];
    for (let valueIdx = 0; valueIdx < values.length; valueIdx++) {
      let value = values[valueIdx];
      if (isSignal(value)) {
        // This dereference sets up the notification dependency
        value = value.value;
      }
      // TODO: if value is a promise we need to work out how to resolve it as we add it.
      result.push(value, strings[valueIdx + 1]);
    }

    returnSignal.value = result.join("");
  });

  return returnSignal;
}

function parseJS(js) {
  if (typeof js !== "string") return undefined;
  const codeExtractRegExp = /```(?:javascript|js|typescript|ts)?[ \t]*\n([\s\S]*?)```/i;
  const results = codeExtractRegExp.exec(js);
  if (results && results.length > 1) {
    return results[1].trim();
  }
  const trimmed = js.trim();
  if (trimmed.startsWith("function") || trimmed.startsWith("async function")) {
    return trimmed;
  }

  return undefined;
}

function stripTypesFromFunctionDeclaration(tsFunctionString) {
  if (!tsFunctionString) {
    return tsFunctionString;
  }

  // Remove interface or type definitions (if any) before processing the function
  tsFunctionString = tsFunctionString.replace(
    /^(?:interface|type)\s+\w+\s*(?:=\s*)?\{[\s\S]*?\}/gm,
    ""
  ).trim();

  // Regular expression to match a function declaration, including arrow functions
  const functionRegex =
    /(?:async\s+)?function\s*\w*\s*(\([\s\S]*?\))\s*(:\s*[\w\s<>[\]|]+)?|const\s+\w+\s*=\s*(?:async\s+)?(\([\s\S]*?\))\s*=>/g;

  // Extract the parameters and function body
  const match = functionRegex.exec(tsFunctionString);
  if (!match) {
    return tsFunctionString; // Return as is if not a function declaration
  }

  const paramsString = match[1] || match[3]; // Parameter string (group 1 or 3 from regex)

  // Remove type annotations from parameters while preserving default values
  const strippedParamsString = paramsString.replace(
    /:\s*[\w<>[\]|]+(?:\s*\|\s*[\w<>[\]|]+)*/g,
    ""
  );

  // Replace the original parameters with the stripped parameters
  let jsFunctionString = tsFunctionString.replace(
    paramsString,
    strippedParamsString
  );

  // Remove return type annotation (if any)
  jsFunctionString = jsFunctionString.replace(
    /(\))\s*:\s*[\w<>[\]|]+(?:\s*\|\s*[\w<>[\]|]+)*/,
    "$1"
  );

  return jsFunctionString;
}

const INSTRUCTIONS = `You are an expert JavaScript developer. 
      
You MUST always follow these rules:
+ Return a single function.
+ Constants in the prompt must be used in the function
+ NEVER assume structure of data unless provided in the prompt.
+ NEVER assume any constants without them being explicitly provided in the prompt.
+ NEVER assume an API key is required unless the prompt includes it.
+ Your target platform is the Web Browser.
+ You can use any browser APIs.
+ NEVER try to mutate state outside of the function.
+ When the user asks for a UI the developer create a root element and return that to the user
+ ALWAYS implement all the logic. NEVER leave anything to be implemented later
+ ALWAYS use modern JS features (ES6+), e.g fetch etc.
+ NEVER use async/await, generate code that uses .then() chaining.
+ NEVER include comments.
+ NEVER include explanations.
+ NEVER use a library e.g. React, Lodash, etc.
+ NEVER "require()" any libraries.
+ NEVER use TypeScript. 
+ NEVER use NodeJS APIs. 
+ NEVER use Deno specific APIs. 
+ NEVER use arrow or lambda syntax for functions
+ NEVER assign the function to a variable.

EXAMPLE:
+ PASS: "Uppercase a string" = function uppercase(a) { return a.toUpperCase(); }
+ FAIL: "Uppercase a string" = const uppercase = (a) => a.toUpperCase();
+ FAIL: "Uppercase a string" = function uppercase(a) { return a.toUpperCase(); } You can call this function by calling uppercase("hello")
+ FAIL: "Uppercase a string" = function uppercase(a) { return a.toUpperCase(); } uppercase("hello")

Create a valid JavaScript function to solve the following problem: `;

/**
 * Builds the full instruction prompt sent to the model for a problem statement.
 */
function buildInstructions(problem) {
  return `${INSTRUCTIONS}${problem}`;
}

/**
 * Default compiler. SECURITY: this executes model-generated code with the full
 * privileges of the page (DOM, cookies, storage, network). `new Function`
 * runs in global scope (unlike direct `eval`) so the code can't reach f's
 * internals, but it is NOT a sandbox. See README "Security boundary".
 */
function compileFunction(code) {
  const compiled = new Function(`"use strict";\nreturn (${code});`)();
  if (typeof compiled !== "function") {
    throw new TypeError("Generated code did not evaluate to a function");
  }
  return compiled;
}

function abortError(message) {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

function isAbort(error, abortSignal) {
  return abortSignal?.aborted === true || error?.name === "AbortError";
}

function normalizeOptions(promptOrOptions, config, extra) {
  if (typeof promptOrOptions === "function") {
    return { ...extra, prompt: promptOrOptions, config };
  }
  if (promptOrOptions && typeof promptOrOptions === "object") {
    return { ...promptOrOptions };
  }
  throw new TypeError(
    "create() expects a reactive `prompt` tag function or an options object with `generate` or `prompt`"
  );
}

/**
 * Creates an `f` template tag that turns natural language into a callable
 * function.
 *
 * ```js
 * // 1. With a reactive-prompt tag (any provider)
 * const f = create(prompt, new ChromePromptConfiguration());
 *
 * // 2. With any `generate(prompt, { signal })` runner (AI SDK, fetch, ...)
 * const f = create({
 *   generate: (text, { signal }) =>
 *     generateText({ model, prompt: text, abortSignal: signal }).then((r) => r.text),
 * });
 * ```
 *
 * Options:
 *  - `prompt`, `config`: reactive-prompt style tag + configuration.
 *  - `generate(text, { signal })`: custom runner; f aborts stale calls itself.
 *  - `validate(code)`: return false (or throw) to refuse to run the code.
 *  - `compile(code)`: replace the default `new Function` compiler (e.g. to run
 *    the code in a sandboxed iframe/worker).
 *  - `signal`: AbortSignal that disposes the function and rejects if pending.
 */
const create = (promptOrOptions, config, extra = {}) => {
  const options = normalizeOptions(promptOrOptions, config, extra);
  const {
    prompt,
    generate,
    validate,
    compile = compileFunction,
    signal: lifetimeSignal,
  } = options;

  if (typeof prompt !== "function" && typeof generate !== "function") {
    throw new TypeError("create() needs either `prompt` (tag) or `generate` (runner)");
  }

  return (strings, ...values) => {
    const promptSignal = accumulate(strings, values);
    const disposers = [];
    let settled = false;
    let resolvePromise;
    let rejectPromise;
    const ready = new Promise((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });

    let internalFunc = () => {};

    function func() {
      // This enables the function to change once the prompt changes
      return internalFunc.apply(this, arguments);
    }

    func.signal = signal();
    func.source = signal();
    func.error = signal();
    func.pending = signal(true);

    const fail = (error) => {
      func.error.value = error;
      func.pending.value = false;
      if (!settled) {
        settled = true;
        rejectPromise(error);
      }
    };

    let compileGeneration = 0;

    // Raw model output for the latest prompt.
    let genFunc;
    if (typeof generate === "function") {
      // Runner mode: f owns the request lifecycle so it can abort stale calls.
      genFunc = signal();
      let current;
      disposers.push(
        effect(() => {
          const text = buildInstructions(promptSignal.value);
          const controller = new AbortController();
          current = controller;
          compileGeneration++; // invalidate any in-flight async validation
          func.pending.value = true;
          untracked(() => {
            Promise.resolve()
              .then(() => generate(text, { signal: controller.signal }))
              .then((output) => {
                if (current !== controller || controller.signal.aborted) return;
                genFunc.value = output;
              })
              .catch((error) => {
                if (isAbort(error, controller.signal)) return;
                if (current !== controller) return;
                fail(error);
              });
          });
          return () => controller.abort(abortError("Superseded by a newer prompt"));
        })
      );
    } else {
      // Tag mode: the reactive-prompt library owns the request lifecycle (and
      // aborts stale requests itself from v0.7).
      genFunc = prompt`${config ?? ""} ${INSTRUCTIONS}${promptSignal}`;
      disposers.push(
        effect(() => {
          promptSignal.value;
          untracked(() => {
            compileGeneration++; // invalidate any in-flight async validation
            func.pending.value = true;
          });
        })
      );
    }

    // Compilation: only the newest output may install an implementation.
    disposers.push(
      effect(() => {
        const functionScript = genFunc.value;
        if (functionScript === undefined || functionScript === null) {
          return;
        }
        const generation = ++compileGeneration;

        untracked(() => {
          const parsed = parseJS(String(functionScript).trim());
          const js = parsed ? stripTypesFromFunctionDeclaration(parsed) : undefined;
          if (!js) {
            // Not (yet) code, e.g. "Thinking..." — wait for the next output.
            return;
          }

          const install = (approved) => {
            if (generation !== compileGeneration) return; // stale
            if (approved === false) {
              throw new Error("Generated code was rejected by validate()");
            }
            const compiled = compile(js);
            if (typeof compiled !== "function") {
              throw new TypeError("compile() must return a function");
            }
            internalFunc = compiled;
            func.source.value = js;
            func.error.value = undefined;
            func.pending.value = false;
            func.signal.value = compiled;
            if (!settled) {
              settled = true;
              resolvePromise(func);
            }
          };
          const onError = (error) => {
            if (generation !== compileGeneration) return;
            // Keep the previous working implementation in place.
            fail(error);
          };

          // Stay synchronous unless validate() returns a promise, so callers
          // observe recompiles as soon as the model output changes.
          try {
            const approval = validate ? validate(js) : true;
            if (approval && typeof approval.then === "function") {
              approval.then(install).catch(onError);
            } else {
              install(approval);
            }
          } catch (error) {
            onError(error);
          }
        });
      })
    );

    func.dispose = () => {
      for (const dispose of disposers.splice(0)) dispose();
      func.pending.value = false;
      if (!settled) {
        settled = true;
        rejectPromise(abortError("f function disposed before it compiled"));
      }
    };

    if (lifetimeSignal) {
      if (lifetimeSignal.aborted) func.dispose();
      else lifetimeSignal.addEventListener("abort", () => func.dispose(), { once: true });
    }

    return ready;
  };
};

export {
  create,
  isSignal,
  accumulate,
  parseJS,
  stripTypesFromFunctionDeclaration,
  buildInstructions,
  compileFunction,
  INSTRUCTIONS,
};
