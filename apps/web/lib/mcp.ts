// Tools of the remote MCP server. All read-only, and all queries run as the person who approved the connection.
import { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod';
import { getBrain, listClaims, listFindings, listProjects, listScans, mainBranch, SEVERITIES } from './data';
import { asUser, isUuid, type Query } from './db';

const readOnly = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const say = (text: string) => ({ content: [{ type: 'text' as const, text }] });
const problem = (text: string) => ({ ...say(text), isError: true });
const projectId = z.string().describe('Project id from notcooked_list_projects.');

const NOT_FOUND = 'No project with that id is open to you. Call notcooked_list_projects for the ids.';

export function buildServer(userId: string): McpServer {
  const server = new McpServer(
    { name: 'notcooked', version: '0.1.1' },
    {
      instructions:
        "NotCooked holds security and quality findings for the user's projects, uploaded from their machine or CI. " +
        'To answer "is my project safe to launch?", list the projects, then get the findings. Say when the last scan ran: results are only as fresh as that. ' +
        'NotCooked does not hold source code. For code context, the user runs `notcooked mcp` next to the repository. A clean scan means none of the known mistakes were found, not that the project is secure.',
    },
  );

  /** Runs `fn` when the project is visible to this person. */
  async function inProject(id: string, fn: (q: Query, name: string) => Promise<string>) {
    if (!isUuid(id)) return problem(NOT_FOUND);
    return asUser(userId, async (q) => {
      const [p] = await q<{ name: string }>('select name from notcooked.projects where id = $1', [id]);
      return p ? say(await fn(q, p.name)) : problem(NOT_FOUND);
    });
  }

  server.registerTool(
    'notcooked_list_projects',
    { title: 'List projects', description: 'The projects you can see, with the latest score (0 to 100) and the number of critical and high findings.', inputSchema: z.object({}), annotations: readOnly },
    async () => {
      const projects = await asUser(userId, listProjects);
      if (!projects.length) return say('No projects yet. Create one in the NotCooked web app, then run `notcooked link` and `notcooked push` in the repository.');
      return say(projects.map((p) => `- ${p.name} (id ${p.id}): ${p.scanned_at ? `score ${p.score}/100, ${p.critical} critical, ${p.high} high, scanned ${p.scanned_at.toISOString()}` : 'not scanned yet'}`).join('\n'));
    },
  );

  server.registerTool(
    'notcooked_get_findings',
    {
      title: 'Get findings',
      description: 'Findings from the latest scan, worst first, each with its file, line, explanation and fix. Also gives the score and what changed since the scan before.',
      inputSchema: z.object({
        project_id: projectId,
        severity: z.enum(['critical', 'high', 'medium', 'low']).optional().describe('Only this severity.'),
        branch: z.string().max(255).optional().describe('Branch to report on. Defaults to main.'),
        limit: z.number().int().min(1).max(100).default(30),
        offset: z.number().int().min(0).default(0),
      }),
      annotations: readOnly,
    },
    async ({ project_id, severity, branch, limit, offset }) =>
      inProject(project_id, async (q, name) => {
        const scans = await listScans(q, project_id, 200);
        if (!scans.length) return `${name} has not been scanned yet.`;
        const wanted = branch ?? mainBranch(scans);
        const scan = scans.find((s) => s.branch === wanted);
        if (!scan) return `No scan of branch "${branch}". Scanned branches: ${[...new Set(scans.map((s) => s.branch ?? '(none)'))].join(', ')}.`;
        const all = (await listFindings(q, scan.id)).filter((f) => !severity || f.severity === severity);
        const page = all.slice(offset, offset + limit);
        const head = `${name}, branch ${scan.branch ?? '(none)'}: score ${scan.score}/100, scanned ${scan.created_at.toISOString()}. ${SEVERITIES.map((s) => `${scan[s]} ${s}`).join(', ')}. Since the scan before: ${scan.new_findings} new, ${scan.fixed_findings} fixed.`;
        const more = offset + page.length < all.length ? `\n\nShowing ${offset + 1} to ${offset + page.length} of ${all.length}. Pass offset ${offset + page.length} for more.` : '';
        return `${head}\n\n${page.length ? page.map((f) => `- [${f.severity}] ${f.file}:${f.line} (${f.rule})\n  ${f.message}\n  Fix: ${f.fix}`).join('\n') : 'No findings match.'}${more}`;
      }),
  );

  server.registerTool(
    'notcooked_list_claims',
    { title: 'List claims', description: 'Which agents and people are changing which files right now.', inputSchema: z.object({ project_id: projectId }), annotations: readOnly },
    async ({ project_id }) =>
      inProject(project_id, async (q) => {
        const claims = await listClaims(q, project_id);
        return claims.length ? claims.map((c) => `- ${c.label ?? c.agent}: ${c.paths.join(', ')} (${c.reason}; until ${c.expires_at.toISOString()})`).join('\n') : 'Nobody is holding any files.';
      }),
  );

  server.registerTool(
    'notcooked_get_conventions',
    { title: 'Get conventions and decisions', description: "The project's written conventions and logged decisions, if the team uploads them.", inputSchema: z.object({ project_id: projectId }), annotations: readOnly },
    async ({ project_id }) =>
      inProject(project_id, async (q, name) => {
        const brain = await getBrain(q, project_id);
        if (!brain) return `${name} has no conventions here. They are uploaded with \`notcooked push --brain\`.`;
        return [
          'Conventions:',
          ...(brain.conventions.length ? brain.conventions.map((c) => `- ${c}`) : ['- none written']),
          '',
          'Decisions, newest first:',
          ...(brain.decisions.length ? [...brain.decisions].reverse().map((d) => `- ${d.date}: ${d.title}. ${d.reason}`) : ['- none logged']),
        ].join('\n');
      }),
  );
  return server;
}
