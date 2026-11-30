<div align="center">

# Aptly

[![npm version](https://img.shields.io/npm/v/aptly)](https://www.npmjs.com/package/aptly)
[![npm downloads](https://img.shields.io/npm/dm/aptly)](https://www.npmjs.com/package/aptly)
[![MIT license](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/abruption/aptly/blob/main/LICENSE)

**Model and reasoning recommendations for subagents, powered by the OpenAI Decisions API.**

[한국어](README.md) · [English](README.en.md) · **简体中文** · [日本語](README.ja.md)

</div>

为 Claude Code 和 Codex 子代理推荐模型与推理强度，为 Antigravity CLI 推荐模型和运行档位。Aptly 将任务摘要发送给 OpenAI Decisions API，并保留明确指定的模型、推理强度和执行权限。

## 快速开始

需要 Node.js **24 或更高版本**、Claude Code 或 Codex 以及 OpenAI API 密钥。

```sh
npm install -g aptly@latest --allow-scripts=aptly
aptly set default
aptly set env OPENAI_API_KEY
```

请在 `set default` 中选择传输范围，并通过隐藏输入注册 API 密钥。重启宿主后，**请在 Codex 的 `/hooks` 中审核并批准新 Hook**。如需检查注册状态，请参阅[安装与设置验证](docs/guide/zh-CN/installation.md#guide-verify-setup)。

如需使用 Antigravity CLI，请参阅[工作区设置](docs/guide/zh-CN/advanced.md#guide-antigravity-advisory)。

## 更新

关闭相关宿主、MCP 服务器和 CLI 后，运行 `aptly update`。在 macOS 和 Linux 上，更新会将 Aptly 管理的现有注册迁移到托管 npx。在 Windows 上，更新会升级软件包。从 0.1.21 升级时，请使用新的 CLI 再运行一次 `aptly update`。请在 Codex 的 `/hooks` 中批准变更后的 Hook，然后重启宿主。[更新指南](docs/guide/zh-CN/installation.md#guide-package-updates)

## 文档

- [使用指南](docs/guide/zh-CN.md)：设置、自动推荐、预算、统计与问题排查
- [候选模型设置](docs/guide/zh-CN/configuration.md#guide-models-and-environment)
- [传输范围](docs/guide/zh-CN/transmission.md)：发送给 Decisions API 的信息
- [成本实测](docs/guide/zh-CN/benchmarks.md)：对同一个 README 审阅任务，每种条件各运行 3 次。使用显式 MCP 推荐时，按 Standard API 单价折算的子代理审阅和 Decisions 分类费用低了约 52%～58%。
