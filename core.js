/* core.js — UI-free core of the stochastic reaction simulator.
 * Works in the browser (window.GillespieCore) and in Node (require('./core.js')).
 *
 * Contents: line-numbered parser, compiler (stoichiometry + propensities),
 * seeded RNG, Gillespie direct method, step-function gridding, ensembles,
 * CSV writers, Antimony export, seed store, and the maths behind V1/V2/V3.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.GillespieCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;
  const NUMBER = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

  /* ------------------------------------------------------------------ */
  /* Parser                                                              */
  /* ------------------------------------------------------------------ */

  function stripComment(line) {
    let i = line.indexOf('#');
    const j = line.indexOf('//');
    if (j >= 0 && (i < 0 || j < i)) i = j;
    return i >= 0 ? line.slice(0, i) : line;
  }

  // Parse one side of a reaction ("2 A + $B"). Calls bad(msg) for problems.
  function parseSide(text, bad) {
    const out = [];
    const s = text.trim();
    if (!s) return out; // blank side = noncontributing fixed species
    for (const part of s.split('+')) {
      const term = part.trim();
      if (!term) { bad('empty term (a stray "+")'); continue; }
      const m = /^(?:(\d+(?:\.\d+)?)\s*)?(\$)?\s*([A-Za-z_][A-Za-z0-9_]*)$/.exec(term);
      if (!m) { bad('cannot read "' + term + '" as a species (write e.g. A, 2 A or $A)'); continue; }
      let st = 1;
      if (m[1] !== undefined) {
        st = Number(m[1]);
        if (!Number.isInteger(st) || st < 1) {
          bad('stoichiometry "' + m[1] + '" must be a positive whole number');
          continue;
        }
      }
      const prev = out.find(o => o.name === m[3]);
      if (prev) { prev.stoich += st; prev.boundary = prev.boundary || !!m[2]; }
      else out.push({ name: m[3], stoich: st, boundary: !!m[2] });
    }
    return out;
  }

  // The explicit mass-action rate law written by the Antimony export.
  function massActionLaw(k, reactants) {
    const f = [k];
    for (const t of reactants) {
      if (t.stoich === 1) f.push(t.name);
      else f.push(t.name + '*(' + t.name + '-1)/2'); // stoich 2: X(X-1)/2
    }
    return f.join('*');
  }

  function parseModel(text) {
    const lines = String(text).split(/\r?\n/);
    const errors = [];
    const warnings = [];
    const fail = (ln, msg) => errors.push({ line: ln, text: (lines[ln - 1] || '').trim(), message: msg });
    const reactions = [];
    const assigns = new Map();
    const rxLine = new Map();
    let reactionCount = 0;

    lines.forEach((raw, i) => {
      const ln = i + 1;
      const code = stripComment(raw).trim();
      if (!code) return;

      if (/<->|<-|=>/.test(code)) {
        fail(ln, 'only one-way reactions with "->" are supported (write a reversible reaction as two lines)');
        return;
      }

      if (code.includes('->')) {
        reactionCount++;
        const arrowAt = code.indexOf('->');
        const colon = code.indexOf(':');
        let name, rest;
        if (colon >= 0 && colon < arrowAt) {
          name = code.slice(0, colon).trim();
          if (!IDENT.test(name)) { fail(ln, 'invalid reaction name "' + name + '"'); return; }
          rest = code.slice(colon + 1);
        } else {
          name = 'J' + reactionCount; // unnamed: J1, J2, ... by position among the reactions
          rest = code;
        }
        const arrow = rest.indexOf('->');
        const lhs = rest.slice(0, arrow);
        const afterArrow = rest.slice(arrow + 2);
        const semi = afterArrow.indexOf(';');
        if (semi < 0) { fail(ln, 'missing ";" and a rate constant after the products'); return; }
        const rhs = afterArrow.slice(0, semi);
        let ratePart = afterArrow.slice(semi + 1).trim().replace(/;\s*$/, '').trim();
        if (!ratePart) { fail(ln, 'no rate constant given after ";"'); return; }

        let ok = true;
        const bad = (m) => { fail(ln, m); ok = false; };
        const reactants = parseSide(lhs, bad);
        const products = parseSide(rhs, bad);
        const total = reactants.reduce((a, t) => a + t.stoich, 0);
        if (ok && total > 2) bad('at most two reactant molecules per reaction (the reactant coefficients must sum to 2 or less)');
        if (rxLine.has(name)) bad('reaction name "' + name + '" already used on line ' + rxLine.get(name));

        let rate = null;
        if (IDENT.test(ratePart)) rate = ratePart;
        else if (NUMBER.test(ratePart)) bad('the rate constant must be a name such as k1, not a number; define it below, e.g. "k1 = 0.1"');
        else {
          const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*\*/.exec(ratePart);
          if (m && massActionLaw(m[1], reactants).replace(/\s+/g, '') === ratePart.replace(/\s+/g, '')) rate = m[1];
          else bad('only mass-action rate laws are supported: give the rate constant name (e.g. "k1"), or its explicit form "' +
            (m ? massActionLaw(m[1], reactants) : 'k*A*B') + '"');
        }
        if (!ok) return;
        rxLine.set(name, ln);
        reactions.push({ name, line: ln, reactants, products, rate });
        return;
      }

      const am = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.+?)\s*;?$/.exec(code);
      if (am) {
        const [, nm, val] = am;
        if (!NUMBER.test(val)) { fail(ln, 'the value of "' + nm + '" must be a plain number, found "' + val + '"'); return; }
        if (assigns.has(nm)) { fail(ln, '"' + nm + '" is given a value twice (first on line ' + assigns.get(nm).line + ')'); return; }
        assigns.set(nm, { value: Number(val), line: ln });
        return;
      }
      fail(ln, 'cannot understand this line; expected a reaction like "J1: A + B -> C; k1" or a value like "A = 100"');
    });

    // classify names as species or rate constants
    const speciesUse = new Map();
    const paramUse = new Map();
    for (const r of reactions) {
      for (const t of r.reactants.concat(r.products)) {
        const isReactant = r.reactants.indexOf(t) >= 0;
        if (paramUse.has(t.name)) {
          fail(r.line, '"' + t.name + '" is used as a rate constant on line ' + paramUse.get(t.name) + ' and as a species here');
          continue;
        }
        const u = speciesUse.get(t.name);
        if (!u) speciesUse.set(t.name, { line: r.line, boundary: t.boundary, asReactant: isReactant });
        else { u.boundary = u.boundary || t.boundary; u.asReactant = u.asReactant || isReactant; }
      }
      if (speciesUse.has(r.rate)) {
        fail(r.line, '"' + r.rate + '" is used as a species on line ' + speciesUse.get(r.rate).line + ' and as a rate constant here');
        continue;
      }
      if (!paramUse.has(r.rate)) paramUse.set(r.rate, r.line);
    }

    for (const [nm, u] of speciesUse) {
      const a = assigns.get(nm);
      if (!a && u.boundary && !u.asReactant) {
        // a $ species that is only ever a product never enters a rate, so its amount cannot matter: use 0
        assigns.set(nm, { value: 0, line: u.line });
        warnings.push({ line: u.line, message: '$' + nm + ' is only ever a product, so its amount does not affect anything; using 0' });
      }
      else if (!a) fail(u.line, 'no initial value given for species "' + nm + '"');
      else if (!Number.isInteger(a.value) || a.value < 0) fail(a.line, 'initial value of species "' + nm + '" must be a whole number, 0 or more');
    }
    for (const [nm, ln] of paramUse) {
      const a = assigns.get(nm);
      if (!a) fail(ln, 'no value given for "' + nm + '"');
      else if (!isFinite(a.value) || a.value < 0) fail(a.line, 'rate constant "' + nm + '" must be 0 or more');
    }
    for (const [nm, a] of assigns) {
      if (!speciesUse.has(nm) && !paramUse.has(nm)) warnings.push({ line: a.line, message: '"' + nm + '" is given a value but never used in a reaction' });
    }
    if (reactions.length === 0 && errors.length === 0) errors.push({ line: null, text: '', message: 'the model has no reactions' });

    errors.sort((a, b) => (a.line === null) - (b.line === null) || a.line - b.line);

    const species = [...speciesUse].map(([name, u]) => ({
      name, boundary: u.boundary, init: assigns.has(name) ? assigns.get(name).value : NaN, line: u.line
    }));
    const params = [...paramUse].map(([name, line]) => ({ name, value: assigns.has(name) ? assigns.get(name).value : NaN, line }));
    return { ok: errors.length === 0, errors, warnings, species, params, reactions };
  }

  function summarizeModel(m) {
    const nb = m.species.filter(s => s.boundary).length;
    const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
    return m.species.length + ' species' + (nb ? ' (' + nb + ' boundary)' : '') + ', ' +
      plural(m.reactions.length, 'reaction') + ', ' + plural(m.params.length, 'rate constant');
  }

  /* ------------------------------------------------------------------ */
  /* Compiler: stoichiometry and propensities                            */
  /* ------------------------------------------------------------------ */

  // compileModel turns the parsed model into the form the Gillespie loop needs. Species are
  // numbered 0, 1, 2, ... and the state of the system is one array x of counts, x[i] for species i.
  // For every reaction it pre-computes:
  //   c          the rate constant's value
  //   rIdx, rSt  which species are reactants and how many molecules of each (1 or 2);
  //              these are all the propensity needs
  //   dIdx, dVal which species change when the reaction fires, and by how much
  //              (products minus reactants; $ boundary species are left out, so they never change)
  // Together, the dVal columns are the stoichiometry matrix S[species][reaction].
  function compileModel(model) {
    const idx = new Map(model.species.map((s, i) => [s.name, i]));     // species name -> its number
    const kval = new Map(model.params.map(p => [p.name, p.value]));    // rate constant name -> value
    const nS = model.species.length;
    const reactions = model.reactions.map(r => {
      // net change of each species when this reaction fires: -stoich for reactants, +stoich for products
      const delta = new Map();
      for (const t of r.reactants) { const i = idx.get(t.name); delta.set(i, (delta.get(i) || 0) - t.stoich); }
      for (const t of r.products) { const i = idx.get(t.name); delta.set(i, (delta.get(i) || 0) + t.stoich); }
      const dIdx = [], dVal = [];
      // keep only species that really change; a $ boundary species is skipped, so its count is constant
      for (const [i, d] of delta) if (d !== 0 && !model.species[i].boundary) { dIdx.push(i); dVal.push(d); }
      return {
        name: r.name,
        c: kval.get(r.rate),
        rIdx: r.reactants.map(t => idx.get(t.name)),
        rSt: r.reactants.map(t => t.stoich),
        dIdx: Int32Array.from(dIdx),
        dVal: Float64Array.from(dVal)
      };
    });
    // stoichiometry matrix S[species][reaction]
    const stoich = model.species.map(() => reactions.map(() => 0));
    reactions.forEach((r, j) => r.dIdx.forEach((i, k) => { stoich[i][j] = r.dVal[k]; }));
    return {
      nS,
      names: model.species.map(s => s.name),
      boundary: Uint8Array.from(model.species.map(s => (s.boundary ? 1 : 0))),
      init: Float64Array.from(model.species.map(s => s.init)),
      reactions,
      stoich
    };
  }

  // PROPENSITY of one reaction: its rate of firing in the current state x (mass action).
  //   a = c * h,  where h = the number of distinct ways to choose the reactant molecules
  //               h = product over reactants of C(X_i, s_i)   (X_i = count, s_i = stoichiometry)
  // With at most two reactant molecules this gives exactly the four cases of the assignment:
  //   -> ...        no reactants        h = 1             a = c
  //   A -> ...      one A               h = A             a = c*A
  //   A + B -> ...  one A and one B     h = A*B           a = c*A*B
  //   2 A -> ...    two A               h = A(A-1)/2      a = c*A*(A-1)/2  (pairs of distinct A molecules)
  // If there are not enough molecules (e.g. A = 1 for 2 A ->) h is 0, so the reaction cannot fire.
  function propensity(rx, x) {
    let h = 1;
    for (let j = 0; j < rx.rIdx.length; j++) {
      const X = x[rx.rIdx[j]];                                   // current count of this reactant
      // number of ways to pick the reactant molecules from the X available ("X choose s"):
      //   one molecule (s = 1):  X ways
      //   two molecules (s = 2): X(X-1)/2 ways (pairs; the /2 because picking A1 then A2 is the same pair as A2 then A1)
      h *= rx.rSt[j] === 1 ? X : X * (X - 1) / 2;
    }
    return rx.c * h;
  }

  /* ------------------------------------------------------------------ */
  /* Seeded random numbers: NumPy's SeedSequence + PCG64                 */
  /* ------------------------------------------------------------------ */
  // One user seed controls every run. SeedSequence hashes the seed together with a "spawn key"
  // (the run number) into 128 bits of starting state for a PCG64 generator, so run i gets its own
  // random stream and the streams are independent of one another. The same seed always gives the
  // same streams. These are the same algorithms NumPy uses, so run i here produces exactly the
  // numbers that
  //     np.random.Generator(np.random.PCG64(np.random.SeedSequence(seed).spawn(n)[i])).random()
  // produces in Python (checked against NumPy in test_core.js).

  const SS_INIT_A = 0x43b0d7e5, SS_MULT_A = 0x931e8875, SS_INIT_B = 0x8b51f9dd, SS_MULT_B = 0x58f38ded;
  const SS_MIX_L = 0xca01f9dd, SS_MIX_R = 0x4973f715;

  // a whole number -> little-endian 32-bit words (0 -> [0])
  function uint32Words(n) {
    if (n === 0) return [0];
    const w = [];
    while (n > 0) { const lo = n % 4294967296; w.push(lo); n = (n - lo) / 4294967296; }
    return w;
  }

  // SeedSequence: mix the entropy (the seed) and the spawn key into a pool of four 32-bit words
  function seedSequencePool(entropy, spawnKey) {
    const run = uint32Words(entropy), spawn = [];
    for (const k of spawnKey) for (const w of uint32Words(k)) spawn.push(w);
    if (spawn.length > 0) while (run.length < 4) run.push(0);   // pad so a spawn key can never collide with seed words
    const ent = run.concat(spawn);
    let hc = SS_INIT_A;
    const hashmix = v => { v = (v ^ hc) >>> 0; hc = Math.imul(hc, SS_MULT_A) >>> 0; v = Math.imul(v, hc) >>> 0; return (v ^ (v >>> 16)) >>> 0; };
    const mix = (x, y) => { const r = (Math.imul(SS_MIX_L, x) - Math.imul(SS_MIX_R, y)) >>> 0; return (r ^ (r >>> 16)) >>> 0; };
    const pool = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) pool[i] = hashmix(i < ent.length ? ent[i] : 0);
    for (let s = 0; s < 4; s++) for (let d = 0; d < 4; d++) if (s !== d) pool[d] = mix(pool[d], hashmix(pool[s]));
    for (let s = 4; s < ent.length; s++) for (let d = 0; d < 4; d++) pool[d] = mix(pool[d], hashmix(ent[s]));
    return pool;
  }

  // n 32-bit output words from the pool (what the generator is started from)
  function seedSequenceWords(pool, n) {
    let hc = SS_INIT_B;
    const out = [];
    for (let i = 0; i < n; i++) {
      let d = (pool[i % 4] ^ hc) >>> 0;
      hc = Math.imul(hc, SS_MULT_B) >>> 0;
      d = Math.imul(d, hc) >>> 0;
      out.push((d ^ (d >>> 16)) >>> 0);
    }
    return out;
  }

  // PCG64 (XSL-RR 128/64). The 128-bit state is held as eight 16-bit limbs so the multiply stays exact.
  const PCG_MULT = 0x2360ED051FC65DA44385DF649FCCF645n, MASK128 = (1n << 128n) - 1n;
  const PCG_M16 = (() => { const m = []; for (let k = 0; k < 8; k++) m.push(Number((PCG_MULT >> BigInt(16 * k)) & 0xffffn)); return m; })();

  function pcg64(words) {                    // words: 8 uint32 = four uint64, little-endian
    const u64 = k => (BigInt(words[2 * k + 1]) << 32n) | BigInt(words[2 * k]);
    const initstate = (u64(0) << 64n) | u64(1), initseq = (u64(2) << 64n) | u64(3);
    const inc = ((initseq << 1n) | 1n) & MASK128;
    let st = inc;                                                  // first step from state 0
    st = (st + initstate) & MASK128;
    st = (st * PCG_MULT + inc) & MASK128;                          // second step
    const s = new Float64Array(8), c = new Float64Array(8), t = new Float64Array(8), m = PCG_M16;
    for (let k = 0; k < 8; k++) { s[k] = Number((st >> BigInt(16 * k)) & 0xffffn); c[k] = Number((inc >> BigInt(16 * k)) & 0xffffn); }
    return function next() {
      // state = state * M + inc  (mod 2^128)
      let carry = 0;
      for (let k = 0; k < 8; k++) {
        let acc = carry + c[k];
        for (let i = 0; i <= k; i++) acc += s[i] * m[k - i];
        const q = Math.floor(acc / 65536);
        t[k] = acc - q * 65536; carry = q;
      }
      for (let k = 0; k < 8; k++) s[k] = t[k];
      // output: rotate (high 64 bits xor low 64 bits) right by the top 6 bits of the state
      let lo = (((s[1] ^ s[5]) << 16) | (s[0] ^ s[4])) >>> 0, hi = (((s[3] ^ s[7]) << 16) | (s[2] ^ s[6])) >>> 0;
      let r = s[7] >>> 10;
      if (r >= 32) { const tmp = lo; lo = hi; hi = tmp; r -= 32; }
      if (r > 0) { const nlo = ((lo >>> r) | (hi << (32 - r))) >>> 0, nhi = ((hi >>> r) | (lo << (32 - r))) >>> 0; lo = nlo; hi = nhi; }
      return (hi * 2097152 + (lo >>> 11)) / 9007199254740992;     // top 53 bits as a number in [0, 1)
    };
  }

  // The random stream for run number \`run\` (0, 1, 2, ...) of the seed. A single run uses run 0,
  // so it is identical to the first run of any ensemble with the same seed.
  function makeStreamRng(seed, run) { return pcg64(seedSequenceWords(seedSequencePool(seed, [run]), 8)); }
  // A stand-alone stream from a seed (NumPy's default_rng(seed))
  function makeRng(seed) { return pcg64(seedSequenceWords(seedSequencePool(seed, []), 8)); }

  // The generator gives u in [0, 1): u can be exactly 0 but never 1.
  // r1 = 1 - u therefore lies in (0, 1]: it is never 0, so ln(r1) is always finite
  // (ln(0) would be -infinity and give an infinite waiting time).
  const r1From = u => 1 - u;

  function randomSeed() {
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) return crypto.getRandomValues(new Uint32Array(1))[0];
    return Math.floor(Math.random() * 4294967296);
  }

  // Seed box text -> {ok, value|null (blank), error}
  function parseSeed(str) {
    const s = String(str === undefined || str === null ? '' : str).trim();
    if (s === '') return { ok: true, value: null };
    if (!/^\d+$/.test(s) || Number(s) > Number.MAX_SAFE_INTEGER) return { ok: false, error: 'The seed must be a whole number from 0 to 9007199254740991 (or left blank).' };
    return { ok: true, value: Number(s) };
  }

  /* ------------------------------------------------------------------ */
  /* Gillespie direct method                                             */
  /* ------------------------------------------------------------------ */

  // One stochastic trajectory from t = 0 to tEnd. Each call to step() fires one reaction.
  //   x        current counts (starts at the initial values)
  //   t        current time
  //   rng      the random stream (for a single run: run 0 of the seed; in an ensemble: run i)
  //   observer optional: told about every firing; the single-run log and the grid use this
  class Simulation {
    constructor(cm, seed, tEnd, rngOverride) {
      this.cm = cm;
      this.x = Float64Array.from(cm.init);
      this.t = 0;
      this.tEnd = tEnd;
      this.rng = rngOverride || makeRng(seed);
      this.a = new Float64Array(cm.reactions.length);   // propensities, re-used every step
      this.done = false;
      this.events = 0;                                    // number of reactions fired so far
      this.lastSteps = 0;
      this.observer = null;
    }

    // ONE STEP OF THE GILLESPIE DIRECT METHOD
    step() {
      if (this.done) return;
      const rxs = this.cm.reactions, a = this.a, n = rxs.length;

      // Step 1. Propensity of every reaction in the current state, and their total a0.
      let a0 = 0;
      for (let i = 0; i < n; i++) { a[i] = propensity(rxs[i], this.x); a0 += a[i]; }
      // a0 = 0: no reaction can ever fire again (e.g. everything used up), so the run is over.
      if (!(a0 > 0)) { this.done = true; return; }

      // Step 2. Draw the two random numbers (always both, in this order, so a seed always
      // produces the same sequence of draws).
      const r1 = r1From(this.rng()), r2 = this.rng();

      // Step 3. FIRST random number -> WHEN the next reaction happens.
      // The waiting time tau is exponential with rate a0: P(tau <= s) = 1 - exp(-a0 s).
      // Setting that probability to 1 - r1 and solving for s gives  tau = -ln(r1) / a0.
      const tn = this.t + (-Math.log(r1) / a0);
      // If the next reaction would happen after the end time, it never happens: stop here.
      // (The counts then stay as they are up to tEnd; the log adds a final row at tEnd.)
      if (tn > this.tEnd) { this.done = true; return; }

      // Step 4. SECOND random number -> WHICH reaction fires.
      // Lay the propensities end to end on a line of length a0 and see where r2 * a0 falls:
      // reaction j is chosen with probability a[j] / a0.
      //   choose the first j with  a[0] + ... + a[j]  >  r2 * a0
      let target = r2 * a0, acc = 0, j = 0;
      for (; j < n; j++) { acc += a[j]; if (target < acc) break; }
      // Rounding can leave target equal to the final sum; then take the last reaction that can fire.
      if (j >= n) { j = n - 1; while (j > 0 && !(a[j] > 0)) j--; }

      // Step 5. Fire reaction j: tell the grid (state just BEFORE the firing), change the counts
      // by the stoichiometry, move the clock, and record the new state.
      const obs = this.observer;
      if (obs && obs.before) obs.before(tn, this.x);
      const rx = rxs[j];
      for (let k = 0; k < rx.dIdx.length; k++) this.x[rx.dIdx[k]] += rx.dVal[k];
      this.t = tn;
      this.events++;
      if (obs && obs.after) obs.after(tn, this.x, j);
    }

    // Run up to maxSteps steps (the page calls this in chunks so it stays responsive).
    advance(maxSteps) {
      let k = 0;
      while (!this.done && k < maxSteps) { this.step(); k++; }
      this.lastSteps = k;
      return this.done;
    }
  }

  class EventLog {
    constructor(nS) { this.nS = nS; this.cap = 1024; this.n = 0; this.t = new Float64Array(this.cap); this.x = new Float64Array(this.cap * nS); }
    push(t, x) {
      if (this.n === this.cap) {
        this.cap *= 2;
        const t2 = new Float64Array(this.cap); t2.set(this.t); this.t = t2;
        const x2 = new Float64Array(this.cap * this.nS); x2.set(this.x); this.x = x2;
      }
      this.t[this.n] = t;
      this.x.set(x, this.n * this.nS);
      this.n++;
    }
    column(s) {
      const out = new Float64Array(this.n);
      for (let i = 0; i < this.n; i++) out[i] = this.x[i * this.nS + s];
      return out;
    }
  }

  // One run that records every firing, for the plot and the single-run CSV:
  // a row at t = 0, one row after each firing, and a final row at tEnd (the counts are constant
  // after the last firing, so the step function is drawn all the way to the end time).
  // It stops after maxEvents rows (2,000,000) so a very busy model cannot fill the memory.
  class SingleRunner {
    constructor(cm, seed, tEnd, opts) {
      opts = opts || {};
      this.cm = cm; this.seed = seed; this.tEnd = tEnd;
      this.maxEvents = opts.maxEvents || 2000000;
      this.sim = new Simulation(cm, seed, tEnd, opts.rng || makeStreamRng(seed, 0));   // run 0 of the seed
      this.log = new EventLog(cm.nS);
      this.log.push(0, this.sim.x);
      this.truncated = false;
      this.finished = false;
      const self = this;
      this.sim.observer = { after(t, x) { self.log.push(t, x); } };
    }
    advance(maxSteps) {
      if (this.finished) return true;
      this.sim.advance(maxSteps);
      if (!this.sim.done && this.log.n >= this.maxEvents) { this.truncated = true; this.sim.done = true; }
      if (this.sim.done) {
        this.log.push(this.truncated ? this.sim.t : this.tEnd, this.sim.x);
        this.finished = true;
      }
      return this.finished;
    }
    progress() { return this.finished ? 1 : Math.min(1, this.sim.t / this.tEnd); }
  }

  /* ------------------------------------------------------------------ */
  /* Gridding (last reaction at or before each grid time)                */
  /* ------------------------------------------------------------------ */

  // THE GRID: 0, dt, 2dt, ... and always tEnd itself as the last point (added if dt does not divide
  // tEnd, so the "final value" is never read early). The tiny 1e-9 stops rounding from losing a
  // point: 0.3 / 0.1 is 2.9999999999999996 in floating point but should count as 3.
  function makeGrid(tEnd, dt) {
    if (!(dt > 0) || !(tEnd > 0)) throw new Error('end time and grid spacing must be positive');
    const n = Math.floor(tEnd / dt + 1e-9);
    if (n > 200000) throw new Error('grid spacing is too small: that would be more than 200000 grid points');
    const g = [];
    for (let k = 0; k <= n; k++) g.push(k * dt);
    if (tEnd - g[g.length - 1] > 1e-9 * tEnd) g.push(tEnd);
    return Float64Array.from(g);
  }

  // SAMPLING A RUN ON THE GRID, while it runs.
  // The value at grid time g is the state after the LAST FIRING AT OR BEFORE g: the trajectory is
  // a step function and we read it at g; we never interpolate between firings.
  // How: just before a firing at time tn, every grid point still waiting that lies strictly before
  // tn gets the state as it is now (before the firing). A grid point exactly at tn is NOT filled
  // yet, so it gets the state after the firing ("at or before"). When the run ends, the remaining
  // grid points get the final state.
  //   out[s * G + k] = value of species s at grid point k
  class Gridder {
    constructor(grid, nS) {
      this.grid = grid; this.nS = nS; this.G = grid.length; this.idx = 0;
      this.out = new Float64Array(nS * this.G);
    }
    _fill(x) {
      for (let s = 0; s < this.nS; s++) this.out[s * this.G + this.idx] = x[s];
      this.idx++;
    }
    before(tn, xOld) { while (this.idx < this.G && this.grid[this.idx] < tn) this._fill(xOld); }
    finish(x) { while (this.idx < this.G) this._fill(x); }
  }

  // Helper for tests: events = [{t, state:[...]}] with the state AFTER the event.
  function gridTrajectory(initState, events, grid) {
    const g = new Gridder(grid, initState.length);
    let x = Float64Array.from(initState);
    for (const e of events) { g.before(e.t, x); x = Float64Array.from(e.state); }
    g.finish(x);
    return Array.from({ length: initState.length }, (_, s) => Array.from(g.out.subarray(s * g.G, (s + 1) * g.G)));
  }

  /* ------------------------------------------------------------------ */
  /* Ensembles                                                           */
  /* ------------------------------------------------------------------ */

  // ENSEMBLES: N runs, each sampled on the grid, summarised as mean and SD at every grid point.
  // Run i uses random stream i of the seed (makeStreamRng), so the whole ensemble is reproducible
  // from one seed. The runs are not stored: each run's grid values update a running mean and a
  // running sum of squared deviations (Welford's method, which is numerically stable), so memory
  // stays the size of one grid however large N is. This gives the same numbers as building the
  // N x (M+1) table and taking column means and SDs.
  //   mean_k = (1/N) sum_i x_ik
  //   SD_k   = sqrt( sum_i (x_ik - mean_k)^2 / (N - 1) )      (the sample SD: divides by N - 1)
  // keepRuns: how many gridded runs to keep for the "show individual runs" overlay.
  // keepFinals: keep every run's final counts (validation V1 uses these).
  class EnsembleRunner {
    constructor(cm, opts) {
      this.cm = cm;
      this.N = opts.N; this.grid = opts.grid || new Float64Array(0);
      this.seed = opts.seed; this.tEnd = opts.tEnd;
      this.keepRuns = opts.keepRuns || 0; this.keepFinals = !!opts.keepFinals;
      const size = cm.nS * this.grid.length;
      this.mean = new Float64Array(size);
      this.m2 = new Float64Array(size);
      this.runs = []; this.finals = [];
      this.i = 0; this.sim = null; this.gridder = null;
    }
    // add one finished run to the running mean and m2 (sum of squared deviations from the mean)
    _accumulate() {
      const out = this.gridder.out, n = this.i + 1;
      for (let k = 0; k < out.length; k++) {
        const d = out[k] - this.mean[k];          // how far this run is from the mean so far
        this.mean[k] += d / n;                    // new mean of the first n runs
        this.m2[k] += d * (out[k] - this.mean[k]);
      }
      if (this.runs.length < this.keepRuns) this.runs.push(out);
      if (this.keepFinals) this.finals.push(Float64Array.from(this.sim.x));
    }
    advance(maxSteps) {
      let budget = maxSteps;
      while (budget > 0 && this.i < this.N) {
        if (!this.sim) {
          this.sim = new Simulation(this.cm, this.seed, this.tEnd, makeStreamRng(this.seed, this.i));   // run i of the seed
          this.gridder = new Gridder(this.grid, this.cm.nS);
          this.sim.observer = this.gridder;
        }
        this.sim.advance(budget);
        budget -= Math.max(1, this.sim.lastSteps);
        if (this.sim.done) {
          this.gridder.finish(this.sim.x);
          this._accumulate();
          this.sim = null; this.i++;
        }
      }
      return this.i >= this.N;
    }
    progress() { return Math.min(1, (this.i + (this.sim ? Math.min(1, this.sim.t / this.tEnd) : 0)) / this.N); }
    // mean and SD at every grid point; SD = sqrt(m2 / (N - 1)), left at 0 if there is only one run
    result() {
      const n = this.i, sd = new Float64Array(this.m2.length);
      if (n > 1) for (let k = 0; k < sd.length; k++) sd[k] = Math.sqrt(Math.max(0, this.m2[k]) / (n - 1));
      return { names: this.cm.names, nS: this.cm.nS, times: this.grid, G: this.grid.length, mean: this.mean, sd, n, runs: this.runs, finals: this.finals };
    }
  }

  function runToEnd(runner, chunk) {
    while (!runner.advance(chunk || 100000)) { /* keep going */ }
    return runner;
  }

  /* ------------------------------------------------------------------ */
  /* CSV                                                                 */
  /* ------------------------------------------------------------------ */

  // A CSV "source": the header line, the number of data rows and a function giving data row i.
  // The Download buttons, the on-page CSV preview and the V3 checks all go through these, so what you
  // see on the page is always the same text that gets saved.
  function singleRunSource(names, log) {
    return {
      header: 'time,' + names.join(','), nRows: log.n,
      row: i => { let r = String(log.t[i]); for (let s = 0; s < log.nS; s++) r += ',' + String(log.x[i * log.nS + s]); return r; }
    };
  }
  function ensembleSource(res) {
    const head = ['time'];
    res.names.forEach(n => { head.push(n + '_mean', n + '_sd'); });
    return {
      header: head.join(','), nRows: res.G,
      row: g => { let r = String(res.times[g]); for (let s = 0; s < res.nS; s++) r += ',' + String(res.mean[s * res.G + g]) + ',' + String(res.sd[s * res.G + g]); return r; }
    };
  }
  function textSource(text) {                 // a source made from CSV text we already have
    const lines = text.split('\n'); if (lines.length && lines[lines.length - 1] === '') lines.pop();
    return { header: lines[0] || '', nRows: Math.max(0, lines.length - 1), row: i => lines[i + 1] };
  }
  function sourceToText(src) {
    const rows = [src.header];
    for (let i = 0; i < src.nRows; i++) rows.push(src.row(i));
    return rows.join('\n') + '\n';
  }
  function singleRunCSV(names, log) { return sourceToText(singleRunSource(names, log)); }
  function ensembleCSV(res) { return sourceToText(ensembleSource(res)); }

  // checksum of the whole file without building it as one big string (equals fnv1a of the file text)
  function csvHash(src) {
    let h = 0x811c9dc5;
    const add = str => { for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } };
    add(src.header); add('\n');
    for (let i = 0; i < src.nRows; i++) { add(src.row(i)); add('\n'); }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  // The first `head` data rows and the last `tail` rows, with the file's own line numbers
  // (the header is line 1). A {gap: n} entry stands for n rows that are not shown.
  function csvPreview(src, head, tail) {
    const lines = [{ no: 1, text: src.header }], n = src.nRows;
    const push = i => lines.push({ no: i + 2, text: src.row(i) });
    if (n <= head + tail) { for (let i = 0; i < n; i++) push(i); return { lines, nRows: n, omitted: 0 }; }
    for (let i = 0; i < head; i++) push(i);
    lines.push({ gap: n - head - tail });
    for (let i = n - tail; i < n; i++) push(i);
    return { lines, nRows: n, omitted: n - head - tail };
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function dateStamp(d) { d = d || new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }

  /* ------------------------------------------------------------------ */
  /* Antimony export                                                     */
  /* ------------------------------------------------------------------ */

  function fmtTerm(t, boundarySet) {
    return (t.stoich > 1 ? t.stoich + ' ' : '') + (boundarySet.has(t.name) ? '$' : '') + t.name;
  }

  function exportAntimony(model) {
    const bset = new Set(model.species.filter(s => s.boundary).map(s => s.name));
    const out = ['// Exported by the stochastic reaction simulator (mass-action rate laws written out)'];
    for (const r of model.reactions) {
      const lhs = r.reactants.map(t => fmtTerm(t, bset)).join(' + ');
      const rhs = r.products.map(t => fmtTerm(t, bset)).join(' + ');
      out.push(r.name + ': ' + lhs + ' -> ' + rhs + '; ' + massActionLaw(r.rate, r.reactants));
    }
    out.push('');
    for (const s of model.species) out.push(s.name + ' = ' + s.init);
    for (const p of model.params) out.push(p.name + ' = ' + p.value);
    return out.join('\n') + '\n';
  }

  function modelsEqual(a, b) {
    const sig = m => JSON.stringify({
      s: m.species.map(s => [s.name, s.boundary, s.init]),
      p: m.params.map(p => [p.name, p.value]),
      r: m.reactions.map(r => [r.name, r.reactants.map(t => [t.name, t.stoich]), r.products.map(t => [t.name, t.stoich]), r.rate])
    });
    return sig(a) === sig(b);
  }

  /* ------------------------------------------------------------------ */
  /* Saved seeds                                                         */
  /* ------------------------------------------------------------------ */

  function memoryStorage() {
    const d = {};
    return { getItem: k => (k in d ? d[k] : null), setItem: (k, v) => { d[k] = String(v); } };
  }

  class SeedStore {
    constructor(storage, key) { this.storage = storage; this.key = key || 'gillespie.savedSeeds'; }
    list() { try { return JSON.parse(this.storage.getItem(this.key) || '[]'); } catch (e) { return []; } }
    _save(a) { try { this.storage.setItem(this.key, JSON.stringify(a)); } catch (e) { /* storage unavailable */ } }
    add(entry) {
      const e = Object.assign({}, entry, { id: Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e6).toString(36), savedAt: new Date().toISOString() });
      const a = this.list(); a.unshift(e); this._save(a); return e;
    }
    get(id) { return this.list().find(e => e.id === id) || null; }
    remove(id) { this._save(this.list().filter(e => e.id !== id)); }
    clear() { this._save([]); }
  }

  /* ------------------------------------------------------------------ */
  /* Validation maths                                                    */
  /* ------------------------------------------------------------------ */

  function histogram(values) {
    let min = Infinity, max = -Infinity, allInt = true;
    for (const v of values) { if (v < min) min = v; if (v > max) max = v; if (!Number.isInteger(v)) allInt = false; }
    if (!values.length) return { edges: [0, 1], counts: [0] };
    if (allInt) {
      // whole-number data: every bin is a whole number of integers wide (1 when the range is small),
      // so no bin gets an extra integer and the bars are not artificially lumpy
      const n = max - min + 1, w = n <= 61 ? 1 : Math.ceil(n / 40), nb = Math.ceil(n / w);
      const counts = new Array(nb).fill(0);
      for (const v of values) counts[Math.floor((v - min) / w)]++;
      return { edges: Array.from({ length: nb + 1 }, (_, i) => min - 0.5 + i * w), counts };
    }
    if (min === max) return { edges: [min - 0.5, max + 0.5], counts: [values.length] };
    const nb = 30, w = (max - min) / nb, counts = new Array(nb).fill(0);
    for (const v of values) counts[Math.min(nb - 1, Math.floor((v - min) / w))]++;
    return { edges: Array.from({ length: nb + 1 }, (_, i) => min + i * w), counts };
  }

  // V1: mean, variance, variance/mean of final values; pass if ratio within 10% of 1.
  // Expected mean of every species at tEnd, from the mean-rate (ODE) equations dx/dt = S . a(x),
  // integrated with RK4. For a network whose reactions all have zero or one reactant molecule this is
  // EXACTLY the average of the stochastic simulation. With a two-molecule reaction it is not (the
  // average depends on the spread), so we return null and the mean check is not applied.
  function expectedMeans(cm, tEnd) {
    let cSum = 0;
    for (const r of cm.reactions) {
      let n = 0; for (const st of r.rSt) n += st;
      if (n > 1) return null;
      cSum += r.c;
    }
    const nS = cm.nS, nR = cm.reactions.length;
    const h0 = cSum > 0 ? 0.05 / cSum : tEnd;            // RK4 is stable far beyond this step
    const steps = Math.max(200, Math.ceil(tEnd / h0));
    if (steps > 5e6) return null;
    const h = tEnd / steps;
    let x = Float64Array.from(cm.init);
    const f = (y, out) => {
      out.fill(0);
      for (let j = 0; j < nR; j++) {
        const a = propensity(cm.reactions[j], y);
        for (let i = 0; i < nS; i++) { const d = cm.stoich[i][j]; if (d !== 0) out[i] += d * a; }
      }
    };
    const k1 = new Float64Array(nS), k2 = new Float64Array(nS), k3 = new Float64Array(nS), k4 = new Float64Array(nS), tmp = new Float64Array(nS);
    for (let n = 0; n < steps; n++) {
      f(x, k1);
      for (let i = 0; i < nS; i++) tmp[i] = x[i] + 0.5 * h * k1[i];
      f(tmp, k2);
      for (let i = 0; i < nS; i++) tmp[i] = x[i] + 0.5 * h * k2[i];
      f(tmp, k3);
      for (let i = 0; i < nS; i++) tmp[i] = x[i] + h * k3[i];
      f(tmp, k4);
      for (let i = 0; i < nS; i++) x[i] += h / 6 * (k1[i] + 2 * k2[i] + 2 * k3[i] + k4[i]);
    }
    return x;
  }

  // Counts a Poisson(lambda) distribution predicts for each histogram bin, for n values.
  // Our histogram bins whole numbers into bins of w integers (edges at k - 0.5 + i*w); the
  // last bin includes its upper edge.
  function poissonExpected(edges, lambda, n) {
    if (!(lambda > 0) || !(n > 0)) return null;
    const hi = Math.floor(edges[edges.length - 1]);
    if (!(hi >= 0) || hi > 5e6) return null;
    const cdf = new Float64Array(hi + 2);                 // cdf[k+1] = P(X <= k)
    const lnL = Math.log(lambda);
    let lnFact = 0, c = 0;
    for (let k = 0; k <= hi; k++) {
      if (k > 0) lnFact += Math.log(k);
      c += Math.exp(k * lnL - lambda - lnFact);
      cdf[k + 1] = c;
    }
    const F = k => (k < 0 ? 0 : cdf[Math.min(k, hi) + 1]);
    const nb = edges.length - 1, out = [];
    for (let i = 0; i < nb; i++) {
      const kLo = Math.ceil(edges[i]);
      const kHi = i === nb - 1 ? Math.floor(edges[i + 1]) : Math.ceil(edges[i + 1]) - 1;
      out.push(kHi < kLo ? 0 : n * (F(kHi) - F(kLo - 1)));
    }
    return out;
  }

  // V1: variance / mean of the final value of each species, plus (if tEnd is given and the model
  // allows it) a check that the mean matches the expected mean within 3 standard errors.
  function v1Stats(cm, finals, tol, tEnd) {
    tol = tol === undefined ? 0.10 : tol;
    const expected = tEnd > 0 ? expectedMeans(cm, tEnd) : null;
    const rows = [];
    for (let s = 0; s < cm.nS; s++) {
      if (cm.boundary[s]) continue;
      const vals = finals.map(f => f[s]), n = vals.length;
      const mean = vals.reduce((a, b) => a + b, 0) / n;
      const variance = n > 1 ? vals.reduce((a, b) => a + (b - mean) * (b - mean), 0) / (n - 1) : 0;
      const ratio = mean > 0 ? variance / mean : NaN;
      const status = Number.isNaN(ratio) ? 'n/a' : (Math.abs(ratio - 1) <= tol ? 'PASS' : 'FAIL');
      let expectedMean = NaN, meanTol = NaN, meanStatus = 'n/a';
      if (expected) {
        expectedMean = expected[s];
        meanTol = Math.max(3 * Math.sqrt(variance / n), 1e-9);   // 3 standard errors of the mean
        meanStatus = Math.abs(mean - expectedMean) <= meanTol ? 'PASS' : 'FAIL';
      }
      rows.push({ species: cm.names[s], mean, variance, ratio, status, expectedMean, meanTol, meanStatus, hist: histogram(vals) });
    }
    const defined = rows.filter(r => r.status !== 'n/a');
    const anyFail = rows.some(r => r.status === 'FAIL' || r.meanStatus === 'FAIL');
    const overall = anyFail ? 'FAIL' : (defined.length === 0 ? 'N/A' : 'PASS');
    return { rows, overall, n: finals.length, meanChecked: !!expected };
  }

  /* ------------------------------------------------------------------ */
  /* V2: Tellurium script                                                */
  /* ------------------------------------------------------------------ */

  // A self-contained Python script: the model (Antimony text, opts.antimony) is written inside
  // it, so no other file is needed. It runs an ensemble of Gillespie simulations in Tellurium,
  // prints the mean and SD at the end time, plots mean +/- 1 SD and writes a CSV in the same
  // format as "Download ensemble CSV".
  function telluriumScript(opts) {
    const py = v => String(Number(v));
    if (typeof opts.antimony !== 'string' || !opts.antimony.trim()) throw new Error('telluriumScript needs opts.antimony');
    // escape for a normal (non-raw) triple-quoted Python string
    const antPy = opts.antimony.replace(/\\/g, '\\\\').replace(/"""/g, '\\"\\"\\"').replace(/\s+$/, '');
    return [
      '"""Tellurium check for the stochastic reaction simulator (validation V2).',
      '',
      'Setup (once):   pip install tellurium matplotlib numpy',
      'Run:            python run_tellurium.py',
      '',
      'This one file is all you need: the model is written inside it (ANTIMONY below,',
      'identical to the platform\'s model.ant export). Compare the output with the',
      'platform\'s own ensemble (same end time, grid spacing and number of runs): the',
      'means and SDs should agree within random noise, since two simulators never give',
      'exactly the same averages.',
      '"""',
      'import csv',
      'import os',
      '',
      'import matplotlib.pyplot as plt',
      'import numpy as np',
      'import tellurium as te',
      '',
      '# ---- settings (match these to the platform) ----',
      'END_TIME = ' + py(opts.tEnd),
      'STEP = ' + py(opts.dt),
      'RUNS = ' + (opts.runs | 0),
      'SEED = 1                      # run i uses SEED + i',
      '# -------------------------------------------------',
      '',
      'ANTIMONY = """',
      antPy,
      '"""',
      '',
      'here = os.path.dirname(os.path.abspath(__file__))',
      'r = te.loada(ANTIMONY)',
      '',
      'ids = list(r.getFloatingSpeciesIds())   # $ (boundary) species are constant, so skipped',
      'selections = ["time"] + ids',
      '# r.gillespie(start, end, points, selections) reports the state at `points` evenly spaced',
      '# times from 0 to END_TIME, i.e. every STEP time units: the same grid as the platform.',
      'points = int(round(END_TIME / STEP)) + 1',
      'if abs((points - 1) * STEP - END_TIME) > 1e-9 * END_TIME:',
      '    print("Warning: END_TIME is not a whole number of STEPs, so the grids will not line up exactly.")',
      '',
      'runs = []',
      'for i in range(RUNS):',
      '    r.reset()                            # back to the initial amounts',
      '    # Tellurium\'s own Gillespie simulator; run i uses seed SEED + i, so this is repeatable',
      '    try:',
      '        res = r.gillespie(0, END_TIME, points, selections, seed=SEED + i)',
      '    except TypeError:                    # an older Tellurium without the seed argument',
      '        r.setSeed(SEED + i)',
      '        res = r.gillespie(0, END_TIME, points, selections)',
      '    res = np.array(res)',
      '    times = res[:, 0]',
      '    runs.append(res[:, 1:])',
      'data = np.stack(runs)                    # runs x time x species',
      '',
      '# check that the runs really differ (if the seed were ignored they would all be identical)',
      'n_distinct = len({run.tobytes() for run in runs})',
      'print(f"{n_distinct} different trajectories out of {RUNS} runs")',
      'if n_distinct == 1 and RUNS > 1:',
      '    print("Warning: every run gave exactly the same trajectory; check that the seeds are being used.")',
      'mean = data.mean(axis=0)',
      'sd = data.std(axis=0, ddof=1)',
      '',
      'print(f"{RUNS} runs, end time {END_TIME}")',
      'print(f"{\'species\':>10} {\'mean\':>12} {\'SD\':>12}   (at the end time)")',
      'for j, name in enumerate(ids):',
      '    print(f"{name:>10} {mean[-1, j]:12.4f} {sd[-1, j]:12.4f}")',
      '',
      'out = os.path.join(here, "tellurium_ensemble.csv")',
      'with open(out, "w", newline="") as f:',
      '    w = csv.writer(f)',
      '    w.writerow(["time"] + [h for s in ids for h in (s + "_mean", s + "_sd")])',
      '    for k, t in enumerate(times):',
      '        w.writerow([repr(float(t))] + [repr(float(v)) for j in range(len(ids)) for v in (mean[k, j], sd[k, j])])',
      'print("saved", out)',
      '',
      'for j, name in enumerate(ids):',
      '    line, = plt.step(times, mean[:, j], where="post", label=name + " mean")',
      '    plt.fill_between(times, np.maximum(0, mean[:, j] - sd[:, j]), mean[:, j] + sd[:, j],',
      '                     step="post", alpha=0.2, color=line.get_color())',
      'plt.xlabel("time")',
      'plt.ylabel("molecules")',
      'plt.title(f"Tellurium r.gillespie, {RUNS} runs (mean ± 1 SD)")',
      'plt.legend()',
      'plt.show()',
      ''
    ].join('\n');
  }

  /* ------------------------------------------------------------------ */
  /* V3: seed test                                                       */
  /* ------------------------------------------------------------------ */

  function csvSingle(cm, seed, tEnd) {
    const r = runToEnd(new SingleRunner(cm, seed, tEnd));
    return singleRunCSV(cm.names, r.log);
  }
  function csvEnsemble(cm, seed, tEnd, N, grid) {
    const r = runToEnd(new EnsembleRunner(cm, { N, grid, seed, tEnd }));
    return ensembleCSV(r.result());
  }

  // ---- evidence helpers: let the page show what was compared instead of just a verdict ----

  // short checksum of a text (FNV-1a, 32 bit) so two files can be compared at a glance
  function fnv1a(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ('00000000' + h.toString(16)).slice(-8);
  }

  // line-by-line comparison of two CSV texts
  function compareText(a, b) {
    const la = a.split('\n'), lb = b.split('\n'), n = Math.max(la.length, lb.length);
    let first = 0, diffLines = 0;
    for (let i = 0; i < n; i++) if (la[i] !== lb[i]) { diffLines++; if (!first) first = i + 1; }
    return {
      identical: a === b, bytesA: a.length, bytesB: b.length,
      rowsA: Math.max(0, la.length - 2), rowsB: Math.max(0, lb.length - 2), // data rows: minus header and trailing blank
      hashA: fnv1a(a), hashB: fnv1a(b), firstDiffLine: first, diffLines, totalLines: n
    };
  }

  // parse one of our own CSV files back into columns (first column is time)
  function parseCsvText(text) {
    const lines = text.split('\n'); if (lines.length && lines[lines.length - 1] === '') lines.pop();
    const head = lines[0].split(','), nC = head.length - 1, n = lines.length - 1;
    const t = new Float64Array(n), cols = [];
    for (let c = 0; c < nC; c++) cols.push(new Float64Array(n));
    for (let i = 0; i < n; i++) {
      const f = lines[i + 1].split(',');
      t[i] = Number(f[0]);
      for (let c = 0; c < nC; c++) cols[c][i] = Number(f[c + 1]);
    }
    return { names: head.slice(1), n, t, cols };
  }

  /* ---------------- V2: does the platform agree with Tellurium within sampling noise? ---------------- */

  // Inverse of the standard normal CDF (Acklam's approximation, relative error about 1e-9).
  function normalQuantile(p) {
    const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01];
    const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00];
    if (!(p > 0 && p < 1)) throw new Error('p must be between 0 and 1');
    const low = (q) => (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    if (p < 0.02425) return low(Math.sqrt(-2 * Math.log(p)));
    if (p > 1 - 0.02425) return -low(Math.sqrt(-2 * Math.log(1 - p)));
    const q = p - 0.5, r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  }

  // Reads an ensemble CSV (the platform's export or the Tellurium script's output):
  //   time, A_mean, A_sd, B_mean, B_sd, ...      ->  {times, species: [{name, mean, sd}]}
  function parseEnsembleCsv(text) {
    const lines = text.replace(/\r/g, '').split('\n');
    while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
    if (lines.length < 2) throw new Error('The file has no data rows.');
    const head = lines[0].split(',').map(h => h.trim());
    if (head[0].toLowerCase() !== 'time') throw new Error('The first column must be "time" (found "' + head[0] + '"). Use the file tellurium_ensemble.csv written by run_tellurium.py.');
    const names = [];
    for (let j = 1; j < head.length; j += 2) {
      const m = /^(.+)_mean$/.exec(head[j]), s = head[j + 1] === undefined ? null : /^(.+)_sd$/.exec(head[j + 1]);
      if (!m || !s || m[1] !== s[1]) throw new Error('After "time" the columns must come in pairs "<species>_mean, <species>_sd"; the problem is near "' + head[j] + '".');
      names.push(m[1]);
    }
    if (!names.length) throw new Error('The file has no species columns.');
    const n = lines.length - 1, times = new Float64Array(n), species = names.map(name => ({ name, mean: new Float64Array(n), sd: new Float64Array(n) }));
    for (let i = 0; i < n; i++) {
      const f = lines[i + 1].split(',');
      if (f.length !== head.length) throw new Error('Line ' + (i + 2) + ' has ' + f.length + ' values but the header has ' + head.length + '.');
      times[i] = Number(f[0]);
      if (!isFinite(times[i])) throw new Error('Line ' + (i + 2) + ': "' + f[0] + '" is not a number.');
      species.forEach((sp, k) => {
        sp.mean[i] = Number(f[1 + 2 * k]); sp.sd[i] = Number(f[2 + 2 * k]);
        if (!isFinite(sp.mean[i]) || !isFinite(sp.sd[i])) throw new Error('Line ' + (i + 2) + ': the values for "' + sp.name + '" are not numbers.');
      });
    }
    return { times, species };
  }

  // A platform ensemble result in the same shape. Boundary ($) species never change, so they are left
  // out, exactly as the Tellurium script leaves them out.
  function ensembleStats(res, boundary) {
    const species = [];
    for (let s = 0; s < res.nS; s++) {
      if (boundary && boundary[s]) continue;
      species.push({ name: res.names[s], mean: res.mean.slice(s * res.G, (s + 1) * res.G), sd: res.sd.slice(s * res.G, (s + 1) * res.G) });
    }
    return { times: res.times, n: res.n, species };
  }

  // Standard errors. The mean of n runs has SE sd/sqrt(n). A sample SD has SE sd*sqrt((kurtosis-1)/(4(n-1))):
  // for normal data the kurtosis is 3; counts that behave like Poisson numbers have 3 + 1/mean, which
  // matters when the mean is small, so that is used here.
  const seMean = (sdA, nA, sdB, nB) => Math.sqrt(sdA * sdA / nA + sdB * sdB / nB);
  const seSd = (mean, sd, n) => sd * Math.sqrt((2 + (mean > 0 ? 1 / mean : 0)) / (4 * (n - 1)));
  // difference in units of standard errors; null when both are exactly equal and have no spread (nothing to test)
  const zOf = (diff, se, scale) => (se > 0 ? diff / se : (Math.abs(diff) <= 1e-9 * Math.max(1, scale) ? null : (diff > 0 ? Infinity : -Infinity)));

  // Chance that one |z| is above 3 when there is no real difference: 2 * (1 - Phi(3)) = 0.0027 (about 1 in 370).
  const P_BEYOND_3 = 0.0026997960632601866;
  // The largest number of |z| above 3, out of m comparisons, that chance alone produces with
  // probability at least 1 - alpha (the count is Binomial(m, P_BEYOND_3)).
  function allowedBeyond3(m, alpha) {
    const p = P_BEYOND_3;
    let k = 0, pk = Math.pow(1 - p, m), cdf = pk;               // P(X = 0)
    while (1 - cdf > alpha && k < m) {
      pk *= (m - k) / (k + 1) * p / (1 - p);                     // P(X = k + 1) from P(X = k)
      k++; cdf += pk;
    }
    return k;
  }

  // Compare two ensembles a and b ({times, n, species:[{name, mean, sd}]}) at the time points and species they share.
  // Every difference of a mean or an SD becomes a z-score. Pass rule (our specification): almost all |z|
  // below 3. Each species may have only as many |z| above 3 as chance alone would give (allowedBeyond3).
  function compareEnsembles(a, b, opts) {
    const alpha = (opts && opts.alpha) || 0.01;
    if (!(a.n >= 2) || !(b.n >= 2)) return { ok: false, error: 'Both ensembles need at least 2 runs.' };
    const byName = new Map(b.species.map(s => [s.name, s]));
    const pairs = [], missingInOther = [];
    for (const sa of a.species) { const sb = byName.get(sa.name); if (sb) pairs.push([sa, sb]); else missingInOther.push(sa.name); }
    const missingInPlatform = b.species.filter(sb => !a.species.some(sa => sa.name === sb.name)).map(s => s.name);
    if (!pairs.length) return { ok: false, error: 'No species names in common. Platform: ' + a.species.map(s => s.name).join(', ') + '. Other: ' + b.species.map(s => s.name).join(', ') + '.' };
    // time points present in both (to within rounding), both lists ascending
    const ia = [], ib = []; let j = 0;
    for (let i = 0; i < a.times.length; i++) {
      const t = a.times[i], tol = 1e-9 * Math.max(1, Math.abs(t));
      while (j < b.times.length && b.times[j] < t - tol) j++;
      if (j < b.times.length && Math.abs(b.times[j] - t) <= tol) { ia.push(i); ib.push(j); j++; }
    }
    const gridText = x => x.length ? x.length + ' points from ' + x[0] + ' to ' + x[x.length - 1] : 'no points';
    if (!ia.length) return { ok: false, error: 'No time points in common (platform: ' + gridText(a.times) + '; other: ' + gridText(b.times) + '). Use the same end time and grid spacing on both sides.' };
    const T = ia.length, species = [];
    let m = 0;
    for (const [sa, sb] of pairs) {
      const zMean = new Float64Array(T).fill(NaN), zSd = new Float64Array(T).fill(NaN);
      const meanA = new Float64Array(T), meanB = new Float64Array(T), sdA = new Float64Array(T), sdB = new Float64Array(T);
      for (let k = 0; k < T; k++) {
        const mA = sa.mean[ia[k]], dA = sa.sd[ia[k]], mB = sb.mean[ib[k]], dB = sb.sd[ib[k]];
        meanA[k] = mA; sdA[k] = dA; meanB[k] = mB; sdB[k] = dB;
        const zm = zOf(mA - mB, seMean(dA, a.n, dB, b.n), Math.max(Math.abs(mA), Math.abs(mB)));
        const zs = zOf(dA - dB, Math.hypot(seSd(mA, dA, a.n), seSd(mB, dB, b.n)), Math.max(dA, dB));
        if (zm !== null) { zMean[k] = zm; m++; }
        if (zs !== null) { zSd[k] = zs; m++; }
      }
      const k = T - 1;
      species.push({
        name: sa.name, zMean, zSd, meanA, meanB, sdA, sdB,
        last: { time: a.times[ia[k]], meanA: sa.mean[ia[k]], meanB: sb.mean[ib[k]], sdA: sa.sd[ia[k]], sdB: sb.sd[ib[k]], zMean: zMean[k], zSd: zSd[k] }
      });
    }
    let worst = { z: 0, species: null, time: null, kind: null }, beyond3 = 0;
    for (const sp of species) {
      let maxZ = 0, b3 = 0, mS = 0;
      for (let k = 0; k < T; k++) {
        for (const [arr, kind] of [[sp.zMean, 'mean'], [sp.zSd, 'SD']]) {
          const z = Math.abs(arr[k]);
          if (Number.isNaN(z)) continue;
          mS++;
          if (z > maxZ) maxZ = z;
          if (z > 3) b3++;
          if (z > worst.z) worst = { z, species: sp.name, time: a.times[ia[k]], kind };
        }
      }
      // THE SPECIFICATION'S RULE: almost all |z| below 3, with no consistent drift.
      // (1) Almost all below 3. Even when both simulators are right, each |z| is above 3 with chance
      //     about 1 in 370, so a few can be. Neighbouring grid times share the same runs, so a chance
      //     excursion above 3 usually lasts a few grid points in a row; we therefore count separate
      //     EXCURSIONS (runs of consecutive grid times with |z| > 3), and allow as many as chance alone
      //     would give 99% of the time (allowedBeyond3).
      // (2) No consistent drift. A real difference keeps |z| above 3 for a long stretch, which would be
      //     only one excursion; so a species also fails if more than 10% of its comparisons (and at
      //     least 3) have |z| above 3.
      // Tested on the Section 2 model with 500 runs per side: two correct simulations failed in 1-2% of
      // trials; a 10% change in one rate constant failed 20 of 20, a 5% change 16 of 20.
      const excursions = arr => { let n = 0, inside = false; for (const z of arr) { const big = Math.abs(z) > 3; if (big && !inside) n++; inside = big; } return n; };
      sp.nComparisons = mS; sp.allowed = allowedBeyond3(mS, alpha);
      sp.excursions = excursions(sp.zMean) + excursions(sp.zSd);
      sp.drift = b3 >= 3 && b3 / mS > 0.10;
      sp.maxZ = maxZ; sp.beyond3 = b3; sp.pass = sp.excursions <= sp.allowed && !sp.drift; beyond3 += b3;
    }
    return {
      ok: true, pass: species.every(s => s.pass), alpha, nComparisons: m, nBeyond3: beyond3, expectedBeyond3: m * P_BEYOND_3, worst,
      nA: a.n, nB: b.n, times: Float64Array.from(ia.map(i => a.times[i])), nTimesPlatform: a.times.length, nTimesOther: b.times.length,
      species, missingInOther, missingInPlatform
    };
  }

  // Two files (kind: 'single' | 'ensemble') with their seeds, plus their line-by-line comparison.
  function makeComparison(kind, labelA, seedA, textA, labelB, seedB, textB) {
    return { kind, a: { label: labelA, seed: seedA, text: textA }, b: { label: labelB, seed: seedB, text: textB }, cmp: compareText(textA, textB) };
  }

  // Returns a list of checks; each has run() -> {pass, detail, pairs}.
  // pairs: the two files that were compared, each {kind, a:{label,seed,text}, b:{...}, cmp}.
  function buildV3Checks(cm, opts) {
    const tEnd = opts.tEnd, N = opts.N || 10;
    const grid = opts.grid || makeGrid(tEnd, tEnd / 50);
    const store = opts.store || new SeedStore(memoryStorage());
    const s1 = opts.seed === undefined || opts.seed === null ? randomSeed() : opts.seed;
    const s2 = (s1 + 1) >>> 0;
    const pair = makeComparison;
    const single = (seed) => csvSingle(cm, seed, tEnd);
    const ens = (seed, n) => csvEnsemble(cm, seed, tEnd, n === undefined ? N : n, grid);
    const same = pairs => { const ok = pairs.every(p => p.cmp.identical); return { pass: ok, detail: ok ? 'files are byte-for-byte identical' : 'files differ', pairs }; };
    const differ = pairs => { const ok = pairs.every(p => !p.cmp.identical); return { pass: ok, detail: ok ? 'files differ, as required' : 'files are identical (the model may fire no reactions, so seeds cannot be told apart)', pairs }; };
    return [
      { name: 'Single run: same seed twice gives identical CSV', run: () => same([pair('single', 'First run', s1, single(s1), 'Second run', s1, single(s1))]) },
      { name: 'Single run: different seeds give different CSV', run: () => differ([pair('single', 'Seed ' + s1, s1, single(s1), 'Seed ' + s2, s2, single(s2))]) },
      { name: 'Ensemble: same seed twice gives identical CSV', run: () => same([pair('ensemble', 'First ensemble', s1, ens(s1), 'Second ensemble', s1, ens(s1))]) },
      { name: 'Ensemble: different seeds give different CSV', run: () => differ([pair('ensemble', 'Seed ' + s1, s1, ens(s1), 'Seed ' + s2, s2, ens(s2))]) },
      {
        name: 'A displayed random seed, typed back in, reproduces the run',
        run: () => {
          const shown = randomSeed();
          const typed = parseSeed(String(shown));
          if (!typed.ok || typed.value !== shown) return { pass: false, detail: 'seed text did not parse back to the same number', pairs: [] };
          return same([pair('single', 'Seed as displayed (' + shown + ')', shown, single(shown), 'Seed typed back in', typed.value, single(typed.value))]);
        }
      },
      {
        name: 'Re-run from a saved seed reproduces the original CSV (single and ensemble)',
        run: () => {
          const origS = single(s1), origE = ens(s1);
          const eS = store.add({ seed: s1, kind: 'single', settings: { endTime: tEnd } });
          const eE = store.add({ seed: s1, kind: 'ensemble', settings: { endTime: tEnd, N } });
          const gotS = store.get(eS.id), gotE = store.get(eE.id);
          store.remove(eS.id); store.remove(eE.id);
          if (!gotS || !gotE) return { pass: false, detail: 'saved seed could not be read back', pairs: [] };
          const pairs = [
            pair('single', 'Original single run', s1, origS, 'Re-run from saved seed', gotS.seed, csvSingle(cm, gotS.seed, gotS.settings.endTime)),
            pair('ensemble', 'Original ensemble', s1, origE, 'Re-run from saved seed', gotE.seed, csvEnsemble(cm, gotE.seed, gotE.settings.endTime, gotE.settings.N, grid))
          ];
          const r = same(pairs);
          return { pass: r.pass, detail: r.pass ? 'both reproduced exactly' : 'a re-run from a saved seed differed', pairs };
        }
      }
    ];
  }

  return {
    parseModel, summarizeModel, compileModel, propensity, massActionLaw,
    makeRng, makeStreamRng, seedSequencePool, seedSequenceWords, r1From, randomSeed, parseSeed,
    Simulation, SingleRunner, EventLog, Gridder, gridTrajectory, makeGrid, EnsembleRunner, runToEnd,
    singleRunCSV, ensembleCSV, dateStamp,
    exportAntimony, modelsEqual,
    SeedStore, memoryStorage,
    histogram, v1Stats, expectedMeans, poissonExpected, telluriumScript, buildV3Checks, csvSingle, csvEnsemble,
    fnv1a, compareText, parseCsvText,
    normalQuantile, parseEnsembleCsv, ensembleStats, compareEnsembles, allowedBeyond3,
    singleRunSource, ensembleSource, textSource, csvHash, csvPreview, makeComparison
  };
});
