import { Schema, model } from "mongoose";

const ticketSchema = new Schema(
  {
    code: { type: String, required: true },
    redeemedAt: { type: Date },
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    eventId: { type: Schema.Types.ObjectId, ref: "Event", required: true, index: true },
    // Empty for guest checkouts.
    buyerId: { type: Schema.Types.ObjectId, ref: "User" },
    name: { type: String, required: true },
    email: { type: String, required: true, lowercase: true },
    quantity: { type: Number, required: true, min: 1, max: 10 },
    subtotalCents: { type: Number, required: true },
    totalCents: { type: Number, required: true },
    status: {
      type: String,
      enum: ["pending", "paid", "cancelled", "refunded"],
      default: "pending",
    },
    tickets: { type: [ticketSchema], default: [] },
  },
  { timestamps: true },
);

orderSchema.index({ "tickets.code": 1 });

export const Order = model("Order", orderSchema);
