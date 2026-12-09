// =====================================================================================
// Unit tests for core.js (the simulator itself, without the page).   Run:  node test_core.js
//
// HOW THIS FILE WORKS
// * test(name, fn) runs one test. If anything inside fn throws an error, the test FAILS and
//   the message is printed; otherwise it prints "ok". At the end it prints "N passed, M failed".
// * Inside a test we use three small checks, each of which throws if it is not true:
//     eq(a, b)         a must be exactly equal to b
//     near(a, b, tol)  a must be within tol of b (for numbers with rounding or randomness)
//     ok(condition)    the condition must be true
// * build(text) parses a model and compiles it; it fails the test if the model has errors.
// * Tests that involve randomness always use a fixed seed, so they give the same result
//   every time they are run, and their tolerances allow for normal random variation.
//
// The groups follow the list of unit tests in our specification:
//   Parser -> Propensities -> Stoichiometry -> Gillespie -> Gridding -> Ensembles ->
//   Antimony export -> Random numbers -> Validation checks (V1, V2, V3)
// =====================================================================================
const C = require('./core.js');
let passed = 0, failed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('  ok   ' + name); }
  catch (e) { failed++; console.log('  FAIL ' + name + '\n       ' + e.message); }
}
function eq(a, b, msg) { if (a !== b) throw new Error((msg || 'expected equal') + ': got ' + JSON.stringify(a) + ', want ' + JSON.stringify(b)); }
function near(a, b, tol, msg) { if (!(Math.abs(a - b) <= tol)) throw new Error((msg || 'expected near') + ': got ' + a + ', want ' + b + ' ± ' + tol); }
function ok(c, msg) { if (!c) throw new Error(msg || 'assertion failed'); }
const build = txt => { const m = C.parseModel(txt); if (!m.ok) throw new Error(JSON.stringify(m.errors)); return { m, cm: C.compileModel(m) }; };

const DEFAULT = '# A and B bind to form C\nJ1: A + B -> C; k1\n\nA = 100\nB = 100\nC = 0\nk1 = 0.001\n';

console.log('Parser');
// PARSER. The default A + B -> C model loads: right species, one reaction, k1 = 0.001.
test('valid models load', () => {
  const { m } = build(DEFAULT);
  eq(m.species.map(s => s.name).join(), 'A,B,C');
  eq(m.reactions.length, 1); eq(m.params[0].value, 0.001);
  ok(C.summarizeModel(m).includes('3 species'));
});
// Blank lines, # and // comments, and a stray ; at the end of a line must not cause errors.
test('blank lines, comments, trailing semicolons ignored', () => {
  build('// hi\n\nJ1: A -> B; k # c\nA = 5;\nB = 0\nk = 1e-2;\n');
});
// Specification: "a missing value is an error that names the missing symbol". k3 has no value, so the
// error must mention "k3" and point at line 1, where k3 is used. Same for a species (B).
test('missing value names the symbol and the right line', () => {
  const m = C.parseModel('J1: A -> B; k3\nA = 1\nB = 0\n');
  eq(m.ok, false); eq(m.errors.length, 1);
  eq(m.errors[0].line, 1); ok(m.errors[0].message.includes('"k3"'));
  const m2 = C.parseModel('J1: A -> B; k\nk = 1\nA = 1\n');
  ok(m2.errors[0].message.includes('species "B"'));
});
// Specification: errors report the correct line number. Line 4 is nonsense, so the error is on line 4.
// Also checks the messages for: missing ':' / ';', reversible arrows, zero stoichiometry, three reactants,
// a number instead of a rate-constant name, and a rate law that is not mass action.
test('syntax errors report the correct line number', () => {
  const t = 'A = 1\nB = 0\nk = 1\nthis is nonsense\nJ1: A -> B; k\n';
  const m = C.parseModel(t); eq(m.errors[0].line, 4);
  eq(C.parseModel('J1 A -> B; k').errors[0].line, 1);
  eq(C.parseModel('\n\nJ1: A -> B\nA=1\nB=1').errors[0].line, 3);
  ok(C.parseModel('J1: A <-> B; k').errors[0].message.includes('one-way'));
  ok(C.parseModel('J1: 0 A -> B; k').errors[0].message.includes('positive whole'));
  ok(C.parseModel('J1: A + B + C -> D; k').errors[0].message.includes('two reactant'));
  ok(C.parseModel('J1: A -> B; 0.5').errors[0].message.includes('not a number'));
  ok(C.parseModel('J1: A -> B; k*A*A*A').errors[0].message.includes('mass-action'));
});
// A reaction name used twice, a value given twice, a name used as both species and rate constant,
// and a non-whole species count (A = 1.5) are all errors, on the right line.
test('duplicates, conflicts and bad values are caught', () => {
  ok(C.parseModel('J1: A -> B; k\nJ1: B -> A; k\nA=1\nB=0\nk=1').errors.some(e => e.line === 2));
  ok(C.parseModel('J1: A -> B; k\nA=1\nA=2\nB=0\nk=1').errors.some(e => e.line === 3));
  ok(C.parseModel('J1: A -> B; A\nA=1\nB=0').errors.length > 0);
  ok(C.parseModel('J1: A -> B; k\nA=1.5\nB=0\nk=1').errors.some(e => e.line === 2));
});

// Reaction names are optional: unnamed ones become J1, J2, ... by position (here J1 and J3; R keeps
// its name). Using J1 by hand when it is already taken is an error.
test('unnamed reactions are numbered J1, J2, ... by position; named ones keep their name', () => {
  const m = build('A + B -> C; k1\nR: C -> A + B; k2\n$X -> A; k6\nA=1\nB=1\nC=0\nX=1\nk1=1\nk2=1\nk6=1\n').m;
  eq(m.reactions.map(r => r.name).join(), 'J1,R,J3');
  const again = C.parseModel(C.exportAntimony(m));
  ok(again.ok && C.modelsEqual(m, again));
  const clash = C.parseModel('A -> B; k\nJ1: B -> A; k\nA=1\nB=0\nk=1');
  ok(clash.errors.some(e => e.line === 2 && e.message.includes('already used')));
});

// A $ species that is only ever produced (X1) never enters a rate, so it may be left without a value
// (it gets 0 and a warning). A $ reactant (Xo) still needs a value, because it sets the rate.
test('a $ species that is only a product needs no value; as a reactant it still does', () => {
  const m = C.parseModel('$Xo -> S1; k1\nS1 -> S2; k2\nS2 -> $X1; k3\nXo=50\nS1=0\nS2=0\nk1=0.2\nk2=0.4\nk3=2\n');
  ok(m.ok, JSON.stringify(m.errors));
  eq(m.species.find(s => s.name === 'X1').init, 0); ok(m.species.find(s => s.name === 'X1').boundary);
  ok(m.warnings.some(w => w.message.includes('X1')));
  const cm = C.compileModel(m); const sim = new C.Simulation(cm, 3, 30); sim.advance(100000);
  eq(sim.x[cm.names.indexOf('X1')], 0, 'boundary species must not change');
  ok(C.parseModel(C.exportAntimony(m)).ok, 'export reloads');
  const bad = C.parseModel('$Xo -> S1; k1\nS1=0\nk1=1\n');       // $Xo is a reactant: its value sets the rate
  eq(bad.ok, false); ok(bad.errors[0].message.includes('"Xo"'));
  const bad2 = C.parseModel('S2 -> X1; k3\nS2=1\nk3=1\n');          // plain species, no $: still required
  eq(bad2.ok, false); ok(bad2.errors[0].message.includes('"X1"'));
});

console.log('Propensities');
// PROPENSITIES. With A = 10, B = 4 the four mass-action laws must give, by hand:
//   -> A:      k0          = 2
//   A -> :     k1*A        = 0.5*10   = 5
//   A + B ->:  k2*A*B      = 0.1*10*4 = 4
//   2 A -> :   k3*A(A-1)/2 = 0.2*10*9/2 = 9
// and with a single A molecule, 2 A -> D cannot happen (propensity 0).
test('each of the four rate laws matches hand calculation', () => {
  const { cm } = build('J0: -> A; k0\nJ1: A -> ; k1\nJ2: A + B -> C; k2\nJ3: 2 A -> D; k3\nA=10\nB=4\nC=0\nD=0\nk0=2\nk1=0.5\nk2=0.1\nk3=0.2\n');
  const x = cm.init, a = cm.reactions.map(r => C.propensity(r, x));
  near(a[0], 2, 1e-12); near(a[1], 5, 1e-12); near(a[2], 4, 1e-12);
  near(a[3], 0.2 * 10 * 9 / 2, 1e-12); // 9
  eq(C.propensity(cm.reactions[3], Float64Array.from([1, 0, 0, 0])), 0, 'one molecule cannot dimerise');
});

console.log('Stoichiometry and boundary species');
// STOICHIOMETRY. The matrix S[species][reaction]: 2 A -> B changes A by -2 and B by +1;
// A + B -> 3 C changes A by -1, B by -1, C by +3.
test('each reaction changes the right counts', () => {
  const { cm } = build('J1: 2 A + -> B; k\nJ2: A + B -> 3 C; k\nA=4\nB=1\nC=0\nk=1\n'.replace('2 A + ->', '2 A ->'));
  const S = cm.stoich;
  eq(S[0].join(), '-2,-1'); eq(S[1].join(), '1,-1'); eq(S[2].join(), '0,3');
});
// BOUNDARY SPECIES. $S takes part in the rate (k*S*A = 1*5*3 = 15) but stays at 5 after
// many reactions, while A + B is conserved.
test('$ species appear in propensity but never change', () => {
  const { cm } = build('J1: $S + A -> B; k\nJ2: B -> $S + A; k2\nS=5\nA=3\nB=0\nk=1\nk2=1\n');
  eq(cm.boundary[0], 1);
  near(C.propensity(cm.reactions[0], cm.init), 15, 1e-12);
  const sim = new C.Simulation(cm, 7, 50);
  sim.advance(1000);
  eq(sim.x[0], 5, 'boundary species changed'); ok(sim.events > 0);
  eq(sim.x[1] + sim.x[2], 3, 'A + B conserved');
});

console.log('Gillespie / one run');
// GILLESPIE BY HAND. Instead of random numbers we feed in chosen ones, so the result is known exactly.
// A -> B, k = 1, A = 2, end time 2. First step: a0 = 2, r1 = e^-1 gives tau = -ln(e^-1)/2 = 0.5, so the
// reaction fires at t = 0.5 (A = 1, B = 1). Second step: a0 = 1, r1 = e^-2 gives tau = 2, so the next
// reaction would be at 2.5, past the end time: the run must stop without firing it.
// (The numbers fed in are u, and r1 = 1 - u, hence 1 - e^-1 and 1 - e^-2.)
test('tiny model checks out by hand (A -> B, k = 1, A = 2)', () => {
  const { cm } = build('J1: A -> B; k\nA=2\nB=0\nk=1\n');
  const us = [1 - Math.exp(-1), 0.3, 1 - Math.exp(-2), 0.3]; let i = 0;
  const sim = new C.Simulation(cm, 0, 2, () => us[i++]);
  sim.step(); near(sim.t, 0.5, 1e-12); eq(sim.x[0], 1); eq(sim.x[1], 1);
  sim.step(); eq(sim.done, true, 'second event at t = 2.5 is past the end time'); near(sim.t, 0.5, 1e-12);
});
// The single-run CSV has the header time,A,B,C, a first row with the initial counts at t = 0,
// and a last row at the end time.
test('single-run CSV starts at t=0 and ends at the end time', () => {
  const { cm } = build(DEFAULT);
  const csv = C.csvSingle(cm, 1, 100).trim().split('\n');
  eq(csv[0], 'time,A,B,C'); eq(csv[1], '0,100,100,0');
  eq(csv[csv.length - 1].split(',')[0], '100');
});

console.log('Gridding');
// GRIDDING. A made-up trajectory: x goes 5 -> 4 at t = 0.5, -> 3 at t = 2, -> 2 at t = 2.7.
// Read on the grid 0,1,2,3,4 with the rule "value after the last firing AT OR BEFORE t":
//   t=0: 5   t=1: 4   t=2: 3 (the firing exactly at 2 counts)   t=3: 2   t=4: 2
test('known firing times, including one exactly on a grid time', () => {
  // x: 5 -> 4 at t=0.5, -> 3 at t=2 (exactly on grid), -> 2 at t=2.7
  const g = C.gridTrajectory([5], [{ t: 0.5, state: [4] }, { t: 2, state: [3] }, { t: 2.7, state: [2] }], Float64Array.from([0, 1, 2, 3, 4]));
  eq(g[0].join(), '5,4,3,2,2');
});
// Three runs with values 2, 4 and 6 at one grid time: mean = 4, sample SD (dividing by N-1) = 2.
test('mean and SD of a tiny example, by hand', () => {
  const { cm } = build('J1: A -> B; k\nA=1\nB=0\nk=1\n');
  // fake runs via the Gridder outputs: values at one grid point 2,4,6 -> mean 4, SD 2
  const r = new C.EnsembleRunner(cm, { N: 3, grid: Float64Array.from([1]), seed: 1, tEnd: 1 });
  const outs = [2, 4, 6];
  for (const v of outs) { r.gridder = { out: Float64Array.from([v, 0]) }; r.sim = { x: [0, 0] }; r._accumulate(); r.i++; }
  const res = r.result();
  near(res.mean[0], 4, 1e-12); near(res.sd[0], 2, 1e-12);
});

console.log('Ensembles');
// ENSEMBLES (milestone M4). For A -> nothing with rate k, the average is A0*e^(-kt). With 1000 runs
// the ensemble mean must be within 4.5 standard errors of 100*e^(-0.5t) at every grid time.
test('A -> nothing follows A0 exp(-kt)', () => {
  const { cm } = build('J1: A -> ; k\nA=100\nk=0.5\n');
  const grid = C.makeGrid(4, 1), N = 1000;
  const res = C.runToEnd(new C.EnsembleRunner(cm, { N, grid, seed: 11, tEnd: 4 })).result();
  for (let g = 0; g < grid.length; g++) {
    const expMean = 100 * Math.exp(-0.5 * grid[g]);
    const se = Math.sqrt(100 * Math.exp(-0.5 * grid[g]) * (1 - Math.exp(-0.5 * grid[g])) / N) + 1e-9;
    near(res.mean[g], expMean, 4.5 * se + 1e-9, 'mean at t=' + grid[g]);
  }
});

console.log('Antimony export');
// ANTIMONY EXPORT (M5). Export, read the text back in, and get exactly the same model. The rate laws
// are written out in full, e.g. k1*A*B and k*A*(A-1)/2, so Tellurium uses the same propensities.
test('exporting and reading back gives the same model', () => {
  for (const t of [DEFAULT, 'J0: -> $S; k0\nJ1: A + $S -> 3 B + C; k1\nJ3: 2 A -> D; k3\nJ2: B -> ; k2\nS=1\nA=7\nB=0\nC=2\nD=0\nk0=0.1\nk1=0.01\nk2=2\nk3=0.3\n']) {
    const { m } = build(t);
    const txt = C.exportAntimony(m);
    const m2 = C.parseModel(txt);
    ok(m2.ok, 'export failed to reload: ' + JSON.stringify(m2.errors));
    ok(C.modelsEqual(m, m2), 'models differ');
  }
  ok(C.exportAntimony(build(DEFAULT).m).includes('J1: A + B -> C; k1*A*B'));
  ok(C.exportAntimony(build('J: 2 A -> B; k\nA=3\nB=0\nk=1').m).includes('k*A*(A-1)/2'));
});

console.log('Random numbers');
// RANDOM NUMBERS. 400,000 draws: mean ~ 1/2 and variance ~ 1/12, as for a uniform distribution;
// every u is in [0, 1); r1 = 1 - u is never 0 (u = 0 gives r1 = 1); the same seed gives the same
// number and a different seed a different one.
test('uniform mean and variance; r1 is never 0', () => {
  const rng = C.makeRng(123), n = 400000; let s = 0, s2 = 0, minR1 = 1;
  for (let i = 0; i < n; i++) { const u = rng(); s += u; s2 += u * u; minR1 = Math.min(minR1, C.r1From(u)); ok(u >= 0 && u < 1); }
  const mean = s / n, v = s2 / n - mean * mean;
  near(mean, 0.5, 0.005); near(v, 1 / 12, 0.002); ok(minR1 > 0);
  eq(C.r1From(0), 1, 'u = 0 must map to r1 = 1, not 0');
  eq(C.makeRng(5)(), C.makeRng(5)()); ok(C.makeRng(5)() !== C.makeRng(6)());
});
// The seed box accepts a whole number from 0 to 9007199254740991, or blank (= pick a random seed);
// letters, negative numbers and decimals are rejected.
test('seed parsing', () => {
  eq(C.parseSeed('').value, null); eq(C.parseSeed(' 42 ').value, 42);
  eq(C.parseSeed('abc').ok, false); eq(C.parseSeed('-1').ok, false);
  eq(C.parseSeed('4294967296').value, 4294967296, 'seeds above 32 bits are fine now');
  eq(C.parseSeed('9007199254740991').value, 9007199254740991); eq(C.parseSeed('9007199254740992').ok, false); eq(C.parseSeed('1.5').ok, false);
});

// Expected values below were produced by NumPy (np.random.SeedSequence(seed).spawn(run + 1)[run], PCG64, .random()).
const NUMPY_VECTORS = [
  { seed: 0, run: 0, pool: [2415978763, 195748244, 4024957757, 2824017155], words: [3757552657, 2018376492, 1456443223, 3395645823, 2612339235, 1723480411, 266461353, 1872441873], first: [0.9429375528828794, 0.3163371523854981, 0.7223425886498254, 0.12560308543269327, 0.42297636251497006], d999: 0.057016785873447384 },
  { seed: 1, run: 1, pool: [1642547570, 2940471746, 2731772710, 3165066154], words: [1454127163, 941260221, 3081047910, 3224389247, 2693069619, 3985979506, 2692473400, 2973593650], first: [0.4757645185899906, 0.6005884039084781, 0.24508622403606528, 0.2253914014511531, 0.6128558212196008], d999: 0.5926651333795937 },
  { seed: 42, run: null, pool: [1662858758, 128880814, 1875164712, 753753205], words: [3444837047, 2669555309, 2046530742, 3581440988, 1691623607, 2099784219, 1184028159, 862288241], first: [0.7739560485559633, 0.4388784397520523, 0.8585979199113825, 0.6973680290593639, 0.09417734788764953], d999: 0.2808963859641551 },
  { seed: 12345, run: 2, pool: [2784304201, 998847274, 2012708530, 3459633476], words: [642571064, 3843934530, 1770119126, 1685408148, 2016457908, 3630565817, 935809840, 858553581], first: [0.141339263238754, 0.21116800866570795, 0.08646818020362668, 0.03278718099516942, 0.09726822499590959], d999: 0.04300402547553894 },
  { seed: 4294967296, run: 3, pool: [3380535592, 43906576, 357312310, 3067602373], words: [2582767004, 670392248, 1106995496, 2802826683, 3687366789, 4125506923, 3381534909, 3587304725], first: [0.9861530782072976, 0.27695859473129103, 0.5905663282882209, 0.045612337491011345, 0.7304211816668904], d999: 0.5182758804284945 },
  { seed: 3828685724, run: 10, pool: [2764596451, 1605264692, 1390501462, 155890202], words: [3672095953, 856575375, 1299309890, 1881583321, 1865677133, 2605130118, 2139367319, 3562757956], first: [0.08048901819278986, 0.12170987249225784, 0.3531075248738448, 0.38016026666364877, 0.9802888522611072], d999: 0.012129555065951148 },
  { seed: 9007199254740991, run: 99999, pool: [711223886, 1465071889, 1993069887, 1511724367], words: [1262926749, 531417348, 2347216125, 1639601740, 4274821015, 510856171, 709388450, 2960589905], first: [0.9787679610215376, 0.8157701379372387, 0.34041650258499123, 0.9036185696703732, 0.21264882809433805], d999: 0.80846469852545 }
];
// Our SeedSequence + PCG64 code must give exactly NumPy's numbers. The expected values above were
// produced by NumPy itself; if our generator had any mistake, these would not match.
test('seeding: matches NumPy exactly (SeedSequence pool, output words and PCG64 numbers)', () => {
  for (const v of NUMPY_VECTORS) {
    const pool = C.seedSequencePool(v.seed, v.run === null ? [] : [v.run]);
    eq(pool.join(), v.pool.join(), 'pool for seed ' + v.seed + ' run ' + v.run);
    eq(C.seedSequenceWords(pool, 8).join(), v.words.join(), 'words for seed ' + v.seed);
    const rng = v.run === null ? C.makeRng(v.seed) : C.makeStreamRng(v.seed, v.run);
    for (let i = 0; i < 5; i++) eq(rng(), v.first[i], 'draw ' + i + ' for seed ' + v.seed + ' run ' + v.run);
    for (let i = 5; i < 999; i++) rng();
    eq(rng(), v.d999, 'draw 999 for seed ' + v.seed + ' run ' + v.run);
  }
  eq(C.makeRng(42)(), 0.7739560485559633, "NumPy's default_rng(42).random()");
});
// Seeds 1 and 2 (and runs 0 and 1 of one seed) must give unrelated random numbers: their
// correlation must be within 5 standard errors of 0.
test('seeding: neighbouring seeds and neighbouring runs give uncorrelated streams', () => {
  const n = 5000, corr = (g, h) => {
    let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
    for (let i = 0; i < n; i++) { const x = g(), y = h(); sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y; }
    return (sxy / n - sx / n * sy / n) / Math.sqrt((sxx / n - (sx / n) ** 2) * (syy / n - (sy / n) ** 2));
  };
  const lim = 5 / Math.sqrt(n);                       // five standard errors
  for (let s = 1; s <= 20; s++) {
    ok(Math.abs(corr(C.makeRng(s), C.makeRng(s + 1))) < lim, 'seeds ' + s + ' and ' + (s + 1) + ' are correlated');
    ok(Math.abs(corr(C.makeStreamRng(s, 0), C.makeStreamRng(s, 1))) < lim, 'runs 0 and 1 of seed ' + s + ' are correlated');
  }
  ok(C.makeStreamRng(5, 0)() !== C.makeStreamRng(5, 1)() && C.makeStreamRng(5, 0)() !== C.makeStreamRng(6, 0)());
});
// A single run uses stream 0, so it ends in exactly the same state as a 1-run ensemble with the
// same seed. Run i's stream depends only on the seed and i, not on how many runs there are.
test('seeding: a single run is run 0 of the ensemble with the same seed, and run i does not depend on N', () => {
  const { cm } = build(DEFAULT);
  const single = C.runToEnd(new C.SingleRunner(cm, 9, 40));
  const finalOfSingle = Array.from(single.log.x.subarray((single.log.n - 1) * cm.nS, single.log.n * cm.nS));
  const one = C.runToEnd(new C.EnsembleRunner(cm, { N: 1, grid: Float64Array.from([40]), seed: 9, tEnd: 40 })).result();
  for (let s = 0; s < cm.nS; s++) eq(one.mean[s], finalOfSingle[s], 'species ' + s);
  const a = C.makeStreamRng(9, 7), b = C.makeStreamRng(9, 7);          // same run number, whatever N is
  for (let i = 0; i < 50; i++) eq(a(), b());
});

console.log('Validation checks');
const BD = 'J1: -> X; kb\nJ2: X -> ; kd\nX=0\nkb=10\nkd=0.1\n';
// V1. Birth-death (-> X at 10, X -> at 0.1*X) is Poisson at steady state with mean 100:
// 1000 runs must give a mean near 100 and variance / mean near 1.
test('V1: birth-death steady state has variance/mean near 1', () => {
  const { cm } = build(BD);
  const r = C.runToEnd(new C.EnsembleRunner(cm, { N: 1000, grid: new Float64Array(0), seed: 3, tEnd: 100, keepFinals: true }));
  const v = C.v1Stats(cm, r.finals);
  near(v.rows[0].mean, 100, 3); near(v.rows[0].ratio, 1, 0.15); ok(v.rows[0].hist.counts.length > 5);
});
// V1 on a model where species can end at 0 (A + B -> C runs out) must report a result, not crash.
test('V1: conserved default model reports n/a, not a crash', () => {
  const { cm } = build(DEFAULT);
  const r = C.runToEnd(new C.EnsembleRunner(cm, { N: 20, grid: new Float64Array(0), seed: 3, tEnd: 500, keepFinals: true }));
  ok(['n/a', 'PASS', 'FAIL'].includes(C.v1Stats(cm, r.finals).rows[0].status));
});
const PATH3 = 'J1: $Xo -> S1; k1\nJ2: S1 -> S2; k2\nJ3: S2 -> $X1; k3\nXo=50\nX1=0\nS1=0\nS2=0\nk1=0.2\nk2=0.4\nk3=2\n';
// (Extra, not used by the page.) core.js can compute the exact expected mean of first-order models;
// it must match the formulas solved by hand, and refuse (null) for two-molecule reactions.
test('V1 mean check: expected means match the exact solutions; null when two-molecule reactions are present', () => {
  const e = C.expectedMeans(build(BD).cm, 100);
  near(e[0], 100 * (1 - Math.exp(-10)), 1e-6);
  const P = build(PATH3).cm, t = 3, ep = C.expectedMeans(P, t);       // species order: Xo, S1, S2, X1
  near(ep[1], 25 * (1 - Math.exp(-0.4 * t)), 1e-6);
  near(ep[2], 5 - 6.25 * Math.exp(-0.4 * t) + 1.25 * Math.exp(-2 * t), 1e-6);
  eq(ep[0], 50, 'boundary species must not change'); eq(ep[3], 0);
  eq(C.expectedMeans(build(DEFAULT).cm, 100), null);
});
// (Extra, not used by the page.) The optional mean check passes a correct simulation, fails one whose
// mean is shifted, and almost never fails a correct one (at most 1 of 25).
test('V1 mean check: PASS on a correct simulation, FAIL when the mean is wrong, rarely false-alarms', () => {
  const { cm } = build(BD);
  const r = C.runToEnd(new C.EnsembleRunner(cm, { N: 1000, grid: new Float64Array(0), seed: 3, tEnd: 100, keepFinals: true }));
  const v = C.v1Stats(cm, r.finals, undefined, 100);
  ok(v.meanChecked); eq(v.rows[0].meanStatus, 'PASS'); near(v.rows[0].expectedMean, 100 * (1 - Math.exp(-10)), 1e-6);
  const bad = C.v1Stats(cm, r.finals.map(f => Array.from(f, x => x + 5)), undefined, 100);   // right spread, wrong mean
  eq(bad.rows[0].meanStatus, 'FAIL'); eq(bad.overall, 'FAIL');
  eq(C.v1Stats(build(DEFAULT).cm, [[100, 100, 0]], undefined, 10).meanChecked, false);
  let fails = 0;                                              // 3 standard errors: about 0.3% false alarms
  for (let sd = 1; sd <= 25; sd++) {
    const rr = C.runToEnd(new C.EnsembleRunner(cm, { N: 1000, grid: new Float64Array(0), seed: sd * 101, tEnd: 100, keepFinals: true }));
    if (C.v1Stats(cm, rr.finals, undefined, 100).rows[0].meanStatus !== 'PASS') fails++;
  }
  ok(fails <= 1, 'mean check failed ' + fails + ' of 25 correct simulations');
});
// The first-order chain $Xo -> S1 -> S2 -> is Poisson at steady state, so V1 passes for S1 and S2.
test('V1 mean check: the 3-step pathway passes both checks at its steady state', () => {
  const { cm } = build(PATH3);
  const r = C.runToEnd(new C.EnsembleRunner(cm, { N: 1000, grid: new Float64Array(0), seed: 5, tEnd: 30, keepFinals: true }));
  const v = C.v1Stats(cm, r.finals, undefined, 30);
  eq(v.overall, 'PASS', JSON.stringify(v.rows.map(x => [x.species, x.mean, x.expectedMean, x.ratio, x.status, x.meanStatus])));
});
// The orange Poisson curve on the V1 histogram: for mean 3 and 1000 values, the bar for 0 must hold
// 1000*e^-3 and the bar for 3 must hold 1000*e^-3*3^3/3!, and all bars together about 1000.
test('Poisson overlay: expected bin counts agree with a hand calculation', () => {
  const h = C.histogram([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  const e = C.poissonExpected(h.edges, 3, 1000);
  near(e[0], 1000 * Math.exp(-3), 1e-9); near(e[3], 1000 * Math.exp(-3) * 27 / 6, 1e-9);
  near(e.reduce((p, q) => p + q, 0), 1000, 1);
  const wide = C.histogram(Array.from({ length: 201 }, (_, i) => i));
  eq(wide.counts.length, 34); eq(wide.edges[1] - wide.edges[0], 6);   // 201 integers -> bins 6 integers wide
  near(C.poissonExpected(wide.edges, 100, 1000).reduce((p, q) => p + q, 0), 1000, 0.5);
  eq(C.poissonExpected(h.edges, 0, 1000), null);
});
// "Show CSV below plot" must show exactly the lines of the file the download button saves.
test('CSV preview: shows exactly the lines of the downloaded file; checksum equals the file checksum', () => {
  const { cm } = build(DEFAULT);
  const r = C.runToEnd(new C.SingleRunner(cm, 4, 100));
  const text = C.singleRunCSV(cm.names, r.log), lines = text.split('\n');
  const src = C.singleRunSource(cm.names, r.log);
  const pv = C.csvPreview(src, 5, 3);
  ok(pv.omitted > 0 && pv.nRows === r.log.n);
  for (const l of pv.lines) if (!l.gap) eq(l.text, lines[l.no - 1], 'line ' + l.no);
  eq(pv.lines[pv.lines.length - 1].no, lines.length - 1, 'last shown line is the last data line');
  eq(pv.lines.filter(l => l.gap)[0].gap, pv.omitted);
  eq(C.csvHash(src), C.fnv1a(text));
  eq(C.csvPreview(src, 1e9, 0).lines.length, lines.length - 1, 'everything shown when it all fits');
  const res = C.runToEnd(new C.EnsembleRunner(cm, { N: 5, grid: C.makeGrid(50, 5), seed: 2, tEnd: 50 })).result();
  const et = C.ensembleCSV(res);
  eq(C.csvHash(C.ensembleSource(res)), C.fnv1a(et));
  eq(C.csvHash(C.textSource(et)), C.fnv1a(et));
  eq(C.csvPreview(C.textSource(et), 1e9, 0).lines.map(l => l.text).join('\n') + '\n', et);
});
// Comparing two CSV texts: identical files are reported identical; different ones give the first
// line where they differ.
test('makeComparison reports identical and different files correctly', () => {
  const x = 'time,A\n0,5\n1,4\n', y = 'time,A\n0,5\n1,3\n';
  ok(C.makeComparison('single', 'a', 1, x, 'b', 1, x).cmp.identical);
  const d = C.makeComparison('single', 'a', 1, x, 'b', 2, y);
  ok(!d.cmp.identical && d.cmp.firstDiffLine === 3 && d.a.seed === 1 && d.b.seed === 2);
});
const SEC2 = k4 => 'J1: A + B -> C; k1\nJ2: C -> A + B; k2\nJ3: 2 A -> D; k3\nJ4: -> A; k4\nJ5: D -> ; k5\n$X -> A; k6\nA=100\nB=50\nC=0\nD=0\nX=10\nk1=0.001\nk2=0.1\nk3=0.0005\nk4=' + k4 + '\nk5=0.05\nk6=0.2\n';
const ensStats = (txt, seed, N, tEnd, dt) => {
  const cm = C.compileModel(C.parseModel(txt));
  return C.ensembleStats(C.runToEnd(new C.EnsembleRunner(cm, { N, grid: C.makeGrid(tEnd, dt), seed, tEnd })).result(), cm.boundary);
};
// V2. Reading tellurium_ensemble.csv: our own ensemble CSV reads back with the same numbers, $ species
// are left out (as in the Tellurium script), and a badly formed file gives a clear message.
test('V2: normal quantile, CSV reading and species/time matching', () => {
  near(C.normalQuantile(0.975), 1.959964, 1e-5); near(C.normalQuantile(0.9986501019683699), 3, 1e-6); near(C.normalQuantile(0.5), 0, 1e-12);
  const cm = C.compileModel(C.parseModel(SEC2(2))), grid = C.makeGrid(50, 10);
  const res = C.runToEnd(new C.EnsembleRunner(cm, { N: 20, grid, seed: 3, tEnd: 50 })).result();
  const parsed = C.parseEnsembleCsv(C.ensembleCSV(res));           // the platform's own CSV reads back
  eq(parsed.species.map(s => s.name).join(), 'A,B,C,D,X'); eq(parsed.times.length, grid.length);
  near(parsed.species[0].mean[3], res.mean[0 * res.G + 3], 0); near(parsed.species[1].sd[2], res.sd[1 * res.G + 2], 0);
  eq(C.ensembleStats(res, cm.boundary).species.map(s => s.name).join(), 'A,B,C,D', 'boundary species left out, as in the Tellurium script');
  const bad = t => { try { C.parseEnsembleCsv(t); return null; } catch (e) { return e.message; } };
  ok(bad('t,A_mean,A_sd\n0,1,0\n').includes('"time"')); ok(bad('time,A_mean\n0,1\n').includes('pairs'));
  ok(bad('time,A_mean,A_sd\n0,1\n').includes('Line 2')); ok(bad('time,A_mean,A_sd\n').includes('no data rows')); ok(bad('time,A_mean,A_sd\n0,x,0\n').includes('not numbers'));
});
// V2 PASS RULE ("almost all |z| below 3, no consistent drift"). Two ensembles of the same model with
// different seeds must PASS; an ensemble compared with itself has z = 0; and if one rate constant is
// 30% higher (k4 = 2.6 instead of 2) V2 must FAIL. allowedBeyond3 gives how many stretches of |z| > 3
// chance allows: 0 for 2 comparisons, 6 for 800.
test('V2: two correct simulations agree; a 30% change in a rate constant is caught', () => {
  const a = ensStats(SEC2(2), 11, 300, 50, 10);
  const same = C.compareEnsembles(a, ensStats(SEC2(2), 12, 300, 50, 10));
  ok(same.ok && same.pass, 'same model should pass; worst z ' + same.worst.z);
  ok(same.nComparisons > 20 && same.species.every(sp => sp.excursions <= sp.allowed && !sp.drift));
  eq(C.allowedBeyond3(2, 0.01), 0); eq(C.allowedBeyond3(800, 0.01), 6);       // Binomial(m, 0.0027) at 99%
  eq(C.compareEnsembles(a, a).worst.z, 0, 'an ensemble agrees with itself exactly');
  const diff = C.compareEnsembles(a, ensStats(SEC2(2.6), 13, 300, 50, 10));
  ok(diff.ok && !diff.pass, 'k4 +30% must fail'); eq(diff.species.find(s => s.name === 'A').pass, false);
});
// V2 with typed values (end time only): a 0.3% difference is noise and passes, 20% too high fails.
// Files whose times or species do not match the platform's are reported instead of compared wrongly.
test('V2: typed means and SDs at the end time; mismatched grids and species are reported', () => {
  const a = ensStats(SEC2(2), 21, 400, 50, 10), end = a.times.length - 1;
  const typed = (f, n) => ({ times: Float64Array.of(a.times[end]), n, species: a.species.map(s => ({ name: s.name, mean: Float64Array.of(f(s.mean[end])), sd: Float64Array.of(s.sd[end]) })) });
  ok(C.compareEnsembles(a, typed(m => m * 1.003, 400)).pass, 'a 0.3% difference in the means is just noise');
  const off = C.compareEnsembles(a, typed(m => m * 1.2, 400)); ok(!off.pass && off.species.every(s => !s.pass), 'means 20% too high must fail');
  const noGrid = C.compareEnsembles(a, { times: Float64Array.of(3.3, 7.7), n: 400, species: a.species });
  eq(noGrid.ok, false); ok(noGrid.error.includes('No time points in common'));
  const sub = C.compareEnsembles(a, { times: a.times.slice(2), n: 400, species: a.species.slice(0, 2).concat([{ name: 'Q', mean: a.times.slice(2), sd: a.times.slice(2) }].map(s => ({ name: 'Q', mean: s.mean, sd: s.sd }))) });
  ok(sub.ok && sub.times.length === a.times.length - 2 && sub.missingInPlatform.join() === 'Q' && sub.missingInOther.join() === 'C,D');
  eq(C.compareEnsembles(a, { times: a.times, n: 400, species: [{ name: 'Z', mean: a.times, sd: a.times }] }).ok, false);
  eq(C.compareEnsembles(a, Object.assign({}, a, { n: 1 })).ok, false);
});
// The downloaded run_tellurium.py contains the end time, step and number of runs, the model itself,
// and calls Tellurium's r.gillespie (with seed SEED + i for run i) - not a separate model.ant file.
test('V2: the Tellurium script is generated with the right settings and valid Python', () => {
  const ant = C.exportAntimony(build(DEFAULT).m);
  const src = C.telluriumScript({ tEnd: 60, dt: 0.5, runs: 500, antimony: ant });
  ok(src.includes('END_TIME = 60') && src.includes('STEP = 0.5') && src.includes('RUNS = 500'));
  ok(src.includes('te.loada(ANTIMONY)'));
  ok(src.includes('r.gillespie(0, END_TIME, points, selections, seed=SEED + i)'), "the script runs Tellurium's r.gillespie");
  ok(!src.includes('r.simulate('), 'the script does not use r.simulate');
  ok(src.includes('J1: A + B -> C; k1*A*B') && src.includes('k1 = 0.001'), 'model text is embedded in the script');
  ok(!src.includes('open(os.path.join(here, "model.ant"))'), 'script must not read a separate model.ant');
});
// V3. Same seed -> identical CSV; different seeds -> different CSV; typed-back and saved seeds
// reproduce the run; for single runs and ensembles. All must pass on the default model.
test('V3: every seed check passes on the default model', () => {
  const { cm } = build(DEFAULT);
  for (const c of C.buildV3Checks(cm, { tEnd: 100, N: 8 })) { const r = c.run(); ok(r.pass, c.name + ' — ' + r.detail); }
});
// The evidence V3 shows: checksums (checked against published FNV-1a values), the first differing
// line, and reading a CSV back into columns for the overlay plot.
test('V3 evidence: checksums, first differing line and parsed columns are right', () => {
  const x = 'time,A\n0,5\n1,4\n2,3\n', y = 'time,A\n0,5\n1,4\n2,9\n';
  const same = C.compareText(x, x), diff = C.compareText(x, y);
  ok(same.identical && same.diffLines === 0 && same.hashA === same.hashB && same.rowsA === 3);
  ok(!diff.identical && diff.firstDiffLine === 4 && diff.diffLines === 1 && diff.hashA !== diff.hashB);
  eq(C.fnv1a(''), '811c9dc5'); eq(C.fnv1a('a'), 'e40c292c'); // published FNV-1a test vectors
  const p = C.parseCsvText(x);
  eq(p.names.join(), 'A'); eq(p.n, 3); eq(Array.from(p.t).join(), '0,1,2'); eq(Array.from(p.cols[0]).join(), '5,4,3');
});
// Every V3 check returns the two files it compared, and its verdict agrees with the files.
test('V3 evidence: every check hands back the two files it compared', () => {
  const { cm } = build(DEFAULT);
  for (const c of C.buildV3Checks(cm, { tEnd: 50, N: 4, seed: 9 })) {
    const r = c.run(); ok(r.pairs.length >= 1, c.name);
    for (const p of r.pairs) {
      eq(p.cmp.identical, p.a.text === p.b.text, 'verdict agrees with the files');
      eq(p.cmp.hashA === p.cmp.hashB, p.cmp.identical, 'checksums agree with the verdict');
      ok(C.parseCsvText(p.a.text).n > 0 && C.parseCsvText(p.b.text).n > 0);
    }
  }
});
// A model where nothing can happen (A = 0) gives the same file for every seed, so the
// "different seeds differ" check must FAIL - V3 must not pass a simulator that ignores the seed.
test('V3: reports failure when the model never fires', () => {
  const { cm } = build('J1: A -> B; k\nA=0\nB=0\nk=1\n');
  ok(C.buildV3Checks(cm, { tEnd: 10, N: 4 }).some(c => !c.run().pass));
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
