# Pi noise-floor reps (run-to-run determinism check)

The model is NOT bitwise-deterministic run-to-run (tensor-parallel llama.cpp build), so the
greedy investigation path can diverge between identical-config runs. cur-1 measured 4x:

| run            | recall | tools (calls) |
|----------------|--------|---------------|
| vanilla rep1   | 0.6667 | 13 |
| vanilla rep2   | 0.6667 | 23 |
| serena rep1    | 0.4444 | 15 |  ← outlier draw
| serena rep2    | 0.6667 | 17 |

3/4 runs land at 0.667 regardless of arm; one serena draw went to 0.444. Serena was never
invoked in ANY Pi run, so both arms run identical tools — the spread is pure stochastic
path-divergence. Implication: the Pi serena −0.118 mean (and all small cross-harness deltas)
are within the noise floor. Robust effects are the large ones (Serena +context tax, Pi context
efficiency, model under-using Serena, the 0.13 vanilla-recall ranking spread).
