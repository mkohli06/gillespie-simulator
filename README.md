# Stochastic Reaction Simulator

A static web page (plain HTML + JavaScript, no build step, no dependencies) that lets a biologist write a
reaction model, simulate it with the Gillespie algorithm, run ensembles, and check the simulator against Tellurium.
All computation happens in the browser.

## Run it

Open `index.html` in a browser, or serve the folder (`python3 -m http.server`) and visit `localhost:8000`.

## Publish on GitHub Pages

1. Put all files in the root of a GitHub repository.
2. Settings → Pages → "Deploy from a branch" → `main` / root.
3. The site appears at `https://<user>.github.io/<repo>/`.

## Files

| File | What it is |
|---|---|
| `core.js` | UI-free core: parser, stoichiometry and propensities, seeded RNG, Gillespie direct method, gridding, ensembles, CSV, Antimony export, saved seeds, V1/V2/V3 maths |
| `plot.js` | Step-function canvas plot (shaded bands, zoom, PNG export) and a histogram with an optional Poisson overlay |
| `app.js`, `index.html`, `style.css` | The interface |
| `test_core.js` | Unit tests: `node test_core.js` |

## Seeing the CSV file

Below the plot, the **CSV file** panel shows exactly what the download button for the selected mode (Single run or Ensemble) saves, with line numbers. It also says whether the file is identical to the previous one of its kind (same checksum) or different (changed lines highlighted), and warns when the model, seed or other settings have changed since the file was made. The V3 section has a **Try it yourself** area: pick two seeds and see both CSV files side by side with differing lines highlighted. Single run / Ensemble is the same choice as in the Plot panel.

## Model grammar

One statement per line; blank lines and comments (`#` or `//`) are ignored.

```
J1: A + B -> C; k1        reaction: [name:] reactants -> products; rate constant name
J2: 2 A -> ; k2           a blank side is allowed
J3: -> A; k3
A = 100                   species: whole number >= 0
k1 = 0.001                rate constant: number >= 0
```

* At most two reactant molecules per reaction (coefficients sum to 2 or less); coefficients are positive integers.
* `$S` marks a boundary species: used in the propensity, never changed.
* Every species and rate constant must have a value. Errors are reported with line number, the line, and a description.
* Reversible arrows are rejected (write two reactions). Reaction names are optional: unnamed reactions are called `J1`, `J2`, … by their position among the reactions (the third reaction is `J3`). If an explicit name collides with an automatic one you get a duplicate-name error on the later line.
* Antimony import: the explicit mass-action form that Export writes (`J1: A + B -> C; k1*A*B`) is accepted as well as the bare constant name. Any other rate law is rejected.

## How it works (decisions worth knowing)

* **Propensity** a = c · ∏ C(Xᵢ, sᵢ): `c·X` for one molecule, `c·X(X−1)/2` for two of the same species, `c·X·Y` for two different species, `c` for none. Export writes `k*A*(A-1)/2` for 2A so that Tellurium uses the same propensity.
* **Gillespie**: r₁ = 1 − u lies in (0, 1], so it is never 0; τ = −ln(r₁)/a₀; r₂ picks the reaction. An event that would land after the end time is not applied. If a₀ = 0 the state stays fixed to the end.
* **Gridding**: a grid time takes the state after the last event at or before it, so an event exactly on a grid time is included. The grid always includes the end time.
* **Ensemble SD** is the sample SD (divides by N−1). Run *i* of an ensemble uses a seed derived from the master seed and *i*, so an ensemble is reproducible from one seed.
* **Single-run CSV** has one row per event plus a final row at the end time. **Ensemble CSV** has `time, <species>_mean, <species>_sd`.
* Single runs stop at 2,000,000 recorded events (the page says so); use an ensemble for very busy models.

## Validation panel

Press **Show validation** under the page title: the panel opens below the plot, on the same page, and **Hide validation** closes it again.

* **V1**: 1000 runs to the end time on the V1 panel. Two checks per species whose mean is above 0. **Spread:** variance ÷ mean must be within 10% of 1 (species with mean 0 show n/a). **Mean:** the simulated mean must be within 3 standard errors of the expected mean at the end time. The expected mean comes from the rate (ODE) equations integrated with RK4, which is the exact average when every reaction has at most one reactant molecule; with a two-molecule reaction the average is not given by those equations, so the mean check shows n/a. Each histogram has a Poisson distribution with the same mean drawn over the bars. The model in the text box is used (V1 is only meaningful for a model whose steady state is Poisson, i.e. only zero- and first-order reactions). Use the birth–death example for a model that should pass.
* **V2**: on the Validation tab, download `run_tellurium.py` (generated with your current model, end time, grid spacing and number of runs; the model is written inside the script, so it is the only file needed) and, if you want it, `model.ant` (the same model as plain Antimony text). Run `pip install tellurium matplotlib numpy`, then `python run_tellurium.py`. The script runs the Gillespie ensemble in Tellurium, prints mean and SD at the end time, plots mean ± 1 SD and saves `tellurium_ensemble.csv` in the same format as the platform's ensemble CSV. Run an ensemble on the platform with the same settings and compare by eye: two simulators never give exactly the same averages, so expect agreement within random noise, not identical numbers. There is no automatic PASS/FAIL for V2.
* **V3**: byte-for-byte CSV comparisons (each check also shows its evidence: seeds, row counts, checksums, the first differing line, and an overlay plot of the two files) for same seed, different seed, a seed typed back in, and re-run from a saved seed, for single runs and ensembles. A model that fires no reactions fails the "different seeds differ" checks, because the seeds cannot be told apart.

## Status against the milestones

* M1, M2, M4, M5 (parser, single run, ensembles, Antimony export) and the V1/V3 logic are covered by `test_core.js`.
* M3 and the Validation panel UI are built; see the note below on what was and was not exercised in a real browser.
* **Not done and cannot be done by code:** M7 (usability testing with two non-computer-scientist volunteers, README screenshots), and the V2 run itself. `run_tellurium.py` is generated and syntax-checked but has not been run against a real Tellurium install, so the first run may need small tweaks (for example Tellurium's gillespie output options).

## Suggested usability protocol (M7)

Give two volunteers these tasks with no help: (1) plot the default model; (2) change the end time and run again; (3) fix a deliberately broken model using the error messages; (4) run an ensemble and download the CSV; (5) repeat a run exactly using a seed. Note where they hesitate, fix those spots, then add screenshots here.
