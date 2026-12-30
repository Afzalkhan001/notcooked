import type { Finding } from '../types.js';
import { agentUnleashed, ciUntrusted, hiddenInstructions } from './agents.js';
import { authMissing, webhookUnverified } from './auth.js';
import { oldCrypto, oldTls } from './crypto.js';
import { corsWildcard, debugRoute, noRateLimit, openRedirect } from './http.js';
import { debugMode, errorLeak, insecureCookie, jwtUnverified, tlsOff, weakCrypto } from './hardening.js';
import { fakeSuccess, hollowTest, stubLeftIn } from './honesty.js';
import { missingExport, missingModule, phantomPackage } from './imports.js';
import { commandInjection, massAssignment, pathTraversal, sqlInjection, ssrf, unsafeEval, xss } from './injection.js';
import { firebaseOpen, openFunction, publicBucket } from './platform.js';
import { finding, type Rule } from './rule.js';
import { envNotIgnored, hardcodedSecret, publicSecret, serviceRoleClient } from './secrets.js';
import { conventionBreak, deadExport, duplicateFunction } from './quality.js';
import { clientPrice, dataWipe, lostAsync, unmeteredAi } from './production.js';
import { definerSearchPath, nullOwnership, policyTrue, rlsOff, selfPromote, viewBypass } from './sql.js';

export const oversizedFile: Rule = {
  id: 'oversized-file',
  family: 'slop',
  severity: 'low',
  title: 'Oversized file',
  description: 'Very long files are hard for people and agents to read, and tend to collect duplicated logic.',
  run({ graph, setting }) {
    const max = typeof setting.maxLines === 'number' ? setting.maxLines : 600;
    const out: Finding[] = [];
    for (const [rel, f] of graph.files) {
      if (!['ts', 'tsx', 'js', 'py'].includes(f.lang) || f.lines <= max) continue;
      if (/\.d\.ts$|(^|\/)(generated|__generated__|migrations)\/|\.gen\.|_pb2\.py$/.test(rel)) continue;
      out.push(finding(this, rel, 1, `${rel} has ${f.lines} lines (limit ${max}).`, 'Split it into smaller modules by responsibility, so agents can load only the part they need.'));
    }
    return out;
  },
};

export const ALL_RULES: Rule[] = [
  authMissing,
  webhookUnverified,
  publicSecret,
  serviceRoleClient,
  hardcodedSecret,
  rlsOff,
  policyTrue,
  nullOwnership,
  definerSearchPath,
  openFunction,
  viewBypass,
  selfPromote,
  publicBucket,
  firebaseOpen,
  openRedirect,
  corsWildcard,
  debugRoute,
  noRateLimit,
  unmeteredAi,
  clientPrice,
  dataWipe,
  envNotIgnored,
  sqlInjection,
  commandInjection,
  unsafeEval,
  xss,
  pathTraversal,
  ssrf,
  massAssignment,
  weakCrypto,
  oldCrypto,
  oldTls,
  jwtUnverified,
  tlsOff,
  insecureCookie,
  debugMode,
  errorLeak,
  hiddenInstructions,
  agentUnleashed,
  ciUntrusted,
  phantomPackage,
  missingModule,
  missingExport,
  fakeSuccess,
  lostAsync,
  stubLeftIn,
  hollowTest,
  duplicateFunction,
  conventionBreak,
  deadExport,
  oversizedFile,
];

export type { Rule, RuleContext } from './rule.js';
