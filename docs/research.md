# What goes wrong with AI-written code, according to the people it happened to

In December 2026 we collected 2,003 public pages about building software with AI agents and read 1,240 of them: 316 Hacker News threads, 89 Lemmy threads, 289 dev.to posts, 336 GitHub issues, 196 articles and 14 Stack Overflow questions. The result decided which checks NotCooked got next.

**816 of the 1,240 pages report a real problem. In 670 of those, the writer describes something that happened to them or that they measured.**

## What people report

| Problem | Pages | First-hand |
|---|---:|---:|
| The agent ignored its written rules | 92 | 80 |
| It forgot the project between sessions or after compaction | 71 | 65 |
| Too much code to review | 62 | 48 |
| It changed things nobody asked for | 61 | 51 |
| It said "done" when it was not | 59 | 51 |
| It broke things that worked | 55 | 46 |
| Tests that check nothing, or were changed until they passed | 54 | 48 |
| The owner cannot explain their own code | 54 | 39 |
| Runaway cost | 50 | 41 |
| An agent deleted a database | 43 | 22 |
| Supabase row-level security missing or bypassed | 35 | 23 |
| The agent had access to production | 32 | 16 |
| The same function written several times | 31 | 26 |
| Calls to functions or packages that do not exist | 26 | 25 |
| Pages or endpoints without sign-in | 24 | 16 |
| An agent deleted files | 21 | 17 |
| Fake data shown as real | 20 | 15 |

A page can count for several problems. The most reported problems are about working with an agent, not about security, and a scanner can only help with some of them.

## What NotCooked does about it

| Reported | Check | One of the reports |
|---|---|---|
| An agent wipes a database, a server or a folder | the wipe guard, `data-wipe` | [a database reset despite instructions](https://github.com/anthropics/claude-code/issues/5370), [`rm -rf` with an empty variable](https://github.com/anthropics/claude-code/issues/46452), [a production setup destroyed](https://news.ycombinator.com/item?id=47287420) |
| Views, functions and policies that open a protected table | `view-bypass`, `open-function`, `self-promote`, `policy-true`, `public-bucket` | [a tested Supabase app](https://dev.to/carolzolet/i-tested-supabase-rls-and-storage-on-a-vibe-coded-app-what-held-and-what-did-not-n0l), [an app hacked twice](https://threadreaderapp.com/thread/1929017755136561402.html) |
| Firebase rules left open | `firebase-open` | |
| A bill run up by one visitor | `unmetered-ai` | [12,000 recipes and a large API bill](https://tomblomfield.com/post/778601470234918912/vibecoding-a-production-app) |
| The buyer sets the price | `client-price` | [an audit of a client's app](https://news.ycombinator.com/item?id=47599303) |
| "Done", but it is not | `fake-success`, `stub-left-in`, `lost-async` | [notes on gates for an agent](https://dev.to/muchassak/how-i-work-with-claude-code-memory-gates-and-the-mistakes-that-built-them-1n8l) |
| Tests that cannot fail | `hollow-test` | |
| Instructions hidden in files an agent reads, and agents allowed to run anything | `hidden-instructions`, `agent-unleashed` | |
| Pipelines that run text from strangers | `ci-untrusted` | |
| Made-up packages and functions, copies of the same function, missing sign-in, exposed keys | already covered: `phantom-package`, `missing-export`, `duplicate-function`, `auth-missing`, `public-secret` and others | |
| Forgotten context, agents in each other's way | already covered: the project brain, context for a task, claims | |

## What it does not solve

- **Cost of the agent itself, review burden, and code its owner does not understand.** These are about how people work, not about something in the code.
- **An agent that ignores rules.** NotCooked stops some of the worst results, such as a wiped database. It cannot make an agent obey.
- **Bugs in the agent tools.** At least 120 pages were about those.

A second round of reading, about break-ins and cloud accidents, is in [research-attacks.md](research-attacks.md).

## How it was done, and its limits

- Pages came from public search interfaces and public web pages, dated October 2023 to December 2026. Of the 2,003 unique pages, the 1,240 that looked most relevant were read.
- **AI agents did the reading**, and wrote a note and problem codes for every page. The author checked the counts and the notes behind the new checks, not every note.
- Long pages were cut to at most about 4,600 characters: the opening and the paragraphs that mention problems. 437 pages were read whole.
- The pages are not a random sample. People write about what goes wrong, some writers sell a tool, and some incidents are retold on several pages, which is why first-hand reports are counted separately. The table shows what gets reported, **not how often it happens**.
