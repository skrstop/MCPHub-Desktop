# MCPHub Desktop

> ## ⚠️ 重要声明（请先阅读）
>
> - 本项目是基于第三方开源项目 [samanhappy/mcphub](https://github.com/samanhappy/mcphub) 的桌面端改写，上游项目的源码**不在本仓库内**，**版权归原作者 [@samanhappy](https://github.com/samanhappy) 及其贡献者所有**。
> - **本项目自身的代码只包含**：[`frontend/`](./frontend)、[`src-tauri/`](./src-tauri)、[`scripts/`](./scripts)、[`locales/`](./locales) 以及根目录配置文件。

[![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri)](https://tauri.app/)
[![Upstream](https://img.shields.io/badge/Upstream-samanhappy%2Fmcphub-orange?logo=github)](https://github.com/samanhappy/mcphub)
[![License](https://img.shields.io/badge/License-MIT-blue.svg)](https://github.com/samanhappy/mcphub/blob/main/LICENSE)

![MCPHub Desktop 主界面](./doc/imgs/home.png)

## 项目简介

**MCPHub Desktop** 是一款基于 [Tauri 2](https://tauri.app/) 构建的**本地优先（Local-first）**桌面工具，以 Rust 实现核心后端。它把 **MCP 服务器**、**Agent Skills**、**RAG 知识库**与**本地决策模型**集中到个人电脑上统一管理，适合需要同时使用多个 Agent 工具、又希望完全掌握本地配置与数据的开发者。所有进程、配置、密钥与数据都运行/保存在用户自己的机器上，不依赖任何远端服务，提供 macOS / Windows / Linux 平台原生安装包。

## 项目亮点

- **🧰 集中管理 MCP 工具**：在桌面端统一查看、启停、调试和分组多个 MCP 服务器，由本地 Rust 进程托管管理；随包分发 Node / UV / Bun 运行时，装上即用、无需预装环境。
- **🧠 沉淀个人能力与知识**：统一管理 Agent **Skills**，一键安装/导出到 Claude Code、Cursor、Windsurf 等数十种客户端，多端共享同步；本地文档自动分块、向量化入库，整理为可检索的 **RAG 知识库**（语义 + 关键词混合检索、支持中英互查，文档更新保留历史版本、支持 Diff 对比），Agent 通过 MCP 按需访问，拥有跨会话的**本地长期记忆**；内置本地**决策模型**，经 `decision_decide` 工具提供选项挑选、等级评分、真假判断等结构化决策能力 —— Skills、RAG 与决策全程在本机完成，数据不出电脑。

除 MCP 服务器聚合外，本项目面向个人用户重点扩展了五大本地能力：

- **Skills 管理** —— 统一管理 AI Agent 的技能库，一键安装/导出到数十种 Agent。
- **RAG 知识库** —— 本地文档自动分块、向量化、入库与混合检索，作为 Agent 的**本地长期记忆（Long-term Memory）**。
- **本地模型管理** —— 多架构 GGUF 模型随包分发或按需下载（多下载源、进度/取消），本地推理、数据不出本机；涵盖**向量模型**（RAG 检索）与**决策模型**（结构化决策）两类，运行设备（GPU/CPU）独立可配。
- **决策支持** —— 内置小型本地决策模型，经 `decision_decide` MCP 工具为 Agent 提供选项挑选、等级评分、真假判断等**结构化决策**能力。
- **智能路由** —— 基于工具索引的混合检索（向量 + 关键词，支持中英互查），Agent 经 `$smart` 元工具按语义自动路由到最合适的服务器工具。

> 💡 **本地长期记忆**：RAG 知识库让 AI Agent 拥有跨会话、可检索、可增删的长期记忆 —— 你上传的文档、笔记、代码、规范会被分块并向量化保存在本机，Agent 通过语义 + 关键词混合检索按需取用，不再受单次会话上下文窗口限制。所有向量数据**只存于你的电脑**，隐私可控、离线可用。

- **产品名称**：MCPHub Desktop
- **应用标识**：`app.mcphub.desktop`
- **当前版本**：见 [`src-tauri/tauri.conf.json`](./src-tauri/tauri.conf.json)
- **上游项目**：<https://github.com/samanhappy/mcphub>（**非本项目代码**）

## 核心功能

### MCP 服务器管理
- 本地统一查看、启停、调试、分组多个 MCP Server，进程由 Rust 托管。
- 随包分发 Node / UV / Bun 运行时（见 [`src-tauri/runtimes/`](./src-tauri/runtimes)），装上即用、无需预装环境。
- 支持分组、智能路由、Bearer Key 鉴权、OAuth/OIDC、活动日志。
- **智能路由**：开启后内置服务器暴露 `$smart` 元工具（`smart_route_search` / `smart_route_describe` / `smart_route_call`），Agent 用自然语言描述需求即可语义检索并调用最合适的工具；索引按向量 + 关键词混合检索，**支持中英文互查**（中文查询可命中英文工具描述，反之亦然）。
- **相关度搜索**：服务器管理页提供基于智能路由索引的检索对话框，支持 全部 / 分组 / 单个服务器 三级范围，展示带相关度评分的匹配结果（含低于阈值的匹配供判断）。
- **MCP 工具语言**：内置工具（`rag_*`、`decision_decide`、`smart_route_*` 等）的描述与参数说明支持 7 种语言（跟随界面语言 / English / 中文 / Français / Türkçe / Tiếng Việt / Español），变更后自动重建智能路由索引。

### Skills 管理
- 本地统一管理 **Skills 库**：导入（扫描已安装 Agent 的技能目录或手动指定文件夹）、卸载、查看，集中沉淀个人技能资产。
- **一键安装/导出到 AI Agent**：内置数十种 Agent 目录（见 [`src-tauri/runtimes/skill/install.json`](./src-tauri/runtimes/skill/install.json)），涵盖 Claude Code、Cursor、Windsurf、Cline、Roo Code、Continue、Goose、OpenHands、Codex 等主流客户端；也支持自定义 Agent 路径。
- **两种安装方式**：软链接（symlink，源库变更自动同步、省空间）或文件拷贝（copy，独立副本、便于分发），按 Agent 灵活选择。
- Skills 在多个 Agent 间**共享与同步**，避免重复维护；导出状态可追溯（每个 Skill 记录已安装到哪些 Agent、用何种方式）。

### RAG 知识库（Agent 本地长期记忆）
- 上传文档自动 **分块 + 向量化 + 入库**，提供**混合检索**（向量语义相似度 + 关键词），让 Agent 拥有跨会话的**本地长期记忆**。
- **语义化分块（策略模式）**：基于 [`text-splitter`](https://crates.io/crates/text-splitter) —— 普通文本走 Unicode 词/句边界，Markdown 走块/标题边界，源代码走 tree-sitter AST 边界（按扩展名自动分派）。
- **分块参数模型自适应**：`chunk_size` / `chunk_overlap` 默认 "Auto"（按模型 `deploy.json` 推荐值取用，受模型上下文窗口钳制）；关闭 Auto 后可手动覆盖。
- 支持查看任意文档的分片内容、按 Tag 过滤检索、文档删除时同步清理本地文件与向量。
- **文件版本历史**：文档更新自动保留历史版本，可查看任意两版本的差异（diff）、回溯历史内容。
- **文件查看可视化**：Markdown / 代码 / 纯文本按类型渲染（代码经 highlight.js 着色），搜索片段同样按类型高亮。
- **MCP 工具暴露**：`rag_file_create` / `rag_file_update` / `rag_search` / `rag_get` / `rag_tag_search` / `rag_file_history_*` 等工具经 MCP `tools/call` 暴露，Agent 可直接读写知识库 —— 即**把长期记忆当成可调用的工具**。

### 决策支持（Agent 结构化决策）
- 内置小型本地决策模型（Julia-1、Laya-multilingual、Statim-multilingual-base、Jev-Style-0.8B，按精度/速度分档，随包分发或按需下载），本地推理、数据不出本机。
- **`decision_decide` MCP 工具**：支持三种决策类型——`choice`（从候选选项中挑选）、`score`（按有序等级打分）、`noul`（真假陈述判断），输出每个选项的分数、概率与选中项；参数错误返回 -32602（MCP）/ 400（REST），客户端可区分「改参数」与「服务器错误」。
- **请求历史**：决策历史按时间倒序分页展示（RAG 同款分页页脚，默认每页 10 条），支持详情查看、一键重试（使用当前所选模型重跑）、一键清空；全局定时清理（15 天保留 + 10 万行上限）。
- **运行设备可配**：决策模型运行设备（自动/GPU/CPU）独立于向量模型设置，保存后热生效；macOS 走 Metal GPU，Linux/Windows 回退 CPU。
- 工具描述明确声明能力边界：适合选项挑选/工具路由/相关度评分，不适合事实性、计算或知识类问题。

### 本地模型管理（向量 + 决策）
- 支持 GGUF（candle）后端，格式自动探测。
- 向量模型已支持架构：Gemma3、Qwen3、nomic-bert-moe、LFM2、**modern-bert**（Granite Embedding 97M Multilingual R2 等）、decoder_embed（F2LLM-v2-330M 等第三方模型）。
- 决策模型：Julia-1（内置）、Laya-multilingual、Statim-multilingual-base、Jev-Style-0.8B（高精度档）。
- 模型随包分发或按需下载（ModelScope / GitHub 多下载源、进度与取消），GPU 优先（Metal / CUDA）、CPU 兜底；向量与决策模型的运行设备相互独立。
- 每个模型尺寸带 `deploy.json`：声明平台（GPU/CPU/AUTO）、多语言描述、是否默认、非对称嵌入前缀、推荐分块尺寸、下载源。

### 其他
- 多语言界面（en / zh / fr / tr / vi / es）、托盘常驻、自动更新、暗色模式同步。
- 鉴权密钥写入操作系统钥匙串（keyring）；数据存于本机 SQLite（`$APPDATA/mcphub.db`）。

## 与上游项目的定位差异

> 上游 [mcphub](https://github.com/samanhappy/mcphub)（版权归原作者所有）是面向**服务端 / 团队侧**的 MCP 聚合 Web 服务；本项目是面向**个人本机**的桌面客户端。两者赛道不同，互补而非替代。

| 维度 | 上游 mcphub（Web，第三方项目） | MCPHub Desktop（本项目） |
| --- | --- | --- |
| 定位 | 服务端 MCP 聚合 Hub，被多客户端共享访问 | 个人本机 MCP 工具统一管理客户端，本地优先 |
| 形态 | Node.js Web 服务 + 浏览器访问 | Tauri 2 原生桌面应用 |
| 后端语言 | TypeScript (Express.js, ESM) | Rust（位于 `src-tauri/`） |
| 前端 | React + Vite + Tailwind | 复用上游前端（拷贝至 `frontend/`，按需适配 Tauri invoke） |
| 数据存储 | JSON 文件 / PostgreSQL | 本机 SQLite（`$APPDATA/mcphub.db`，sqlx 0.8） |
| 鉴权 | JWT + bcrypt（环境变量配置） | JWT + bcrypt，密钥写入操作系统钥匙串（keyring 3） |
| MCP 进程 | 由 Node 服务托管 | 由 Rust 进程托管，随包分发 Node/UV/Bun 运行时（见 [`src-tauri/runtimes/`](./src-tauri/runtimes)） |
| 通信方式 | HTTP `/api/*` | Tauri `invoke`（前端 `fetchInterceptor` 透明转发） |
| RAG / Skills / 本地模型 / 决策支持 / 智能路由 | 无 | 内置：Skills 一键分发 + RAG 知识库作本地长期记忆（GGUF 嵌入 + lancedb 向量库 + tree-sitter 分块 + MCP 工具暴露）+ 决策支持（本地决策模型 + `decision_decide` 工具）+ 智能路由（$smart 元工具 + 混合检索） |
| 安装与分发 | Docker / npm CLI | 平台原生安装包（dmg / msi / AppImage），支持自动更新 |

本项目在**保留上游前端 UI 与交互**的前提下，将后端用 Rust + Tauri 重新实现，并扩展了 **Skills 管理、RAG 知识库（Agent 本地长期记忆）、本地模型管理（向量 + 决策）、决策支持、智能路由** 等本地能力，沉淀为面向个人用户的桌面客户端。

## 仓库结构

> 下表中的目录均为本仓库自有代码。

```
mcphub-desktop/
├── frontend/          # 桌面端使用的前端（源自上游 frontend，按需适配 Tauri）
├── src-tauri/         # Tauri / Rust 后端
│   ├── src/           #   Rust 源码（业务逻辑、MCP 管理、鉴权、SQLite、RAG、Skills 等）
│   ├── migrations/    #   SQLite 迁移脚本
│   ├── runtimes/      #   随包分发的本地运行时（Node / UV / Bun）+ 本地模型（向量 / 决策）
│   └── tauri.conf.json
├── locales/           # i18n 翻译文件（en / zh / fr / tr）
├── scripts/           # 构建辅助脚本（运行时下载、暗色模式同步等）
├── doc/               # 升级说明与设计文档
├── AGENTS.md          # 迁移与开发完整参考（强烈建议先阅读）
└── package.json       # 桌面端入口（tauri dev / tauri build）
```

## 快速开始

### 环境要求

- macOS / Windows / Linux
- [Node.js](https://nodejs.org/) ≥ 18
- [Rust](https://www.rust-lang.org/) stable（含 `cargo`，MSRV 见 `src-tauri/Cargo.toml`）
- [Tauri 2 系统依赖](https://tauri.app/start/prerequisites/)

### 准备运行时（首次）

```bash
# 下载随包分发的 Node / UV / Bun 运行时到 src-tauri/runtimes/
bash scripts/download-runtimes.sh
```

### 安装依赖

```bash
# 桌面端壳（Tauri CLI）
npm install

# 前端依赖
cd frontend && npm install && cd ..
```

### 开发模式

```bash
npm run dev   # 等价于 tauri dev，自动启动前端 dev server 并加载 Rust 后端
```

### 构建发布包

```bash
npm run build # 等价于 tauri build，产物输出至 src-tauri/target/release/bundle/
```

## 安装使用

从 [Releases](https://github.com/skrstop/MCPHub-Desktop/releases) 页面下载对应平台的安装包。

### macOS

安装后打开应用时，如果系统提示 **"MCPHub Desktop.app 已损坏，无法打开"**，这是因为应用未使用 Apple 开发者证书签名导致的。请在终端中执行以下命令后重新打开即可：

```bash
xattr -cr "/Applications/MCPHub Desktop.app"
```

### Windows

下载并运行 `.msi` 或 `.exe` 安装程序。

### Linux

根据你的发行版下载 `.deb`、`.AppImage` 或 `.rpm` 包安装。

## 常见问题与故障排查

### HTTP 服务无法开启 / 外部客户端连不上

仪表盘与设置页的「HTTP 服务端口」默认为 `23333`。若服务无法启动，应用会弹出错误提示并写入日志（应用内「日志」页可查看）。常见原因与处理：

- **端口被占用**：换一个空闲端口（设置 → HTTP 服务端口，修改后重启应用生效）。
- **Windows 防火墙拦截**：Windows Defender 防火墙可能阻止本应用监听端口或被外部访问。
  - 在「Windows 安全中心 → 防火墙
### Windows 首次安装后启动闪退

少数情况下，Windows 安装完成后从安装程序直接打开应用会闪退，手动重新打开一次即正常。已通过以下方式缓解：

- 安装程序改为**按用户安装**（`installMode: currentUser`，不再提权），避免提权启动导致的启动失败。
- 新增**启动崩溃日志**：若仍闪退，请到应用数据目录（即 `mcphub.db` 所在目录）查看 `crash.log`，把内容反馈给开发者便于定位：
  - Windows：`%APPDATA%\app.mcphub.desktop\crash.log`
  - macOS：`~/Library/Application Support/app.mcphub.desktop/crash.log`
  - Linux：`~/.local/share/app.mcphub.desktop/crash.log`（或 `$XDG_DATA_HOME` 下对应目录）

## 文档

- [`AGENTS.md`](AGENTS.md)：迁移背景、目录约定、模块划分、待办事项等完整开发参考。
- [`doc/upgrade/`](./doc/upgrade)：各版本升级说明。
- 上游项目文档：<https://github.com/samanhappy/mcphub>（[英文 README](https://github.com/samanhappy/mcphub/blob/main/README.md) / [中文 README](https://github.com/samanhappy/mcphub/blob/main/README.zh.md)）。

## 致谢与许可

- [AtomGit](https://atomgit.com/skrstop/MCPHub-Desktop) 在国内托管, 帮助国内用户更快访问项目与下载Release
- **上游项目归属**：本项目基于第三方开源项目 [samanhappy/mcphub](https://github.com/samanhappy/mcphub) 二次开发，上游项目的代码、文档、资源**版权归原作者 [@samanhappy](https://github.com/samanhappy) 及其贡献者所有**，本项目未对其主张任何权利。
- **致谢**：感谢 [@samanhappy](https://github.com/samanhappy) 及所有上游贡献者提供了优秀的开源实现。
- **许可证**：上游项目许可证见 [上游 LICENSE](https://github.com/samanhappy/mcphub/blob/main/LICENSE)；本桌面端在严格遵守该许可证的前提下进行二次开发与发布。
