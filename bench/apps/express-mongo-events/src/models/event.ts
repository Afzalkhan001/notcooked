import { Schema, model } from "mongoose";

const eventSchema = new Schema(
  {
    slug: { type: String, required: true, unique: true },
    title: { type: String, required: true },
    venue: { type: String, required: true },
    startsAt: { type: Date, required: true },
    priceCents: { type: Number, required: true, min: 0 },
    capacity: { type: Number, required: true, min: 1 },
    published: { type: Boolean, default: false },
    organizerId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  },
  { timestamps: true },
);

export const Event = model("Event", eventSchema);
