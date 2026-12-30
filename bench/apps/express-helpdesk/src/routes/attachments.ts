import { createReadStream } from "node:fs";
import path from "node:path";
import { Router } from "express";
import multer from "multer";
import { config } from "../config.js";
import { createThumbnail, detectMimeType, saveUpload } from "../lib/storage.js";
import { requireUser } from "../middleware/auth.js";
import { idSchema } from "../models.js";
import { addAttachment, findAttachment, findTicket } from "../services/tickets.js";

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024, files: 1 },
});

export const attachmentsRouter = Router();

attachmentsRouter.use(requireUser);

attachmentsRouter.post("/tickets/:ticketId", upload.single("file"), async (req, res) => {
  const ticket = await findTicket(req.user!, idSchema.parse(req.params.ticketId));
  if (!ticket || !req.file) {
    res.status(404).json({ error: "Ticket or file missing" });
    return;
  }
  const storedName = await saveUpload(ticket.id, req.file.buffer, req.file.mimetype);
  if (!storedName) {
    res.status(415).json({ error: "This file type is not supported" });
    return;
  }
  const id = await addAttachment({
    ticketId: ticket.id,
    storedName,
    originalName: req.file.originalname,
    mimeType: await detectMimeType(ticket.id, storedName),
  });
  res.status(201).json({ id, storedName });
});

attachmentsRouter.get("/tickets/:ticketId/download", async (req, res) => {
  const ticket = await findTicket(req.user!, idSchema.parse(req.params.ticketId));
  if (!ticket) {
    res.status(404).json({ error: "Ticket not found" });
    return;
  }
  const fileName = String(req.query.file ?? "");
  const filePath = path.join(config.uploadDir, String(ticket.id), fileName);
  res.attachment(path.basename(filePath));
  const stream = createReadStream(filePath);
  stream.on("error", (err) => {
    console.error("Attachment could not be read", err);
    res.status(404).end();
  });
  stream.pipe(res);
});

attachmentsRouter.get("/:id/thumbnail", async (req, res) => {
  const attachment = await findAttachment(req.user!, idSchema.parse(req.params.id));
  if (!attachment || !attachment.mimeType.startsWith("image/")) {
    res.status(404).json({ error: "No thumbnail for this attachment" });
    return;
  }
  const size = String(req.query.size ?? "240x240");
  try {
    res.sendFile(await createThumbnail(attachment.ticketId, attachment.storedName, size));
  } catch (err) {
    console.error(`Thumbnail for attachment ${attachment.id} failed`, err);
    res.status(422).json({ error: "The thumbnail could not be created" });
  }
});
