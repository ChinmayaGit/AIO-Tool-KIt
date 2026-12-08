(() => {
  const wd = window.webdeck;
  const $ = (id) => document.getElementById(id);
  const esc = wd.ui.escape;
  if (window.pdfjsLib) window.pdfjsLib.GlobalWorkerOptions.workerSrc = '/__webdeck/vendor/pdf.worker.min.js';

  // ---------------------------------------------------------------- data
  const SAMPLE = {
    personal: {
      name: 'Alex Morgan', headline: 'Senior Software Engineer', email: 'alex.morgan@example.com', phone: '+1 555 010 2030',
      location: 'Austin, TX', website: 'alexmorgan.dev', linkedin: 'linkedin.com/in/alexmorgan', github: 'github.com/alexmorgan',
    },
    summary: 'Software engineer with 7 years of experience building fast, reliable web products. I enjoy turning messy problems into simple tools, mentoring teammates and shipping in small, safe steps.',
    experience: [
      { role: 'Senior Software Engineer', company: 'Northwind Labs', location: 'Remote', start: 'Mar 2022', end: 'Present',
        bullets: 'Led the move from a monolith to six services, cutting deploy time from 40 to 6 minutes\nDesigned an event pipeline handling **12M events a day** with 99.98% uptime\nMentored four engineers through weekly pairing and code review' },
      { role: 'Software Engineer', company: 'Blue Harbor', location: 'Austin, TX', start: 'Jun 2018', end: 'Feb 2022',
        bullets: 'Built the customer dashboard used by 50,000 people a day\nReduced API response times by 40% with caching and query tuning\nAdded card payments and cut checkout drop-off by 15%' },
    ],
    education: [
      { degree: 'B.S. Computer Science', school: 'University of Texas', location: 'Austin, TX', start: '2014', end: '2018', details: 'GPA 3.8 · Dean’s List · Teaching assistant for Data Structures' },
    ],
    skills: [
      { name: 'TypeScript', level: 5 }, { name: 'React', level: 5 }, { name: 'Node.js', level: 4 }, { name: 'Go', level: 3 },
      { name: 'PostgreSQL', level: 4 }, { name: 'AWS', level: 4 }, { name: 'Docker', level: 4 }, { name: 'Kubernetes', level: 3 }, { name: 'GraphQL', level: 3 },
    ],
    projects: [
      { name: 'Tidy CSV', link: 'github.com/alexmorgan/tidy-csv', tech: 'Rust, WebAssembly', bullets: 'Cleans and validates CSV files in the browser, 10× faster than the JS version\n1,200 GitHub stars' },
    ],
    sections: [
      { title: 'Certifications', items: 'AWS Certified Solutions Architect – Associate | 2023\nCertified Kubernetes Application Developer | 2022' },
      { title: 'Languages', items: 'English (native), Spanish (professional)' },
    ],
  };
  const EMPTY = () => ({
    personal: { name: '', headline: '', email: '', phone: '', location: '', website: '', linkedin: '', github: '' },
    summary: '', experience: [], education: [], skills: [], projects: [], sections: [],
  });
  const NEW = {
    experience: () => ({ role: '', company: '', location: '', start: '', end: '', bullets: '' }),
    education: () => ({ degree: '', school: '', location: '', start: '', end: '', details: '' }),
    skills: () => ({ name: '', level: 0 }),
    projects: () => ({ name: '', link: '', tech: '', bullets: '' }),
    sections: () => ({ title: '', items: '' }),
  };
  const TEMPLATES = [
    ['minimal', 'Minimal'], ['modern', 'Modern'], ['professional', 'Professional'], ['classic', 'Classic'],
  ];
  const LEVELS = ['—', 'Beginner', 'Elementary', 'Intermediate', 'Advanced', 'Expert'];

  const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v ?? d; } catch (_) { return d; } };
  const store = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} };

  let data = Object.assign(EMPTY(), load('resume-data', null) || JSON.parse(JSON.stringify(SAMPLE)));
  data.personal = Object.assign(EMPTY().personal, data.personal);
  const opts = Object.assign({ template: 'modern', accent: '#2563EB', density: 'normal', paper: 'a4', tab: 'form' }, load('resume-opts', {}));
  let latexSrc = load('resume-latex', null);

  // ---------------------------------------------------------------- form UI
  const field = (path, label, ph = '', cls = '') => `<div class="${cls}"><label class="wd-label">${esc(label)}</label><input class="wd-input" data-k="${path}" value="${esc(get(path) ?? '')}" placeholder="${esc(ph)}"></div>`;
  const area = (path, label, ph = '', cls = 'full') => `<div class="${cls}"><label class="wd-label">${esc(label)}</label><textarea class="wd-input" data-k="${path}" placeholder="${esc(ph)}">${esc(get(path) ?? '')}</textarea></div>`;
  const bar = (list, i) => `<div class="entry-bar">
      <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="up" data-list="${list}" data-i="${i}" ${i === 0 ? 'disabled' : ''} title="Move up">↑</button>
      <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="down" data-list="${list}" data-i="${i}" ${i === data[list].length - 1 ? 'disabled' : ''} title="Move down">↓</button>
      <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="del" data-list="${list}" data-i="${i}" title="Remove">✕</button></div>`;
  const section = (title, body, list, addLabel) => `<div class="wd-card wd-stack sec">
      <div class="wd-row"><h3 class="wd-grow">${title}</h3>${list ? `<button class="wd-btn wd-btn-sm" data-act="add" data-list="${list}">+ ${addLabel}</button>` : ''}</div>${body}</div>`;

  function get(path) { return path.split('.').reduce((o, k) => (o == null ? o : o[k]), data); }
  function set(path, v) {
    const ks = path.split('.');
    const last = ks.pop();
    const o = ks.reduce((a, k) => a[k], data);
    o[last] = typeof o[last] === 'number' ? Number(v) : v;
  }

  function renderForm() {
    const ex = data.experience.map((e, i) => `<div class="entry">${bar('experience', i)}<div class="grid2">
        ${field(`experience.${i}.role`, 'Job title', 'Software Engineer')}${field(`experience.${i}.company`, 'Company', 'Acme Corp')}
        ${field(`experience.${i}.start`, 'Start', 'Jan 2022')}${field(`experience.${i}.end`, 'End', 'Present')}
        ${field(`experience.${i}.location`, 'Location', 'City or Remote', 'full')}
        ${area(`experience.${i}.bullets`, 'What you did (one point per line, **bold** works)', 'Shipped …\nImproved …')}</div></div>`).join('');
    const ed = data.education.map((e, i) => `<div class="entry">${bar('education', i)}<div class="grid2">
        ${field(`education.${i}.degree`, 'Degree', 'B.S. Computer Science')}${field(`education.${i}.school`, 'School', 'University name')}
        ${field(`education.${i}.start`, 'Start', '2016')}${field(`education.${i}.end`, 'End', '2020')}
        ${field(`education.${i}.location`, 'Location', '', 'full')}
        ${area(`education.${i}.details`, 'Details (optional, one per line)', 'GPA, honours, thesis…')}</div></div>`).join('');
    const sk = data.skills.map((s, i) => `<div class="wd-row">
        <input class="wd-input wd-grow" data-k="skills.${i}.name" value="${esc(s.name)}" placeholder="Skill">
        <select class="wd-select" data-k="skills.${i}.level" style="width:auto">${LEVELS.map((l, n) => `<option value="${n}" ${Number(s.level) === n ? 'selected' : ''}>${n ? l : 'No level'}</option>`).join('')}</select>
        <button class="wd-btn wd-btn-sm wd-btn-ghost" data-act="del" data-list="skills" data-i="${i}" title="Remove">✕</button></div>`).join('');
    const pr = data.projects.map((p, i) => `<div class="entry">${bar('projects', i)}<div class="grid2">
        ${field(`projects.${i}.name`, 'Project', 'Project name')}${field(`projects.${i}.link`, 'Link (optional)', 'github.com/you/project')}
        ${field(`projects.${i}.tech`, 'Built with (optional)', 'React, Firebase', 'full')}
        ${area(`projects.${i}.bullets`, 'Highlights (one per line)')}</div></div>`).join('');
    const cs = data.sections.map((s, i) => `<div class="entry">${bar('sections', i)}<div class="grid2">
        ${field(`sections.${i}.title`, 'Section title', 'Certifications, Awards, Languages…', 'full')}
        ${area(`sections.${i}.items`, 'Items (one per line; “Item | date” puts the date on the right)')}</div></div>`).join('');

    $('formPane').innerHTML = `
      <div class="wd-row">
        <button class="wd-btn wd-btn-sm" id="sample">Load example</button>
        <button class="wd-btn wd-btn-sm" id="clear">Start empty</button>
        <div class="wd-spacer"></div>
        <button class="wd-btn wd-btn-sm" id="toLatex" title="Turn this resume into LaTeX you can fine-tune">Edit as LaTeX →</button>
      </div>
      ${section('Personal details', `<div class="grid2">
        ${field('personal.name', 'Full name', 'Your Name')}${field('personal.headline', 'Headline', 'Product Designer')}
        ${field('personal.email', 'Email', 'you@example.com')}${field('personal.phone', 'Phone', '+1 555 000 0000')}
        ${field('personal.location', 'Location', 'City, Country')}${field('personal.website', 'Website', 'yoursite.com')}
        ${field('personal.linkedin', 'LinkedIn', 'linkedin.com/in/you')}${field('personal.github', 'GitHub', 'github.com/you')}</div>`)}
      ${section('Summary', `<textarea class="wd-input" data-k="summary" placeholder="Two or three sentences about you.">${esc(data.summary)}</textarea>`)}
      ${section('Experience', ex || '<div class="wd-small wd-muted">No jobs yet.</div>', 'experience', 'Job')}
      ${section('Education', ed || '<div class="wd-small wd-muted">No education yet.</div>', 'education', 'School')}
      ${section('Skills', `<div class="wd-stack">${sk || '<div class="wd-small wd-muted">No skills yet.</div>'}</div><div class="wd-small wd-muted">Give skills a level to show them as rated dots; leave “No level” for a plain list.</div>`, 'skills', 'Skill')}
      ${section('Projects', pr || '<div class="wd-small wd-muted">No projects yet.</div>', 'projects', 'Project')}
      ${section('More sections', cs || '<div class="wd-small wd-muted">Add certifications, awards, languages, volunteering…</div>', 'sections', 'Section')}`;
  }

  $('formPane').addEventListener('input', (e) => {
    const k = e.target.dataset.k;
    if (!k) return;
    set(k, e.target.value);
    store('resume-data', data);
    schedule();
  });
  $('formPane').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.id === 'sample') { data = JSON.parse(JSON.stringify(SAMPLE)); }
    else if (b.id === 'clear') { if (!confirm('Clear every field?')) return; data = EMPTY(); }
    else if (b.id === 'toLatex') {
      if (latexSrc && latexSrc.trim() && !confirm('Replace the LaTeX editor’s text with this resume?')) return;
      latexSrc = toLatex(data);
      $('latex').value = latexSrc;
      store('resume-latex', latexSrc);
      setTab('latex');
      return;
    } else {
      const list = b.dataset.list, i = Number(b.dataset.i), act = b.dataset.act;
      if (!list) return;
      const arr = data[list];
      if (act === 'add') arr.push(NEW[list]());
      else if (act === 'del') arr.splice(i, 1);
      else if (act === 'up' && i > 0) [arr[i - 1], arr[i]] = [arr[i], arr[i - 1]];
      else if (act === 'down' && i < arr.length - 1) [arr[i + 1], arr[i]] = [arr[i], arr[i + 1]];
      if (act === 'add') { renderForm(); store('resume-data', data); schedule(); const ins = $('formPane').querySelectorAll(`[data-k^="${list}.${arr.length - 1}."]`); ins[0]?.focus(); return; }
    }
    store('resume-data', data);
    renderForm();
    schedule();
  });

  // ---------------------------------------------------------------- templates → blocks
  const plainUrl = (u) => String(u || '').trim().replace(/^https?:\/\//, '').replace(/\/$/, '');
  const fullUrl = (u) => { u = String(u || '').trim(); return !u ? '' : /^[a-z]+:/i.test(u) ? u : 'https://' + u; };
  const lines = (t) => String(t || '').split('\n').map((l) => l.replace(/^\s*(?:[-•*·▪]|\d+[.)])\s+/, '').trim()).filter(Boolean);
  // **bold** inside form text
  const rich = (text, st = {}) => String(text || '').split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((p) => (p.startsWith('**') && p.endsWith('**') && p.length > 4 ? { ...st, text: p.slice(2, -2), bold: true } : { ...st, text: p }));
  const dates = (a, b) => [a, b].map((x) => String(x || '').trim()).filter(Boolean).join(' – ');
  function mix(hexA, hexB, t) {
    const pa = [1, 3, 5].map((k) => parseInt(hexA.slice(k, k + 2), 16)), pb = [1, 3, 5].map((k) => parseInt(hexB.slice(k, k + 2), 16));
    return '#' + pa.map((x, k) => Math.round(x * t + pb[k] * (1 - t)).toString(16).padStart(2, '0')).join('');
  }

  function buildForm(d, o) {
    const sizes = { compact: 9.5, normal: 10.5, roomy: 11.5 };
    const S = sizes[o.density] || 10.5;
    const sp = { compact: 0.75, normal: 1, roomy: 1.3 }[o.density] || 1;
    const tpl = o.template;
    const accent = /^#[0-9a-f]{6}$/i.test(o.accent) ? o.accent : '#2563EB';
    const ink = '#1F2328', muted = '#5B636E';
    const head = tpl === 'modern' ? accent : tpl === 'professional' ? mix(accent, '#000000', 0.75) : ink;
    const B = [];
    const p = d.personal;

    // Header
    const contacts = [
      p.email && { text: p.email.trim(), link: 'mailto:' + p.email.trim() },
      p.phone && { text: p.phone.trim(), link: 'tel:' + p.phone.replace(/[^\d+]/g, '') },
      p.location && { text: p.location.trim() },
      p.website && { text: plainUrl(p.website), link: fullUrl(p.website) },
      p.linkedin && { text: plainUrl(p.linkedin), link: fullUrl(p.linkedin) },
      p.github && { text: plainUrl(p.github), link: fullUrl(p.github) },
    ].filter(Boolean);
    const contactRuns = (color, sep) => contacts.flatMap((c, i) => [...(i ? [{ text: sep, color, size: S * 0.92 }] : []), { ...c, color, size: S * 0.92 }]);
    const center = tpl === 'classic';
    if (tpl === 'professional') {
      const segs = [{ left: [{ text: p.name || 'Your Name', bold: true, size: S * 2.2, color: '#FFFFFF' }], right: [], after: 2 }];
      if (p.headline) segs.push({ left: [{ text: p.headline, size: S * 1.1, color: mix('#FFFFFF', accent, 0.85) }], right: [], after: 4 });
      if (contacts.length) segs.push({ left: contactRuns('#FFFFFF', '   ·   '), right: [] });
      B.push({ type: 'para', segments: segs, bg: { color: head, bleed: true, padY: 22 * sp, padTop: 30 }, after: 14 * sp });
    } else {
      B.push({ type: 'para', align: center ? 'center' : 'left', segments: [{ left: [{ text: center ? (p.name || 'Your Name').toUpperCase() : p.name || 'Your Name', bold: true, size: S * (tpl === 'modern' ? 2.5 : 2.2), color: tpl === 'modern' ? accent : ink }], right: [] }], after: 2 });
      if (p.headline) B.push({ type: 'para', align: center ? 'center' : 'left', segments: [{ left: [{ text: p.headline, size: S * 1.15, color: tpl === 'modern' ? ink : muted, italic: center }], right: [] }], after: 3 });
      if (contacts.length) B.push({ type: 'para', align: center ? 'center' : 'left', segments: [{ left: contactRuns(muted, center ? '  |  ' : '  ·  '), right: [] }], after: 6 * sp });
      if (tpl === 'modern') B.push({ type: 'rule', thickness: 2, color: accent, before: 2, after: 4 * sp });
      if (tpl === 'minimal') B.push({ type: 'space', h: 4 * sp });
    }

    const heading = (title) => {
      if (tpl === 'professional') {
        B.push({ type: 'para', segments: [{ left: [{ text: title.toUpperCase(), bold: true, size: S * 0.98, color: head }], right: [] }], bg: { color: mix(accent, '#FFFFFF', 0.1), padX: 6, padY: 3 }, before: 10 * sp, after: 6 * sp, keepWithNext: true });
        return;
      }
      const t = tpl === 'modern' ? title : title.toUpperCase();
      B.push({ type: 'para', segments: [{ left: [{ text: t, bold: true, size: S * (tpl === 'modern' ? 1.25 : 1.02), color: tpl === 'modern' ? accent : ink }], right: [] }], before: 10 * sp, after: 2, keepWithNext: true });
      B.push({ type: 'rule', thickness: tpl === 'modern' ? 0.8 : tpl === 'classic' ? 0.6 : 0.4, color: tpl === 'modern' ? accent : tpl === 'classic' ? ink : '#B8BEC6', after: 5 * sp });
    };
    const bulletList = (items) => items.forEach((t, i) => B.push({ type: 'para', indent: 13, label: [{ text: '•', size: S, color: tpl === 'modern' ? accent : ink }], segments: [{ left: rich(t, { size: S, color: ink }), right: [] }], after: i === items.length - 1 ? 0 : 1.5 * sp, lead: 1.3 }));
    const entry = (title, sub, right, rightSub, bulletsText, isLast) => {
      if (tpl === 'classic') {
        B.push({ type: 'para', segments: [
          { left: [{ text: sub.org || '', bold: true, size: S, color: ink }], right: [{ text: sub.loc || '', size: S, color: ink }] },
          { left: [{ text: title, italic: true, size: S, color: ink }], right: [{ text: right, italic: true, size: S * 0.95, color: ink }] },
        ], after: 2 * sp, keepWithNext: true });
      } else {
        const left = [{ text: title, bold: true, size: S * 1.04, color: ink }];
        if (tpl === 'modern' && sub.org) left.push({ text: '  ·  ', size: S * 1.04, color: muted }, { text: sub.org, bold: true, size: S * 1.04, color: accent });
        const segs = [{ left, right: [{ text: right, size: S * 0.92, color: muted }] }];
        const second = tpl === 'modern' ? [sub.loc].filter(Boolean).join('') : [sub.org, sub.loc].filter(Boolean).join(', ');
        if (second) segs.push({ left: [{ text: second, italic: tpl !== 'modern', size: S * 0.95, color: muted }], right: [] });
        B.push({ type: 'para', segments: segs, after: 2.5 * sp, keepWithNext: true });
      }
      const items = lines(bulletsText);
      bulletList(items);
      B.push({ type: 'space', h: (isLast ? 0 : 7) * sp });
    };

    if (d.summary.trim()) {
      heading(tpl === 'classic' ? 'Summary' : 'Profile');
      B.push({ type: 'para', segments: [{ left: rich(d.summary.trim(), { size: S, color: ink }), right: [] }], lead: 1.35 });
    }
    const exp = d.experience.filter((e) => e.role || e.company);
    if (exp.length) {
      heading('Experience');
      exp.forEach((e, i) => entry(e.role || e.company, { org: e.role ? e.company : '', loc: e.location }, dates(e.start, e.end), '', e.bullets, i === exp.length - 1));
    }
    const edu = d.education.filter((e) => e.degree || e.school);
    if (edu.length) {
      heading('Education');
      edu.forEach((e, i) => entry(e.degree || e.school, { org: e.degree ? e.school : '', loc: e.location }, dates(e.start, e.end), '', e.details, i === edu.length - 1));
    }
    const sk = d.skills.filter((s) => s.name.trim());
    if (sk.length) {
      heading('Skills');
      if (sk.some((s) => Number(s.level) > 0) && tpl !== 'classic') {
        B.push({ type: 'skills', items: sk.map((s) => ({ name: s.name.trim(), level: Number(s.level) })), columns: 3, size: S, color: ink, dot: tpl === 'professional' ? head : accent });
      } else {
        const runs = sk.flatMap((s, i) => [...(i ? [{ text: tpl === 'classic' ? ', ' : '  ·  ', size: S, color: tpl === 'classic' ? ink : muted }] : []), { text: s.name.trim() + (Number(s.level) && tpl === 'classic' ? ` (${LEVELS[s.level]})` : ''), size: S, color: ink }]);
        B.push({ type: 'para', segments: [{ left: runs, right: [] }], lead: 1.4 });
      }
    }
    const pr = d.projects.filter((x) => x.name);
    if (pr.length) {
      heading('Projects');
      pr.forEach((x, i) => {
        const left = [{ text: x.name, bold: true, size: S * 1.04, color: ink, link: x.link ? fullUrl(x.link) : undefined }];
        if (x.tech) left.push({ text: '  |  ' + x.tech, italic: true, size: S * 0.95, color: muted });
        B.push({ type: 'para', segments: [{ left, right: x.link ? [{ text: plainUrl(x.link), size: S * 0.9, color: tpl === 'classic' ? ink : accent, link: fullUrl(x.link) }] : [] }], after: 2.5 * sp, keepWithNext: true });
        bulletList(lines(x.bullets));
        B.push({ type: 'space', h: (i === pr.length - 1 ? 0 : 7) * sp });
      });
    }
    for (const s of d.sections) {
      const items = lines(s.items);
      if (!s.title.trim() || !items.length) continue;
      heading(s.title.trim());
      const anyRight = items.some((t) => t.includes(' | '));
      items.forEach((t, i) => {
        const [l, r] = t.split(/\s+\|\s+/);
        const seg = { left: rich(l, { size: S, color: ink }), right: r ? [{ text: r, size: S * 0.92, color: muted }] : [] };
        if (items.length === 1 && !anyRight) B.push({ type: 'para', segments: [seg], lead: 1.35 });
        else B.push({ type: 'para', indent: 13, label: [{ text: '•', size: S, color: tpl === 'modern' ? accent : ink }], segments: [seg], after: i === items.length - 1 ? 0 : 2 * sp, lead: 1.3 });
      });
    }
    const margin = { compact: 40, normal: 48, roomy: 58 }[o.density] || 48;
    return {
      blocks: B,
      family: tpl === 'classic' ? 'serif' : 'sans',
      size: S,
      color: ink,
      margins: { top: tpl === 'professional' ? 0 : margin, right: margin, bottom: margin, left: margin },
    };
  }

  // ---------------------------------------------------------------- form → LaTeX
  const tex = (s) => String(s || '').replace(/\\/g, '\\textbackslash{}').replace(/([&%$#_{}])/g, '\\$1').replace(/~/g, '\\textasciitilde{}').replace(/\^/g, '\\textasciicircum{}');
  const texRich = (s) => tex(s).replace(/\*\*([^*]+)\*\*/g, '\\textbf{$1}');
  function toLatex(d) {
    const p = d.personal;
    const contact = [
      p.email && `\\href{mailto:${tex(p.email.trim())}}{${tex(p.email.trim())}}`, p.phone && tex(p.phone), p.location && tex(p.location),
      p.website && `\\href{${tex(fullUrl(p.website))}}{${tex(plainUrl(p.website))}}`, p.linkedin && `\\href{${tex(fullUrl(p.linkedin))}}{${tex(plainUrl(p.linkedin))}}`,
      p.github && `\\href{${tex(fullUrl(p.github))}}{${tex(plainUrl(p.github))}}`,
    ].filter(Boolean);
    const out = [
      '\\documentclass[10pt,a4paper]{article}', '\\usepackage[margin=0.7in]{geometry}', '\\usepackage{hyperref}', '\\usepackage{titlesec}', '',
      '\\titleformat{\\section}{\\large\\bfseries}{}{0em}{}[\\titlerule]', '\\pagestyle{empty}', '',
      '% One entry: title, date, subtitle, location',
      '\\newcommand{\\entry}[4]{\\textbf{#1} \\hfill #2\\\\ \\textit{#3} \\hfill \\textit{#4}}', '',
      '\\begin{document}', '', '\\begin{center}', `{\\LARGE \\textbf{${tex(p.name || 'Your Name')}}}\\\\[3pt]`,
    ];
    if (p.headline) out.push(`${tex(p.headline)}\\\\[2pt]`);
    if (contact.length) out.push(`{\\small ${contact.join(' $\\cdot$ ')}}`);
    out.push('\\end{center}', '');
    if (d.summary.trim()) out.push('\\section*{Summary}', texRich(d.summary.trim()), '');
    const list = (t) => { const ls = lines(t); return ls.length ? ['\\begin{itemize}', ...ls.map((l) => `  \\item ${texRich(l)}`), '\\end{itemize}'] : []; };
    const exp = d.experience.filter((e) => e.role || e.company);
    if (exp.length) {
      out.push('\\section*{Experience}');
      exp.forEach((e) => out.push(`\\entry{${tex(e.role)}}{${tex(dates(e.start, e.end))}}{${tex(e.company)}}{${tex(e.location)}}`, ...list(e.bullets), ''));
    }
    const edu = d.education.filter((e) => e.degree || e.school);
    if (edu.length) {
      out.push('\\section*{Education}');
      edu.forEach((e) => out.push(`\\entry{${tex(e.degree)}}{${tex(dates(e.start, e.end))}}{${tex(e.school)}}{${tex(e.location)}}`, ...list(e.details), ''));
    }
    const sk = d.skills.filter((s) => s.name.trim());
    if (sk.length) out.push('\\section*{Skills}', sk.map((s) => tex(s.name.trim())).join(', '), '');
    const pr = d.projects.filter((x) => x.name);
    if (pr.length) {
      out.push('\\section*{Projects}');
      pr.forEach((x) => out.push(`\\textbf{${tex(x.name)}}${x.tech ? ` $|$ \\textit{${tex(x.tech)}}` : ''}${x.link ? ` \\hfill \\href{${tex(fullUrl(x.link))}}{${tex(plainUrl(x.link))}}` : ''}`, ...list(x.bullets), ''));
    }
    for (const s of d.sections) {
      const items = lines(s.items);
      if (!s.title.trim() || !items.length) continue;
      out.push(`\\section*{${tex(s.title.trim())}}`, '\\begin{itemize}', ...items.map((t) => { const [l, r] = t.split(/\s+\|\s+/); return `  \\item ${texRich(l)}${r ? ` \\hfill ${tex(r)}` : ''}`; }), '\\end{itemize}', '');
    }
    out.push('\\end{document}', '');
    return out.join('\n');
  }

  // ---------------------------------------------------------------- LaTeX templates
  const TEX_TEMPLATES = {
    classic: ['Classic', String.raw`\documentclass[11pt,a4paper]{article}
\usepackage[margin=0.9in]{geometry}
\usepackage{hyperref}

\begin{document}

\begin{center}
{\LARGE \textbf{Your Full Name}}\\[4pt]
you@example.com $\cdot$ +1 555 000 0000 $\cdot$ City, Country\\
\href{https://linkedin.com/in/you}{linkedin.com/in/you}
\end{center}

\hrule
\section*{Summary}
Software engineer with five years of experience building web applications.
Comfortable across the stack, keen on tooling and performance.

\hrule
\section*{Experience}
\textbf{Senior Software Engineer} \hfill Jan 2022 -- Present\\
\textit{Acme Corp, San Francisco, CA}
\begin{itemize}
  \item Moved a monolith to services, cutting deploy time by 60\%
  \item Built a data pipeline handling 10M events a day
  \item Mentored four junior engineers
\end{itemize}

\textbf{Software Engineer} \hfill Jun 2019 -- Dec 2021\\
\textit{Startup Inc, New York, NY}
\begin{itemize}
  \item Built a dashboard used by 50,000 people a day
  \item Made the API 40\% faster with caching
\end{itemize}

\hrule
\section*{Education}
\textbf{B.S. Computer Science} \hfill 2015 -- 2019\\
\textit{State University}\\
GPA 3.8/4.0 $\cdot$ Dean's List

\hrule
\section*{Skills}
\textbf{Languages:} TypeScript, Python, Go\\
\textbf{Frameworks:} React, Node.js, FastAPI\\
\textbf{Tools:} AWS, Docker, PostgreSQL

\end{document}
`],
    minimal: ['Minimal', String.raw`\documentclass[10pt,a4paper]{article}
\usepackage[margin=0.8in]{geometry}

\begin{document}

{\huge \textbf{Your Name}}\\[2pt]
{\small you@example.com $\cdot$ +1 555 000 0000 $\cdot$ yoursite.com}

\vspace{8pt}
\hrule

\section*{Work Experience}
\textbf{Job Title}, Company \hfill 2022 -- Present
\begin{itemize}
  \item A result you're proud of, with a number
  \item Another achievement and its impact
\end{itemize}

\textbf{Previous Role}, Previous Company \hfill 2020 -- 2022
\begin{itemize}
  \item Key achievement
\end{itemize}

\section*{Education}
\textbf{Degree}, University \hfill 2016 -- 2020

\section*{Skills}
\textbf{Core:} Skill one, skill two, skill three\\
\textbf{Tools:} Tool one, tool two

\end{document}
`],
    academic: ['Academic CV', String.raw`\documentclass[11pt,a4paper]{article}
\usepackage[margin=1in]{geometry}
\usepackage{hyperref}

\begin{document}

\begin{center}
{\Large \textbf{Dr. Your Name}}\\[4pt]
Department of Computer Science $\cdot$ Your University\\
\href{mailto:you@university.edu}{you@university.edu} $\cdot$ \url{https://scholar.example.org/you}
\end{center}

\section*{Research interests}
Machine learning, distributed systems and formal verification.

\section*{Education}
\textbf{Ph.D. Computer Science} \hfill 2018 -- 2023\\
\textit{Top University}\\
Thesis: \textit{Title of your thesis}\\
Advisor: Prof. Advisor Name

\textbf{B.S. Computer Science (Honours)} \hfill 2014 -- 2018\\
\textit{Another University}

\section*{Selected publications}
\begin{enumerate}
  \item \textbf{Your Name}, A. Co-Author. Paper title. \textit{Conference}, 2023.
  \item \textbf{Your Name}, B. Co-Author. Another paper. \textit{Journal}, 2022.
\end{enumerate}

\section*{Awards}
\begin{itemize}
  \item Best Paper Award, Conference Name \hfill 2023
  \item Graduate Fellowship \hfill 2020 -- 2022
\end{itemize}

\section*{Teaching}
\textbf{Teaching Assistant}, Algorithms (CS301) \hfill Fall 2021\\
\textbf{Teaching Assistant}, Data Structures (CS201) \hfill Spring 2020

\end{document}
`],
    compact: ['Compact (one page)', String.raw`\documentclass[10pt,letterpaper]{article}
\usepackage[margin=0.5in]{geometry}
\usepackage[hidelinks]{hyperref}
\usepackage{titlesec}
\usepackage{enumitem}

\titleformat{\section}{\scshape\large}{}{0em}{}[\titlerule]
\pagestyle{empty}

% \role{title}{dates}{organisation}{place}
\newcommand{\role}[4]{
  \begin{tabular*}{\textwidth}{l@{\extracolsep{\fill}}r}
    \textbf{#1} & #2 \\
    \textit{\small #3} & \textit{\small #4} \\
  \end{tabular*}
}
\newcommand{\point}[1]{\item \small #1}

\begin{document}

\begin{center}
  {\Huge \scshape Your Name} \\ \vspace{2pt}
  \small +1 555 000 0000 $|$ \href{mailto:you@example.com}{\underline{you@example.com}} $|$
  \href{https://github.com/you}{\underline{github.com/you}}
\end{center}

\section{Education}
\role{University Name}{Aug 2018 -- May 2022}{B.S. in Computer Science}{City, State}

\section{Experience}
\role{Software Engineer}{Jun 2022 -- Present}{Company}{Remote}
\begin{itemize}[leftmargin=0.2in]
  \point{Built a feature used by 10,000 people a week}
  \point{Cut page load time in half}
\end{itemize}

\role{Intern}{Summer 2021}{Another Company}{City, State}
\begin{itemize}[leftmargin=0.2in]
  \point{Wrote tests that caught 30 bugs before release}
\end{itemize}

\section{Skills}
\textbf{Languages}{: Java, Python, C, SQL, JavaScript} \\
\textbf{Tools}{: Git, Docker, VS Code, Linux}

\end{document}
`],
  };

  // ---------------------------------------------------------------- rendering & preview
  let timer = 0, gen = 0, lastBytes = null, lastDoc = null;
  function schedule() { clearTimeout(timer); timer = setTimeout(refresh, 300); }

  async function build() {
    if (opts.tab === 'latex') {
      const r = window.ResumeLatex.parse($('latex').value);
      const out = await window.ResumeLayout.render(r.blocks, { paper: opts.paper, margins: r.margins, family: 'serif', size: r.size, color: '#000000', title: 'Resume' });
      return { ...out, warnings: r.warnings };
    }
    const f = buildForm(data, opts);
    const out = await window.ResumeLayout.render(f.blocks, { paper: opts.paper, margins: f.margins, family: f.family, size: f.size, color: f.color, title: data.personal.name ? `${data.personal.name} – Resume` : 'Resume', author: data.personal.name || undefined });
    return { ...out, warnings: [] };
  }

  async function refresh() {
    const my = ++gen;
    let out;
    try { out = await build(); } catch (e) {
      console.error(e);
      if (my === gen) { $('warnings').hidden = false; $('warnings').textContent = 'Couldn’t build the PDF: ' + e.message; }
      return;
    }
    if (my !== gen) return;
    lastBytes = out.bytes;
    const notes = [];
    if (out.warnings.length) notes.push('Not supported, skipped: ' + out.warnings.slice(0, 12).join(', ') + (out.warnings.length > 12 ? ` and ${out.warnings.length - 12} more` : ''));
    if (out.replaced.length) notes.push('These characters aren’t in the PDF fonts and show as “?”: ' + out.replaced.slice(0, 12).join(' '));
    $('warnings').hidden = !notes.length;
    $('warnings').textContent = notes.join(' · ');
    $('pageCount').textContent = out.pages === 1 ? '1 page' : `${out.pages} pages`;
    await paint(out.bytes, my);
  }

  async function paint(bytes, my) {
    if (!window.pdfjsLib) return;
    const doc = await window.pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    if (my !== gen) { doc.destroy(); return; }
    const box = $('pages');
    const cssW = Math.min(640, box.clientWidth - 8 || 600);
    const canvases = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const v1 = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: (cssW * (window.devicePixelRatio || 1) * 1.25) / v1.width });
      const c = document.createElement('canvas');
      c.width = Math.round(vp.width); c.height = Math.round(vp.height);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
      if (my !== gen) { doc.destroy(); return; }
      canvases.push(c);
    }
    const top = box.scrollTop;
    box.replaceChildren(...canvases);
    box.scrollTop = top;
    if (lastDoc) lastDoc.destroy();
    lastDoc = doc;
  }

  // ---------------------------------------------------------------- controls
  function renderTemplates() {
    $('templates').innerHTML = TEMPLATES.map(([id, name]) => `<button class="tpl" data-tpl="${id}" aria-pressed="${opts.template === id}">${name}</button>`).join('');
  }
  $('templates').onclick = (e) => {
    const b = e.target.closest('[data-tpl]');
    if (!b) return;
    opts.template = b.dataset.tpl;
    store('resume-opts', opts);
    renderTemplates();
    schedule();
  };
  $('accent').value = opts.accent;
  $('density').value = opts.density;
  $('paper').value = opts.paper;
  for (const id of ['accent', 'density', 'paper']) {
    $(id).addEventListener('input', () => { opts[id] = $(id).value; store('resume-opts', opts); schedule(); });
  }

  function setTab(tab) {
    opts.tab = tab;
    store('resume-opts', opts);
    document.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === tab)));
    $('formPane').hidden = tab !== 'form';
    $('latexPane').hidden = tab !== 'latex';
    $('formOptions').hidden = tab !== 'form';
    schedule();
  }
  document.querySelectorAll('.tab').forEach((t) => { t.onclick = () => setTab(t.dataset.tab); });

  $('latexTpl').innerHTML += Object.entries(TEX_TEMPLATES).map(([id, [name]]) => `<option value="${id}">${esc(name)}</option>`).join('');
  $('latexTpl').onchange = () => {
    const id = $('latexTpl').value;
    $('latexTpl').value = '';
    if (!id) return;
    const cur = $('latex').value;
    const untouched = !cur.trim() || Object.values(TEX_TEMPLATES).some(([, s]) => s === cur);
    if (!untouched && !confirm('Replace your LaTeX with this template?')) return;
    latexSrc = TEX_TEMPLATES[id][1];
    $('latex').value = latexSrc;
    store('resume-latex', latexSrc);
    schedule();
  };
  $('latex').value = latexSrc ?? TEX_TEMPLATES.classic[1];
  $('latex').addEventListener('input', () => { latexSrc = $('latex').value; store('resume-latex', latexSrc); schedule(); });
  $('latex').addEventListener('keydown', (e) => {
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const t = e.target, s = t.selectionStart;
    t.setRangeText('  ', s, t.selectionEnd, 'end');
    t.dispatchEvent(new Event('input'));
  });

  const slug = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
  $('save').onclick = async () => {
    $('save').disabled = true;
    try {
      clearTimeout(timer);
      await refresh();
      if (!lastBytes) throw new Error('Nothing to save yet.');
      const who = opts.tab === 'form' ? slug(data.personal.name) : slug((/\\textbf\{([^}\\]{3,60})\}/.exec($('latex').value) || [])[1]);
      const name = `${who ? who + '-' : ''}Resume.pdf`;
      const saved = await wd.files.save({ name, blob: new Blob([lastBytes], { type: 'application/pdf' }) });
      $('result').innerHTML = `<div class="wd-item"><div class="wd-grow"><div class="wd-ellipsis">✅ ${esc(saved.name)}</div><div class="wd-small wd-muted">${wd.ui.formatBytes(saved.size)}</div></div>
        <button class="wd-btn wd-btn-sm" data-open="${esc(saved.path)}">Open</button><button class="wd-btn wd-btn-sm" data-reveal="${esc(saved.path)}">Show</button></div>`;
    } catch (e) {
      wd.ui.toast(e.message, 'error');
    }
    $('save').disabled = false;
  };
  $('result').onclick = (e) => {
    const b = e.target.closest('button');
    if (b?.dataset.open) wd.files.open(b.dataset.open).catch((err) => wd.ui.toast(err.message, 'error'));
    if (b?.dataset.reveal) wd.files.reveal(b.dataset.reveal).catch((err) => wd.ui.toast(err.message, 'error'));
  };
  $('openFolder').onclick = () => wd.files.openFolder().catch((e) => wd.ui.toast(e.message, 'error'));

  renderForm();
  renderTemplates();
  setTab(opts.tab === 'latex' ? 'latex' : 'form');

  // Exposed for tests.
  window.__resume = { buildForm, toLatex, get data() { return data; }, TEX_TEMPLATES };
})();
