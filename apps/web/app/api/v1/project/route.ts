import { appUrl } from '@/lib/auth';
import { asProject } from '@/lib/db';
import { withProject } from '@/lib/http';

export const GET = (req: Request) =>
  withProject(req, async (projectId) => {
    const [project] = await asProject(projectId, (q) => q<{ id: string; name: string }>('select id, name from notcooked.projects where id = $1', [projectId]));
    return Response.json({ ...project, url: `${appUrl()}/projects/${projectId}` });
  });
