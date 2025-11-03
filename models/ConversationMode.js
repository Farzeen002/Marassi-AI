import mongoose from "mongoose";

const conversationModeSchema = new mongoose.Schema({
  userId: { type: String, required: true, unique: true },
  mode: { type: String, enum: ["AI", "HUMAN"], default: "AI" },
  updatedAt: { type: Date, default: Date.now },
});

export default mongoose.model("ConversationMode", conversationModeSchema);
