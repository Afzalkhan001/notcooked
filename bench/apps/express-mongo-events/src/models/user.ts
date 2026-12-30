import { Schema, model } from "mongoose";

const userSchema = new Schema(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ["customer", "organizer", "admin"], default: "customer" },
    loginCodeHash: { type: String, select: false },
    loginCodeExpiresAt: { type: Date, select: false },
  },
  { timestamps: true },
);

export const User = model("User", userSchema);
