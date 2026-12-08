// A small, safe Markdown renderer for Notes. All text is escaped first; only the markup
// below becomes HTML. Supports headings, emphasis, code, links, images, [[doc links]],
// bullet/numbered/to-do lists (to-dos carry their source line so they can be ticked),
// quotes, callouts (> [!note]), fenced code, tables and dividers.
(function () {
  'use strict';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[m]);
  const safeUrl = (u) => (/^(https?:|mailto:|#)/i.test(u.trim()) ? u.trim() : '#');

  function inline(text) {
    const codes = [];
    let s = esc(text).replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
    s = s
      .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, u) => `<img alt="${alt}" src="${esc(safeUrl(u.replace(/&amp;/g, '&')))}" loading="lazy">`)
      .replace(/\[\[([^\]]+)\]\]/g, (_, t) => `<a href="#" class="doclink" data-doc="${t}">${t}</a>`)
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, t, u) => `<a href="${esc(safeUrl(u.replace(/&amp;/g, '&')))}" class="extlink">${t}</a>`)
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, (_, a, u) => `${a}<a href="${u}" class="extlink">${u}</a>`)
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>')
      .replace(/(^|[^_\w])_([^_\s][^_]*)_(?!\w)/g, '$1<em>$2</em>')
      .replace(/~~([^~]+)~~/g, '<del>$1</del>')
      .replace(/==([^=]+)==/g, '<mark>$1</mark>')
      .replace(/(^|\s)#([A-Za-z][\w-]{1,30})\b/g, (_, a, t) => `${a}<a href="#" class="tagref" data-tag="${t.toLowerCase()}">#${t}</a>`);
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
  }

  const slug = (t) => t.toLowerCase().replace(/<[^>]+>/g, '').replace(/[^\w\s-]/g, '').trim().replace(/\s+/g, '-');

  /** Renders markdown. Returns { html, headings: [{level, text, id}] }. */
  function render(src, base = 0) {
    const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
    const out = [], headings = [];
    let i = 0;
    const listRe = /^(\s*)([-*+]|\d+[.)])\s+(\[( |x|X)\]\s+)?(.*)$/;
    while (i < lines.length) {
      const line = lines[i];
      // fenced code
      const fence = /^```\s*([\w+-]*)/.exec(line);
      if (fence) {
        const buf = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
        i++;
        out.push(`<pre class="code"><code${fence[1] ? ` data-lang="${esc(fence[1])}"` : ''}>${esc(buf.join('\n'))}</code></pre>`);
        continue;
      }
      if (!line.trim()) { i++; continue; }
      const h = /^(#{1,6})\s+(.*)$/.exec(line);
      if (h) {
        const text = inline(h[2]);
        const id = slug(h[2]) || 'h' + i;
        headings.push({ level: h[1].length, text: h[2], id, line: base + i });
        out.push(`<h${h[1].length} id="${esc(id)}">${text}</h${h[1].length}>`);
        i++; continue;
      }
      if (/^(\*{3,}|-{3,}|_{3,})\s*$/.test(line)) { out.push('<hr>'); i++; continue; }
      // table: header | sep | rows
      if (/\|/.test(line) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(lines[i + 1])) {
        const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
        const head = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && /\|/.test(lines[i]) && lines[i].trim()) rows.push(cells(lines[i++]));
        out.push(`<div class="tablewrap"><table><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
        continue;
      }
      // quote / callout
      if (/^>\s?/.test(line)) {
        const buf = [], at = base + i;
        while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ''));
        const call = /^\[!(\w+)\]\s*(.*)$/.exec(buf[0] || '');
        if (call) {
          const kind = call[1].toLowerCase();
          const icon = { note: 'ℹ️', tip: '💡', warning: '⚠️', important: '❗', caution: '🛑', todo: '☑️' }[kind] || '💬';
          out.push(`<div class="callout callout-${esc(kind)}"><b>${icon} ${inline(call[2] || kind[0].toUpperCase() + kind.slice(1))}</b>${render(buf.slice(1).join('\n'), at + 1).html}</div>`);
        } else out.push(`<blockquote>${render(buf.join('\n'), at).html}</blockquote>`);
        continue;
      }
      // lists (nested by indent)
      if (listRe.test(line)) {
        const stack = [];
        let html = '';
        while (i < lines.length && listRe.test(lines[i])) {
          const m = listRe.exec(lines[i]);
          const depth = Math.floor(m[1].replace(/\t/g, '  ').length / 2);
          const ordered = /\d/.test(m[2]);
          const tag = ordered ? 'ol' : 'ul';
          while (stack.length > depth + 1) html += `</li></${stack.pop()}>`;
          if (stack.length < depth + 1) {
            while (stack.length < depth + 1) { html += `<${tag}${m[3] ? ' class="tasks"' : ''}${ordered ? ` start="${parseInt(m[2], 10)}"` : ''}>`; stack.push(tag); }
          } else html += '</li>';
          const task = m[3] ? `<input type="checkbox" data-line="${base + i}" ${/x/i.test(m[4]) ? 'checked' : ''} aria-label="Done"> ` : '';
          html += `<li${m[3] ? ` class="task${/x/i.test(m[4]) ? ' done' : ''}"` : ''}>${task}<span>${inline(m[5])}</span>`;
          i++;
        }
        while (stack.length) html += `</li></${stack.pop()}>`;
        out.push(html);
        continue;
      }
      // paragraph
      const buf = [];
      while (i < lines.length && lines[i].trim() && !/^(#{1,6}\s|```|>|(\*{3,}|-{3,})\s*$)/.test(lines[i]) && !listRe.test(lines[i])) buf.push(lines[i++]);
      out.push(`<p>${buf.map(inline).join('<br>')}</p>`);
    }
    return { html: out.join('\n'), headings };
  }

  /** [[links]] in a doc's text. */
  const noCode = (src) => String(src || '').replace(/```[\s\S]*?```/g, '').replace(/`[^`\n]*`/g, '');
  const links = (src) => [...noCode(src).matchAll(/\[\[([^\]]+)\]\]/g)].map((m) => m[1].trim());
  /** #tags written in the text. */
  const inlineTags = (src) => [...new Set([...noCode(src).matchAll(/(?:^|\s)#([A-Za-z][\w-]{1,30})\b/g)].map((m) => m[1].toLowerCase()))];

  window.MD = { render, inline, links, inlineTags, esc };
})();
