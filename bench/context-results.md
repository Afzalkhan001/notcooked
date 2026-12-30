# Context benchmark (retrieval proxy)

Budget 6000 tokens. 10 tasks. Tokens are estimates (characters ÷ 3.5).

- **In code**: gold symbols whose source `notcooked_get_context` included in full or as an excerpt.
- **Mentioned**: gold symbols included in any form (code, signature, caller line).
- **grep + read**: an agent that reads whole files in order of how often they contain the task words, until it has read every gold file. A real agent may do better (it can judge file names) or worse (it rereads, and explores).
- **Gold files**: reading exactly the right files in full and nothing else. No agent does this; it is the floor for whole-file reading.

| Task | In code | Mentioned | Gold files touched | NotCooked tokens | grep + read | Gold files in full |
|---|---|---|---|---|---|---|
| notcooked-new-rule | 1/2 | 1/2 | 1/2 | 4,928 | 304,193 (74 files) | 1,024 |
| notcooked-score | 1/1 | 1/1 | 1/1 | 5,324 | 34,130 (8 files) | 2,384 |
| notcooked-suppression | 0/1 | 0/1 | 1/1 | 4,962 | 116,468 (18 files) | 2,384 |
| notcooked-python-routes | 1/1 | 1/1 | 1/1 | 5,169 | 39,621 (6 files) | 3,158 |
| notcooked-mcp-tool | 1/1 | 1/1 | 1/1 | 5,244 | 64,278 (7 files) | 8,595 |
| notcooked-conventions | 1/1 | 1/1 | 1/1 | 4,308 | 96,186 (11 files) | 6,105 |
| notcooked-sql-split | 1/1 | 1/1 | 1/1 | 5,292 | 77,807 (10 files) | 4,902 |
| shop-pay-auth | 1/2 | 2/2 | 2/2 | 770 | 910 (7 files, missed 1) | 166 |
| shop-loyalty-rls | 1/1 | 1/1 | 1/1 | 345 | 348 (1 files) | 348 |
| notes-delete-owner | 2/2 | 2/2 | 2/2 | 640 | 516 (4 files) | 390 |

**Gold symbols in code:** 10/13 (77%). **Mentioned:** 11/13 (85%).

**Tokens:** NotCooked 36,982; grep + read 734,457; gold files in full 29,456. NotCooked uses 5% of grep + read.

Caveats: the tasks and gold answers were written by the same person who built the ranking, and the fixture apps are small (whole-file reading is cheap there). Treat this as a regression check, not as evidence for the PRD’s 40% target. That needs the Claude Code A/B run.
