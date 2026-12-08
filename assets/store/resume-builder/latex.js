// Resume Builder: a LaTeX subset for resumes. Parses the source into layout blocks (see layout.js).
// Handles text formatting, sizes, colours, links, sections, lists, center/flush environments,
// tabular rows, rules, vertical space, \newcommand/\def/\newenvironment macros and geometry margins.
(function () {
  const SIZES = { tiny: 0.5, scriptsize: 0.7, footnotesize: 0.8, small: 0.9, normalsize: 1, large: 1.2, Large: 1.44, LARGE: 1.728, huge: 2.074, Huge: 2.488 };
  const SYMBOLS = {
    '&': '&', '%': '%', '$': '$', '#': '#', '_': '_', '{': '{', '}': '}', ' ': ' ', ',': ' ', ';': ' ', ':': ' ', '!': '', '/': '', '-': '', '@': '',
    textbar: '|', textbullet: '•', textendash: '–', textemdash: '—', textasciitilde: '~', textbackslash: '\\', textasciicircum: '^',
    textquoteleft: '‘', textquoteright: '’', textquotedblleft: '“', textquotedblright: '”', textless: '<', textgreater: '>',
    textregistered: '®', texttrademark: '™', copyright: '©', textcopyright: '©', S: '§', P: '¶', pounds: '£', euro: '€', texteuro: '€',
    ldots: '…', dots: '…', textellipsis: '…', quad: ' ', qquad: '  ', enspace: ' ', thinspace: ' ', space: ' ',
    ss: 'ß', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', aa: 'å', AA: 'Å', oe: 'œ', OE: 'Œ', l: 'ł', L: 'Ł', i: 'ı',
    '\n': ' ', LaTeX: 'LaTeX', TeX: 'TeX', slash: '/', textdegree: '°', textperiodcentered: '·', textsection: '§', checkmark: '✓',
  };
  const MATH = {
    cdot: '·', bullet: '•', times: '×', pm: '±', sim: '~', approx: '≈', le: '≤', leq: '≤', ge: '≥', geq: '≥', neq: '≠', ne: '≠',
    to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', infty: '∞', mid: '|', vert: '|', circ: '°', ast: '*', star: '*',
    mu: 'µ', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', pi: 'π', sigma: 'σ', lambda: 'λ', theta: 'θ', diamond: '◇', cdots: '…',
    ldots: '…', dots: '…', '|': '|', 'backslash': '\\', degree: '°', percent: '%', hbar: 'ħ', bigstar: '★', diamondsuit: '♦',
    text: null, mathrm: null, mathbf: null, textbf: null,
  };
  const ACCENTS = { "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄', '.': '̇', c: '̧', v: '̌', u: '̆', H: '̋', k: '̨', r: '̊' };
  const COLORS = {
    black: '#000000', white: '#FFFFFF', red: '#FF0000', green: '#00FF00', blue: '#0000FF', cyan: '#00FFFF', magenta: '#FF00FF', yellow: '#FFFF00',
    gray: '#808080', grey: '#808080', darkgray: '#404040', lightgray: '#BFBFBF', brown: '#BF8040', lime: '#BFFF00', olive: '#808000',
    orange: '#FF8000', pink: '#FFBFBF', purple: '#BF0040', teal: '#008080', violet: '#800080', navy: '#000080', darkblue: '#00008B', maroon: '#800000',
  };
  // Commands that take arguments we read and throw away (count of {} groups; optional [] args are skipped too).
  const SKIP = {
    usepackage: 1, documentclass: 1, pagestyle: 1, thispagestyle: 1, setlength: 2, setcounter: 2, addtocounter: 2,
    hypersetup: 1, urlstyle: 1, input: 1, include: 1, label: 1, ref: 1, pageref: 1, cite: 1, footnote: 1, phantom: 1, hphantom: 1, vphantom: 1,
    titlespacing: 4, pagenumbering: 1, bibliographystyle: 1, bibliography: 1, fontfamily: 1, renewenvironment: 3, setlist: 1,
    titlerule: 0, selectfont: 0, maketitle: 0, noindent: 0, indent: 0, raggedright: 0, raggedleft: 0, raggedbottom: 0, sloppy: 0, protect: 0,
    normalfont: 0, upshape: 0, mdseries: 0, rmfamily: 0, sffamily: 0, relax: 0, nopagebreak: 0, leavevmode: 0, strut: 0, par: 0,
    columnbreak: 0, hfil: 0, hss: 0, centering: 0, flushbottom: 0, onecolumn: 0, twocolumn: 0, tableofcontents: 0, pdfgentounicode: 0,
    extracolsep: 1, frenchspacing: 0, nonfrenchspacing: 0, linespread: 1, fancyhf: 0, fancyhead: 1, fancyfoot: 1, cfoot: 1, lfoot: 1, rfoot: 1,
  };

  // ---- tokenizer ----------------------------------------------------------
  function tokenize(src) {
    const toks = [];
    let i = 0;
    const n = src.length;
    let text = '';
    const flush = () => { if (text) { toks.push({ t: 'text', v: text }); text = ''; } };
    while (i < n) {
      const c = src[i];
      if (c === '%') { while (i < n && src[i] !== '\n') i++; i++; while (i < n && (src[i] === ' ' || src[i] === '\t')) i++; continue; }
      if (c === '\\') {
        flush();
        const m = /^[A-Za-z@]+\*?/.exec(src.slice(i + 1, i + 60));
        if (m) {
          let name = m[0];
          i += 1 + name.length;
          toks.push({ t: 'cmd', v: name });
          // TeX skips spaces (and one newline) after a control word.
          let nl = 0;
          while (i < n && /[ \t\n\r]/.test(src[i])) { if (src[i] === '\n') { nl++; if (nl > 1) break; } i++; }
          if (nl > 1) { while (i > 0 && src[i - 1] !== '\n') i--; i--; }
        } else {
          toks.push({ t: 'cmd', v: src[i + 1] || '' });
          i += 2;
        }
        continue;
      }
      if (c === '{' || c === '}' || c === '$' || c === '&' || c === '[' || c === ']') { flush(); toks.push({ t: c === '[' || c === ']' ? 'text' : c, v: c }); i++; continue; }
      if (c === '#' && /[1-9]/.test(src[i + 1] || '')) { flush(); toks.push({ t: 'param', n: +src[i + 1] }); i += 2; continue; }
      if (/\s/.test(c)) {
        let nl = 0;
        while (i < n && /\s/.test(src[i])) { if (src[i] === '\n') nl++; i++; }
        flush();
        toks.push(nl >= 2 ? { t: 'par' } : { t: 'space' });
        continue;
      }
      text += c;
      i++;
    }
    flush();
    return toks;
  }

  function toPt(s, base) {
    const str = String(s || '').replace(/\s+/g, '');
    const m = /^(-?[\d.]*)\\?([a-z]+)/i.exec(str);
    if (!m) return 0;
    const v = m[1] === '' || m[1] === '-' ? (m[1] === '-' ? -1 : 1) : parseFloat(m[1]);
    const u = { pt: 1, bp: 1, mm: 2.8453, cm: 28.453, in: 72.27, pc: 12, em: base, ex: base * 0.45, baselineskip: base * 1.2, parskip: base * 0.4,
      bigskipamount: 12, medskipamount: 6, smallskipamount: 3, textwidth: 450, linewidth: 450, fill: 0 }[m[2]];
    return u === undefined ? 0 : v * u;
  }

  function parse(src, options = {}) {
    const warnings = new Set();
    const macros = {};
    const envs = {};
    const cfg = { size: 10, margins: null, sectionRule: false, sectionCaps: false, sectionSize: null, sectionBold: true, colors: { ...COLORS } };
    const today = new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });

    let all = tokenize(src);
    let begin = all.findIndex((t, k) => t.t === 'cmd' && t.v === 'begin' && all[k + 1]?.t === '{' && all[k + 2]?.v === 'document');
    const pre = begin >= 0 ? all.slice(0, begin) : [];
    let body = begin >= 0 ? all.slice(begin + 4) : all;
    const endDoc = body.findIndex((t, k) => t.t === 'cmd' && t.v === 'end' && body[k + 2]?.v === 'document');
    if (endDoc >= 0) body = body.slice(0, endDoc);

    // ---- output builder ---------------------------------------------------
    const blocks = [];
    let P = null; // current paragraph
    let side = 'left';
    const alignStack = ['left'];
    const lists = [];
    let tab = 0; // tabular depth
    let tabCol = 0;

    const base = () => cfg.size;
    const startPara = () => {
      if (P) return P;
      P = { type: 'para', segments: [{ left: [], right: [], after: 0 }], align: alignStack[alignStack.length - 1], after: base() * 0.35 };
      side = 'left';
      if (lists.length) {
        const L = lists[lists.length - 1];
        P.indent = lists.length * 15;
        P.after = 1.5;
      }
      return P;
    };
    const seg = () => startPara().segments[P.segments.length - 1];
    const emit = (text, st) => {
      if (!text) return;
      if (!P && !text.trim()) return;
      const s = seg();
      const arr = side === 'right' ? s.right : s.left;
      if (!arr.length && !text.trim() && !(side === 'left' && P.label)) return;
      const run = { text: st.caps ? text.toUpperCase() : text, size: base() * st.scale * (st.caps ? 0.88 : 1) };
      if (st.bold) run.bold = true;
      if (st.italic) run.italic = true;
      if (st.mono) run.mono = true;
      if (st.color) run.color = st.color;
      if (st.link) run.link = st.link;
      if (st.underline) run.underline = true;
      const last = arr[arr.length - 1];
      if (last && ['text', 'size', 'bold', 'italic', 'mono', 'color', 'link', 'underline'].every((k) => k === 'text' || last[k] === run[k])) last.text += run.text;
      else arr.push(run);
    };
    const isEmpty = (p) => p.segments.every((s) => ![...s.left, ...s.right].some((r) => r.text.trim()));
    const endPara = () => {
      if (!P) return;
      // Drop empty trailing segments (from a closing \\).
      while (P.segments.length > 1) {
        const s = P.segments[P.segments.length - 1];
        if ([...s.left, ...s.right].some((r) => r.text.trim())) break;
        P.segments.pop();
        P.after += P.segments[P.segments.length - 1].after;
        P.segments[P.segments.length - 1].after = 0;
      }
      if (!isEmpty(P) || P.label) blocks.push(P);
      P = null;
      side = 'left';
    };
    const lineBreak = (extra) => {
      if (!P) { if (extra) blocks.push({ type: 'space', h: extra }); return; }
      const s = P.segments[P.segments.length - 1];
      s.after = extra || 0;
      P.segments.push({ left: [], right: [], after: 0 });
      side = 'left';
      tabCol = 0;
    };

    // ---- the interpreter ----------------------------------------------------
    let expansions = 0;
    function run(toks, st, emitting) {
      toks = toks.slice();
      let i = 0;
      const peek = () => toks[i];
      const skipSpace = () => { while (toks[i] && toks[i].t === 'space') i++; };
      const readGroup = () => {
        skipSpace();
        const t = toks[i];
        if (!t) return [];
        if (t.t !== '{') {
          i++;
          if (t.t === 'text' && t.v.length > 1) { toks.splice(i, 0, { t: 'text', v: t.v.slice(1) }); return [{ t: 'text', v: t.v[0] }]; }
          return [t];
        }
        let depth = 0;
        const start = ++i;
        for (; i < toks.length; i++) {
          if (toks[i].t === '{') depth++;
          else if (toks[i].t === '}') { if (!depth) break; depth--; }
        }
        return toks.slice(start, i++);
      };
      const readOptional = () => {
        let j = i;
        while (toks[j] && toks[j].t === 'space') j++;
        const t = toks[j];
        if (!t || t.t !== 'text' || t.v !== '[') return null;
        let depth = 0;
        const start = j + 1;
        for (j = start; j < toks.length; j++) {
          if (toks[j].t === '{') depth++;
          else if (toks[j].t === '}') depth--;
          else if (toks[j].t === 'text' && toks[j].v === ']' && !depth) break;
        }
        const out = toks.slice(start, j);
        i = j + 1;
        return out;
      };
      const raw = (ts) => ts.map((t) => (t.t === 'text' ? t.v : t.t === 'space' ? ' ' : t.t === 'cmd' ? (/^[A-Za-z]/.test(t.v) ? '\\' + t.v : t.v) : t.t === 'param' ? '#' + t.n : t.t === '{' || t.t === '}' || t.t === '&' || t.t === '$' ? t.v : '')).join('').trim();
      const sub = (ts, patch) => run(ts, Object.assign({}, st, patch), emitting);
      const text = (s) => { if (emitting) emit(s, st); };
      const warn = (name) => { if (emitting) warnings.add('\\' + name); };

      const ligatures = (s) => s.replace(/---/g, '—').replace(/--/g, '–').replace(/``/g, '“').replace(/''/g, '”').replace(/`/g, '‘').replace(/'/g, '’').replace(/~/g, ' ');

      while (i < toks.length) {
        const t = toks[i++];
        if (t.t === 'text') {
          if (st.math) text(t.v.replace(/[\^_]/g, ''));
          else text(ligatures(t.v));
          continue;
        }
        if (t.t === 'space') { if (!st.math) text(' '); continue; }
        if (t.t === 'par') { if (emitting && !tab) endPara(); continue; }
        if (t.t === '{') {
          i--;
          const g = readGroup();
          // Declarations inside a group (\bf, \large, \color) end with the group.
          sub(g, {});
          continue;
        }
        if (t.t === '}') continue;
        if (t.t === '$') {
          const display = toks[i]?.t === '$';
          if (display) i++;
          let j = i;
          while (j < toks.length && toks[j].t !== '$') j++;
          const inner = toks.slice(i, j);
          i = j + 1;
          if (display && toks[i]?.t === '$') i++; // closing $$
          sub(inner, { math: true });
          continue;
        }
        if (t.t === '&') {
          if (emitting && tab) { if (tabCol++ === 0) { startPara(); side = 'right'; } else text('  '); }
          else text('&');
          continue;
        }
        if (t.t === 'param') continue;
        if (t.t !== 'cmd') continue;

        let name = t.v;
        // User macros
        if (macros[name]) {
          if (++expansions > 20000) { warnings.add('macro expansion limit reached'); break; }
          const mac = macros[name];
          const args = [];
          let k = 0;
          if (mac.opt !== undefined) { const o = readOptional(); args.push(o || mac.opt); k = 1; }
          for (; k < mac.n; k++) args.push(readGroup());
          const out = [];
          for (const bt of mac.body) {
            if (bt.t === 'param') out.push(...(args[bt.n - 1] || []));
            else out.push(bt);
          }
          toks.splice(i, 0, ...out);
          continue;
        }
        const star = name.endsWith('*');
        const bare = star ? name.slice(0, -1) : name;

        if (st.math && MATH[bare] !== undefined && MATH[bare] !== null) { text(MATH[bare]); continue; }
        if (SIZES[bare] !== undefined) { st = Object.assign({}, st, { scale: SIZES[bare] }); continue; }
        if (ACCENTS[name] !== undefined && name.length === 1 || (name === 'c' || name === 'v' || name === 'u' || name === 'H' || name === 'k' || name === 'r') && toks[i]?.t === '{') {
          const g = readGroup();
          const s = raw(g).replace(/^\\i$/, 'i');
          if (s) text(ligatures((s[0] + ACCENTS[name]).normalize('NFC') + s.slice(1)));
          continue;
        }
        if (SYMBOLS[bare] !== undefined) { text(SYMBOLS[bare]); continue; }

        switch (bare) {
          // definitions
          case 'newcommand': case 'renewcommand': case 'providecommand': case 'DeclareRobustCommand': {
            let nameToks = readGroup();
            const mname = nameToks.find((x) => x.t === 'cmd')?.v;
            const n = parseInt(raw(readOptional() || []), 10) || 0;
            const opt = readOptional();
            const bodyToks = readGroup();
            if (mname && !(bare === 'providecommand' && macros[mname])) macros[mname] = { n, opt: opt || undefined, body: bodyToks };
            continue;
          }
          case 'def': {
            const nt = toks[i++];
            let n = 0;
            while (toks[i] && toks[i].t === 'param') { n = Math.max(n, toks[i].n); i++; }
            const bodyToks = readGroup();
            if (nt && nt.t === 'cmd') macros[nt.v] = { n, body: bodyToks };
            continue;
          }
          case 'let': { const a = toks[i++]; if (toks[i]?.t === 'text' && toks[i].v === '=') i++; const b2 = toks[i++]; if (a?.t === 'cmd' && b2?.t === 'cmd') macros[a.v] = { n: 0, body: [b2] }; continue; }
          case 'newenvironment': {
            const en = raw(readGroup());
            const n = parseInt(raw(readOptional() || []), 10) || 0;
            const opt = readOptional();
            envs[en] = { n, opt: opt || undefined, begin: readGroup(), end: readGroup() };
            continue;
          }
          case 'definecolor': {
            const cn = raw(readGroup()); const model = raw(readGroup()).toLowerCase(); const v = raw(readGroup());
            cfg.colors[cn] = colorFrom(model, v);
            continue;
          }
          case 'colorlet': { const cn = raw(readGroup()); cfg.colors[cn] = cfg.colors[raw(readGroup())] || '#000000'; continue; }
          case 'geometry': { readMargins(raw(readGroup())); continue; }
          case 'usepackage': {
            const o = readOptional();
            const pk = raw(readGroup());
            if (pk === 'geometry' && o) readMargins(raw(o));
            continue;
          }
          case 'documentclass': {
            const o = raw(readOptional() || []);
            const m = /(\d+)pt/.exec(o);
            if (m) cfg.size = +m[1];
            readGroup();
            continue;
          }
          case 'titleformat': {
            const what = raw(readGroup()).replace(/^\\/, '');
            readOptional();
            const fmt = raw(readGroup());
            readGroup(); readGroup(); readGroup();
            const after = raw(readOptional() || []);
            if (what === 'section') {
              cfg.sectionCaps = /\\scshape|\\MakeUppercase/.test(fmt);
              const sz = Object.keys(SIZES).find((k) => new RegExp('\\\\' + k + '(?![A-Za-z])').test(fmt));
              if (sz) cfg.sectionSize = SIZES[sz];
              cfg.sectionBold = /\\bfseries|\\textbf/.test(fmt);
              cfg.sectionRule = /\\titlerule|\\hrule/.test(after);
            }
            continue;
          }
          case 'addtolength': {
            const what = raw(readGroup()).replace(/^\\/, '');
            const d = toPt(raw(readGroup()), base());
            const m = cfg.margins || (cfg.margins = { top: 72, right: 72, bottom: 72, left: 72 });
            if (what === 'oddsidemargin') { m.left += d; m.right += d; }
            else if (what === 'topmargin') { m.top += d; m.bottom += d; }
            continue;
          }
          case 'raisebox': case 'resizebox': case 'scalebox': case 'vcenter': case 'adjustbox': {
            if (bare === 'raisebox' || bare === 'scalebox' || bare === 'adjustbox') readGroup();
            if (bare === 'resizebox') { readGroup(); readGroup(); }
            readOptional(); readOptional();
            sub(readGroup(), {});
            continue;
          }
          case 'fontsize': { const a = toPt(raw(readGroup()), base()); readGroup(); if (a) st = Object.assign({}, st, { scale: a / base() }); continue; }

          // formatting
          case 'textbf': sub(readGroup(), { bold: true }); continue;
          case 'textit': case 'emph': case 'textsl': sub(readGroup(), { italic: !st.italic || bare !== 'emph' }); continue;
          case 'texttt': case 'code': sub(readGroup(), { mono: true }); continue;
          case 'underline': case 'uline': sub(readGroup(), { underline: true }); continue;
          case 'textsc': sub(readGroup(), { caps: true }); continue;
          case 'textup': case 'textrm': case 'textsf': case 'textnormal': case 'mbox': case 'text': case 'makebox': case 'hbox': case 'textmd': case 'mathrm': case 'mathbf': case 'operatorname':
            if (bare === 'makebox') { readOptional(); readOptional(); }
            sub(readGroup(), bare === 'textnormal' ? { bold: false, italic: false, mono: false, caps: false } : bare === 'mathbf' ? { bold: true } : {}); continue;
          case 'MakeUppercase': case 'uppercase': sub(readGroup(), { caps: true, scale: st.scale / 0.88 }); continue;
          case 'bfseries': case 'bf': st = Object.assign({}, st, { bold: true }); continue;
          case 'itshape': case 'it': case 'em': case 'slshape': case 'sl': st = Object.assign({}, st, { italic: true }); continue;
          case 'ttfamily': case 'tt': st = Object.assign({}, st, { mono: true }); continue;
          case 'scshape': case 'sc': st = Object.assign({}, st, { caps: true }); continue;
          case 'normalfont': case 'rm': st = Object.assign({}, st, { bold: false, italic: false, mono: false, caps: false }); continue;
          case 'color': { const o = readOptional(); const c = raw(readGroup()); st = Object.assign({}, st, { color: o ? colorFrom(raw(o), c) : colorName(c) }); continue; }
          case 'textcolor': { const o = readOptional(); const c = raw(readGroup()); sub(readGroup(), { color: o ? colorFrom(raw(o), c) : colorName(c) }); continue; }
          case 'colorbox': case 'fcolorbox': case 'highlight': { readGroup(); if (bare === 'fcolorbox') readGroup(); sub(readGroup(), {}); continue; }
          case 'href': { const url = cleanUrl(raw(readGroup())); sub(readGroup(), { link: url }); continue; }
          case 'url': case 'nolinkurl': { const u = cleanUrl(raw(readGroup())); sub([{ t: 'text', v: u }], { link: bare === 'url' ? u : st.link, mono: false }); continue; }
          case 'today': text(today); continue;

          // structure
          case 'section': case 'subsection': case 'subsubsection': case 'paragraph': case 'subparagraph': case 'chapter': {
            readOptional();
            const g = readGroup();
            if (!emitting) continue;
            endPara();
            const level = { chapter: 0, section: 1, subsection: 2, subsubsection: 3, paragraph: 4, subparagraph: 4 }[bare];
            const scale = level <= 1 ? cfg.sectionSize || 1.44 : level === 2 ? 1.2 : 1;
            const hs = Object.assign({}, st, { bold: level <= 1 ? cfg.sectionBold : true, scale: level === 0 ? 2.074 : scale, caps: level <= 1 && cfg.sectionCaps });
            const ruled = level <= 1 && cfg.sectionRule;
            P = { type: 'para', segments: [{ left: [], right: [], after: 0 }], align: 'left', before: base() * (level <= 1 ? 1.1 : 0.8), after: ruled ? 2 : base() * 0.45, keepWithNext: true };
            if (level >= 4) { P.after = 0; P.keepWithNext = false; }
            run(g, hs, true);
            if (level >= 4) { emit(' ', st); continue; }
            endPara();
            if (ruled) blocks.push({ type: 'rule', thickness: 0.5, before: 0, after: base() * 0.45 });
            continue;
          }
          case '\\': case 'newline': case 'linebreak': case 'cr': case 'tabularnewline': {
            if (bare === 'linebreak') readOptional();
            if (toks[i]?.t === 'text' && toks[i].v.startsWith('*')) { toks[i] = { t: 'text', v: toks[i].v.slice(1) }; if (!toks[i].v) i++; }
            const o = bare === '\\' ? readOptional() : null;
            if (emitting) lineBreak(o ? toPt(raw(o), base()) : 0);
            continue;
          }
          case 'hfill': case 'hfilll': case 'dotfill': case 'hrulefill':
            if (emitting) { startPara(); if (side === 'right') text('  '); else side = 'right'; }
            continue;
          case 'hspace': case 'hskip': { const g = bare === 'hspace' ? readGroup() : null; const w = g ? toPt(raw(g), base()) : 0; if (w > 2 || bare === 'hskip') text(' '); if (w > base() * 1.5) text(' '); continue; }
          case 'hrule': case 'midrule': case 'toprule': case 'bottomrule': case 'hline': case 'rule': {
            let th = 0.4;
            if (bare === 'rule') { readOptional(); const w = raw(readGroup()); th = toPt(raw(readGroup()), base()) || 0.4; if (!/\\(text|line|column)width|\\hsize/.test(w) && !/^[\d.]+\\(text|line)width/.test(w)) continue; }
            if (bare === 'hline' && !tab) continue;
            if (!emitting) continue;
            endPara();
            blocks.push({ type: 'rule', thickness: th, before: 1, after: base() * 0.35 });
            continue;
          }
          case 'vspace': case 'vskip': case 'smallskip': case 'medskip': case 'bigskip': case 'addvspace': {
            let h = { smallskip: 3, medskip: 6, bigskip: 12 }[bare];
            if (h === undefined) {
              if (bare === 'vskip') { const ts = []; while (toks[i] && toks[i].t !== 'space' && toks[i].t !== 'par' && ts.length < 3) ts.push(toks[i++]); h = toPt(raw(ts), base()); }
              else h = toPt(raw(readGroup()), base());
            }
            if (!emitting) continue;
            if (P && !tab) { endPara(); }
            if (P) continue;
            const last = blocks[blocks.length - 1];
            // Paragraph spacing already sits between blocks; fold small negatives into it.
            if (last && last.after !== undefined && h < 0) { const take = Math.max(h, -last.after); last.after += take; h -= take; }
            if (h) blocks.push({ type: 'space', h });
            continue;
          }
          case 'newpage': case 'clearpage': case 'pagebreak': case 'cleardoublepage':
            if (bare === 'pagebreak') readOptional();
            if (emitting) { endPara(); blocks.push({ type: 'pagebreak' }); }
            continue;
          case 'item': {
            const o = readOptional();
            if (!emitting) continue;
            endPara();
            const L = lists[lists.length - 1];
            let o2 = o;
            const lvl = lists.filter((x) => x.type === 'itemize').length;
            const custom = macros['labelitem' + ['i', 'ii', 'iii', 'iv'][lvl - 1]];
            if (!o2 && L && L.type === 'itemize' && L.label === null && custom) o2 = custom.body;
            startPara();
            if (!L) { if (o) { run(o, st, true); text(' '); } continue; }
            if (L.type === 'description') {
              P.indent = lists.length * 15;
              if (o) { run(o, Object.assign({}, st, { bold: true }), true); text(' '); }
            } else if (o2) {
              const lab = []; const saveP = P; P = { segments: [{ left: lab, right: [], after: 0 }] }; side = 'left';
              run(o2, st, true); P = saveP; P.label = lab.length ? lab : null;
            } else if (L.label !== '') {
              L.n++;
              P.label = [{ text: L.type === 'enumerate' ? `${L.n}.` : L.label || ['•', '–', '*', '·'][(lvl - 1) % 4], size: base() * st.scale, color: st.color }];
            }
            continue;
          }
          case 'begin': {
            const en = raw(readGroup());
            if (envs[en]) {
              const E = envs[en];
              const args = [];
              let k = 0;
              if (E.opt !== undefined) { args.push(readOptional() || E.opt); k = 1; }
              for (; k < E.n; k++) args.push(readGroup());
              const out = [];
              for (const bt of E.begin) out.push(...(bt.t === 'param' ? args[bt.n - 1] || [] : [bt]));
              toks.splice(i, 0, ...out);
              continue;
            }
            if (!emitting) continue;
            switch (en) {
              case 'itemize': case 'enumerate': case 'description': case 'compactitem': case 'compactenum': {
                const o = raw(readOptional() || []);
                endPara();
                const lm = /label\s*=\s*(\{[^}]*\}|[^,\]]*)/.exec(o);
                let label = null;
                if (lm) { label = lm[1].replace(/^\{|\}$/g, '').trim(); if (/\\textbullet|\$\\bullet\$|\\bullet/.test(label)) label = '•'; else if (/\\(cdot|textperiodcentered)/.test(label)) label = '·'; else if (/--|\\textendash/.test(label)) label = '–'; else if (/\\/.test(label)) label = null; }
                lists.push({ type: en.startsWith('compactenum') ? 'enumerate' : en === 'compactitem' ? 'itemize' : en, n: 0, label });
                continue;
              }
              case 'center': case 'flushleft': case 'flushright':
                endPara();
                alignStack.push(en === 'center' ? 'center' : en === 'flushright' ? 'right' : 'left');
                continue;
              case 'tabular': case 'tabular*': case 'tabularx': case 'tabulary': case 'longtable': case 'array': case 'supertabular':
                if (en !== 'tabular' && en !== 'longtable' && en !== 'array') readGroup();
                readOptional();
                readGroup();
                endPara();
                tab++; tabCol = 0;
                continue;
              case 'minipage': readOptional(); readOptional(); readOptional(); readGroup(); endPara(); continue;
              case 'multicols': case 'multicols*': readGroup(); endPara(); continue;
              case 'quote': case 'quotation': case 'abstract': case 'document': case 'small': case 'footnotesize': case 'large': case 'Large': case 'LARGE': case 'huge': case 'Huge':
                endPara();
                if (SIZES[en]) st = Object.assign({}, st, { scale: SIZES[en] });
                continue;
              default:
                warnings.add('\\begin{' + en + '}');
                endPara();
                continue;
            }
          }
          case 'end': {
            const en = raw(readGroup());
            if (envs[en]) { toks.splice(i, 0, ...envs[en].end); continue; }
            if (!emitting) continue;
            if (/^(itemize|enumerate|description|compactitem|compactenum)$/.test(en)) {
              endPara();
              lists.pop();
              const last = blocks[blocks.length - 1];
              if (last && last.type === 'para' && !lists.length) last.after = Math.max(last.after, base() * 0.35);
            } else if (/^(center|flushleft|flushright)$/.test(en)) { endPara(); if (alignStack.length > 1) alignStack.pop(); }
            else if (/^(tabular\*?|tabularx|tabulary|longtable|array|supertabular)$/.test(en)) { tab = Math.max(0, tab - 1); endPara(); }
            else endPara();
            continue;
          }
          case '(': case '[': { // \( … \) and \[ … \]
            const close = name === '(' ? ')' : ']';
            let j = i;
            while (j < toks.length && !(toks[j].t === 'cmd' && toks[j].v === close)) j++;
            sub(toks.slice(i, j), { math: true });
            i = j + 1;
            continue;
          }
          default: {
            if (SKIP[bare] !== undefined) {
              readOptional();
              for (let k = 0; k < SKIP[bare]; k++) readGroup();
              if (bare === 'centering' && P) P.align = 'center';
              continue;
            }
            if (/^fa[A-Z]/.test(bare) || /^(ai|orcid)[A-Z]?/.test(bare)) { readOptional(); warnings.add('icons such as \\' + bare + ' are left out'); continue; }
            if (st.math && MATH[bare] === null) { sub(readGroup(), {}); continue; }
            warn(bare);
            // Unknown: drop the command, keep any text in its arguments.
          }
        }
      }
    }

    function colorName(c) {
      if (cfg.colors[c]) return cfg.colors[c];
      const mix = /^([a-z]+)!(\d+)(?:!([a-z]+))?$/i.exec(c);
      if (mix && cfg.colors[mix[1]]) return blend(cfg.colors[mix[1]], cfg.colors[mix[3] || 'white'], +mix[2] / 100);
      return undefined;
    }
    function colorFrom(model, v) {
      model = model.toLowerCase();
      if (model === 'html') return '#' + v.replace(/^#/, '').toUpperCase().padStart(6, '0').slice(0, 6);
      const p = v.split(',').map((x) => parseFloat(x));
      const h = (x) => Math.round(Math.max(0, Math.min(255, x))).toString(16).padStart(2, '0');
      if (model === 'rgb' && p.length === 3) return '#' + p.map((x) => h(x <= 1 ? x * 255 : x)).join('');
      if (model === 'gray' && p.length) return '#' + h(p[0] * 255).repeat(3);
      if (model === 'cmyk' && p.length === 4) return '#' + [0, 1, 2].map((k) => h(255 * (1 - p[k]) * (1 - p[3]))).join('');
      return colorName(v) || '#000000';
    }
    function blend(a, b, t) {
      const pa = [1, 3, 5].map((k) => parseInt(a.slice(k, k + 2), 16));
      const pb = [1, 3, 5].map((k) => parseInt(b.slice(k, k + 2), 16));
      return '#' + pa.map((x, k) => Math.round(x * t + pb[k] * (1 - t)).toString(16).padStart(2, '0')).join('');
    }
    function cleanUrl(u) { return u.replace(/\\([_%#&~$])/g, '$1').replace(/\s+/g, ''); }
    function readMargins(o) {
      const get = (k) => { const m = new RegExp('(?:^|,)\\s*' + k + '\\s*=\\s*([^,]+)').exec(o); return m ? toPt(m[1], cfg.size) : null; };
      const all2 = get('margin');
      const m = cfg.margins || {};
      if (all2 != null) Object.assign(m, { top: all2, right: all2, bottom: all2, left: all2 });
      const hm = get('hmargin'); const vm = get('vmargin');
      if (hm != null) Object.assign(m, { left: hm, right: hm });
      if (vm != null) Object.assign(m, { top: vm, bottom: vm });
      for (const k of ['top', 'bottom', 'left', 'right']) { const v = get(k) ?? get(k + 'margin'); if (v != null) m[k] = v; }
      if (Object.keys(m).length) cfg.margins = m;
    }

    const st0 = { scale: 1 };
    run(pre, st0, false);
    run(body, st0, true);
    endPara();
    // Trailing spaces and empty leading space are harmless; drop a leading page break.
    while (blocks.length && blocks[0].type === 'pagebreak') blocks.shift();
    return {
      blocks,
      size: cfg.size,
      margins: cfg.margins || { top: 72, right: 72, bottom: 72, left: 72 },
      family: options.family || 'serif',
      warnings: [...warnings],
    };
  }

  window.ResumeLatex = { parse, tokenize };
})();
