---
name: function-contracts
description: Write and check function contracts - Requires, Ensures and Throws lines in a function's doc comment that say what it needs and what it guarantees. Use when your factory brief has a "## Function contracts" section and you add, change, review or specify public functions, methods or classes in C#, JavaScript, TypeScript or Python.
---

# Function contracts

A contract is a few labeled lines in a function's own doc comment. It says what the caller must guarantee, what the function guarantees when it returns, and what it raises on purpose. It sits next to the code, so the promise outlives the spec that asked for it, and a reader can check the code against it without the spec.

Follow this skill only when your brief has a `## Function contracts` section. Without it, contracts are off in this project: do not write them and do not ask for them.

## Where a contract is required

- Every public or exported function, method and class you add or change.
- When the brief says the setting is `all`, also every other function with real logic: money, dates, limits, state changes, parsing.
- Exempt: getters and setters, one-line helpers, and private glue that only passes values along.
- Existing code you do not touch keeps what it has. Do not add contracts to functions outside your change.

## The lines

- `Requires:` what the caller must guarantee: argument ranges, state that must hold, what must not be null.
- `Ensures:` what is true when the function returns normally: the result, the state it leaves, what it never does.
- `Throws:` each exception or error raised on purpose, and when.

A complete contract has at least one `Requires:` or `Ensures:` line with text after the colon. `Throws:` alone is not a contract. A function that takes parameters also needs a `Requires:` line, even when it accepts anything (`Requires: nothing; any value is read.`). Write one fact per line; repeat a label for a second fact.

### Technical facts, not only business rules

The business rule says what the function is for; the technical facts say where it breaks. For each parameter, `Requires:` states the one that applies:

- A number: its range, whether it must be whole, and whether NaN, Infinity or negatives are allowed (`cents is a whole number from 0 to 100000000`).
- A string or collection: its size, whether it may be empty, its order or format (`items is sorted by date, at most 500`).
- An object or reference: whether it may be null or undefined, and the state it must be in.
- A unit or scale when one is easy to confuse (cents or dollars, seconds or milliseconds, percent or fraction).

`Ensures:` states the range of a numeric result and what the function never does when it matters: overflow, lose precision, return a partly built value, change its input. Pick a limit that keeps the arithmetic exact (for money in JavaScript, whole cents far below 2^53) and state it.

Tag a line with the acceptance criterion it enforces, between the label and the colon: `Ensures (AC3): total refunded never exceeds the charge.` Add a tag only when this function itself enforces that criterion, not when it is merely on the path. Use the spec's own ids (`AC3`, `AC16a`); `AC-3` and `ac3` read as `AC3`. Several ids go in one tag, separated by commas: `Requires (AC2, AC4):`.

## Formats

The labels are the same in every language; only the comment around them changes.

### C#

```csharp
/// <summary>Refunds part of a charge.</summary>
/// Requires: amount is greater than zero.
/// Ensures (AC3): total refunded never exceeds the charge.
/// Throws: InvalidOperationException when the charge is already fully refunded.
public Refund RefundPart(Charge charge, decimal amount)
```

The `///` lines sit directly above the declaration; attributes such as `[Pure]` may sit between them. The gate reads `public` and `protected` classes, records, structs and methods; a one-line member (`=> x`) is a helper.

### Go

```go
// Split splits a bill evenly between people, in cents.
// Requires: people is at least 1 and cents at least 0.
// Ensures (AC2): the shares add up to cents.
func Split(cents, people int) []int {
```

The `//` lines sit directly above an exported (capitalized) function, method or type, with no blank line between.

### Java

```java
/**
 * Refunds part of a charge.
 * Requires: amount is greater than zero.
 * Ensures (AC3): total refunded never exceeds the charge.
 * Throws: IllegalStateException when the charge is already fully refunded.
 */
public Refund refundPart(Charge charge, BigDecimal amount) {
```

Annotations may sit between the Javadoc and the declaration. The gate reads `public` and `protected` classes, records and methods.

### JavaScript and TypeScript

```js
/**
 * Splits a bill evenly between people, in cents.
 * Requires: cents is a whole number of at least 0; people is a whole number of at least 1.
 * Ensures (AC2): the shares add up to cents, and no two differ by more than 1.
 * Throws: RangeError when people is less than 1.
 */
export function split(cents, people) {
```

The contract goes in a `/** */` block directly above the declaration; decorators and line comments may sit between them. A `//` comment is not a doc block.

### Python

```python
def parse_window(text: str) -> Window:
    """Reads a time window such as 09:00-17:30.

    Requires: text is two HH:MM times joined by '-'.
    Ensures: start is before end, both within one day.
    Throws: ValueError when either time is out of range.
    """
```

The contract goes in the docstring, the first statement of the body. The gate reads top-level functions and classes whose name has no leading underscore; a method is covered by its class docstring, and a one-line `def` is a helper.

### Ruby

```ruby
# Splits a bill evenly between people, in cents.
# Requires: people is an Integer of at least 1.
# Ensures (AC2): the shares add up to cents.
def split(cents, people)
```

The `#` lines sit directly above the `def`, `class` or `module`. A method after a bare `private` or `protected`, or a one-line method, needs none.

### Kotlin, Scala, Swift, Rust, PHP, C and C++

| Language | Doc comment | Public means |
|---|---|---|
| Kotlin | `/** */` KDoc | any declaration not `private` or `internal` |
| Scala | `/** */` Scaladoc | any `def`, `class` or `object` not `private` |
| Swift | `///` | `public` or `open` |
| Rust | `///` (attributes may sit between) | `pub`, not `pub(crate)` |
| PHP | `/** */` docblock | any method not `private`, and every function |
| C, C++ | `/** */` or `///` above the definition | a column-0 definition that is not `static`; `main` needs none |

The lines are the same `Requires:`, `Ensures:` and `Throws:` lines. A Rust method whose only input is `self` needs no `Requires:` line.

## Good and bad lines

Good lines state a fact someone can check against the code or a test:

- `Requires: items is sorted by date, oldest first.`
- `Ensures: returns null when no order matches; never throws for a missing id.`
- `Ensures (AC5): the saved file holds every row exactly once.`
- `Throws: TimeoutError after 30 seconds without a reply.`

Bad lines restate the signature or say nothing:

- `Ensures: returns the result` (which result, and what is true of it?)
- `Requires: valid input` (valid how?)
- `Ensures: works correctly`
- `Requires: a string` when the type already says so
- `Ensures (AC3): ...` on a helper that only formats what another function decided

## From Requires to a guard

A `Requires` line that is cheap to check becomes a guard clause or an assert at the top of the function, so a broken promise fails loudly where it was broken:

```js
/**
 * Requires: people is a whole number of at least 1.
 * Throws: RangeError when people is less than 1.
 */
export function split(cents, people) {
  if (!Number.isInteger(people) || people < 1) throw new RangeError('people must be at least 1');
```

Keep a `Requires` as prose only when checking it costs more than the function (a sorted list, a valid tree), and say so in the line if it matters.

## Testing a contract at its edges

A contract is a claim; tests are the evidence. For every function you contract, write two kinds of test, with no new dependency:

- **Edge values.** For each `Requires` range, call the function at each boundary, just inside it and just outside it. Inside, assert the `Ensures` lines; outside, assert the `Throws` line. Always also try the values that break code most often: 0, -1, the maximum, NaN, Infinity, null or undefined, an empty string or list, and a value one past the end of a list.
- **Random inputs.** When a parameter is a number, string or collection, generate at least 1000 valid inputs from a fixed seed and assert every `Ensures` line on each. A few lines are enough, and a fixed seed keeps a failure repeatable:

```js
let seed = 1;
const next = (n) => { seed = (seed * 48271) % 2147483647; return seed % n; };
for (let i = 0; i < 1000; i += 1) {
  const cents = next(100000000), people = 1 + next(50);
  const shares = split(cents, people);
  assert.equal(shares.reduce((a, b) => a + b, 0), cents); // Ensures: the shares add up to cents
}
```

Name each test after the contract line it proves, so a reader can match them.

## Strict compiler settings

The compiler is the cheapest checker there is, and its safety checks are off by default. When you add or change TypeScript, C#, Python, Java, Kotlin, Scala, Go, Rust, Ruby, PHP, C, C++ or Swift (or JavaScript under `checkJs`), the gate checks that they are on for that code and that one of the project's checks runs the checker:

- TypeScript: `"strict": true` with none of the checks it turns on set back to false (such as `"strictNullChecks": false`), plus `"noUncheckedIndexedAccess"`, `"noImplicitReturns"` and `"noFallthroughCasesInSwitch"` set to `true`, in the governing `tsconfig.json` (relative `extends` are followed), and a check that runs `tsc`, `vue-tsc`, `tsgo` or a `typecheck` script.
- C#: `<Nullable>enable</Nullable>`, `<CheckForOverflowUnderflow>true</CheckForOverflowUnderflow>` and `<TreatWarningsAsErrors>true</TreatWarningsAsErrors>` in the project or a `Directory.Build.props` above it, and a check that runs `dotnet build`, `dotnet test` or `msbuild`.
- Python: `strict = true` for mypy or `typeCheckingMode = "strict"` for pyright, in a config at or above the file, and a check that runs `mypy` or `pyright`.
- Java: `-Xlint:all` and `-Werror` (or `<failOnWarning>true</failOnWarning>`) in the compiler arguments of a `pom.xml` or `build.gradle` at or above the file, and a check that runs `mvn` or `gradle` with a goal that compiles.
- Go: the compiler has no switches to turn on, so a check must run `go vet`, `staticcheck` or `golangci-lint`.
- Ruby: Sorbet (a `sorbet/config`) with each changed file starting `# typed: strict` or `# typed: strong`, or Steep (a `Steepfile`) with `configure_code_diagnostics(D::Ruby.strict)`, and a check that runs `srb tc` or `steep check`.
- Kotlin: `allWarningsAsErrors = true` (or `-Werror`) in a `build.gradle`, `build.gradle.kts` or `pom.xml` at or above the file; Kotlin tracks nulls already.
- Scala: `-Werror` (or `-Xfatal-warnings`) in `scalacOptions`.
- Rust: `overflow-checks = true` under `[profile.release]` in a `Cargo.toml` at or above the file, since release builds otherwise wrap integers silently, and a check that runs `cargo clippy` with `-D warnings`.
- PHP: `declare(strict_types=1);` in each changed file, and PHPStan at `level: max` (or 9) or Psalm at `errorLevel="1"`, run by a check.
- C and C++: `-Wall`, `-Wextra` and `-Werror` (or MSVC `/W4` and `/WX`, CMake `COMPILE_WARNING_AS_ERROR ON`, Meson `warning_level=3` and `werror=true`) in a `CMakeLists.txt`, `Makefile` or `meson.build` at or above the file, and a check that builds.
- Swift: warnings as errors (`-warnings-as-errors`, `treatAllWarnings(as: .error)` or `SWIFT_TREAT_WARNINGS_AS_ERRORS = YES`) and never `-Ounchecked`, which turns overflow traps off.
- JavaScript: only once a `jsconfig.json` or `tsconfig.json` sets `"checkJs": true`; then the TypeScript rules apply. Otherwise the gate file notes that the JavaScript is not type-checked.

Never weaken one of these settings to get to green: fix what the checker reports. Only a human may turn the check down, with `strictCompiler` set to `flag` or `off` in `factory.config.json`.

## What checks it

- The gate, for JavaScript, TypeScript, C#, Python, Java, Kotlin, Scala, Go, Rust, Ruby, PHP, C, C++ and Swift: a public function or class that the diff adds or changes (exported in JavaScript and TypeScript, `public` or `protected` in C# and Java, a capitalized name at column 0 in Go, a top-level name without a leading underscore in Python, a method not under `private` in Ruby, and the rules in the table above for the rest) needs a doc comment holding a `Requires:` or `Ensures:` line, and a function that takes parameters needs a `Requires:` line. Each criterion tag on an added line must name a criterion of the job's spec, and a contracted function the diff adds must be named in a test file the diff changes. It reads column-0 export lines, so one-line exported functions are exempt and methods are covered by their class's block.
- The gate, for TypeScript, C#, Python, Java, Kotlin, Scala, Go, Rust, Ruby, PHP, C, C++ and Swift, and JavaScript under `checkJs`: the strict compiler settings above. A file in a language with no rule is listed as not checked.
- The QA reviewer: each `Ensures` line on a changed function needs a test that exercises it, and each `Requires` range needs edge-value tests.
- The code reviewer: a contract line the code plainly contradicts is a finding.
- The doubt reviewer, on high-risk jobs: every contract line is a claim, and one the code does not keep is a blocker.
- The spec writer keeps criterion ids stable across spec rounds, so tags keep resolving.
