import { Schema, model } from "mongoose";

const promoSchema = new Schema({
  code: { type: String, required: true, unique: true, uppercase: true },
  percentOff: { type: Number, required: true, min: 1, max: 100 },
  expiresAt: { type: Date, required: true },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
});

export const Promo = model("Promo", promoSchema);
