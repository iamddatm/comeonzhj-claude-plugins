#!/usr/bin/env node
/**
 * 把 howSkills 生成的 Markdown 分析报告转成单文件 HTML。
 * 零第三方依赖，仅使用 Node.js 内置模块。
 *
 * 用法：node render_report_html.mjs <source.md> <output.html>
 */
import fs from "node:fs";
import path from "node:path";

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function decodeEntities(value) {
  return String(value)
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function stripTags(value) {
  return decodeEntities(String(value).replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

/** 处理行内 Markdown：先保护行内代码，再处理链接与粗体。 */
function formatInline(text) {
  const codeTokens = [];
  let output = "";
  let lastIndex = 0;
  const codePattern = /`([^`]+)`/g;
  let match;
  while ((match = codePattern.exec(text)) !== null) {
    output += formatInlineText(text.slice(lastIndex, match.index));
    codeTokens.push(`<code>${escapeHtml(match[1])}</code>`);
    output += `\u0000C${codeTokens.length - 1}\u0000`;
    lastIndex = match.index + match[0].length;
  }
  output += formatInlineText(text.slice(lastIndex));
  return output.replace(/\u0000C(\d+)\u0000/g, (_, index) => codeTokens[Number(index)]);
}

function formatInlineText(text) {
  let html = escapeHtml(text);
  html = html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (full, label, url) => {
    if (!/^(https?:\/\/|#|\/|\.)/.test(url)) return label;
    return `<a href="${url}" target="_blank" rel="noopener">${label}</a>`;
  });
  html = html.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  return html;
}

function splitTableRow(line) {
  let content = line.trim();
  if (content.startsWith("|")) content = content.slice(1);
  if (content.endsWith("|")) content = content.slice(0, -1);
  const cells = [];
  let current = "";
  let inCode = false;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content[i];
    if (ch === "\\" && content[i + 1] === "|") {
      current += "|";
      i += 1;
    } else if (ch === "`") {
      inCode = !inCode;
      current += ch;
    } else if (ch === "|" && !inCode) {
      cells.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function isTableDelimiter(line) {
  const trimmed = line.trim();
  if (!trimmed.includes("-")) return false;
  const cells = splitTableRow(trimmed);
  return cells.length > 0 && cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

function matchListItem(line) {
  const match = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line);
  if (!match) return null;
  return {
    indent: match[1].length,
    ordered: /^\d+\.$/.test(match[2]),
    text: match[3],
  };
}

function isBlockStart(lines, index) {
  const line = lines[index];
  return (
    /^```/.test(line.trim()) ||
    /^#{1,6}\s+/.test(line) ||
    /^\s*>\s?/.test(line) ||
    /^\s*([-*_])(\s*\1){2,}\s*$/.test(line) ||
    /^\s*([-*+]|\d+\.)\s+/.test(line) ||
    (line.includes("|") && index + 1 < lines.length && isTableDelimiter(lines[index + 1]))
  );
}

function parseList(lines, start) {
  const first = matchListItem(lines[start]);
  const baseIndent = first.indent;
  const ordered = first.ordered;
  let html = ordered ? "<ol>\n" : "<ul>\n";
  let i = start;

  while (i < lines.length) {
    if (!lines[i].trim()) {
      let next = i;
      while (next < lines.length && !lines[next].trim()) next += 1;
      if (next < lines.length) {
        const candidate = matchListItem(lines[next]);
        if (candidate && candidate.indent >= baseIndent) {
          i = next;
          continue;
        }
      }
      break;
    }

    const item = matchListItem(lines[i]);
    if (!item || item.indent < baseIndent) break;
    if (item.indent > baseIndent) break;
    if (item.indent === baseIndent && item.ordered !== ordered) break;

    let text = item.text;
    i += 1;
    let children = "";

    while (i < lines.length) {
      if (!lines[i].trim()) {
        let next = i;
        while (next < lines.length && !lines[next].trim()) next += 1;
        if (next < lines.length) {
          const candidate = matchListItem(lines[next]);
          if (candidate && candidate.indent > baseIndent) {
            i = next;
            continue;
          }
        }
        break;
      }

      const nestedItem = matchListItem(lines[i]);
      const indent = nestedItem
        ? nestedItem.indent
        : (/^\s*/.exec(lines[i]) || [""])[0].length;

      if (nestedItem && indent > baseIndent) {
        const nested = parseList(lines, i);
        children += nested.html;
        i = nested.next;
        continue;
      }
      if (!nestedItem && indent > baseIndent) {
        text += ` ${lines[i].trim()}`;
        i += 1;
        continue;
      }
      break;
    }

    html += `<li>${formatInline(text)}${children}</li>\n`;
  }

  html += ordered ? "</ol>\n" : "</ul>\n";
  return { html, next: i };
}

function createRenderer() {
  const toc = [];
  let anchorCount = 0;
  let titleHtml = "";

  function parseBlocks(lines) {
    let html = "";
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (!line.trim()) {
        i += 1;
        continue;
      }

      if (/^```/.test(line.trim())) {
        const language = line.trim().slice(3).trim();
        const codeLines = [];
        i += 1;
        while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
          codeLines.push(lines[i]);
          i += 1;
        }
        if (i < lines.length) i += 1;
        const code = escapeHtml(codeLines.join("\n"));
        if (/^mermaid$/i.test(language)) {
          html += `<div class="diagram"><div class="diagram-label"><span class="diagram-title">Mermaid 图</span><span class="diagram-tools"><button type="button" data-action="zoom-out" title="缩小">−</button><button type="button" data-action="zoom-in" title="放大">＋</button><button type="button" data-action="reset" title="重置大小">重置</button><button type="button" data-action="fullscreen" title="全屏查看">全屏</button></span></div><div class="diagram-viewport"><pre class="mermaid">${code}</pre></div></div>\n`;
        } else {
          const languageClass = language
            ? ` class="language-${escapeHtml(language)}"`
            : "";
          html += `<pre><code${languageClass}>${code}</code></pre>\n`;
        }
        continue;
      }

      const heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        const level = heading[1].length;
        const inner = formatInline(heading[2].trim());
        if (level === 1) {
          if (!titleHtml) titleHtml = inner;
        } else if (level === 2 || level === 3) {
          anchorCount += 1;
          const anchor = `sec-${anchorCount}`;
          toc.push({ level, anchor, text: stripTags(inner) });
          html += `<h${level} id="${anchor}">${inner}</h${level}>\n`;
        } else {
          html += `<h${level}>${inner}</h${level}>\n`;
        }
        i += 1;
        continue;
      }

      if (/^\s*>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length) {
          const quote = /^\s*>\s?(.*)$/.exec(lines[i]);
          if (!quote) break;
          quoteLines.push(quote[1]);
          i += 1;
        }
        const parsed = parseBlocks(quoteLines);
        html += `<blockquote>${parsed.html}</blockquote>\n`;
        continue;
      }

      if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
        html += "<hr>\n";
        i += 1;
        continue;
      }

      if (
        line.includes("|") &&
        i + 1 < lines.length &&
        isTableDelimiter(lines[i + 1])
      ) {
        const header = splitTableRow(line);
        i += 2;
        const rows = [];
        while (
          i < lines.length &&
          lines[i].trim() &&
          lines[i].includes("|") &&
          !isTableDelimiter(lines[i])
        ) {
          rows.push(splitTableRow(lines[i]));
          i += 1;
        }
        const headHtml = header
          .map((cell) => `<th>${formatInline(cell)}</th>`)
          .join("");
        const bodyHtml = rows
          .map(
            (row) =>
              `<tr>${row
                .map((cell) => `<td>${formatInline(cell)}</td>`)
                .join("")}</tr>`,
          )
          .join("");
        html += `<table><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table>\n`;
        continue;
      }

      if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
        const list = parseList(lines, i);
        html += `${list.html}`;
        i = list.next;
        continue;
      }

      const paragraph = [line.trim()];
      i += 1;
      while (i < lines.length && lines[i].trim() && !isBlockStart(lines, i)) {
        paragraph.push(lines[i].trim());
        i += 1;
      }
      html += `<p>${formatInline(paragraph.join(" "))}</p>\n`;
    }

    return { html };
  }

  return {
    render(lines) {
      const { html } = parseBlocks(lines);
      return { html, toc, titleHtml };
    },
  };
}

function buildPage({ titleHtml, sourceName, bodyHtml, toc }) {
  const tocItems = toc
    .map(
      (item) =>
        `    <li class="toc-h${item.level}"><a href="#${item.anchor}">${escapeHtml(item.text)}</a></li>`,
    )
    .join("\n");
  const plainTitle = stripTags(titleHtml) || sourceName;
  const tocHtml = tocItems || '    <li>（无目录）</li>';

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(plainTitle)}</title>
<style>
:root {
  --bg: #f8fafc;
  --panel: #ffffff;
  --text: #1f2933;
  --muted: #667085;
  --border: #d9e0e8;
  --accent: #2563eb;
  --accent-soft: #eff6ff;
  --code-bg: #f2f5f8;
  --shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0f172a;
    --panel: #111c33;
    --text: #e6edf7;
    --muted: #9aa8bd;
    --border: #2b3a55;
    --accent: #7db3ff;
    --accent-soft: #1a2b4a;
    --code-bg: #17233b;
    --shadow: 0 1px 3px rgba(0, 0, 0, 0.4);
  }
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif;
  line-height: 1.75;
  font-size: 16px;
}
.page-header {
  padding: 28px 32px 18px;
  border-bottom: 1px solid var(--border);
  background: var(--panel);
}
.page-header h1 { margin: 0 0 6px; font-size: 26px; line-height: 1.35; }
.page-header .meta { color: var(--muted); font-size: 13px; margin: 0; }
.layout {
  display: flex;
  align-items: flex-start;
  gap: 28px;
  max-width: 1320px;
  margin: 0 auto;
  padding: 24px 28px 64px;
}
aside.toc {
  position: sticky;
  top: 16px;
  flex: 0 0 270px;
  max-height: calc(100vh - 32px);
  overflow: auto;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px 16px;
  box-shadow: var(--shadow);
  font-size: 13.5px;
}
aside.toc h2 { margin: 0 0 8px; font-size: 14px; color: var(--muted); letter-spacing: .04em; }
aside.toc ul { list-style: none; margin: 0; padding: 0; }
aside.toc li { margin: 3px 0; line-height: 1.45; }
aside.toc li.toc-h3 { padding-left: 14px; }
aside.toc a { color: var(--text); text-decoration: none; display: block; padding: 2px 4px; border-radius: 4px; }
aside.toc a:hover { background: var(--accent-soft); color: var(--accent); }
main {
  flex: 1 1 0;
  min-width: 0;
  background: var(--panel);
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 28px 36px 40px;
  box-shadow: var(--shadow);
}
main h1 { margin-top: 0; }
h2 {
  margin: 2.2em 0 .7em;
  padding-bottom: .3em;
  border-bottom: 1px solid var(--border);
  font-size: 21px;
  line-height: 1.4;
}
h3 { margin: 1.6em 0 .5em; font-size: 17.5px; }
h1, h2, h3, h4 { scroll-margin-top: 16px; }
p { margin: .7em 0; }
a { color: var(--accent); }
blockquote {
  margin: 1em 0;
  padding: .5em 1em;
  border-left: 4px solid var(--accent);
  background: var(--accent-soft);
  border-radius: 0 6px 6px 0;
}
blockquote p { margin: .35em 0; }
ul, ol { padding-left: 1.5em; }
li { margin: .25em 0; }
code {
  font-family: Consolas, "SFMono-Regular", Menlo, monospace;
  font-size: .9em;
  background: var(--code-bg);
  padding: .12em .35em;
  border-radius: 4px;
  overflow-wrap: anywhere;
}
pre {
  background: var(--code-bg);
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 14px 16px;
  overflow: auto;
  line-height: 1.55;
}
pre code { background: transparent; padding: 0; font-size: .87em; }
table {
  width: 100%;
  border-collapse: collapse;
  margin: 1em 0 1.4em;
  font-size: 14px;
  display: block;
  overflow-x: auto;
}
th, td {
  border: 1px solid var(--border);
  padding: 8px 11px;
  text-align: left;
  vertical-align: top;
}
th { background: var(--accent-soft); white-space: nowrap; }
tr:nth-child(even) td { background: color-mix(in srgb, var(--code-bg) 55%, transparent); }
.diagram {
  margin: 1.2em 0;
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  display: flex;
  flex-direction: column;
}
.diagram-label {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 4px 8px 4px 12px;
  font-size: 12px;
  color: var(--muted);
  background: var(--code-bg);
  border-bottom: 1px solid var(--border);
}
.diagram-tools { display: flex; gap: 4px; }
.diagram-tools button {
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text);
  border-radius: 4px;
  padding: 2px 8px;
  font-size: 12px;
  line-height: 1.5;
  cursor: pointer;
}
.diagram-tools button:hover { color: var(--accent); border-color: var(--accent); }
.diagram-tools button[data-action="zoom-out"],
.diagram-tools button[data-action="zoom-in"] { min-width: 26px; padding: 2px 5px; }
.diagram-viewport {
  overflow: auto;
  max-height: 78vh;
  background: var(--panel);
}
.diagram-viewport pre.mermaid { margin: 0; border: 0; border-radius: 0; background: var(--panel); }
.mermaid-failed .diagram-viewport pre.mermaid { background: var(--code-bg); }
.diagram.is-fullscreen {
  position: fixed;
  inset: 16px;
  z-index: 9999;
  margin: 0;
  background: var(--panel);
  box-shadow: 0 12px 40px rgba(0, 0, 0, 0.35);
}
.diagram.is-fullscreen .diagram-viewport { flex: 1; max-height: none; }
body.diagram-fullscreen-open { overflow: hidden; }
#back-top {
  position: fixed;
  right: 22px;
  bottom: 22px;
  border: 1px solid var(--border);
  background: var(--panel);
  color: var(--text);
  padding: 8px 12px;
  border-radius: 999px;
  cursor: pointer;
  box-shadow: var(--shadow);
  font-size: 13px;
}
#back-top:hover { color: var(--accent); border-color: var(--accent); }
@media (max-width: 900px) {
  .layout { display: block; padding: 16px; }
  aside.toc { position: static; max-height: none; margin-bottom: 18px; }
  main { padding: 20px 18px 32px; }
  .page-header { padding: 20px 18px 14px; }
}
@media print {
  aside.toc, #back-top { display: none; }
  body { background: #fff; }
  .layout { display: block; padding: 0; }
  main { border: 0; box-shadow: none; padding: 0; }
}
</style>
</head>
<body>
<header class="page-header">
  <h1>${titleHtml || escapeHtml(sourceName)}</h1>
  <p class="meta">由 /howSkills 生成 · 源文件：${escapeHtml(sourceName)}</p>
</header>
<div class="layout">
  <aside class="toc">
    <h2>目录</h2>
    <ul>
${tocHtml}
    </ul>
  </aside>
  <main>
${bodyHtml}
  </main>
</div>
<button id="back-top" type="button" title="返回顶部">↑ 顶部</button>
<script>
document.getElementById('back-top').addEventListener('click', function () {
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

(function () {
  function updateFullscreenState(diagram, fullscreen) {
    diagram.classList.toggle('is-fullscreen', fullscreen);
    var button = diagram.querySelector('[data-action="fullscreen"]');
    if (button) button.textContent = fullscreen ? '退出全屏' : '全屏';
    document.body.classList.toggle(
      'diagram-fullscreen-open',
      !!document.querySelector('.diagram.is-fullscreen')
    );
  }

  document.addEventListener('click', function (event) {
    var button = event.target.closest('.diagram [data-action]');
    if (!button) return;
    var diagram = button.closest('.diagram');
    var viewport = diagram.querySelector('.diagram-viewport');
    var svg = viewport.querySelector('svg');
    var action = button.getAttribute('data-action');

    if (action === 'fullscreen') {
      updateFullscreenState(diagram, !diagram.classList.contains('is-fullscreen'));
      return;
    }
    if (!svg) return;

    if (action === 'reset') {
      if (svg.dataset.originalStyle !== undefined) {
        svg.setAttribute('style', svg.dataset.originalStyle);
      } else {
        svg.style.removeProperty('width');
        svg.style.removeProperty('max-width');
        svg.style.removeProperty('height');
      }
      return;
    }

    var currentWidth = svg.getBoundingClientRect().width || viewport.clientWidth;
    var factor = action === 'zoom-in' ? 1.25 : 0.8;
    var minWidth = Math.max(200, viewport.clientWidth * 0.4);
    var maxWidth = Math.max(2000, viewport.clientWidth * 8);
    var nextWidth = Math.min(maxWidth, Math.max(minWidth, currentWidth * factor));
    svg.style.maxWidth = 'none';
    svg.style.width = Math.round(nextWidth) + 'px';
    svg.style.height = 'auto';
  });

  document.addEventListener('dblclick', function (event) {
    if (!event.target.closest('.diagram-viewport svg')) return;
    var diagram = event.target.closest('.diagram');
    if (diagram) updateFullscreenState(diagram, !diagram.classList.contains('is-fullscreen'));
  });

  document.addEventListener('keydown', function (event) {
    if (event.key !== 'Escape') return;
    document.querySelectorAll('.diagram.is-fullscreen').forEach(function (diagram) {
      updateFullscreenState(diagram, false);
    });
  });
})();
</script>
<script>
(function () {
  var sources = [
    'https://unpkg.com/mermaid@11/dist/mermaid.min.js',
    'https://registry.npmmirror.com/mermaid/11.17.2/files/dist/mermaid.min.js',
    'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js'
  ];
  var index = 0;

  function markFailed(err) {
    document.body.classList.add('mermaid-failed');
    document.querySelectorAll('.diagram-label').forEach(function (el) {
      el.textContent = 'Mermaid 图渲染失败，以下为源码';
    });
    if (err) console.warn('Mermaid 加载失败，已保留源码显示：', err);
  }

  function render() {
    try {
      window.mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'strict',
        theme: window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'default'
      });
      window.mermaid.run({ querySelector: '.mermaid' }).then(function () {
        document.querySelectorAll('.diagram-viewport svg').forEach(function (svg) {
          svg.dataset.originalStyle = svg.getAttribute('style') || '';
        });
      }).catch(markFailed);
    } catch (err) {
      markFailed(err);
    }
  }

  function loadNext() {
    if (window.mermaid) {
      render();
      return;
    }
    if (index >= sources.length) {
      markFailed();
      return;
    }
    var script = document.createElement('script');
    script.src = sources[index++];
    script.onload = function () {
      if (window.mermaid) render();
      else loadNext();
    };
    script.onerror = loadNext;
    document.head.appendChild(script);
  }

  loadNext();
})();
</script>
</body>
</html>
`;
}

function main() {
  const [, , sourcePath, outputPath] = process.argv;
  if (!sourcePath || !outputPath) {
    console.error("用法: node render_report_html.mjs <source.md> <output.html>");
    process.exit(1);
  }
  const markdown = fs
    .readFileSync(sourcePath, "utf8")
    .replace(/^﻿/, "")
    .replace(/\r\n?/g, "\n");
  const lines = markdown.split("\n");
  const renderer = createRenderer();
  const { html, toc, titleHtml } = renderer.render(lines);
  const sourceName = path.basename(sourcePath);
  const page = buildPage({ titleHtml, sourceName, bodyHtml: html, toc });
  fs.writeFileSync(outputPath, page, "utf8");
  console.log(
    `生成: ${outputPath} (${Buffer.byteLength(page, "utf8")} bytes, ${toc.length} 个目录项)`,
  );
}

main();
