import mongoose from "mongoose";

const yachtSchema = new mongoose.Schema({
  name: String,
  description: String,
  location: String,
  capacity: Number,
  pricePerHour: Number,
  photos: [String],
  available: { type: Boolean, default: true },
});

export default mongoose.model("Yacht", yachtSchema);
