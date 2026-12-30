import { appUrl } from '@/lib/auth';
import { saveScan, scanSchema } from '@/lib/data';
import { asProject } from '@/lib/db';
import { readJson, withProject } from '@/lib/http';

export const POST = (req: Request) =>
  withProject(req, async (projectId) => {
    const input = await readJson(req, scanSchema, 4 * 1024 * 1024);
    const saved = await asProject(projectId, (q) => saveScan(q, projectId, input));
    return Response.json({ ...saved, url: `${appUrl()}/projects/${projectId}` }, { status: 201 });
  });
