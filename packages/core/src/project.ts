// One call that brings the index and the brain up to date and returns the graph.
// Used by the CLI and the MCP server before answering.
import { updateBrain, type BrainUpdate } from './brain.js';
import { loadConfig } from './config.js';
import { ProjectGraph } from './graph.js';
import { indexProject, type IndexStats } from './indexer.js';
import { IndexStore } from './store.js';

export interface Project {
  graph: ProjectGraph;
  index: IndexStats;
  brain: BrainUpdate;
}

/** Re-indexes changed files, refreshes brain.md's auto sections (only if brain.md exists, unless `createBrain`), and loads the graph. */
export async function openProject(root: string, opts: { createBrain?: boolean } = {}): Promise<Project> {
  const config = loadConfig(root);
  const store = new IndexStore(root);
  try {
    const index = await indexProject(root, { config, store });
    const graph = new ProjectGraph(root, store.loadAll(), config);
    const brain = updateBrain(graph, { create: opts.createBrain });
    return { graph, index, brain };
  } finally {
    store.close();
  }
}
