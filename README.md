# comeonzhj-claude-plugins

Claude Code plugin marketplace by [comeonzhj](https://github.com/comeonzhj)。

## Plugins

### ai-analyzer

AI 项目分析工具集，包含两个 commands：

- **`/ai-analyzer:howPrompt`** — 拆解开源项目的提示词工程，提取、翻译所有 Prompt 并生成大模型应用分析报告
- **`/ai-analyzer:howSkills`** — 从产品视角深度拆解 Skill 的设计意图、工作流程与实现巧思；支持本地 Skill 目录、公开 GitHub 地址或粘贴 `SKILL.md` 正文，分析完成后在系统临时目录生成 `skill-analysis-<skill-name>.md` 与同名 `.html` 报告

## 安装

```bash
# 添加 marketplace
/plugin marketplace add comeonzhj/comeonzhj-claude-plugins

# 安装 plugin
/plugin install ai-analyzer@comeonzhj-plugins
```

## 使用

```bash
# 分析项目提示词
/ai-analyzer:howPrompt

# 拆解 Skill 设计
/ai-analyzer:howSkills

# 指定要拆解的 Skill（本地路径、GitHub 地址或粘贴 SKILL.md 正文）
/ai-analyzer:howSkills <本地路径或 GitHub 地址>
```

### howSkills 报告说明

- 中间稿与最终报告写入系统临时目录（Windows `%TEMP%`，macOS/Linux `/tmp` 或 `$TMPDIR`）：`skill-analysis-<skill-name>.md` 和 `skill-analysis-<skill-name>.html`。
- HTML 报告包含左侧目录、返回顶部、表格与代码排版，以及可缩放、可全屏查看的 Mermaid 流程图/时序图。
- HTML 渲染使用插件自带的零依赖 Node.js 脚本 `plugins/ai-analyzer/scripts/render_report_html.mjs`；Mermaid 通过多 CDN 回退加载，完全离线时以源码形式展示。
