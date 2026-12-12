# DSH Prune Counts

**Unofficial plugin, independently maintained.** Only the headless profile has been tested.

[中文指南](README.zh-CN.md) · [Community request #14986](https://github.com/deepseek-ai/deepseek-harness/discussions/14986) · [Releases](https://github.com/CyclicRedundancyCHK/dsh-prune-counts/releases)

A community plugin for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) **headless**. When DSH removes the middle of a tool result during context compaction, it tells the model how much text disappeared. This helps it decide when to request a narrower slice.

In a test reading 409 lines, the built-in marker was `[... tool result middle pruned ...]`. With the plugin the next model request contained

```text
[... tool result middle pruned: 36153/41273 code points omitted, 359 line breaks (output lines 44-403 touched) ...]
```

The gap covered 36,153 of 41,273 Unicode code points in the rendered tool result. The first and last affected output lines can be partial. **Output line numbers include headers and footers.** For a `read` result, check the source line labels around the gap before choosing a new `offset` and `limit`. In this example the adjacent retained fragments belonged to file lines 41 and 400. Re-read the relevant part of lines 41–400 in small ranges.

## Install and enable for one run

Tested with DSH **0.2.2-rc.5** and **0.3.0-rc.1** using Node.js 24.24.0 and pnpm 11.25.0. Use the Node.js version required by your DSH release. The commands below use the built-in `headless` profile. The first command initializes it if necessary and prints the local configuration.

```sh
dsh --profile headless --dump-config
dsh plugin --profile headless add "git+https://github.com/CyclicRedundancyCHK/dsh-prune-counts.git#v1.0.0"
```

Alternatively, download the [release archive](https://github.com/CyclicRedundancyCHK/dsh-prune-counts/releases/download/v1.0.0/dsh-prune-counts-1.0.0.tgz) and install it with `dsh plugin --profile headless add ./dsh-prune-counts-1.0.0.tgz`. The plugin uses the pruner provided by DSH and has no install scripts.

Installation leaves the built-in pruner active. Save [examples/enable.yml](examples/enable.yml) as `enable.yml` in your working directory. The patch selects one service at a time. If you have customized pruning budgets, copy all three values into the `prune-counts` configuration.

```sh
dsh --profile headless --patch ./enable.yml --dump-config
dsh --profile headless --patch ./enable.yml "Read the project documentation and summarize the setup steps."
```

Check the first command for `tool-result-pruner` disabled and `prune-counts` enabled. The second starts a normal model task and may incur API charges. A short session might never reach the host's compaction trigger. The offline model fixture below exercises it deliberately.

For subsequent runs, omit `--patch ./enable.yml` to restore the default. If you merged the two overrides into a persistent profile, revert both before uninstalling.

```sh
dsh plugin --profile headless remove dsh-prune-counts
```

## What changes

- The subclass calls the original `pruneContent` and replaces only the inserted marker at the exact global head offset. Literal copies in the source, all retained text, rich block order, session replacement and metering stay under host control.
- Defaults are 8,192 code points for the threshold, 4,096 for the retained head and 1,024 for the retained tail. The marker counts the **removed span** before adding its own characters. With a small budget it drops line details and then the total, keeping the omitted count. The host validates budgets. The limit is measured in code points. Token usage can rise slightly with the longer marker.
- Counts span all text blocks. CRLF counts once at LF, including across blocks. A lone CR or LF counts once. No line details appear when the span has no line break. Code points can be parts of the same displayed grapheme.
- No independent API call, file write, or new storage. DSH can retain the original and replacement in its normal session history. The plugin does not recover past omissions, change spill limits or prevent further summarization. Web and Desktop use isolated preset services and are outside the tested scope.

## Reproduce

Run `npm ci --ignore-scripts` and `npm test`. For the CLI comparison, first install a supported DSH CLI in a separate directory and put pnpm on your PATH. From this checkout run

```sh
npm pack --ignore-scripts
node test/harness.js /path/to/node_modules/@deepseek-ai/dsh/lib/bin.js ./dsh-prune-counts-1.0.0.tgz
```

[The integration test](test/harness.js) uses a temporary DSH home, synthetic CRLF text with emoji and a loopback Messages stream. It lowers the pressure threshold only for the test, compares a full read against both pruners, checks the next model request and original JSONL record, verifies the metering event and replacement reference, then checks deactivation and removal. The path included by `read` affects the exact totals. No real model or API key is required.

### A model readback check

In a separate DSH 0.3.0-rc.1 run, the shorter temporary path gave 41,249 original code points. I replaced the path with a same-length placeholder and sent the two synthetic tool results separately to `deepseek-flash`. The task asked for the omitted count, total count and removed line breaks, with null for unavailable values. The built-in result yielded `[null, null, null]`. The plugin result yielded `[36129, 41249, 359]`, matching the independently sliced text. Both requests returned HTTP 200. This checks interpretation of a single fixture. It does not measure whether a model will choose to re-read a gap autonomously.

MIT · Independent community project.
