import mongoose from "mongoose";
import Yacht from "./models/Yacht.js";
import ConversationMode from "./models/ConversationMode.js";
import express from "express";
import fetch from "node-fetch";
import bodyParser from "body-parser";
import dotenv from "dotenv";
import fs from "fs";
import FormData from "form-data";
import OpenAI from "openai";

dotenv.config();

// ✅ MongoDB Connection
mongoose.connect("mongodb://127.0.0.1:27017/marassi", {
  useNewUrlParser: true,
  useUnifiedTopology: true,
});
mongoose.connection.on("connected", () => console.log("✅ MongoDB connected"));

// ✅ Express Setup
const app = express();
app.use(bodyParser.json());

const verifyToken = process.env.VERIFY_TOKEN;
const ACCESS_TOKEN = process.env.WHATSAPP_TOKEN;
const isOpenRouter = process.env.OPENAI_API_KEY?.startsWith("sk-or-");

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  baseURL: isOpenRouter
    ? "https://openrouter.ai/api/v1"
    : "https://api.openai.com/v1",
});

// ✅ Webhook Verification
app.get("/webhook", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === verifyToken) {
    console.log("✅ Webhook verified successfully!");
    res.status(200).send(challenge);
  } else {
    console.log("❌ Webhook verification failed!");
    res.sendStatus(403);
  }
});

// ✅ Handle Incoming Messages
app.post("/webhook", async (req, res) => {
  const body = req.body;
  if (!body.object) return res.sendStatus(404);

  const entry = body.entry?.[0];
  const changes = entry?.changes?.[0];
  const messages = changes?.value?.messages;
  const metadata = changes?.value?.metadata;

  if (!messages || !metadata) return res.sendStatus(200);

  const msg = messages[0];
  const from = msg.from;
  console.log("📩 Message received from:", from);
console.log("📩 Message text:", msg.text?.body);

  const text = msg.text?.body?.trim() || "";

  // ⭐ 1. Detect if message is from Marassi's OWN WhatsApp account
  const marassiNumber = process.env.MARASSI_ADMIN_NUMBER; // e.g. "971500000000"
  const isAdminMessage =
    from === marassiNumber ||
    from === process.env.TEST_ADMIN_NUMBER; // optional for sandbox testing

  if (isAdminMessage && text.startsWith("@")) {
    await handleAdminCommand(text);
    return res.sendStatus(200);
  }

  // ⭐ 2. Check conversation mode
  let convo = await ConversationMode.findOne({ userId: from });
  if (!convo) convo = await ConversationMode.create({ userId: from, mode: "AI" });

  if (convo.mode === "HUMAN") {
    console.log(`🧍 Human mode active for ${from}. AI will not respond.`);
    return res.sendStatus(200);
  }

  // ⭐ 3. Handle voice or text messages
  if (msg.type === "audio") {
    const audioId = msg.audio.id;
    const mediaUrl = await getMediaUrl(audioId);
    let textMessage = "";

    if (mediaUrl) {
      textMessage = await transcribeAudio(mediaUrl);
      console.log(`🎧 Transcribed (${from}): ${textMessage}`);
    } else {
      textMessage = "Sorry, I couldn’t fetch your voice message.";
    }

    const aiReply = await generateMultilingualReply(textMessage);
    console.log("🤖 AI Reply:", aiReply);

    try {
      const audioFile = "./reply.mp3";
      await generateVoiceReply(aiReply, audioFile);

      const mediaId = await uploadAudioToWhatsApp(audioFile);
      if (mediaId) {
        await sendAudioMessage(from, mediaId);
        console.log("✅ Audio reply sent!");
      } else {
        console.log("⚠️ Media upload failed — sending text fallback...");
        await sendWhatsAppMessage(from, aiReply);
      }

      fs.unlinkSync(audioFile);
    } catch (err) {
      console.error("❌ Voice reply failed:", err.message);
      console.log("💬 Sending text fallback instead.");
      await sendWhatsAppMessage(from, aiReply);
    }
  } else if (msg.type === "text") {
    const aiReply = await generateMultilingualReply(text);
    console.log("💬 AI Reply:", aiReply);
    await sendWhatsAppMessage(from, aiReply);
  }

  res.sendStatus(200);
});

// ✅ Handle Admin Commands
async function handleAdminCommand(text) {
  const [command, target] = text.split(" ");
  if (!target) {
    console.log("⚠️ Admin command missing target number.");
    return;
  }

  const cleanNumber = target.replace(/\D/g, "");

  if (command.toLowerCase() === "@human") {
    await ConversationMode.updateOne(
      { userId: cleanNumber },
      { mode: "HUMAN", updatedAt: new Date() },
      { upsert: true }
    );
    console.log(`🧍‍♂️ Switched ${cleanNumber} to HUMAN mode`);
    await sendWhatsAppMessage(
      process.env.MARASSI_ADMIN_NUMBER,
      `✅ AI disabled for ${cleanNumber}. Human mode active.`
    );
  }

  if (command.toLowerCase() === "@ai") {
    await ConversationMode.updateOne(
      { userId: cleanNumber },
      { mode: "AI", updatedAt: new Date() },
      { upsert: true }
    );
    console.log(`🤖 Switched ${cleanNumber} back to AI mode`);
    await sendWhatsAppMessage(
      process.env.MARASSI_ADMIN_NUMBER,
      `✅ AI re-enabled for ${cleanNumber}.`
    );
  }
}

// ✅ Generate Multilingual Reply
async function generateMultilingualReply(message) {
  if (!message.trim()) return "Could you please repeat that?";

  const aiResponse = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [
      {
        role: "system",
        content:
          "You are Marina, a friendly yacht booking assistant for Marassi Gulf. Reply in the same language as the user's message (Arabic or English).",
      },
      { role: "user", content: message },
    ],
  });

  return aiResponse.choices[0].message.content.trim();
}

// ✅ Send Text Message
async function sendWhatsAppMessage(to, text) {
  const url = `https://graph.facebook.com/v21.0/${process.env.PHONE_NUMBER_ID}/messages`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "text",
      text: { body: text },
    }),
  });

  if (!response.ok) {
    const err = await response.text();
    console.error("❌ Failed to send message:", err);
  } else {
    console.log(`✅ Message sent to ${to}`);
  }
}

// ✅ Send Audio Message
async function sendAudioMessage(to, mediaId) {
  const url = `https://graph.facebook.com/v21.0/${process.env.PHONE_NUMBER_ID}/messages`;

  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "audio",
      audio: { id: mediaId },
    }),
  });

  if (!response.ok) {
    console.error("❌ Failed to send audio:", await response.text());
  } else {
    console.log(`✅ Audio reply sent to ${to}`);
  }
}

// ✅ Upload Audio to WhatsApp
async function uploadAudioToWhatsApp(filePath) {
  try {
    const url = `https://graph.facebook.com/v21.0/${process.env.PHONE_NUMBER_ID}/media`;
    const formData = new FormData();
    formData.append("file", fs.createReadStream(filePath));
    formData.append("messaging_product", "whatsapp");
    formData.append("type", "audio/mpeg");

    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
      body: formData,
    });

    const data = await response.json();
    return data.id;
  } catch (err) {
    console.error("❌ Upload error:", err);
    return null;
  }
}

// ✅ Get WhatsApp Media URL
async function getMediaUrl(mediaId) {
  try {
    const res = await fetch(`https://graph.facebook.com/v20.0/${mediaId}`, {
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
    });
    const data = await res.json();
    return data.url || null;
  } catch (err) {
    console.error("❌ Error fetching media URL:", err);
    return null;
  }
}

// ✅ Transcribe Audio using Hugging Face Whisper
async function transcribeAudio(mediaUrl) {
  try {
    console.log("🎧 Fetching WhatsApp media...");
    const response = await fetch(mediaUrl, {
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
    });

    if (!response.ok) throw new Error(`Fetch audio failed: ${response.statusText}`);
    const buffer = await response.arrayBuffer();
    const tempFile = "./temp_audio.ogg";
    fs.writeFileSync(tempFile, Buffer.from(buffer));

    console.log("🎙️ Sending to Hugging Face Whisper model...");
    const hfRes = await fetch(
      "https://api-inference.huggingface.co/models/openai/whisper-large-v3",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.HF_TOKEN}`,
          "Content-Type": "audio/ogg",
        },
        body: fs.readFileSync(tempFile),
      }
    );

    fs.unlinkSync(tempFile);

    if (!hfRes.ok) {
      const errTxt = await hfRes.text();
      throw new Error(`HuggingFace error: ${errTxt}`);
    }

    const result = await hfRes.json();
    return result.text || result[0]?.text || "Sorry, couldn’t transcribe that.";
  } catch (err) {
    console.error("❌ Transcription error:", err);
    return "Sorry, I couldn’t process that voice message.";
  }
}

// ✅ Generate Voice Reply using OpenAI TTS
const openaiTTS = new OpenAI({
  apiKey: process.env.OPENAI_TTS_KEY || process.env.OPENAI_API_KEY,
  baseURL: "https://api.openai.com/v1",
});

export async function generateVoiceReply(text, outputPath = "./reply.mp3") {
  console.log("🎤 Generating voice reply using OpenAI TTS...");

  try {
    const mp3 = await openaiTTS.audio.speech.create({
      model: "gpt-4o-mini-tts",
      voice: "alloy",
      input: text,
    });

    const buffer = Buffer.from(await mp3.arrayBuffer());
    fs.writeFileSync(outputPath, buffer);
    console.log("✅ Voice reply generated successfully!");
    return outputPath;
  } catch (error) {
    console.error("❌ Voice reply failed:", error.message);
    throw error;
  }
}

// ✅ Start Server
app.listen(3000, () => {
  console.log("🚀 Marassi WhatsApp bot running on port 3000");
});
