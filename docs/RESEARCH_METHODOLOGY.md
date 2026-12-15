# Research methodology

## Problem
Can ultrasonic attendance be made harder to misuse, and can application telemetry give explainable early warning of account or device abuse, without invasive monitoring?

## Method and algorithms
Original detector: 8192-point FFT, 48 kHz request, 17.5-22.5 kHz band, absolute **or** noise-relative threshold 0.015, three consistent frames. Quality gate (advisory): band peak minus band median, 15 dB; not a calibrated SNR. Trust, rules and correlation: see ARCHITECTURE.md.

## Setup
`npm run research`, or the Research lab. Seeds and configuration are stored with each run. All data below is synthetic or from automated tests. **No physical or human-subject measurements.**

## Metrics
Detection success, false rejection, false acceptance, deviation; precision, recall, F1, false-positive rate; events and time until alert; processing time.

## Results (run of 2026-11-29; full tables in `research-results/`)
| Experiment | Evidence | Result |
|---|---|---|
| Signal reliability | simulation, 8 trials per condition | No signal: existing detector falsely accepts 0.844 on average; with gate 0. Genuine detection at -10 and -20 dB: 1 for both. At -30 and -40 dB: existing 1, gate 0 |
| Replay prevention | automated test | 30/30 expected outcomes |
| Anomaly detection | 200 synthetic cases | F1: equal weights 0.844 (FPR 0.11), calibrated 0.917 (FPR 0.18), individual rules 0.818, baseline only 0.5 |
| Correlation | synthetic | threshold 3: precision 0.892, recall 0.786 |
| Trust recovery | scripted | after a week with an open high alert trust stays 59; decay alone would give 99.6 |
| Threat detection | automated test | 12/12 hostile runs raised the expected rules; 0/8 quiet runs alerted |

## Reading these honestly
- The 15 dB gate was chosen on the same simulator, and it rejects all weak genuine signals at -30 dB and below. The existing detector's high "success" there comes with high false acceptance.
- Calibrated weights (B .1, S .3, A .2, I .4, threshold 94) were searched on one synthetic seed and tested on another; they are not applied by default.
- Threat scenarios were written to match the rules: a functional test, not an accuracy estimate.

## Limitations and future work
Physical trials across phones, speakers, rooms and distances with a muted-speaker control; a validated detector threshold (a change to the original, to be evaluated separately); signed or time-coded acoustic tokens so a received frequency cannot simply be echoed; capture-rate-aware token ranges; real consented data for trust calibration; multi-instance deployment.
