/* app.js — interface layer. All simulation logic lives in core.js. */
(function () {
  'use strict';
  const C = window.GillespieCore;
  const $ = id => document.getElementById(id);

  const DEFAULT_MODEL = '# A and B bind to form C\nJ1: A + B -> C; k1\n\nA = 100\nB = 100\nC = 0\nk1 = 0.001\n';
  // The example model from Section 2 of the assignment (six reactions), for testing V2 against Tellurium.
  const SECTION2_MODEL = '# Section 2 example model\nJ1: A + B -> C; k1\nJ2: C -> A + B; k2\nJ3: 2 A -> D; k3           # integer stoichiometry\nJ4: -> A; k4               # synthesis from nothing\nJ5: D -> ; k5              # degradation to nothing\n$X -> A; k6                # $ marks a species whose amount never changes\n\nA = 100\nB = 50\nC = 0\nD = 0\nX = 10\n\nk1 = 0.001\nk2 = 0.1\nk3 = 0.0005\nk4 = 2\nk5 = 0.05\nk6 = 0.2\n';
  const BD_MODEL = '# Birth-death: steady state is Poisson with mean kb/kd = 100\nJ1: -> X; kb\nJ2: X -> ; kd\n\nX = 0\nkb = 10\nkd = 0.1\n';
  const PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#d97706', '#7c3aed', '#0891b2', '#db2777', '#4b5563', '#65a30d', '#0d9488'];

  const store = new C.SeedStore((function () {
    try { window.localStorage.setItem('__t', '1'); window.localStorage.removeItem('__t'); return window.localStorage; }
    catch (e) { return C.memoryStorage(); }
  })());

  const state = { single: null, ens: null, lastRun: null, cancel: false, busy: false, hidden: new Set(), dtEdited: false, csvHeadIdx: 0, v3live: false };
  const plot = new StepPlot($('plotCanvas'));
  plot.setData(null);

  /* ---------------- helpers ---------------- */
  function el(tag, props, children) {
    const e = document.createElement(tag);
    if (props) for (const k in props) { if (k === 'text') e.textContent = props[k]; else if (k === 'class') e.className = props[k]; else e.setAttribute(k, props[k]); }
    (children || []).forEach(c => e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c));
    return e;
  }
  function download(name, text, type) {
    const blob = new Blob([text], { type: type || 'text/plain' });
    const a = el('a', { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  const tick = () => new Promise(r => setTimeout(r, 0));
  function setMsg(node, text, cls) { node.className = 'msg ' + (cls || ''); node.textContent = text; }
  function fmtNum(v) { if (!isFinite(v)) return String(v); const a = Math.abs(v); return (a !== 0 && (a >= 1e6 || a < 1e-3)) ? v.toExponential(3) : String(+v.toPrecision(5)); }

  // Runs a runner in small chunks so the page stays responsive; resolves false if cancelled.
  async function drive(runner, prog, label) {
    state.cancel = false;
    prog.hidden = false; prog.value = 0;
    for (;;) {
      const done = runner.advance(20000);
      prog.value = runner.progress();
      if (label) label.textContent = Math.round(runner.progress() * 100) + '%';
      if (done) { prog.hidden = true; if (label) label.textContent = ''; return true; }
      if (state.cancel) { prog.hidden = true; if (label) label.textContent = ''; return false; }
      await tick();
    }
  }

  /* ---------------- editor ---------------- */
  const ta = $('modelText'), gutter = $('gutter');
  let errLines = new Set();
  function renderGutter() {
    const n = ta.value.split('\n').length;
    gutter.innerHTML = '';
    for (let i = 1; i <= n; i++) gutter.appendChild(el('div', { class: errLines.has(i) ? 'err' : '', text: String(i) }));
    gutter.scrollTop = ta.scrollTop;
  }
  ta.addEventListener('input', () => { errLines = new Set(); renderGutter(); });
  ta.addEventListener('scroll', () => { gutter.scrollTop = ta.scrollTop; });
  ta.value = DEFAULT_MODEL; renderGutter();

  function showCheck(model) {
    const out = $('checkOut');
    out.innerHTML = '';
    errLines = new Set(model.errors.filter(e => e.line).map(e => e.line));
    renderGutter();
    if (model.ok) {
      out.className = 'msg ok';
      out.appendChild(el('div', { text: 'Model OK — ' + C.summarizeModel(model) }));
      if (model.warnings.length) {
        const ul = el('ul', { class: 'warn' });
        model.warnings.forEach(w => ul.appendChild(el('li', { text: 'Line ' + w.line + ': ' + w.message })));
        out.appendChild(ul);
      }
    } else {
      out.className = 'msg bad';
      out.appendChild(el('div', { text: model.errors.length + (model.errors.length === 1 ? ' error' : ' errors') + ' found:' }));
      const ul = el('ul');
      model.errors.forEach(e => {
        const li = el('li');
        li.appendChild(document.createTextNode((e.line ? 'Line ' + e.line + ': ' : '') + e.message));
        if (e.text) { li.appendChild(document.createTextNode(' — ')); li.appendChild(el('code', { text: e.text })); }
        ul.appendChild(li);
      });
      out.appendChild(ul);
    }
  }

  function checkOnly() { const m = C.parseModel(ta.value); showCheck(m); return m; }

  $('btnCheck').onclick = checkOnly;
  $('btnSaveModel').onclick = () => download('model.txt', ta.value);
  $('loadFile').onchange = ev => {
    const f = ev.target.files[0]; if (!f) return;
    const r = new FileReader();
    r.onload = () => { ta.value = String(r.result); errLines = new Set(); renderGutter(); $('checkOut').textContent = ''; setMsg($('runMsg'), 'Loaded ' + f.name + '. Press “Check model” or Run.', ''); };
    r.readAsText(f);
    ev.target.value = '';
  };

  let antimony = '';
  $('btnExport').onclick = () => {
    const m = checkOnly();
    if (!m.ok) return;
    antimony = C.exportAntimony(m);
    $('antimonyText').textContent = antimony;
    $('antimonyPanel').hidden = false;
    download('model.ant', antimony);
  };
  $('btnAntDownload').onclick = () => download('model.ant', antimony);
  $('btnAntCopy').onclick = () => { if (navigator.clipboard) navigator.clipboard.writeText(antimony); };

  /* ---------------- ensemble settings ---------------- */
  const nRuns = $('nRuns'), nSlider = $('nRunsSlider'), dtInput = $('gridDt'), gSlider = $('gridPoints');
  nSlider.oninput = () => { nRuns.value = nSlider.value; };
  nRuns.oninput = () => { nSlider.value = Math.min(1000, Math.max(2, Number(nRuns.value) || 2)); };
  function endTime() { const t = Number($('endTime').value); return t > 0 && isFinite(t) ? t : null; }
  function autoDt() { const t = endTime(); return t ? t / Number(gSlider.value) : null; }
  function refreshGridLabel() {
    const t = endTime(); if (!t) { $('gridPointsLabel').textContent = ''; return; }
    const dt = Number(dtInput.value) > 0 ? Number(dtInput.value) : autoDt();
    dtInput.placeholder = 'auto = ' + fmtNum(autoDt() || 0);
    $('gridPointsLabel').textContent = '≈ ' + (Math.floor(t / dt + 1e-9) + 1) + ' grid points';
  }
  gSlider.oninput = () => { const t = endTime(); if (t) dtInput.value = fmtNum(t / Number(gSlider.value)); refreshGridLabel(); };
  dtInput.oninput = () => { const t = endTime(), dt = Number(dtInput.value); if (t && dt > 0) gSlider.value = Math.min(1000, Math.max(10, Math.round(t / dt))); refreshGridLabel(); };
  $('endTime').oninput = () => { if (!dtInput.value) refreshGridLabel(); else refreshGridLabel(); };
  refreshGridLabel();

  /* ---------------- preparing a run ---------------- */
  function prepare(msgNode) {
    const model = checkOnly();
    if (!model.ok) { setMsg(msgNode, 'Fix the model errors first: a model with errors is never run.', 'bad'); return null; }
    const tEnd = endTime();
    if (!tEnd) { setMsg(msgNode, 'The end time must be a number greater than 0.', 'bad'); return null; }
    const sd = C.parseSeed($('seedInput').value);
    if (!sd.ok) { setMsg(msgNode, sd.error, 'bad'); return null; }
    const seed = sd.value === null ? C.randomSeed() : sd.value;
    return { model, cm: C.compileModel(model), tEnd, seed };
  }

  function setBusy(b) {
    state.busy = b;
    ['btnRun', 'btnRunEns', 'btnV1', 'btnV3', 'btnV3Show'].forEach(id => { $(id).disabled = b; });
    $('btnCancel').hidden = !b;
  }
  $('btnCancel').onclick = () => { state.cancel = true; };
  $('btnClearSeed').onclick = () => { $('seedInput').value = ''; };

  function afterRun(kind, p, extra) {
    $('seedInput').value = String(p.seed);
    state.lastRun = { kind, seed: p.seed, settings: Object.assign({ modelText: ta.value, endTime: p.tEnd }, extra || {}) };
    $('saveSeedText').textContent = 'Seed used: ' + p.seed;
    $('btnSaveSeed').textContent = 'Save seed'; $('btnSaveSeed').disabled = false;
    $('saveSeedRow').hidden = false;
  }

  /* ---------------- single run ---------------- */
  $('btnRun').onclick = async () => {
    const msg = $('runMsg'); setMsg(msg, '', '');
    const p = prepare(msg); if (!p) return;
    setBusy(true);
    try {
      const runner = new C.SingleRunner(p.cm, p.seed, p.tEnd);
      const ok = await drive(runner, $('progress'), $('progressText'));
      if (!ok) { setMsg(msg, 'Run cancelled.', 'warn'); return; }
      const log = runner.log;
      const oldSingle = state.single;
      state.single = {
        names: p.cm.names, boundary: p.cm.boundary, seed: p.seed, tEnd: p.tEnd, date: C.dateStamp(),
        t: log.t.subarray(0, log.n), cols: p.cm.names.map((_, s) => log.column(s)), log, events: runner.sim.events
      };
      attachCsv(state.single, 'single', oldSingle, { modelText: ta.value, endTime: p.tEnd, seed: p.seed });
      afterRun('single', p);
      $('btnCsv').disabled = false;
      setMode('single'); state.csvHeadIdx = 0;
      renderPlot(); renderCsv();
      setMsg(msg, runner.truncated ? 'Stopped early: this run reached the limit of 2,000,000 events at t = ' + fmtNum(runner.sim.t) + '. Shorten the end time or use an ensemble.' : 'Done: ' + runner.sim.events + ' reactions fired.', runner.truncated ? 'warn' : 'ok');
    } catch (e) { setMsg(msg, 'Error: ' + e.message, 'bad'); }
    finally { setBusy(false); }
  };

  /* ---------------- ensemble ---------------- */
  $('btnRunEns').onclick = async () => {
    const msg = $('runMsg'); setMsg(msg, '', '');
    const p = prepare(msg); if (!p) return;
    const N = Math.floor(Number(nRuns.value));
    if (!(N >= 2)) { setMsg(msg, 'The number of runs must be a whole number, 2 or more.', 'bad'); return; }
    const dt = Number(dtInput.value) > 0 ? Number(dtInput.value) : autoDt();
    let grid;
    try { grid = C.makeGrid(p.tEnd, dt); } catch (e) { setMsg(msg, e.message, 'bad'); return; }
    setBusy(true);
    try {
      const runner = new C.EnsembleRunner(p.cm, { N, grid, seed: p.seed, tEnd: p.tEnd, keepRuns: 20 });
      const ok = await drive(runner, $('progress'), $('progressText'));
      if (!ok) { setMsg(msg, 'Ensemble cancelled after ' + runner.i + ' of ' + N + ' runs; nothing was plotted.', 'warn'); return; }
      const oldEns = state.ens;
      state.ens = { res: runner.result(), boundary: p.cm.boundary, seed: p.seed, tEnd: p.tEnd, date: C.dateStamp(), N, dt };
      attachCsv(state.ens, 'ensemble', oldEns, { modelText: ta.value, endTime: p.tEnd, seed: p.seed, N, dt });
      afterRun('ensemble', p, { N, gridSpacing: dt });
      $('btnEnsCsv').disabled = false;
      setMode('ensemble'); state.csvHeadIdx = 0;
      renderPlot(); renderCsv();
      setMsg(msg, 'Done: ' + N + ' runs on ' + grid.length + ' grid points.', 'ok');
    } catch (e) { setMsg(msg, 'Error: ' + e.message, 'bad'); }
    finally { setBusy(false); }
  };

  /* ---------------- plotting ---------------- */
  function mode() { return document.querySelector('input[name=plotMode]:checked').value; }
  function currentNames() { const s = mode() === 'single' ? state.single : state.ens; return s ? (s.names || s.res.names) : []; }
  function buildToggles() {
    const box = $('speciesToggles'); box.innerHTML = '';
    const src = mode() === 'single' ? state.single : state.ens;
    if (!src) return;
    const names = currentNames(), bnd = src.boundary;
    names.forEach((n, i) => {
      const id = 'sp_' + i;
      const cb = el('input', { type: 'checkbox', id });
      cb.checked = !state.hidden.has(n) && !(bnd[i] && !state.seenBoundary.has(n));
      if (bnd[i]) state.seenBoundary.add(n);
      cb.onchange = () => { if (cb.checked) state.hidden.delete(n); else state.hidden.add(n); renderPlot(true); };
      const lab = el('label', { for: id }, [el('span', { class: 'swatch', style: 'background:' + PALETTE[i % PALETTE.length] }), cb, document.createTextNode(n + (bnd[i] ? ' ($ boundary)' : ''))]);
      box.appendChild(lab);
    });
  }
  state.seenBoundary = new Set();

  function visible(i, names, bnd) {
    const cb = $('sp_' + i);
    return cb ? cb.checked : !bnd[i];
  }

  function renderPlot(keepView) {
    const m = mode(), src = m === 'single' ? state.single : state.ens;
    if (!src) { plot.setData(null); $('speciesToggles').innerHTML = ''; return; }
    if (!keepView) buildToggles();
    const names = currentNames(), bnd = src.boundary, series = [];
    if (m === 'single') {
      names.forEach((n, i) => {
        if (!visible(i, names, bnd)) return;
        series.push({ name: n, color: PALETTE[i % PALETTE.length], x: src.t, y: src.cols[i] });
      });
      plot.setData({ title: 'Single run (seed ' + src.seed + ')', xLabel: 'time', yLabel: 'molecules', series }, keepView);
      $('plotInfo').textContent = 'Step plot of every reaction event. Drag a box to zoom, scroll to zoom, double-click to reset.';
    } else {
      const res = src.res, G = res.G;
      if ($('chkOverlay').checked) {
        names.forEach((n, i) => {
          if (!visible(i, names, bnd)) return;
          res.runs.forEach(r => series.push({ color: PALETTE[i % PALETTE.length], x: res.times, y: r.subarray(i * G, (i + 1) * G), width: 1, alpha: 0.25, legend: false }));
        });
      }
      names.forEach((n, i) => {
        if (!visible(i, names, bnd)) return;
        const mean = res.mean.subarray(i * G, (i + 1) * G), sd = res.sd.subarray(i * G, (i + 1) * G);
        const lo = new Float64Array(G), hi = new Float64Array(G);
        for (let g = 0; g < G; g++) { lo[g] = Math.max(0, mean[g] - sd[g]); hi[g] = mean[g] + sd[g]; }
        series.push({ name: n + ' mean ±1 SD', color: PALETTE[i % PALETTE.length], x: res.times, y: mean, lo, hi, width: 2 });
      });
      plot.setData({ title: 'Ensemble of ' + res.n + ' runs (seed ' + src.seed + ')', xLabel: 'time', yLabel: 'molecules', series }, keepView);
      $('plotInfo').textContent = 'Mean (line) with a shaded ±1 SD band, on a grid of ' + G + ' time points. Standard deviation uses N−1.';
    }
  }
  function setMode(m) { document.querySelectorAll('input[name=plotMode],input[name=v3Mode]').forEach(r => { r.checked = r.value === m; }); }
  document.querySelectorAll('input[name=plotMode],input[name=v3Mode]').forEach(r => {
    r.onchange = () => { setMode(r.value); renderPlot(); renderCsv(); if (state.v3live && !state.busy) showV3Live(); };
  });
  $('chkOverlay').onchange = () => renderPlot(true);
  $('btnResetZoom').onclick = () => plot.resetView();
  $('btnPng').onclick = () => plot.toBlob(b => { if (!b) return; const a = el('a', { href: URL.createObjectURL(b), download: 'plot.png' }); document.body.appendChild(a); a.click(); a.remove(); });
  $('btnCsv').onclick = () => { const s = state.single; if (s) download('gillespie_run_seed' + s.seed + '_' + s.date + '.csv', C.singleRunCSV(s.names, s.log), 'text/csv'); };
  $('btnEnsCsv').onclick = () => { const s = state.ens; if (s) download('gillespie_ensemble_seed' + s.seed + '_' + s.date + '.csv', C.ensembleCSV(s.res), 'text/csv'); };

  /* ---------------- CSV preview: the file the Download buttons would save ---------------- */
  const CSV_HEADS = [200, 1000, 5000, 25000];
  function csvSourceOf(src, m) { return m === 'single' ? C.singleRunSource(src.names, src.log) : C.ensembleSource(src.res); }

  // Called when a run finishes: remember the file's size, checksum and first lines, and what the
  // previous file of this kind looked like, so the page can say whether anything changed.
  function attachCsv(src, m, old, inputs) {
    const source = csvSourceOf(src, m);
    const first = C.csvPreview(source, 300, 0).lines.filter(l => !l.gap).map(l => l.text);
    src.csv = { nRows: source.nRows, hash: C.csvHash(source), lines: first };
    src.prev = old && old.csv ? { seed: old.seed, nRows: old.csv.nRows, hash: old.csv.hash, lines: old.csv.lines } : null;
    src.inputs = inputs;
  }

  // draws numbered CSV lines into box; differs(line) -> true highlights it
  function csvLinesInto(box, pv, differs) {
    box.textContent = '';
    const inner = el('div', { class: 'csvin' });
    for (const l of pv.lines) {
      if (l.gap) { inner.appendChild(el('div', { class: 'csvgap', text: '… ' + l.gap.toLocaleString() + ' more rows, all in the downloaded file …' })); continue; }
      inner.appendChild(el('div', { class: 'csvline' + (differs(l) ? ' diff' : '') }, [el('span', { class: 'no', text: String(l.no) }), el('span', { class: 'tx', text: l.text })]));
    }
    box.appendChild(inner);
  }

  function renderCsv() {
    if ($('csvPreview').hidden) return;                        // only drawn while "Show CSV below plot" is ticked
    const m = mode(), src = m === 'single' ? state.single : state.ens;
    const info = $('csvInfo'), cmp = $('csvCompare'), box = $('csvBox'), more = $('btnCsvMore');
    const kind = m === 'single' ? 'single run' : 'ensemble';
    $('csvHeading').textContent = m === 'single' ? 'CSV file: single run' : 'CSV file: ensemble (mean and SD)';
    if (!src) {
      box.textContent = ''; more.hidden = true;
      setMsg(info, 'Nothing to show yet. Press ' + (m === 'single' ? 'Run' : 'Run ensemble') + ' and the file appears here.', '');
      setMsg(cmp, '', ''); setMsg($('csvStale'), '', '');
      return;
    }
    const head = CSV_HEADS[state.csvHeadIdx], pv = C.csvPreview(csvSourceOf(src, m), head, 5);
    setMsg(info, (m === 'single' ? 'Single run' : 'Ensemble of ' + src.N + ' runs') + ' · seed ' + src.seed + ' · end time ' + fmtNum(src.tEnd) + ' · ' + src.csv.nRows.toLocaleString() + ' data rows · checksum ' + src.csv.hash + '. This is exactly what “' + (m === 'single' ? 'Download CSV' : 'Download ensemble CSV') + '” saves.', '');
    const prev = src.prev;
    let prevLines = null;
    if (!prev) setMsg(cmp, 'No earlier ' + kind + ' to compare with yet. Change the seed and run again to see what changes.', '');
    else if (prev.hash === src.csv.hash && prev.nRows === src.csv.nRows) setMsg(cmp, '✓ Identical to the previous ' + kind + ' (seed ' + prev.seed + '): same checksum, nothing differs.', 'ok');
    else { prevLines = prev.lines; setMsg(cmp, 'Different from the previous ' + kind + ' (seed ' + prev.seed + ', checksum ' + prev.hash + ', ' + prev.nRows.toLocaleString() + ' rows). Changed lines are highlighted (the first ' + prev.lines.length + ' lines are compared).', 'warn'); }
    csvLinesInto(box, pv, l => !!prevLines && l.no - 1 < prevLines.length && prevLines[l.no - 1] !== l.text);
    more.hidden = pv.omitted === 0 || state.csvHeadIdx >= CSV_HEADS.length - 1;
    updateCsvStale();
  }
  $('chkCsv').onchange = () => { $('csvPreview').hidden = !$('chkCsv').checked; renderCsv(); };
  $('btnCsvMore').onclick = () => { state.csvHeadIdx = Math.min(CSV_HEADS.length - 1, state.csvHeadIdx + 1); renderCsv(); };

  // say so when the inputs no longer match the file on screen
  function updateCsvStale() {
    const m = mode(), src = m === 'single' ? state.single : state.ens, node = $('csvStale');
    if (!src || !src.inputs) { setMsg(node, '', ''); return; }
    const i = src.inputs, changed = [];
    if (ta.value !== i.modelText) changed.push('the model');
    if (Number($('endTime').value) !== i.endTime) changed.push('the end time');
    const sd = C.parseSeed($('seedInput').value);
    if (!sd.ok) changed.push('the seed (not a valid number)');
    else if (sd.value === null) changed.push('the seed (now blank, so the next run uses a random one)');
    else if (sd.value !== i.seed) changed.push('the seed (' + i.seed + ' → ' + sd.value + ')');
    if (m === 'ensemble') {
      if (Math.floor(Number(nRuns.value)) !== i.N) changed.push('the number of runs');
      const dt = Number(dtInput.value) > 0 ? Number(dtInput.value) : autoDt();
      if (dt !== i.dt) changed.push('the grid spacing');
    }
    setMsg(node, changed.length ? 'Not up to date: you have changed ' + changed.join(', ') + ' since this file was made. Press ' + (m === 'single' ? 'Run' : 'Run ensemble') + ' to update it.' : '', 'warn');
  }
  ['modelText', 'endTime', 'seedInput', 'nRuns', 'nRunsSlider', 'gridDt', 'gridPoints'].forEach(id => $(id).addEventListener('input', updateCsvStale));
  renderCsv();

  /* ---------------- two CSV files side by side (V3) ---------------- */
  function lineOf(src, no) { return no === 1 ? src.header : (no - 2 < src.nRows ? src.row(no - 2) : undefined); }

  function csvCompareView(ev) {
    const sa = C.textSource(ev.a.text), sb = C.textSource(ev.b.text), maxRows = Math.min(5000, Math.max(sa.nRows, sb.nRows));
    let head = Math.min(Math.max(40, (ev.cmp.firstDiffLine || 0) + 15), 400);
    const wrap = el('div'), grid = el('div', { class: 'csvcmp' });
    const mk = f => {
      const col = el('div', null, [el('div', { class: 'csvtitle', text: String(f.label).includes(String(f.seed)) ? f.label : f.label + ' (seed ' + f.seed + ')' })]);
      const box = el('div', { class: 'csvbox small', tabindex: '0', 'aria-label': 'CSV text: ' + f.label });
      col.appendChild(box); grid.appendChild(col); return box;
    };
    const boxA = mk(ev.a), boxB = mk(ev.b);
    const link = (x, y) => x.addEventListener('scroll', () => { if (y.scrollTop !== x.scrollTop) y.scrollTop = x.scrollTop; if (y.scrollLeft !== x.scrollLeft) y.scrollLeft = x.scrollLeft; });
    link(boxA, boxB); link(boxB, boxA);
    const note = el('p', { class: 'hint' }), more = el('button', { class: 'btn', type: 'button', text: 'Show more lines' });
    wrap.appendChild(grid); wrap.appendChild(note); wrap.appendChild(more);
    function draw() {
      csvLinesInto(boxA, C.csvPreview(sa, head, 3), l => lineOf(sb, l.no) !== l.text);
      csvLinesInto(boxB, C.csvPreview(sb, head, 3), l => lineOf(sa, l.no) !== l.text);
      note.textContent = ev.cmp.identical
        ? 'Every line is identical. Showing the first ' + head + ' data rows of each file.'
        : 'Lines that differ between the two files are highlighted. Showing the first ' + head + ' data rows; ' + ev.cmp.diffLines + ' of ' + ev.cmp.totalLines + ' lines differ in total.';
      more.hidden = head >= maxRows;
    }
    more.onclick = () => { head = Math.min(maxRows, head * 4); draw(); };
    draw();
    return wrap;
  }

  function csvDetails(ev, open) {
    const d = el('details', null, [el('summary', { text: 'Show the two CSV files side by side' })]);
    let built = false;
    const build = () => { if (!built) { built = true; d.appendChild(csvCompareView(ev)); } };
    d.addEventListener('toggle', () => { if (d.open) build(); });
    if (open) { d.open = true; build(); }
    return d;
  }

  /* ---------------- V3: try two seeds yourself ---------------- */
  async function showV3Live() {
    const out = $('v3Live'); out.textContent = '';
    const bad = t => out.appendChild(el('div', { class: 'msg bad', text: t }));
    const model = checkOnly();
    if (!model.ok) { bad('The model has errors (see the Model box on the main page); fix them first.'); return; }
    const tEnd = endTime();
    if (!tEnd) { bad('Set a valid end time in the Run panel first.'); return; }
    const pa = C.parseSeed($('v3SeedA').value), pb = C.parseSeed($('v3SeedB').value);
    if (!pa.ok) { bad('Seed A: ' + pa.error); return; }
    if (!pb.ok) { bad('Seed B: ' + pb.error); return; }
    const mainSeed = C.parseSeed($('seedInput').value);
    const seedA = pa.value !== null ? pa.value : (mainSeed.ok && mainSeed.value !== null ? mainSeed.value : C.randomSeed());
    const seedB = pb.value !== null ? pb.value : ((seedA + 1) >>> 0);
    $('v3SeedA').value = String(seedA); $('v3SeedB').value = String(seedB);
    const m = mode(), cm = C.compileModel(model);
    let N = 0, dt = 0, grid = null;
    if (m === 'ensemble') {
      N = Math.floor(Number(nRuns.value));
      if (!(N >= 2)) { bad('The number of runs (Ensemble panel) must be a whole number, 2 or more.'); return; }
      dt = Number(dtInput.value) > 0 ? Number(dtInput.value) : autoDt();
      try { grid = C.makeGrid(tEnd, dt); } catch (e) { bad(e.message); return; }
    }
    setBusy(true); await tick();
    try {
      const textA = m === 'single' ? C.csvSingle(cm, seedA, tEnd) : C.csvEnsemble(cm, seedA, tEnd, N, grid);
      await tick();
      const textB = m === 'single' ? C.csvSingle(cm, seedB, tEnd) : C.csvEnsemble(cm, seedB, tEnd, N, grid);
      const ev = C.makeComparison(m, 'Seed A', seedA, textA, 'Seed B', seedB, textB);
      out.appendChild(el('p', { class: 'hint', text: (m === 'single' ? 'Single run' : 'Ensemble of ' + N + ' runs, grid spacing ' + fmtNum(dt)) + ', end time ' + fmtNum(tEnd) + ', model as on the main page.' }));
      out.appendChild(renderPair(ev, { csvOpen: true }));
      state.v3live = true;
    } catch (e) { bad('Error: ' + e.message); }
    finally { setBusy(false); }
  }
  $('btnV3Show').onclick = showV3Live;

  /* ---------------- saved seeds ---------------- */
  $('btnSaveSeed').onclick = () => {
    if (!state.lastRun) return;
    store.add(JSON.parse(JSON.stringify(state.lastRun)));
    $('btnSaveSeed').textContent = 'Saved ✓'; $('btnSaveSeed').disabled = true;
    renderSeeds();
  };
  function renderSeeds() {
    const list = $('seedList'); list.innerHTML = '';
    const items = store.list();
    $('seedsEmpty').hidden = items.length > 0;
    items.forEach(e => {
      const s = e.settings || {};
      const when = new Date(e.savedAt).toLocaleString();
      const detail = (e.kind === 'ensemble' ? 'Ensemble' : 'Single run') + ' · end time ' + s.endTime + (e.kind === 'ensemble' ? ' · N = ' + s.N + ' · grid ' + fmtNum(s.gridSpacing) : '');
      const btn = el('button', { class: 'entry', type: 'button', title: 'Restore these settings' }, [document.createTextNode('Seed ' + e.seed), el('small', { text: when + ' · ' + detail })]);
      btn.onclick = () => {
        ta.value = s.modelText || ta.value; errLines = new Set(); renderGutter();
        $('endTime').value = s.endTime; $('seedInput').value = String(e.seed);
        if (e.kind === 'ensemble') { nRuns.value = s.N; nSlider.value = Math.min(1000, s.N); dtInput.value = fmtNum(s.gridSpacing); dtInput.oninput(); }
        refreshGridLabel();
        setMsg($('runMsg'), 'Restored the settings for seed ' + e.seed + '. Press ' + (e.kind === 'ensemble' ? '“Run ensemble”' : '“Run”') + ' to reproduce it exactly.', 'ok');
      };
      const del = el('button', { class: 'btn', type: 'button', title: 'Delete this saved seed', 'aria-label': 'Delete saved seed', text: '✕' });
      del.onclick = () => { store.remove(e.id); renderSeeds(); };
      list.appendChild(el('li', null, [btn, del]));
    });
  }
  renderSeeds();

  /* ---------------- validation panel: opens on this page when the button is clicked ---------------- */
  $('btnToggleVal').onclick = () => {
    const open = $('viewVal').hidden;
    $('viewVal').hidden = !open;
    $('layout').classList.toggle('val-open', open);          // side panel on wide screens, below the plot on narrow ones
    $('btnToggleVal').textContent = open ? 'Hide validation' : 'Show validation';
    $('btnToggleVal').setAttribute('aria-expanded', String(open));
    if (open && window.innerWidth < 1100) $('viewVal').scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  /* ---------------- validation ---------------- */
  function badge(status) { return el('span', { class: 'badge ' + (status === 'N/A' || status === 'n/a' ? 'NA' : status), text: status }); }

  $('btnV2Example').onclick = () => {
    ta.value = SECTION2_MODEL; errLines = new Set(); renderGutter();
    $('endTime').value = 100; $('v2Runs').value = 500; refreshGridLabel();
    $('checkOut').textContent = '';
    if ($('v2Typed').open) v2BuildTyped();
    setMsg($('v2Out'), 'Section 2 example model loaded into the model box (end time 100, 500 runs). Download run_tellurium.py, run it, then compare below.', 'ok');
  };
  $('btnV1Example').onclick = () => { ta.value = BD_MODEL; errLines = new Set(); renderGutter(); $('endTime').value = 100; $('v1End').value = 100; refreshGridLabel(); $('checkOut').textContent = ''; $('v1Out').textContent = 'Birth–death example loaded into the model box.'; };

  $('btnV1').onclick = async () => {
    const out = $('v1Out'); out.textContent = '';
    const model = checkOnly();
    if (!model.ok) { out.appendChild(el('div', { class: 'msg bad', text: 'The model has errors (see the Model box on the main page); fix them first.' })); return; }
    const tEnd = Number($('v1End').value);
    if (!(tEnd > 0)) { out.appendChild(el('div', { class: 'msg bad', text: 'The end time must be greater than 0.' })); return; }
    const cm = C.compileModel(model), seed = C.randomSeed();
    setBusy(true);
    try {
      const runner = new C.EnsembleRunner(cm, { N: 1000, grid: new Float64Array(0), seed, tEnd, keepFinals: true });
      const ok = await drive(runner, $('v1Prog'));
      if (!ok) { out.textContent = 'Cancelled.'; return; }
      const v = C.v1Stats(cm, runner.finals);
      out.appendChild(el('p', null, [document.createTextNode('Overall: '), badge(v.overall), document.createTextNode('  (1000 runs, end time ' + tEnd + ', seed ' + seed + ')')]));
      const tbl = el('table', { class: 'res' });
      tbl.appendChild(el('tr', null, ['Species', 'Mean', 'Variance', 'Variance ÷ mean', 'Spread check'].map(h => el('th', { text: h }))));
      v.rows.forEach(r => {
        const tr = el('tr');
        [r.species, fmtNum(r.mean), fmtNum(r.variance), isNaN(r.ratio) ? 'n/a (mean 0)' : fmtNum(r.ratio)].forEach(x => tr.appendChild(el('td', { text: x })));
        const td = el('td'); td.appendChild(badge(r.status)); tr.appendChild(td); tbl.appendChild(tr);
      });
      const wrap = el('div', { class: 'tblwrap' }); wrap.appendChild(tbl); out.appendChild(wrap);
      out.appendChild(el('p', { class: 'hint', text: 'Spread check: PASS if variance ÷ mean is within 10% of 1.' }));
      if (v.overall === 'N/A') out.appendChild(el('p', { class: 'hint', text: 'Every species ended at 0, so the variance ÷ mean ratio is undefined. V1 is meaningful for models with a non-zero steady state, such as the birth–death example.' }));
      const figs = el('div', { class: 'figs' }); out.appendChild(figs);
      v.rows.forEach(r => {
        const c = el('canvas'); figs.appendChild(c);
        const pe = isNaN(r.ratio) ? null : C.poissonExpected(r.hist.edges, r.mean, v.n);
        drawHistogram(c, r.hist, r.species + ': final values', r.mean, pe);
      });
      out.appendChild(el('p', { class: 'hint', text: 'Orange dots and line: the counts a Poisson distribution with the same mean predicts for each bar. When variance ÷ mean is close to 1 the bars follow the orange line.' }));
    } catch (e) { out.textContent = 'Error: ' + e.message; }
    finally { setBusy(false); }
  };

  function v2Prepare() {
    const out = $('v2Out');
    const model = checkOnly();
    if (!model.ok) { setMsg(out, 'The model has errors (see the Model box on the main page); fix them first.', 'bad'); return null; }
    const tEnd = endTime();
    if (!tEnd) { setMsg(out, 'Set a valid end time in the Run panel first.', 'bad'); return null; }
    const dt = Number(dtInput.value) > 0 ? Number(dtInput.value) : autoDt();
    const runs = Math.floor(Number($('v2Runs').value));
    if (!(runs >= 2)) { setMsg(out, 'Runs must be 2 or more.', 'bad'); return null; }
    return { model, tEnd, dt, runs };
  }
  $('btnV2Ant').onclick = () => {
    const p = v2Prepare(); if (!p) return;
    download('model.ant', C.exportAntimony(p.model));
    setMsg($('v2Out'), 'Downloaded model.ant.', 'ok');
  };
  $('btnV2Py').onclick = () => {
    const p = v2Prepare(); if (!p) return;
    download('run_tellurium.py', C.telluriumScript({ tEnd: p.tEnd, dt: p.dt, runs: p.runs, antimony: C.exportAntimony(p.model) }), 'text/x-python');
    setMsg($('v2Out'), 'Downloaded run_tellurium.py with end time ' + fmtNum(p.tEnd) + ', step ' + fmtNum(p.dt) + ', ' + p.runs + ' runs, with your model written inside it. Run it on its own; use the same settings for the ensemble here.', 'ok');
  };

  /* ---------------- V2: compare the platform with Tellurium ---------------- */
  const v2Typed = {};                                         // species name -> {mean, sd} as typed, kept between rebuilds
  function v2SpeciesNames() { const m = C.parseModel(ta.value); return m.ok ? m.species.filter(s => !s.boundary).map(s => s.name) : []; }
  function v2BuildTyped() {
    const tbl = $('v2TypedTable'); tbl.textContent = '';
    const names = v2SpeciesNames();
    if (!names.length) { tbl.appendChild(el('tr', null, [el('td', { text: 'Fix the model errors first (see the Model box on the main page).' })])); return; }
    tbl.appendChild(el('tr', null, ['Species', 'Tellurium mean', 'Tellurium SD'].map(h => el('th', { text: h }))));
    names.forEach(n => {
      const cell = key => {
        const i = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', 'aria-label': n + ' ' + key });
        i.value = (v2Typed[n] && v2Typed[n][key]) || '';
        i.addEventListener('input', () => { (v2Typed[n] = v2Typed[n] || {})[key] = i.value; });
        return el('td', null, [i]);
      };
      tbl.appendChild(el('tr', null, [el('td', { text: n }), cell('mean'), cell('sd')]));
    });
  }
  $('v2Typed').addEventListener('toggle', () => { if ($('v2Typed').open) v2BuildTyped(); });
  let v2Timer = null;
  ta.addEventListener('input', () => { clearTimeout(v2Timer); v2Timer = setTimeout(() => { if ($('v2Typed').open) v2BuildTyped(); }, 400); });

  const zText = z => (typeof z !== 'number' || Number.isNaN(z) ? '–' : (isFinite(z) ? z.toFixed(2) : '∞'));

  // run the platform with the script's settings, then compare. `makeOther(platformStats, p)` returns the Tellurium side.
  async function v2Compare(makeOther) {
    const out = $('v2Compare'); out.textContent = '';
    const p = v2Prepare(); if (!p) return;
    setBusy(true);
    try {
      const cm = C.compileModel(p.model), sd = C.parseSeed($('seedInput').value);
      const seed = sd.ok && sd.value !== null ? sd.value : C.randomSeed();
      const runner = new C.EnsembleRunner(cm, { N: p.runs, grid: C.makeGrid(p.tEnd, p.dt), seed, tEnd: p.tEnd });
      if (!(await drive(runner, $('v2Prog')))) { out.textContent = 'Cancelled.'; return; }
      const plat = C.ensembleStats(runner.result(), cm.boundary);
      const other = makeOther(plat, p);
      if (!other) return;                                     // makeOther has already said what is wrong
      renderV2(out, C.compareEnsembles(plat, other), { seed, p, plat, other });
    } catch (e) { out.appendChild(el('div', { class: 'msg bad', text: 'Error: ' + e.message })); }
    finally { setBusy(false); }
  }

  function renderV2(out, r, info) {
    if (!r.ok) { out.appendChild(el('div', { class: 'msg bad', text: r.error })); return; }
    if (typeof r.expectedBeyond3 !== 'number') {     // app.js and core.js are from different versions
      out.appendChild(el('div', { class: 'msg bad', text: 'core.js is out of date: upload the latest core.js together with app.js, then reload the page (Ctrl+Shift+R).' }));
      return;
    }
    const { seed, p, other } = info, typedOnly = r.times.length === 1;
    out.appendChild(el('p', null, [document.createTextNode('Result: '), badge(r.pass ? 'PASS' : 'FAIL'), document.createTextNode(r.pass
      ? '  The platform agrees with Tellurium within sampling noise.'
      : '  The platform and Tellurium differ by more than sampling noise.')]));
    const w = r.worst;
    out.appendChild(el('p', { class: 'hint', text: 'Every difference is measured in standard errors (z). Pass rule (our specification): almost all |z| below 3, with no consistent drift. For each species: the number of separate stretches with |z| above 3 must be no more than chance alone would give, and no more than 10% of its comparisons may be above 3. Here ' + r.nBeyond3 + ' of ' + r.nComparisons + ' comparisons are above 3 (about ' + r.expectedBeyond3.toFixed(1) + ' expected by chance); the largest |z| is ' + zText(w.z) + (w.species ? ' (' + w.species + ', ' + w.kind + ', at t = ' + fmtNum(w.time) + ')' : '') + '.' }));
    out.appendChild(el('p', { class: 'hint', text: 'Platform: ' + r.nA + ' runs, seed ' + seed + ', end time ' + fmtNum(p.tEnd) + ', grid spacing ' + fmtNum(p.dt) + '. Tellurium: ' + r.nB + ' runs (the “Runs” number). ' + (typedOnly ? 'Compared at the end time only.' : 'Compared at ' + r.times.length + ' of the platform’s ' + r.nTimesPlatform + ' time points.') }));
    if (!typedOnly && r.times.length < r.nTimesPlatform) out.appendChild(el('div', { class: 'msg warn', text: 'Only ' + r.times.length + ' of the platform’s ' + r.nTimesPlatform + ' time points are in the Tellurium file (it has ' + r.nTimesOther + '). Check that the end time and grid spacing in the script match the main page.' }));
    if (r.missingInOther.length) out.appendChild(el('div', { class: 'msg warn', text: 'Not in the Tellurium side, so not compared: ' + r.missingInOther.join(', ') + '.' }));
    if (r.missingInPlatform.length) out.appendChild(el('div', { class: 'msg warn', text: 'In the Tellurium file but not in the platform model, so not compared: ' + r.missingInPlatform.join(', ') + '.' }));
    const tbl = el('table', { class: 'res' });
    tbl.appendChild(el('tr', null, ['Species', 'Platform mean', 'Tellurium mean', 'z (mean)', 'Platform SD', 'Tellurium SD', 'z (SD)', '|z| above 3', 'Result'].filter(h => h !== '').map(h => el('th', { text: h }))));
    r.species.forEach(sp => {
      const L = sp.last, tr = el('tr');
      const cells = [sp.name, fmtNum(L.meanA), fmtNum(L.meanB), zText(L.zMean), fmtNum(L.sdA), fmtNum(L.sdB), zText(L.zSd)];
      cells.push(sp.beyond3 + ' of ' + sp.nComparisons + (typedOnly ? '' : ' (' + sp.excursions + ' stretch' + (sp.excursions === 1 ? '' : 'es') + ', ' + sp.allowed + ' allowed' + (sp.drift ? '; drift' : '') + ')'));
      cells.forEach(t => tr.appendChild(el('td', { text: t })));
      const td = el('td'); td.appendChild(badge(sp.pass ? 'PASS' : 'FAIL')); tr.appendChild(td); tbl.appendChild(tr);
    });
    out.appendChild(el('p', { class: 'hint', text: 'Values at t = ' + fmtNum(r.species[0].last.time) + (typedOnly ? '.' : ' (the last compared time). “|z| above 3” covers all compared times.') }));
    const wrap = el('div', { class: 'tblwrap' }); wrap.appendChild(tbl); out.appendChild(wrap);
  }

  $('v2File').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    $('v2FileName').textContent = f.name;
    const text = await f.text(); e.target.value = '';
    let parsed;
    try { parsed = C.parseEnsembleCsv(text); }
    catch (err) { const out = $('v2Compare'); out.textContent = ''; out.appendChild(el('div', { class: 'msg bad', text: 'Could not read ' + f.name + ': ' + err.message })); return; }
    v2Compare((plat, p) => Object.assign(parsed, { n: p.runs }));
  };
  $('btnV2Typed').onclick = () => {
    const out = $('v2Compare'); out.textContent = '';
    const names = v2SpeciesNames(), bad = [], species = [];
    if (!names.length) { out.appendChild(el('div', { class: 'msg bad', text: 'Fix the model errors first (see the Model box on the main page).' })); return; }
    names.forEach(n => {
      const t = v2Typed[n] || {}, ms = String(t.mean || '').trim(), ss = String(t.sd || '').trim();
      const m = Number(ms), sd = Number(ss);
      if (!ms || !isFinite(m) || m < 0) bad.push(n + ' mean');
      if (!ss || !isFinite(sd) || sd < 0) bad.push(n + ' SD');
      species.push({ name: n, mean: Float64Array.of(m), sd: Float64Array.of(sd) });
    });
    if (bad.length) { out.appendChild(el('div', { class: 'msg bad', text: 'Type a number (0 or more) for: ' + bad.join(', ') + '.' })); return; }
    v2Compare((plat, p) => ({ times: Float64Array.of(plat.times[plat.times.length - 1]), n: p.runs, species }));
  };
  v2BuildTyped();

  // Evidence for one V3 comparison: checksums, the first differing line, and the two files plotted over each other.
  function renderPair(ev, opts) {
    const c = ev.cmp, box = el('div', { class: 'pairbox' });
    const tbl = el('table', { class: 'res' });
    tbl.appendChild(el('tr', null, ['File', 'Seed', 'Data rows', 'Size (bytes)', 'Checksum'].map(h => el('th', { text: h }))));
    [[ev.a, c.rowsA, c.bytesA, c.hashA], [ev.b, c.rowsB, c.bytesB, c.hashB]].forEach(([f, rows, bytes, hash]) => {
      const tr = el('tr'); [f.label, String(f.seed), String(rows), String(bytes)].forEach(t => tr.appendChild(el('td', { text: t })));
      tr.appendChild(el('td', { class: 'mono', text: hash })); tbl.appendChild(tr);
    });
    box.appendChild(tbl);
    box.appendChild(el('p', { class: 'fact', text: c.identical
      ? 'Identical: 0 of ' + c.totalLines + ' lines differ, checksums match.'
      : 'Different: ' + c.diffLines + ' of ' + c.totalLines + ' lines differ; the first difference is on line ' + c.firstDiffLine + '.' }));
    box.appendChild(csvDetails(ev, opts && opts.csvOpen));
    if (c.bytesA + c.bytesB > 6e6) { box.appendChild(el('p', { class: 'hint', text: 'Plot skipped: the files are too large to draw here. The checksums above still show whether they match.' })); return box; }
    const canvas = el('canvas', { class: 'plot', 'aria-label': 'Overlay of the two files compared' });
    box.appendChild(canvas);
    const A = C.parseCsvText(ev.a.text), B = C.parseCsvText(ev.b.text), series = [];
    const isEns = ev.kind === 'ensemble', step = isEns ? 2 : 1, nShow = Math.min(6, Math.floor(A.cols.length / step));
    for (let i = 0; i < nShow; i++) {
      const col = PALETTE[i % PALETTE.length], j = i * step;
      const nm = isEns ? A.names[j].replace(/_mean$/, '') : A.names[j];
      const sa = { name: nm, color: col, x: A.t, y: A.cols[j], width: 5, alpha: 0.4 };
      if (isEns) { const sd = A.cols[j + 1]; sa.hi = A.cols[j].map((v, k) => v + sd[k]); sa.lo = A.cols[j].map((v, k) => Math.max(0, v - sd[k])); }
      series.push(sa);
    }
    for (let i = 0; i < nShow; i++) series.push({ color: '#111827', x: B.t, y: B.cols[i * step], width: 1.3, legend: false });
    const sp = new StepPlot(canvas);
    sp.setData({ title: isEns ? 'Ensemble means (band: ±1 SD, first file)' : 'Single runs', xLabel: 'time', yLabel: 'molecules', series });
    box.appendChild(el('p', { class: 'hint', text: c.identical
      ? 'Thick coloured line: first file. Thin black line: second file. The black line sits exactly on top of the coloured one, so the two files are the same.'
      : 'Thick coloured line: first file. Thin black line: second file. The black line departs from the coloured one, so the two files differ.' + (nShow < Math.floor(A.cols.length / step) ? ' Showing the first ' + nShow + ' species.' : '') }));
    return box;
  }

  $('btnV3').onclick = async () => {
    const out = $('v3Out'); out.textContent = '';
    const model = checkOnly();
    if (!model.ok) { out.appendChild(el('div', { class: 'msg bad', text: 'The model has errors (see the Model box on the main page); fix them first.' })); return; }
    const tEnd = endTime();
    if (!tEnd) { out.appendChild(el('div', { class: 'msg bad', text: 'Set a valid end time in the Run panel first.' })); return; }
    const cm = C.compileModel(model);
    setBusy(true);
    try {
      const checks = C.buildV3Checks(cm, { tEnd, N: 10, store });
      let allPass = true;
      const list = el('div'); out.appendChild(list);
      for (const c of checks) {
        out.firstChild.appendChild(el('div', { class: 'check', text: 'Running: ' + c.name + '…' }));
        await tick();
        const r = c.run();
        list.lastChild.remove();
        allPass = allPass && r.pass;
        const row = el('div', { class: 'check ' + (r.pass ? 'pass' : 'fail') }, [el('span', { class: 'tick', text: r.pass ? '✓' : '✗' }), document.createTextNode(c.name + ' '), el('small', { text: '— ' + r.detail })]);
        list.appendChild(row);
        if (r.pairs && r.pairs.length) {
          const d = el('details', null, [el('summary', { text: 'Show the evidence' })]);
          row.appendChild(d);
          for (const ev of r.pairs) { d.appendChild(renderPair(ev, { csvOpen: true })); await tick(); }
        }
      }
      out.insertBefore(el('p', null, [document.createTextNode('Overall: '), badge(allPass ? 'PASS' : 'FAIL')]), list);
    } catch (e) { out.textContent = 'Error: ' + e.message; }
    finally { setBusy(false); }
  };
})();
