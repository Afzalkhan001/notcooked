# How AI-built apps get broken into, and what goes wrong in the cloud

[The first round of reading](research.md) asked what people report about building with AI. Around New Year 2027 we asked two narrower questions: how do attackers get into apps that were built with AI, and which mistakes with AWS, Azure, Google Cloud, containers and pipelines have hurt real companies?

**776 public pages were read, and 687 of them are first-hand:** the victim's own report, the researcher who found the hole, an official advisory, the provider's documentation or a paper.

## Is a link to `/admin` a hole?

Not by itself. Attackers try `/admin` on every site, linked or not. The hole is an admin page that only the browser guards: the page hides itself from visitors, and the server answers anyone who asks it directly. So NotCooked reports the missing check on the server, not the link.

## What was found, and what checks it now

| What happens | Check | Where it was seen |
|---|---|---|
| The admin area is hidden in the browser only | `browser-only-admin` | [57 AI-built apps tested from outside](https://vibe-eval.com/updates/what-ai-gets-wrong-vibe-coded-apps-study/), [a first-hand case](https://www.tobru.ch/an-ai-vibe-coding-horror-story/) |
| The password is compared in the browser | `browser-login` | [Wiz on AI-built apps](https://www.wiz.io/blog/common-security-risks-in-vibe-coded-apps) |
| The server believes a header or cookie that says who you are | `trusted-caller` | [Infinum, testing generated apps](https://infinum.com/blog/security-gaps-in-vibe-coded-applications/) |
| Signing keys and logins that AI tools write again and again | `known-login` | [20,656 generated apps](https://www.invicti.com/blog/security-labs/security-issues-in-vibe-coded-web-apps-analyzed) |
| The one-time code is in the answer to the browser | `code-in-answer` | [Flowise's advisory](https://github.com/FlowiseAI/Flowise/security/advisories/GHSA-wgpv-6j63-x5ph) |
| The whole project folder is online, `.env` included | `project-served` | [a user's report](https://github.com/anthropics/claude-code/issues/65517) |
| A build setting copies a secret into the browser's code | `public-secret` | [a developer's bill of about 4,010 dollars](https://discuss.ai.google.dev/t/ai-studio-build-apps-export-silently-inlines-os-level-gemini-api-key-into-the-client-bundle-loadenv-with-empty-prefix-usd-4-010-in-unauthorized-charges/188776) |
| Keys in the settings files of coding agents | `hardcoded-secret` | [GitGuardian](https://blog.gitguardian.com/claude-code-settings-local-json-secrets-docker-hub/) |
| A policy lets everyone read a table of people | `policy-true` | [Supabase apps, with a free account](https://vibe-eval.com/updates/free-account-access-study/) |
| People can pick their own role | `self-promote` | [Supabase's own warning](https://supabase.com/docs/guides/auth/managing-user-data) |
| An AI agent is talked into running a command through a tool | `command-injection` | [mittwald's report on its own break-in](https://www.mittwald.de/blog/mittwald/postmortem-wie-ein-angreifer-ueber-unseren-mcp-server-und-neos-eindrang) |
| A version of Next.js or React that is being attacked | `exploited-package` | [React's advisory](https://react.dev/blog/2025/12/03/critical-security-vulnerability-in-react-server-components) |
| A database, or a server's login, open to the whole internet | `open-port` | [320 decoys; 80% broken into within a day](https://unit42.paloaltonetworks.com/exposed-services-public-clouds/) |
| A cloud role that any repository or account may use | `open-trust` | [Datadog, on roles for GitHub Actions](https://securitylabs.datadoghq.com/articles/exploring-github-to-aws-keyless-authentication-flaws/) |
| Code that runs with full rights to the cloud account | `cloud-admin` | [from a leaked key to administrator in 8 minutes](https://www.sysdig.com/blog/ai-assisted-cloud-intrusion-achieves-admin-access-in-8-minutes) |
| Secrets left inside a container image | `secret-in-image` | [about 100,000 valid secrets on Docker Hub](https://blog.gitguardian.com/fresh-from-the-docks-uncovering-100-000-valid-secrets-in-dockerhub/) |
| A container that controls the machine it runs on | `host-access` | [Kubernetes' own advice](https://kubernetes.io/docs/concepts/security/rbac-good-practices/) |
| Cloud keys and links in code, state files and manifests | `hardcoded-secret` | [203 valid registry logins on GitHub](https://aquasec.com/blog/the-ticking-supply-chain-attack-bomb-of-exposed-kubernetes-secrets) |
| A cloud function anyone can call | `auth-missing` | [Microsoft's documentation](https://learn.microsoft.com/en-us/azure/azure-functions/functions-bindings-http-webhook-trigger) |
| Strangers can run code in the pipeline | `ci-untrusted` | [attacks on GitHub Actions](https://www.stepsecurity.io/blog/hackerbot-claw-github-actions-exploitation) |
| One visitor is shown another visitor's data | `crossed-visitors` | [Zulip's incident report](https://blog.zulip.com/2021/03/20/zulip-cloud-security-incident/) |
| The same credit is spent twice | `double-spend` | [a developer's account](https://dev.to/xiaojun_mao_c154743594bc9/credit-billing-without-transactions-4-race-conditions-i-hit-on-serverless-postgres-4730), [a study of online shops](http://www.bailis.org/papers/acidrain-sigmod2017.pdf) |
| A function that starts itself again, and the bill that follows | `self-trigger-loop` | [AWS on loops in Lambda](https://docs.aws.amazon.com/lambda/latest/dg/invocation-recursion.html) |
| An id or a time that is worked out once and then given to every record | `frozen-default` | [a start-up that lost five days of sign-ups](https://asim.bearblog.dev/how-a-single-chatgpt-mistake-cost-us-10000/) |

### Added on 2 January 2027

A third, smaller round looked for holes that were still missing. Each source was checked again before it was listed here.

| What happens | Check | Where it was seen |
|---|---|---|
| The sign-in check switches itself off when a setting is missing | `open-when-unset` | [METR, on attackers who got into its own systems](https://metr.org/blog/2026-08-31-security-update/) |
| The page after the checkout gives the plan, paid or not | `unpaid-access` | [Ghostfolio's advisory](https://github.com/ghostfolio/ghostfolio/security/advisories/GHSA-j465-x2w3-wjj8) |
| The same payment event adds the credits twice | `repeated-webhook` | [Stripe's documentation](https://docs.stripe.com/webhooks) |
| The server believes the Supabase cookie without checking it | `jwt-unverified` | [Supabase's documentation](https://supabase.com/docs/guides/auth/server-side/nextjs) |
| A search box writes its own filter | `sql-injection` | [Supabase's documentation](https://supabase.com/docs/reference/javascript/using-filters-or) |
| A reset link leads to the attacker's site | `reset-link-host` | [ApostropheCMS's advisory](https://github.com/apostrophecms/apostrophe/security/advisories/GHSA-gf43-24g3-5hw2) |
| A made-up name writes into your emails | `mail-html` | [Papra's advisory](https://github.com/papra-hq/papra/security/advisories/GHSA-6f8x-2rc9-vgh4) |
| Anyone can listen to a live chat | `open-socket` | [the advisory of a WhatsApp gateway](https://github.com/farinchan/chatery_whatsapp/security/advisories/GHSA-q74m-w8p2-94cp) |
| Anyone can use the tools of an MCP server | `open-mcp` | [147 of 179 servers found online](https://pluto.security/blog/wide-open-hundreds-of-mcps-exposing-root-shells-production-data-and-citizen-records-one-call-away/) |
| A project runs planted code when it is opened | `runs-on-open` | [Pillar Security, on a real campaign](https://www.pillar.security/blog/your-agents-answer-to-hades-how-one-commit-hijacks-4-ai-coding-tools) |
| Protection against bad packages is switched off | `install-guard-off` | [pnpm's documentation](https://pnpm.io/supply-chain-security) |

`agent-redirect` has no case behind it here. It is included because one line in a project's settings is enough.

Some dangers depend on what the owner wants, such as a cloud role with wide permissions or a sign-in open to every Microsoft account. `notcooked audit` lists those as questions to answer, not as findings.

## What it cannot see

- **Anything set in a web console.** NotCooked reads the code. It does not know what was clicked together at AWS, Azure, Google Cloud, Supabase or Vercel.
- **Whether a leaked key still works**, whether backups can be restored, and how much traffic there is.
- **Attacks on the people or the accounts** behind the project.

## How it was done, and its limits

- **AI agents did the reading.** Other agents then reopened the sources behind each check and tried to prove it wrong. They corrected details in most of them, and the links above are the ones that held up.
- The pages were chosen, not drawn at random, and several of the writers sell security tools. So this says what has happened, **not how likely it is to happen to you**.
- Only some of the cases are known to involve AI-written code. The cloud incidents mostly are not. They are here because the same lines turn up in generated code.
