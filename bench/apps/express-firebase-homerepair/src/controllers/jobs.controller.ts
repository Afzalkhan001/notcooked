import { S3Client } from "@aws-sdk/client-s3";
import type { Request, Response } from "express";
import OpenAI from "openai";
import { z } from "zod";
import { config } from "../config.js";
import { db, messaging } from "../firebase.js";
import { AssistantService } from "../services/assistant.service.js";
import { DocumentsService } from "../services/documents.service.js";
import { JobsService, type Listing } from "../services/jobs.service.js";

const jobSchema = z.object({
  title: z.string().min(5).max(80),
  description: z.string().min(10).max(3000),
  category: z.string().min(1).max(40),
  city: z.string().min(1).max(80),
  address: z.string().min(5).max(200),
  phone: z.string().min(6).max(30),
});

const notesSchema = z.object({ notes: z.string().min(10).max(1500) });

const translateSchema = z.object({
  text: z.string().min(1).max(3000),
  language: z.enum(["Spanish", "French", "Polish", "Hindi"]),
});

const documentSchema = z.object({ name: z.string().min(1).max(120) });

class JobsController {
  private lastBoard: { listings: Listing[]; loadedAt: string } | null = null;

  constructor(
    private readonly jobs: JobsService,
    private readonly assistant: AssistantService,
    private readonly documents: DocumentsService,
  ) {}

  board = async (_req: Request, res: Response) => {
    try {
      const listings = await this.jobs.openListings();
      this.lastBoard = { listings, loadedAt: new Date().toISOString() };
      res.json({ ...this.lastBoard, stale: false });
    } catch (error) {
      if (!this.lastBoard) throw error;
      console.error("Job board could not be loaded, sending the previous copy", error);
      res.json({ ...this.lastBoard, stale: true });
    }
  };

  create = async (req: Request, res: Response) => {
    const id = await this.jobs.create(res.locals.uid, jobSchema.parse(req.body));
    res.status(201).json({ id });
  };

  show = async (req: Request, res: Response) => {
    res.json(await this.jobs.findForUser(String(req.params.jobId), res.locals.uid));
  };

  describe = async (req: Request, res: Response) => {
    const { notes } = notesSchema.parse(req.body);
    res.json({ description: await this.assistant.describeJob(notes) });
  };

  translate = async (req: Request, res: Response) => {
    const { text, language } = translateSchema.parse(req.body);
    res.json({ text: await this.assistant.translate(res.locals.uid, text, language) });
  };

  addDocument = async (req: Request, res: Response) => {
    const { name } = documentSchema.parse(req.body);
    const job = await this.jobs.findForUser(String(req.params.jobId), res.locals.uid);
    res.status(201).json(await this.documents.add(job.id, res.locals.uid, name));
  };

  openDocument = async (req: Request, res: Response) => {
    const job = await this.jobs.findForUser(String(req.params.jobId), res.locals.uid);
    res.json({ url: await this.documents.link(job.id, String(req.params.documentId)) });
  };
}

export const assistant = new AssistantService(new OpenAI({ apiKey: config.openAiKey }), db);

export const jobsController = new JobsController(
  new JobsService(db, messaging),
  assistant,
  new DocumentsService(new S3Client({ region: config.awsRegion }), config.documentsBucket, db),
);
