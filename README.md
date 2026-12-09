# Stochastic Reaction Simulator

**Authors:** Meera Kohli and Kellen Miles, with Claude (Anthropic) as an AI assistant.

This README follows the nine parts of our specification document. Each part says what we built and where to find it in the code.

**Contents**

1. What the platform does
2. The model language
3. The Gillespie algorithm, with a walk-through of our code
4. The time grid, ensemble mean and standard deviation
5. The user interface
6. Validation plan
7. Language and framework
8. Who does what
9. Milestones and unit tests

Also: Running it · Files · Known limitations · Credits

---

## Running it

* **Online:** open the GitHub Pages link for this repository. There is nothing to install.
* **Locally:** open `index.html` in a browser, or run `python3 -m http.server` in this folder and visit `http://localhost:8000`.
* **Publishing:** put all the files in the root of a GitHub repository, then go to Settings → Pages → "Deploy from a branch" → `main` / root. The site appears at `https://<user>.github.io/<repo>/`.
* **Unit tests:** run `node test_core.js` (it should end with "37 passed, 0 failed").

## Files

| File | What it contains |
|---|---|
| `core.js` | The UI-free core, all our own code with no libraries. It holds the parser, stoichiometry and propensities, seeded random numbers, the Gillespie loop, the grid, ensembles, CSV writers, Antimony export, and the maths for V1, V2 and V3. The Gillespie part is commented line by line. |
| `plot.js` | Step-function plot (shaded ±1 SD bands, zoom, PNG export) and the V1 histogram with a Poisson overlay |
| `app.js`, `index.html`, `style.css` | The interface: buttons, panels, and what is shown after each action |
| `test_core.js` | The unit tests |

---

## 1. What the platform does

The platform is a web page, hosted on GitHub Pages. It lets a biologist with no programming background write, simulate and analyse a stochastic model of chemical or biological reactions. There is nothing to install, and all computation is done in the browser.

* **Write a model:** the user types a simple reaction model, following the grammar rules shown on the page, or loads one from a file.
* **Check it:** the platform checks the model and reports any errors by line number.
* **Simulate it:** the reactions are simulated as individual random events using the Gillespie algorithm, and the resulting step-like trajectories are plotted. They can be saved as a CSV file.
* **Run ensembles:** every run is different, so the user can run an ensemble of many simulations. The mean of each species over time is shown with a shaded band for its variability (±1 standard deviation), and these results can also be saved as a CSV file.
* **Repeat runs:** a seed box lets the user repeat any run exactly, and seeds can be saved for later.
* **Export:** the model can be exported as Antimony text, so it can be compared with other tools such as Tellurium.
* **Validate:** a validation panel runs the three checks (V1–V3) that show the simulator is correct.

## 2. The model language

The platform reads the model language of the assignment (Section 2), a subset of Antimony, so any model written in it also loads in Tellurium.

* **Statements:** one per line.
* **Blank lines and comments:** these are ignored. A comment starts with `#` (or `//`) and runs to the end of the line.

### Grammar

```
line        = reaction | value | comment | blank
reaction    = [ name ":" ] side "->" side ";" rate     (the name is optional)
side        = nothing | term { "+" term }
term        = [ count ] [ "$" ] species        count = positive whole number (1, 2, ...)
rate        = constant-name                    (or, from our own export, the explicit mass-action
                                                law such as  k1*A*B  or  k3*A*(A-1)/2)
value       = name "=" number                  species: whole number >= 0; rate constant: number >= 0
name        = a letter or _ followed by letters, digits or _
```

The Section 2 example, which loads as written:

```
# Reactions: optional name, reactants -> products, semicolon, rate constant
J1: A + B -> C; k1
J2: C -> A + B; k2
J3: 2 A -> D; k3           # integer stoichiometry
J4: -> A; k4               # synthesis from nothing
J5: D -> ; k5              # degradation to nothing
$X -> A; k6                # $ marks a species whose amount never changes

A = 100
B = 50
C = 0
D = 0
X = 10

k1 = 0.001
k2 = 0.1
k3 = 0.0005
k4 = 2
k5 = 0.05
k6 = 0.2
```

### Rules

* **Reaction names are not needed.** Write a reaction as `A + B -> C; k1`; reactions without a name are numbered J1, J2, … by their position (the sixth reaction above becomes J6). A name can still be given (`J1: A + B -> C; k1`), and it is kept.
* **Empty sides:** either side may be empty (`-> A`, `D ->`). An empty side means nothing is consumed or produced.
* **Stoichiometry:** a positive whole number (`2 A`). `A + A` is read as `2 A`.
* **At most two reactant molecules:** the reactant coefficients must sum to 2 or less (`A + B`, `2 A`, `A`, or nothing).
* **Boundary species:** a species written with `$` appears in the propensity, but its count never changes.
* **Every species and every rate constant must be given a value.** A missing value is an error that names the missing symbol and its line.
  * The one exception: a `$` species that only ever appears as a product never enters any rate, so its value cannot matter. It is given 0, with a warning.
* **Mass action only:** the rate law is always mass action (Section 3 below).
* **Syntax errors:** anything else on a line is a syntax error. Every error reports the line number, the offending line and a plain description, for example `Line 12: no value given for "k3"`.
* **Errors we also catch:**
  * reversible arrows (`<->`; write two reactions instead)
  * a reaction name used twice
  * a value given twice
  * a name used as both a species and a rate constant
  * a number written where the rate constant's name should be
  * a non-whole or negative species count
* **A model with errors is never run.**

*Code:* `parseModel`, `compileModel` and `summarizeModel` in `core.js`. Tests: the "Parser" group in `test_core.js`.

## 3. The Gillespie algorithm

### In our own words

The Gillespie direct method simulates the reactions one at a time, as random events. At each step two random numbers between 0 and 1 are drawn: the first decides **when** the next reaction happens, and the second decides **which** reaction it is.

**Propensity.** Each reaction has a propensity a = c · h.

* *c* is the stochastic rate constant, the value given in the model.
* *h* is the number of distinct combinations of reactant molecules available:

  h = ∏ᵢ C(Xᵢ, sᵢ) = ∏ᵢ Xᵢ! / (sᵢ! (Xᵢ − sᵢ)!)

  Here Xᵢ is the current count of reactant *i* and sᵢ is its stoichiometry.

With at most two reactant molecules, this gives the four cases of the assignment:

| Reaction | h | Propensity a |
|---|---|---|
| `-> …` | 1 | k |
| `A -> …` | A | k·A |
| `A + B -> …` | A·B | k·A·B |
| `2 A -> …` | A(A−1)/2 | k·A·(A−1)/2 |

The total propensity is a₀ = Σⱼ aⱼ, the rate at which *something* happens.

**First random number: when.** The time until the next reaction is exponentially distributed with rate λ = a₀. Its cumulative distribution P(τ) = 1 − e^(−a₀τ) is the probability that a reaction has happened by time τ. Rearranging gives τ = −ln(1 − P) / a₀.

Drawing P uniformly at random and setting R₁ = 1 − P gives

  **τ = −ln(R₁) / a₀**

The generator gives a number *u* in [0, 1). We use R₁ = 1 − *u*, which lies in (0, 1] and so is never 0. This matters because ln(0) is −∞, which would give an infinite waiting time.

**Second random number: which.** The time of the next reaction is now decided, but not which reaction it is. Each reaction's chance is its share of the total, aⱼ / a₀. Picture the propensities laid end to end on a line of length a₀. We draw R₂ and choose the reaction whose segment contains R₂·a₀: the first *j* with a₁ + … + aⱼ > R₂·a₀.

**Fire and repeat.**

* **Fire:** advance the clock by τ, change the counts by the chosen reaction's stoichiometry (boundary species never change), and record the time and the new counts.
* **Repeat:** keep going until the next reaction would come after the end time. That reaction is not applied, and the counts stay as they are up to the end time.
* **Stop early:** if a₀ = 0, no reaction can ever happen again, so the run stops.

### Walk-through: our specification's outline, step by step, with the code

Our specification describes the Gillespie algorithm in six steps. Below, each step is quoted from the specification, followed by the code in `core.js` that carries it out and a note on what that code does. All of the code is in `core.js`, where every line of the loop is commented.

**Before the first step: the model is compiled once** (`compileModel`).
* **The state:** species are numbered 0, 1, 2, …, and the state of the system is one array `x` of counts.
* **What is pre-computed for each reaction:**
  * `c`, the rate constant's value
  * `rIdx` and `rSt`, which species are reactants and how many molecules of each (1 or 2); these are all the propensity needs
  * `dIdx` and `dVal`, which species change when it fires, and by how much (products minus reactants). `$` species are left out, which is why they never change. The `dVal` columns are the stoichiometry matrix.

#### Step 1. Two random numbers

> *"The Gillespie algorithm will be implemented first by randomly generating two numbers between 0 and 1."*

```js
const r1 = r1From(this.rng()), r2 = this.rng();     // in Simulation.step
const r1From = u => 1 - u;                          // u is in [0, 1), so r1 is in (0, 1]
```

* **Where the numbers come from:** `this.rng()` returns the next uniform number between 0 and 1 from the run's random stream. Both numbers are drawn on every step, always in this order, so a given seed always produces the same sequence.
* **The seed and the streams:** each stream comes from the seed (`makeStreamRng`). As in NumPy, `SeedSequence` mixes the seed with the run number into the starting state of a `PCG64` generator, so every run of an ensemble has its own independent stream, and a single run uses stream 0.
* **Checked against NumPy:** run *i* of seed *S* gives exactly the numbers of `np.random.Generator(np.random.PCG64(np.random.SeedSequence(S).spawn(n)[i])).random()` in Python, which the unit tests check.

#### Step 2. The first random number gives the waiting time

> *"The first random number is implemented in the cumulative distribution function P(t) = 1 − exp(−λt) … rearranged such that the period τ = −ln(1 − P)/λ. This λ can also be written as the propensity a₀. Random number R₁ = 1 − P."*

```js
const tn = this.t + (-Math.log(r1) / a0);           // tau = -ln(R1) / a0, added to the clock
```

* **The formula:** `r1` is R₁ = 1 − P, so `-Math.log(r1) / a0` is τ = −ln(1 − P)/a₀, the waiting time to the next reaction, and `tn` is the time it happens.
* **Why r₁ is never 0:** the generator's *u* can be exactly 0 but never 1, so r₁ = 1 − *u* is never 0. That keeps ln(r₁) finite and τ never infinite.

#### Step 3. The propensities

> *"Propensity is given by the formula a₀ = h × c where h is the number of reaction combinations available ∏ᵢ Xᵢ! / (sᵢ!(Xᵢ − sᵢ)!), and c is the stochastic rate constant."*

```js
function propensity(rx, x) {
  let h = 1;
  for (let j = 0; j < rx.rIdx.length; j++) {
    const X = x[rx.rIdx[j]];                     // current count of this reactant
    h *= rx.rSt[j] === 1 ? X : X * (X - 1) / 2; // ways to pick 1 molecule: X;  2 molecules: X(X-1)/2
  }
  return rx.c * h;                               // a = c * h
}
```

* **What h is:** Xᵢ! / (sᵢ!(Xᵢ − sᵢ)!) is "Xᵢ choose sᵢ", the number of ways to pick sᵢ reactant molecules out of the Xᵢ available. A reaction has at most two reactant molecules, so sᵢ is 1 or 2, and the formula becomes:
  * **one molecule:** there are X ways to pick it
  * **two molecules of the same species:** there are X(X − 1)/2 ways, the number of distinct pairs. Picking molecule 1 then molecule 2 is the same pair as picking 2 then 1, hence the /2.
* **The four cases:** multiplying over the reactants gives exactly the four rates of the assignment: k, k·A, k·A·B and k·A·(A−1)/2.
* **Not enough molecules:** if there are too few (for example A = 1 for `2 A ->`), h is 0, so the reaction cannot fire.

The total a₀ is the sum over all reactions, computed at the start of every step:

```js
let a0 = 0;
for (let i = 0; i < n; i++) { a[i] = propensity(rxs[i], this.x); a0 += a[i]; }
if (!(a0 > 0)) { this.done = true; return; }        // a0 = 0: nothing can ever happen again
```

* **Where c comes from:** in our platform, c is simply the value the user gives the rate constant in the model.

#### Step 4. The second random number picks the reaction

> *"The second random number R₂ determines which reaction occurs. a₀ is given as the sum of propensities for all possible reactions … R₂ determines, based on the propensity-fraction of the total propensity, which of the given reactions will occur."*

```js
let target = r2 * a0, acc = 0, j = 0;
for (; j < n; j++) { acc += a[j]; if (target < acc) break; }
```

* **How it works:** the propensities are laid end to end on a line of length a₀, and `r2 * a0` is a random point on that line. The loop walks along the line and stops at the reaction whose segment contains the point, so reaction *j* is chosen with probability aⱼ/a₀, its "propensity-fraction".
* **A rounding detail:** if rounding leaves `target` exactly equal to the total, the file takes the last reaction that can fire.

#### Step 5. Record the time, update the counts, continue until the final time

> *"Time will be recorded, new species levels will be determined, and this will continue until time ≥ the specified final time."*

```js
if (tn > this.tEnd) { this.done = true; return; }   // next reaction would be after the end: stop

const rx = rxs[j];
for (let k = 0; k < rx.dIdx.length; k++) this.x[rx.dIdx[k]] += rx.dVal[k];   // new species levels
this.t = tn;                                                                   // time recorded
```

* **Firing:** the chosen reaction's column of the stoichiometry matrix is added to the counts, and the clock moves to the new time.
* **The log:** `SingleRunner` calls `step()` again and again and logs (time, counts) after every firing. The log also has a row at t = 0 and a final row at the end time.
* **When it stops:** as soon as the next reaction would come after the end time. That reaction is not applied, and the counts stay as they are up to the end time.
* **What the log is used for:** the plot draws it as a step function, and Download CSV writes it: a header `time, A, B, …` and one row per firing (`singleRunCSV`). A run stops at 2,000,000 events, and the page says so.

#### Step 6. Reading the runs at regular times

> *"Next, an algorithm will sort data by linear time. Because τ will not match integers, we can take the calculated values at integer-time t by finding the last reaction before t and taking values at that time."*

* **Already in time order:** the firings are generated in increasing time order, so no sorting is needed.
* **The grid:** the regular times are the grid 0, Δt, 2Δt, … (with Δt chosen by the user, not only whole numbers), plus the end time (`makeGrid`).
* **Sampling:** `Gridder` gives each grid time the state after the last firing at or before it:

```js
// called just before each firing at time tn, with the state as it still is (before the firing)
before(tn, xOld) { while (this.idx < this.G && this.grid[this.idx] < tn) this._fill(xOld); }
// called when the run ends: the remaining grid times get the final state
finish(x) { while (this.idx < this.G) this._fill(x); }
```

* **How it works:** every grid time strictly before the firing gets the state before the firing. A grid time exactly at the firing time is filled afterwards, so it gets the new state ("at or before").
* **Ensembles:** they then average these grid values over the runs (Section 4 below).

#### Worked example, checked by hand in the tests

Take A → B with k = 1, starting from A = 2, with an end time of 2.

* **First step:** a₀ = 1·2 = 2. With R₁ = e⁻¹, τ = −ln(e⁻¹)/2 = 0.5, so the reaction fires at t = 0.5, giving A = 1, B = 1.
* **Second step:** a₀ = 1. With R₁ = e⁻², τ = 2, so the next firing would be at t = 2.5. That is past the end time, so it never happens.
* **Result:** the run is (0: A=2, B=0), (0.5: A=1, B=1), (2: A=1, B=1).

This is the unit test "tiny model checks out by hand".

## 4. The time grid, ensemble mean and standard deviation

* **Why a grid:** every run fires at different, irregular times, so runs cannot be averaged directly. Each run is first read on a common regular grid t₀ = 0, Δt, 2Δt, … The end time is always included as the last point. If Δt does not divide the end time, the end time is added, so the final value is never read early.
* **Sampling rule:** the value of a species at grid time t is its value at the **last firing at or before t**. A trajectory is a step function (constant between firings), and we read it at t; we never interpolate. A firing exactly on a grid time counts.
* **In code** (`Gridder`): just before a firing at time tₙ, every grid point strictly before tₙ that is still waiting gets the current state. A grid point exactly at tₙ is filled after the firing, which gives "at or before". When the run ends, the remaining grid points get the final state.
* **Statistics:** this gives an N × (M+1) set of values per species, one row per run. At each grid time,
  * mean = (1/N) Σᵢ xᵢ
  * SD = √( Σᵢ (xᵢ − mean)² / (N − 1) ), the sample standard deviation
* **Memory:** `EnsembleRunner` adds each finished run to a running mean and running sum of squares (Welford's method, which is numerically stable). It gives the same numbers as building the whole table, but memory stays the size of one grid however large N is.
* **Reproducibility:** run *i* uses random stream *i* of the seed, so the whole ensemble is reproducible from one seed.
* **Plot and CSV:** the ensemble plot shows the mean with a shaded ±1 SD band, and can overlay up to 20 individual runs. The ensemble CSV has the columns `time, A_mean, A_sd, B_mean, B_sd, …`.

*Code:* `makeGrid`, `Gridder`, `EnsembleRunner` and `ensembleCSV` in `core.js`.

## 5. The user interface

**Opening the page.** A new user sees a simple model already in the text box: A and B combine to form C.

```
# A and B bind to form C
J1: A + B -> C; k1

A = 100
B = 100
C = 0
k1 = 0.001
```

Pressing **Run** draws a stepped trajectory in a second or two. The user can then edit the numbers, change the end time and run again.

**Model.** The user types the model in a text box with line numbers, or loads a `.txt`/`.ant` file. **Save model** downloads the text.

* **Check model:** reports "Model OK" with a short summary (for example "3 species, 1 reaction, 1 rate constant"), or a list of errors. Each error gives the line number, the offending line and a plain description, and the line numbers turn red.
* **Grammar:** the rules are shown under **Model grammar**.
* **Errors:** a model with errors is never run.

**Run.** The user sets the end time and presses **Run**.

* **Species toggles:** choose what is plotted against time. Trajectories are drawn as step functions, never smooth lines.
* **Zoom:** drag a box to zoom, scroll to zoom in or out, and double-click to reset.
* **Download PNG:** saves the plot.
* **Long runs:** they show progress and can be cancelled.
* **Download CSV:** saves the run, with the seed and date in the file name.

**Ensemble.** The user sets the number of runs N (default 200) and the grid spacing (default: the end time ÷ 100), each with a slider, and presses **Run ensemble**. The platform computes the mean and SD of every species across the runs and plots the mean with a shaded ±1 SD band. **Show individual runs** overlays individual runs, and **Download ensemble CSV** saves the gridded means and SDs.

**Seed.** Next to the Run button is a **Seed** box, with a line of text underneath that is always visible:

> A seed is a number that controls the randomness of a run. Using the same seed with the same model gives exactly the same result every time. Leave blank for a new random run.

* **Blank box:** the platform picks a seed and shows it in the box after the run.
* **Save seed:** after each run, a **Save seed** button appears next to the seed used. If the user likes a run, they press it; if not, nothing is stored.

**Saved seeds.** This panel lists each saved seed with the date and time, the run type (single run or ensemble) and the settings. Clicking an entry restores them.

**Export Antimony.** This shows the model as Antimony text with every mass-action rate law written out (for example `J1: A + B -> C; k1*A*B`) and downloads it as a `.ant` file that Tellurium can load.

**Show CSV below plot.** Ticking this shows the CSV file for the selected mode (single run or ensemble), with line numbers, exactly as the download button saves it. Above the file it shows the run type, seed, end time, number of rows and a checksum, and it warns "Not up to date" if the model, seed or other settings have changed since the file was made.

**Show validation.** This opens the validation checks in a side panel (below the plot on narrow screens). There is one button for each check: V1, V2 and V3. Each shows a clear PASS/FAIL.

## 6. Validation plan

We convince ourselves and others that the simulator is correct in two ways:

* **Unit tests** check every part against hand-calculated answers (Section 9).
* **Three validation checks** run inside the platform.

### V1 · Steady-state spread

* **What it does:** V1 runs the current model 1000 times to a long end time. For every species it reports the mean and variance of the final value across the 1000 runs, the ratio variance ÷ mean, and a histogram of the final values. A Poisson distribution with the same mean is drawn over the bars.
* **Your own models:** V1 works on any model in the text box, so a user can check the spread of their own model.
* **Pass:** variance ÷ mean is within 10% of 1.
* **Model to use:** **Load birth–death example model** loads `-> X; kb`, `X -> ; kd` with mean kb/kd = 100. This model should pass.
* **Which models pass:** variance = mean is a property of models whose reactions are all zero- or first-order with a steady state, such as birth–death or a chain like `$Xo -> S1 -> S2 -> `. Their steady state is Poisson.
* **Why 10%:** even for a perfect simulator, the ratio from 1000 runs scatters by about √(2/999) ≈ 4.5%, so 10% is about 2.2 standard errors.
* **Models that are not Poisson:** a model with two-molecule reactions or a conserved total (`A + B -> C`, or the Section 2 example) has variance ÷ mean genuinely below 1, so V1 correctly reports FAIL on it.

*Code:* `btnV1` in `app.js`; `v1Stats`, `histogram` and `poissonExpected` in `core.js`.

### V2 · Agreement with Tellurium

1. **Pick a model:** any model with at least three reactions. **Load Section 2 example model** on the V2 panel loads the six-reaction example from the assignment and sets the end time to 100 and the number of runs to 500.
2. **Download the script:** `run_tellurium.py` is a ready-made script with the model, end time, grid spacing and number of runs (default 500) written inside it. `model.ant` is also available, but it is not needed to run the script.
3. **Run it:** outside the platform, run `pip install tellurium matplotlib numpy`, then `python run_tellurium.py`. It loads the model with `te.loada` and runs Tellurium's own Gillespie simulator 500 times. Each run is `r.gillespie(0, END_TIME, points, selections, seed=SEED + i)`: it starts from the initial amounts (`r.reset()`), reports the counts at `points` evenly spaced times (every grid-spacing time units, the same grid as the platform), and uses seed SEED + i, so the whole Tellurium ensemble can be repeated. The script prints how many of the runs are different, as a check that the seeds are really used. It then prints the mean and SD of each species at the end time, plots mean ± 1 SD, and saves `tellurium_ensemble.csv` in the same format as our ensemble CSV.
4. **Compare:** on the V2 panel, **upload** that file, or **type** the printed means and SDs.
5. **The platform's side:** the platform then runs 500 runs of the same model in our simulator on the same time grid. It compares the gridded means and SDs with the Tellurium values for every species at every grid time (only the end time for typed values).
6. **The comparison:** two simulators never give exactly the same averages, because each average comes from random runs. So each difference is turned into a z-score:

   z = (mean₁ − mean₂) ÷ √(SD₁²/500 + SD₂²/500)

   The same is done for each SD, using the standard error of a sample SD.
7. **Pass (our specification's rule): almost all |z| below 3, with no consistent drift.**
   * **Almost all below 3.** Even when both simulators are right, each |z| is above 3 with a chance of about 1 in 370, so a few can be. Neighbouring grid times share the same runs, so a chance excursion above 3 usually lasts a few grid points in a row. The platform therefore counts separate *stretches* of consecutive grid times with |z| above 3, and allows as many as chance alone would give 99% of the time. For a species compared at 101 grid times (202 comparisons), that is 3.
   * **No consistent drift.** A real difference keeps |z| above 3 for a long stretch. That would count as only one stretch, so a species also fails if more than 10% of its comparisons (and at least 3) have |z| above 3.
   * **Each species is judged separately.** V2 passes when every species passes.
   * **What the page reports:** how many |z| are above 3 (and how many chance would give), the largest |z|, and a table of platform and Tellurium means and SDs with their z-scores and the count above 3 for each species.
8. **How it was tested:** we made ensembles in the Tellurium file format and used the Section 2 model at 500 runs per side. Two correct simulations failed in only 1–2% of trials (1 of 100 at grid spacing 1, 2 of 100 at spacing 10, and 1 of 60 for the 3-step pathway at spacing 0.1). A 10% change in one rate constant failed 20 of 20 times, and a 5% change 16 of 20 times.

*Code:* the V2 handlers in `app.js`; `telluriumScript`, `parseEnsembleCsv`, `ensembleStats` and `compareEnsembles` in `core.js`.

### V3 · Seed test

* **What it compares:** the CSV files the platform writes, exactly.
* **The checks:** the page runs the same model twice with the same seed (the two outputs must be identical) and twice with different seeds (they must differ), for both single runs and ensembles. It also checks that a displayed random seed typed back in reproduces the run, and that a re-run from a saved seed reproduces the original CSV exactly.
* **Pass:** identical output for the same seed, and different output otherwise.
* **The evidence:** **Show the evidence** under each check shows the two files' checksums, row counts and first differing line, an overlay plot, and the two CSV files side by side with the differing lines highlighted. **Try it yourself** lets the user pick two seeds and compare the files.
* **Model that never fires:** this fails the "different seeds differ" check, because the seeds cannot be told apart.

*Code:* `btnV3` and `showV3Live` in `app.js`; `buildV3Checks`, `makeComparison` and `compareText` in `core.js`.

## 7. Language and framework

We built the platform in JavaScript as a static site on GitHub Pages. It is split into a UI-free core (`core.js`) and an interface on top (`app.js`, `plot.js`, `index.html`, `style.css`). The core is our own code:

* a line-numbered parser that builds the species list, stoichiometry matrix and propensity functions
* a Gillespie direct-method loop that uses a seeded random number generator
* our own step-function grid with the ensemble mean and SD

On top of it sits a panel-based interface:

* sliders for N and the grid spacing
* input boxes for the model text, end time and seed
* step-function plots with a shaded ±1 SD band and an optional individual-run overlay
* CSV export for single runs and gridded results

**Why JavaScript.**

* **Nothing to install:** it runs natively in the browser, so a biologist just opens a link.
* **Hosting:** GitHub Pages hosts only static files, which rules out Java (no browser runtime) and server-based Python.
* **Speed:** JavaScript is fast enough for Gillespie. A 1000-run ensemble of the birth–death model takes about half a second.
* **One language:** it makes interactive sliders and live updates easy, so the same language covers the algorithms, the validation tests and the interface.

## 8. Who does what

* **Meera Kohli:** front-end development. This covers the user interface with plots, sliders and graphs, and managing the testing suite.
* **Kellen Miles:** implementing the Gillespie algorithm, gridding the results, and producing mass-action rate laws from the stoichiometry matrix.
* **Together:** writing the documentation (the specification) that the AI assistant worked from.

## 9. Milestones and unit tests

### Milestones

| Milestone | Done when | Status | Where in the code |
|---|---|---|---|
| **M1 The parser.** Reads the model text and builds the species list, the stoichiometry (which species change, and by how much, in each reaction) and each reaction's propensity | Unit tests pass and errors report the right line numbers | Done | `parseModel`, `compileModel`, `propensity` |
| **M2 One simulation run.** Gillespie with a seeded random number generator, writing a single-run CSV | A tiny model checks out by hand and V3 passes | Done | `Simulation`, `SingleRunner`, `singleRunCSV`, `makeStreamRng` |
| **M3 Plotting and the page.** The stepped plot and the interface, published on GitHub Pages | A non-programmer opens the page and plots the default A + B → C model | Built; the non-programmer check is part of M7 | `plot.js`, `app.js`, `index.html` |
| **M4 Ensembles.** Gridding, mean and SD, the shaded band, the run overlay, the gridded CSV | Gridding tests pass and A → ∅ with rate k follows A₀e^(−kt) | Done | `makeGrid`, `Gridder`, `EnsembleRunner`, `ensembleCSV` |
| **M5 Antimony export.** The model written out as Antimony text | Export and reload gives the same model, and Tellurium loads the file | Export and reload done; not yet loaded in a real Tellurium | `exportAntimony` |
| **M6 The validation checks.** V1, V2 and V3 on the validation panel | All validation figures are ready for the final report | Done in the platform; V2 still needs a real Tellurium run | Section 6 above |
| **M7 Usability testing and polish.** Two volunteers who are not computer scientists try common tasks without help | The problems found are fixed and the README has screenshots | Not done yet | Suggested protocol below |

**Suggested M7 protocol.** Give two volunteers these tasks with no help, and note where they hesitate:

1. Plot the default model.
2. Change the end time and run again.
3. Fix a deliberately broken model using the error messages.
4. Run an ensemble and download the CSV.
5. Repeat a run exactly using a seed.

Then fix those spots and add screenshots here.

### The test file explained (`test_core.js`)

**How the file works.** `test_core.js` loads `core.js` (the simulator without the page) and runs it with `node test_core.js`.
* **Running a test:** each test is written as `test('what it checks', () => { ... })`. If anything inside fails, the test is reported as `FAIL` with a message saying what was expected; otherwise it prints `ok`. The run ends with "37 passed, 0 failed".
* **The three checks inside a test:**
  * `eq(a, b)`: *a* must equal *b* exactly.
  * `near(a, b, tol)`: *a* must be within *tol* of *b*, for numbers affected by rounding or randomness.
  * `ok(condition)`: the condition must be true.
* **Loading a model:** `build(text)` parses and compiles a model, and fails the test if the model has errors.
* **Repeatability:** every test that uses random numbers uses a fixed seed, so it gives the same result every time. Where randomness matters, the tolerance allows for normal random variation; for example, the ensemble test allows 4.5 standard errors.
* **Comments:** every test in the file has a comment above it explaining what it checks and why. The kinds of test are explained below.

**Hand-calculated tests** compare the code with numbers worked out on paper:
* **Propensities:** with A = 10 and B = 4 the four laws must give 2, 5, 4 and 9 (that is, k₀, k₁·A, k₂·A·B and k₃·A(A−1)/2).
* **Gillespie:** instead of random numbers, the test feeds in chosen numbers (u = 1 − e⁻¹, then u = 1 − e⁻²) to a run of A → B (k = 1, A = 2, end time 2). The first reaction must fire at exactly t = 0.5, and the second must be refused because it would happen at t = 2.5, after the end time. This is the worked example in Section 3.
* **Gridding:** a made-up trajectory (5 → 4 at t = 0.5, → 3 at t = 2, → 2 at t = 2.7) read on the grid 0, 1, 2, 3, 4 must give 5, 4, 3, 2, 2. The firing exactly at t = 2 counts.
* **Mean and SD:** three runs with values 2, 4 and 6 must give mean 4 and SD 2 (dividing by N − 1).

**Tests against known results:**
* **Decay:** for A → ∅, the ensemble mean must follow A₀e^(−kt).
* **Birth–death:** it must give variance ÷ mean ≈ 1 (V1).
* **Random numbers:** they must average ½ with variance 1/12, and they must match NumPy exactly.

**Tests that something is rejected:**
* **Bad models:** they must give the right error on the right line.
* **Bad CSV files:** they must give a clear message.
* **Changed rate constant:** a model with one rate constant changed by 30% must FAIL V2.
* **Model that never fires:** it must FAIL V3. A model where nothing happens gives the same file for every seed, so V3 must not pass a simulator that ignores the seed.

| Specification item | What is checked | Where in `test_core.js` |
|---|---|---|
| **Parser** | Valid models load; each kind of error reports the correct line number; a missing value names the missing symbol; duplicates and conflicts are caught; J1, J2, … numbering; the `$` product-only rule | Group "Parser" |
| **Propensities** | Each of the four rate laws matches hand-calculated numbers for a simple model | "each of the four rate laws matches hand calculation" |
| **Stoichiometry and boundary species** | Each reaction changes the right counts; `$` species never change | Group "Stoichiometry and boundary species" |
| **Gillespie** | The worked example (A → B, k = 1, A = 2) with chosen random numbers; the CSV starts at t = 0 and ends at the end time | Group "Gillespie / one run" |
| **Gridding** | A hand-made trajectory with known firing times, including one exactly on a grid time; the mean and SD of a tiny example by hand | Group "Gridding" |
| **Ensembles (M4)** | A → ∅ with rate k follows A₀e^(−kt) within sampling error | "A -> nothing follows A0 exp(-kt)" |
| **Antimony export** | Exporting a model and reading it back gives the same model; rate laws are written out explicitly | Group "Antimony export" |
| **Random numbers** | Uniform mean and variance; r₁ is never 0; seed parsing; exact agreement with NumPy's SeedSequence + PCG64; neighbouring seeds and runs are uncorrelated; a single run equals run 0 of an ensemble | Group "Random numbers" |
| **Validation** | V1 on birth–death and on a model whose species can end at 0; the Poisson overlay; V2 reads CSV files, passes two correct simulations and catches a changed rate constant; the V2 script is valid Python and calls `r.gillespie`; V3 passes, returns its evidence, and fails on a model that never fires | Group "Validation checks" |

Three tests (named "V1 mean check") test an extra exact-mean calculation in `core.js` that the page does not currently use.

## Known limitations

* **Tellurium not yet run:** `run_tellurium.py` is generated, syntax-checked, and tested end to end with a stand-in for Tellurium, but it has not been run against a real Tellurium install. The first run may need small changes. For example, if your Tellurium version does not accept `seed=` in `r.gillespie`, the script falls back to `r.setSeed`.
* **No usability testing yet:** M7 has not been done.
* **V1 only passes on Poisson models:** it passes only for models whose steady state is Poisson. That is correct behaviour, not a bug.
* **Saved seeds:** they stay in the browser where they were made.

## Credits

Built by **Meera Kohli** and **Kellen Miles**. **Claude** (Anthropic) was used as an AI assistant for writing and testing the code, following the course's specification-driven approach: the specification document was written first, and the code was built and checked against it.
