import { claimSchema, listClaims, makeClaim, releaseClaims, releaseSchema, toClaim } from '@/lib/data';
import { asProject } from '@/lib/db';
import { readJson, withProject } from '@/lib/http';

export const GET = (req: Request) =>
  withProject(req, async (projectId) => Response.json({ claims: (await asProject(projectId, (q) => listClaims(q, projectId))).map(toClaim) }));

export const POST = (req: Request) =>
  withProject(req, async (projectId) => {
    const input = await readJson(req, claimSchema);
    const result = await asProject(projectId, (q) => makeClaim(q, projectId, input));
    return Response.json(result, { status: result.conflicts.length ? 409 : 200 });
  });

export const DELETE = (req: Request) =>
  withProject(req, async (projectId) => {
    const input = await readJson(req, releaseSchema);
    return Response.json({ released: await asProject(projectId, (q) => releaseClaims(q, projectId, input.agent, input.paths)) });
  });
