# DSH Prune Counts · 工具结果剪裁计数

**非官方插件，由社区独立维护。** 仅验证了 headless 配置。

[English](README.md) · [需求原帖 #14986](https://github.com/deepseek-ai/deepseek-harness/discussions/14986) · [下载](https://github.com/CyclicRedundancyCHK/dsh-prune-counts/releases)

这是一个面向 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) **headless 命令行配置**的独立社区插件。DSH 压缩上下文时可能会剪掉一段工具输出。插件在原位置标明删了多少内容，便于模型判断是否需要补读。

实测读取 409 行文档时，内置提示是 `[... tool result middle pruned ...]`。启用插件后，下一次模型请求中出现了这行提示。

```text
[... tool result middle pruned: 36153/41273 code points omitted, 359 line breaks (output lines 44-403 touched) ...]
```

整份工具输出有 41,273 个 Unicode 码点，中间省略了 36,153 个，包含 359 个换行，涉及输出第 44 至 403 行。首尾两行可能只缺了一部分。

**输出行号包含工具添加的页眉、页脚等信息。** 要补读文件，先看缺口两侧保留的源文件行号。这次测试的缺口从文件第 41 行中间延伸到第 400 行中间，可以让模型用 `read` 的 `offset` 和 `limit` 分段补读 41 至 400 行中与任务有关的部分。

## 安装与启用

已在官方 DSH **0.2.2-rc.5** 和 **0.3.0-rc.1** 测试，使用 Node.js 24.24.0 和 pnpm 11.25.0。请使用满足对应 DSH 版本要求的 Node.js。第一条命令会在配置不存在时初始化 `headless`，并打印本地配置。

```sh
dsh --profile headless --dump-config
dsh plugin --profile headless add "git+https://github.com/CyclicRedundancyCHK/dsh-prune-counts.git#v1.0.0"
```

也可下载 [v1.0.0 安装包](https://github.com/CyclicRedundancyCHK/dsh-prune-counts/releases/download/v1.0.0/dsh-prune-counts-1.0.0.tgz)，在下载目录执行 `dsh plugin --profile headless add ./dsh-prune-counts-1.0.0.tgz`。插件直接使用 DSH 提供的剪裁服务代码，没有安装脚本。

安装后默认仍使用内置服务。把 [examples/enable.yml](examples/enable.yml) 保存为当前目录中的 `enable.yml`。如果你已调整过剪裁阈值或首尾保留量，请把三个原值填到 `prune-counts` 的配置里。

```sh
dsh --profile headless --patch ./enable.yml --dump-config
dsh --profile headless --patch ./enable.yml "请阅读项目文档并概括安装步骤。"
```

第一条命令应显示 `tool-result-pruner` 已禁用、`prune-counts` 已启用。第二条会正常调用你配置的模型，可能产生费用。短会话未必达到上下文压缩条件。下方的本地测试可稳定触发剪裁。

下一次启动时省略 `--patch ./enable.yml` 即可恢复内置服务。若已将两条配置合并进长期使用的补丁，请先撤销这两条变更再卸载。

```sh
dsh plugin --profile headless remove dsh-prune-counts
```

## 计数规则与限制

- 插件调用内置 `pruneContent` 后，按全局码点位置替换它刚插入的标记。原文里恰好相同的提示会保留。首尾文本、多媒体块顺序、计量和会话替换沿用原服务。
- 默认阈值为 8,192 个码点，保留开头 4,096 个和结尾 1,024 个。省略量按原文缺口计算，不扣除新标记的长度。预算较小时会先省掉行号信息，再省掉总数，保留删减量。宿主仍会校验预算。标记变长可能略微增加模型输入 token 数。
- 对所有文本块累计计数。跨块的 CRLF 也只在 LF 处记一次换行。独立 CR 或 LF 各算一次。缺口中没有换行时只显示码点数。一个屏幕上看到的字符可能由多个码点组成。
- 插件本身不请求模型，不额外写文件。DSH 的会话记录仍可保留原始结果和替换结果。插件无法补回已经丢失的内容，也不改变工具自身的输出上限或后续摘要策略。Web 和桌面端使用独立的预设服务，本次未覆盖。

## 本地复测

运行 `npm ci --ignore-scripts` 和 `npm test`。要做命令行集成测试，在单独的目录安装一个受支持的 DSH 版本，确保 pnpm 可用，然后在本仓库执行以下命令。请替换为实际 CLI 路径。

```sh
npm pack --ignore-scripts
node test/harness.js /path/to/node_modules/@deepseek-ai/dsh/lib/bin.js ./dsh-prune-counts-1.0.0.tgz
```

[测试脚本](test/harness.js) 用临时目录、含表情的 CRLF 合成文档和本地模拟模型流，仅在测试中降低触发压缩的阈值。通过真实 CLI 比较未剪裁、内置剪裁、插件剪裁三种结果，检查下一次模型请求、JSONL 中保留的原始记录、计量事件和替换来源，再验证停用与卸载。工具输出包含实际路径，所以不同环境下总数可能略有变化。无需真实模型或 API 密钥。

### 真实模型能读懂提示吗？

另一次在 DSH 0.3.0-rc.1 的测试中，临时路径更短，工具输出共 41,249 个码点。我把路径换成等长占位符，将内置服务和插件产生的两份合成工具结果分别交给 `deepseek-flash`，让它依次返回省略码点数、原始码点数和省略换行数，缺失的值用 null 表示。两次请求均为 HTTP 200。内置服务得到 `[null, null, null]`，插件得到 `[36129, 41249, 359]`，与独立切片结果一致。这只能证明模型读对了这份样本中的数字，不能保证它会主动补读。

MIT 许可 · 独立社区项目。
