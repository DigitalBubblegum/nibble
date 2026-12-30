# Nibble benchmark

Requested model: claude-sonnet-5-6
Reported model: claude-sonnet-5-6
Date: 2026-12-30

Tool versions:

- @playwright/mcp: 0.0.88
- claude-code: 2.1.358

The 80% target was not evaluated: Nibble or screenshot results are missing.

Token, overhead, time and turn figures are the median (range) of runs that completed and were graded correct. Usage and cost are summed over every kept run, failures included. Usage is input / cache writes / cache reads / output.

| Arm | Task | Succeeded | Context tokens | Fixed overhead | Time ms | Turns | Total usage | Cost |
|---|---|---|---|---|---|---|---|---|
| screenshots | article | 5/5 | 1811 (1769–1812) | 12686 (12686–12686) | 5256 (3758–5333) | 3 (2–3) | 28 / 20935 / 166226 / 417 | $0.1092 |
| screenshots | spa | 5/5 | 1753 (1750–1753) | 12687 (12687–12687) | 5229 (5069–5271) | 3 (3–3) | 30 / 8598 / 191308 / 465 | $0.0616 |
| screenshots | job-form | 5/5 | 26623 (23993–43143) | 12683 (12683–12683) | 49816 (47323–103720) | 11 (10–17) | 122 / 145185 / 1563573 / 2054 | $1.0913 |
| screenshots | framed-form | 5/5 | 10970 (8745–10982) | 12685 (12685–12685) | 22557 (21639–24037) | 5 (5–6) | 54 / 52240 / 413948 / 1098 | $0.3757 |
| screenshots | multi-step | 5/5 | 14775 (12730–16329) | 12688 (12688–12688) | 27872 (25000–31447) | 7 (6–9) | 72 / 72484 / 636132 / 1594 | $0.5022 |
| screenshots | volume | 2/5 | 100807 (94106–107508) | 12866 (12866–12866) | 233056 (218231–247881) | 23.5 (19–28) | 236 / 550807 / 6696376 / 2088 | $4.7389 |
| playwright-mcp | article | 5/5 | 1217 (1196–1217) | 11558 (11558–11558) | 4876 (4611–5517) | 3 (3–3) | 30 / 9033 / 171661 / 429 | $0.0602 |
| playwright-mcp | spa | 5/5 | 506 (506–507) | 11559 (11559–11559) | 5434 (5238–5544) | 3 (3–3) | 30 / 3064 / 174256 / 335 | $0.0391 |
| playwright-mcp | job-form | 5/5 | 8387 (8160–13265) | 11555 (11555–11555) | 22510 (19878–31734) | 8 (7–10) | 82 / 47011 / 597875 / 1420 | $0.3235 |
| playwright-mcp | framed-form | 5/5 | 1702 (1623–1716) | 11557 (11557–11557) | 11473 (9945–11834) | 5 (4–5) | 48 / 8481 / 287202 / 1015 | $0.0880 |
| playwright-mcp | multi-step | 5/5 | 2583 (2472–2625) | 11560 (11560–11560) | 13743 (13705–13843) | 6 (6–6) | 60 / 12877 / 367269 / 1113 | $0.1220 |
| playwright-mcp | volume | 5/5 | 6847 (6369–21351) | 11738 (11738–11738) | 26492 (25550–31480) | 6 (6–7) | 64 / 57693 / 452421 / 1506 | $0.3577 |

Total over 60 kept runs: usage 856 / 988408 / 11718247 / 13534, cost $7.8695.

## Failures

- screenshots volume repeat 1: complete, incorrect
- screenshots volume repeat 4: failed, incorrect, Claude Code exited 1
- screenshots volume repeat 5: failed, incorrect, Claude Code exited 1

## Dropped runs

None.
