# Stochastic Reaction Simulator

A web page, hosted on GitHub Pages, that lets a biologist with no programming background write, simulate and analyse a stochastic model of chemical or biological reactions. There is nothing to install, and all computation happens in the browser.

The user types a reaction model (or loads one from a file), and the platform checks it and reports any errors by line number. It simulates the reactions as individual random events using the Gillespie algorithm and plots the step-like trajectories, which can be saved as a CSV file. Every run is different, so the user can also run an ensemble of many simulations and see the mean of each species over time, with a shaded band showing its spread (±1 standard deviation). Those results can also be saved as CSV. A seed box lets the user repeat any run exactly, and seeds can be saved for later. The model can be exported as Antimony text so it can be compared with Tellurium.

## Running it

* **Online:** open the GitHub Pages link for this repository.
* **Locally:** open `index.html` in a browser, or run `python3 -m http.server` in this folder and visit `http://localhost:8000`.
* **Publishing:** put all the files in the root of a GitHub repository, then go to Settings → Pages → "Deploy from a branch" → `main` / root. The site appears at `https://<user>.github.io/<repo>/`.

## Files

| File | What it contains |
|---|---|
| `core.js` | The UI-free core, all our own code: parser, stoichiometry and propensities, seeded random numbers, the Gillespie loop, gridding, ensembles, CSV writers, Antimony export, and the maths for V1, V2 and V3 |
| `plot.js` | Step-function plot (shaded ±1 SD bands, zoom, PNG export) and the V1 histogram with a Poisson overlay |
| `app.js`, `index.html`, `style.css` | The interface |
| `test_core.js` | Unit tests. Run them with `node test_core.js` |

## The model language

One statement per line. Blank lines and comments (`#` or `//` to the end of the line) are ignored.

```
J1: A + B -> C; k1        reaction:  [name:] reactants -> products; rate constant
J3: 2 A -> D; k3          positive whole-number stoichiometry
J4: -> A; k4              either side may be empty
$X -> A; k6               $X is a boundary species (unnamed reactions become J1, J2, ... in order)
A = 100                   species: a whole number of molecules, 0 or more
k1 = 0.001                rate constant: a number, 0 or more
```

* **Reactants:** at most two reactant molecules per reaction (`A + B`, `2 A`, `A`, or nothing).
* **Boundary species:** a species written with `$` appears in the propensity, but its count never changes.
* **Values:** every species and rate constant needs a value, and a missing one is reported with its name and line. One exception: a `$` species that only ever appears as a product never enters a rate, so it is given 0 with a warning.
* **Reaction names:** these are optional, and unnamed reactions are numbered by their position.
* **Errors:** anything else is a syntax error. The error gives the line number, the offending line and a plain description, for example `Line 12: no value given for "k3"`. A model with errors is never run.
* **Not supported:** reversible arrows (`<->`) are rejected; write a reversible reaction as two lines.
* **Antimony export reloads:** the explicit mass-action form written by Export Antimony (`J1: A + B -> C; k1*A*B`) loads back in.

*Code:* `parseModel`, `compileModel` and `summarizeModel` in `core.js`.

## Random numbers

* **Seeding:** one whole-number seed (0 to 9,007,199,254,740,991) controls every run. We use the same scheme as NumPy. `SeedSequence` mixes the seed with the run number into 128 bits of starting state for a `PCG64` generator, so every run in an ensemble gets its own independent random stream.
* **Reproducibility:** the same seed always gives the same streams. Run *i* does not depend on how many runs there are, and a single run is run 0, so it matches the first run of any ensemble with the same seed.
* **Blank seed:** if the seed box is left blank, the page picks a seed and shows it in the box after the run.
* **Checked against NumPy:** both algorithms are written out in `core.js`. Run *i* of seed *S* gives exactly the numbers that `np.random.Generator(np.random.PCG64(np.random.SeedSequence(S).spawn(n)[i])).random()` gives in Python. The unit tests check this against values produced by NumPy.
* **Precision:** each uniform number in [0, 1) uses the top 53 bits of the generator output.

*Code:* `seedSequencePool`, `seedSequenceWords`, `pcg64`, `makeStreamRng`, `randomSeed` and `parseSeed` in `core.js`.

## The Gillespie direct method

Each step works out when the next reaction happens and which one it is.

1. **Propensities.** Each reaction gets a propensity by mass action: `k` for `-> …`, `k·A` for `A -> …`, `k·A·B` for `A + B -> …`, and `k·A·(A−1)/2` for `2 A -> …` (the number of distinct pairs of A molecules). Their sum is a₀. If a₀ = 0, nothing can happen again and the run stops.
2. **First random number: when.** The waiting time is exponential with rate a₀. We draw *u* in [0, 1) and set r₁ = 1 − *u*, which lies in (0, 1] and so is never 0. Then τ = −ln(r₁)/a₀. If *t* + τ is past the end time, that reaction never happens and the run is over.
3. **Second random number: which.** We draw r₂ in [0, 1) and choose the first reaction *j* whose running total a₁ + … + aⱼ is greater than r₂·a₀. This gives each reaction a probability aⱼ/a₀.
4. **Fire it.** Set *t* = *t* + τ, apply the reaction's stoichiometry (boundary species never change), record (time, counts), and repeat.

A single run records every firing. The single-run CSV has a header `time, A, B, …`, a row at t = 0, one row per firing, and a final row at the end time. Single runs stop at 2,000,000 events and the page says so; use an ensemble for very busy models.

*Code:* `propensity`, `Simulation.step`, `SingleRunner` and `singleRunCSV` in `core.js`.

## Ensembles and the time grid

* **Why a grid:** every run fires at different times, so before averaging each run is read on a common grid t₀ = 0, Δt, 2Δt, … The end time is always included as the last point.
* **Sampling rule:** the value at grid time *t* is the value after the last firing at or before *t*. The step function is read at *t*, never interpolated, and a firing exactly on a grid time counts.
* **Result:** this gives an N × (M+1) set of values per species. The mean and the sample standard deviation (dividing by N − 1) are computed at each grid time.
* **Plot and CSV:** the plot shows the mean with a shaded ±1 SD band and can overlay up to 20 individual runs. The ensemble CSV has the columns `time, A_mean, A_sd, B_mean, B_sd, …`.

*Code:* `makeGrid`, `Gridder`, `EnsembleRunner` and `ensembleCSV` in `core.js`.

## The interface

* **Model box:** has line numbers, with Load file, Save model, Check model and Export Antimony. Lines with errors are marked in red.
* **Run panel:** sets the end time and the seed (with the always-visible note on what a seed is), and has the Run button. Long runs show progress and can be cancelled. After a run, **Save seed** stores the seed and settings in the browser.
* **Ensemble:** you set N and the grid spacing (each with a slider), then press **Run ensemble**.
* **Saved seeds:** lists the date and time, the run type and the settings. Clicking an entry restores them.
* **Plot:** species toggles, Single run / Ensemble, individual-run overlay, zoom, Download PNG, Download CSV and Download ensemble CSV. CSV file names contain the seed and the date. Ticking **Show CSV below plot** shows the file the download saves, says whether it is identical to the previous run's file, and highlights the lines that changed.
* **Show validation:** opens the V1–V3 checks in a side panel (below the plot on narrow screens).

## Validation

### V1 · Steady-state spread

* **What it does:** runs the model in the text box 1000 times to the chosen end time. For every species it reports the mean and variance of the final value, the ratio variance ÷ mean, and a histogram of the final values with a Poisson distribution of the same mean drawn over the bars.
* **Pass:** variance ÷ mean is within 10% of 1. The **Load birth–death example model** button loads a model that should pass.
* **Why 10%:** the variance ÷ mean = 1 property holds for models whose reactions are all zero- or first-order with a steady state, such as birth–death or a chain like `$Xo -> S1 -> S2 -> `. Their steady state is Poisson. Even for a perfect simulator, the ratio from 1000 runs scatters by about √(2/999) ≈ 4.5%, so 10% is about 2.2 standard errors.
* **Models that are not Poisson:** a model with two-molecule reactions or a conserved total (such as `A + B -> C`, or the Section 2 example) has variance ÷ mean genuinely below 1. On those models V1 correctly reports FAIL.

*Code:* `btnV1` in `app.js`; `v1Stats`, `histogram` and `poissonExpected` in `core.js`.

### V2 · Agreement with Tellurium

1. **Download the script:** `run_tellurium.py` has your model, end time, grid spacing and number of runs (default 500) written inside it. `model.ant` is also available, but it is not needed to run the script.
2. **Run it:** run `pip install tellurium matplotlib numpy`, then `python run_tellurium.py`. It runs the Gillespie ensemble in Tellurium, prints the mean and SD at the end time, and saves `tellurium_ensemble.csv` in the same format as our ensemble CSV.
3. **Compare:** under **Compare with Tellurium**, upload that CSV, or type the printed means and SDs. The page runs its own ensemble with the same settings and compares every mean and SD, for every species, at every shared time point.
4. **The comparison:** each difference becomes a z-score, z = (mean₁ − mean₂) ÷ √(SD₁²/N₁ + SD₂²/N₂) as in our specification, with the equivalent for SDs.
5. **Pass rule:** with hundreds of comparisons a few |z| above 3 happen by chance, so the pass limit grows with the number of comparisons. This keeps the overall false-alarm chance at 1%, and the limit is about 4.4 for 800 comparisons. The page also reports how many |z| are above 3, and a table of both means and SDs with their z-scores for each species.
6. **How it was tested:** we used ensembles in the Tellurium file format on the Section 2 model at 500 runs. 60 of 60 pairs of correct simulations passed, and a 10% change in one rate constant failed 20 of 20 times.

*Code:* the V2 handlers in `app.js`; `telluriumScript`, `parseEnsembleCsv`, `ensembleStats` and `compareEnsembles` in `core.js`.

### V3 · Seed test

* **What it does:** compares the CSV files the platform writes, byte for byte.
* **Pass:** for both single runs and ensembles, the same seed gives identical files and different seeds give different files. A displayed random seed typed back in reproduces the run, and a re-run from a saved seed reproduces the original file. Under **Show the evidence**, each check shows the two files' checksums, row counts and first differing line, an overlay plot, and the two CSV files side by side with the differing lines highlighted.
* **Try it yourself:** pick two seeds and see both files.
* **Model that never fires:** a model that fires no reactions fails the "different seeds differ" checks, because the seeds cannot be told apart.

*Code:* `btnV3` and `showV3Live` in `app.js`; `buildV3Checks`, `makeComparison` and `compareText` in `core.js`.

## Language and framework

JavaScript, as a static site on GitHub Pages, split into a UI-free core (`core.js`) and an interface on top (`app.js`, `plot.js`).

* **Nothing to install:** JavaScript runs natively in the browser, so a biologist just opens a link.
* **Hosting:** GitHub Pages hosts only static files, which rules out server-based Python.
* **Speed:** JavaScript is fast enough for Gillespie. For example, a 1000-run ensemble of the birth–death model takes about half a second.
* **Our own code:** the core uses no libraries. The parser, random numbers, Gillespie loop, gridding and statistics are all written by us.

## Who does what

* **Meera Kohli:** front end (interface, plots, sliders) and the testing suite.
* **Kellen Miles:** the Gillespie algorithm, gridding, and producing mass-action rate laws from the stoichiometry matrix.

## Milestones

| Milestone | Done when | Status | Where |
|---|---|---|---|
| M1 The parser | Unit tests pass; errors report the right line numbers | Done | `parseModel`, `compileModel`; tests under "Parser", "Propensities", "Stoichiometry" |
| M2 One simulation run | A tiny model checks out by hand; V3 passes | Done | `Simulation`, `SingleRunner`, `singleRunCSV`; test "tiny model checks out by hand" |
| M3 Plotting and the page | A non-programmer opens the page and plots the default model | Built; needs the usability check in M7 | `plot.js`, `app.js`, `index.html` |
| M4 Ensembles | Gridding tests pass; A → ∅ follows A₀e^(−kt) | Done | `makeGrid`, `Gridder`, `EnsembleRunner`; tests under "Gridding", "Ensembles" |
| M5 Antimony export | Export and reload gives the same model; Tellurium loads the file | Export/reload done; not yet loaded in a real Tellurium | `exportAntimony`; test "exporting and reading back" |
| M6 Validation checks | V1, V2 and V3 on the validation panel | Done in the platform; V2 still needs a real Tellurium run | Validation section above |
| M7 Usability testing | Two non-computer-scientists try common tasks; problems fixed; README screenshots | Not done yet | Suggested protocol below |

## Unit tests

All unit tests are in `test_core.js`. Run them with `node test_core.js` (it should end with "37 passed, 0 failed"). They follow the list in our specification:

| Area | What is checked | Tests in `test_core.js` |
|---|---|---|
| **Parser** | Valid models load; each kind of error reports the right line; a missing value names the symbol; duplicates and conflicts are caught; J1, J2, … numbering; the `$` product-only rule | Group "Parser" |
| **Propensities** | Each of the four rate laws matches hand-calculated numbers | "each of the four rate laws matches hand calculation" |
| **Stoichiometry and boundary species** | Each reaction changes the right counts; `$` species never change | Group "Stoichiometry and boundary species" |
| **Gillespie** | A tiny model (A → B, k = 1, A = 2) checked by hand with chosen random numbers; the CSV starts at t = 0 and ends at the end time | Group "Gillespie / one run" |
| **Gridding** | A hand-made trajectory with known firing times, including one exactly on a grid time; mean and SD of a tiny example by hand | Group "Gridding" |
| **Ensembles** | A → ∅ follows A₀e^(−kt) within sampling error | "A -> nothing follows A0 exp(-kt)" |
| **Antimony export** | Exporting and reading back gives the same model; rate laws are written out | "exporting and reading back gives the same model" |
| **Random numbers** | Mean and variance of a uniform; r₁ is never 0; seed parsing; exact agreement with NumPy; neighbouring seeds and runs uncorrelated; a single run equals run 0 of an ensemble | Group "Random numbers" |
| **Validation** | V1 on birth–death; V1 on a model that never reaches a spread; the Poisson overlay; V2 CSV reading, agreement and disagreement; V2 script is valid Python; V3 passes, shows its evidence, and fails on a model that never fires | Group "Validation checks" |

## Known limitations

* **Tellurium not yet run:** `run_tellurium.py` is generated and syntax-checked, but it has not been run against a real Tellurium install. The first run may need small changes.
* **No usability testing yet:** M7 has not been done.
* **V1 only passes on Poisson models:** this is correct behaviour, not a bug.
* **V2 pass rule differs from the specification:** the specification says "almost all |z| below 3". The platform raises the limit with the number of comparisons (about 4.4 for 800) and reports the count above 3 alongside it.
* **Saved seeds:** they stay in the browser where they were made.

## Suggested usability protocol (M7)

Give two volunteers these tasks with no help, and note where they hesitate:

1. Plot the default model.
2. Change the end time and run again.
3. Fix a deliberately broken model using the error messages.
4. Run an ensemble and download the CSV.
5. Repeat a run exactly using a seed.

Then fix those spots and add screenshots here.

## Credits

Built by **Meera Kohli** and **Kellen Miles**, with **Claude** (Anthropic) as an AI assistant for writing and testing code, following the specification-driven approach of the course.
