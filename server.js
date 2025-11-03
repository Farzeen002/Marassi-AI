import mongoose from "mongoose";
import Yacht from "./models/Yacht.js";
import User from "./models/User.js";
import express from "express";
import fetch from "node-fetch";
import bodyParser from "body-parser";
import dotenv from "dotenv";
import fs from "fs";
import FormData from "form-data";
import OpenAI from "openai";

dotenv.config();


// ✅ MongoDB Connection
mongoose.connect("mongodb://127.0.0.1:27017/marassi");
mongoose.connection.on("connected", () => console.log("✅ MongoDB connected"));

// ✅ Express Setup
const app = express();
app.use(bodyParser.json());

// ✅ Serve brochure & media from /assets
app.use("/assets", express.static("assets"));

const verifyToken = process.env.VERIFY_TOKEN;
const ACCESS_TOKEN = process.env.WHATSAPP_TOKEN;
const isOpenRouter = process.env.OPENAI_API_KEY?.startsWith("sk-or-");

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY,
  baseURL: isOpenRouter
    ? "https://openrouter.ai/api/v1"
    : "https://api.openai.com/v1",
});

// ✅ Utility to send WhatsApp text messages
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

  if (!response.ok)
    console.error("❌ Failed to send message:", await response.text());
  else console.log(`✅ Message sent to ${to}`);
}

// ✅ Send image or PDF via WhatsApp
async function sendWhatsAppMedia(to, type, link, caption = "") {
  const url = `https://graph.facebook.com/v21.0/${process.env.PHONE_NUMBER_ID}/messages`;

  // 👇 Add filename property for documents
  const mediaObject =
    type === "document"
      ? { link, caption, filename: "Marassi Yachts.pdf" }
      : { link, caption };

  const body = {
    messaging_product: "whatsapp",
    to,
    type,
    [type]: mediaObject,
  };

  const res = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${ACCESS_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

  if (!res.ok)
    console.error(`❌ Failed to send ${type}:`, await res.text());
  else console.log(`✅ Sent ${type} to ${to}`);
}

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

  if (messages && metadata) {
    const msg = messages[0];
    const from = msg.from;
    let text = "";

    // 🎧 Handle voice message
    if (msg.type === "audio") {
      const audioId = msg.audio.id;
      const mediaUrl = await getMediaUrl(audioId);

      if (mediaUrl) text = await transcribeAudio(mediaUrl);
      else text = "Sorry, I couldn’t fetch your voice message.";

      await handleTextMessage(from, text);
    }

    // 💬 Handle text message
    else if (msg.type === "text") {
      text = msg.text?.body || "";
      await handleTextMessage(from, text);
    }
  }

  res.sendStatus(200);
});

// ✅ Process text messages
async function handleTextMessage(from, text) {
  const userMsg = text.toLowerCase().trim();

  // 🔍 Check if this is the user's first message
  let user = await User.findOne({ phoneNumber: from });
  if (!user) {
    user = await User.create({ phoneNumber: from, firstMessageSent: false });
  }

  // 📄 Send PDF on first message
  if (!user.firstMessageSent) {
    // Azure Blob Storage configuration
    const storageAccount = "pdfing";
    const containerName = "pdfing";
    const sasToken = "sp=r&st=2025-11-03T09:51:47Z&se=2025-11-03T18:06:47Z&spr=https&sv=2024-11-04&sr=c&sig=eiCPWme7Gtp2m2oHRZO3ap1MxMf7GXfT2%2BRS1BsgfNU%3D";
    
    // Get PDF filename from environment variable or auto-detect from container
    let pdfFilename = "Marassi Gulf Yachts Details.pdf";
    
    // If no filename provided, try to auto-detect PDF from container
    if (!pdfFilename) {
      console.log("🔍 Auto-detecting PDF file in Azure container...");
      pdfFilename = await findPdfInAzureContainer(storageAccount, containerName, sasToken);
    }
    
    // Construct the full blob URL with SAS token
    let azureBlobUrl;
    if (pdfFilename) {
      azureBlobUrl = `https://${storageAccount}.blob.core.windows.net/${containerName}/${encodeURIComponent(pdfFilename)}?${sasToken}`;
      console.log("📄 Using blob URL with filename:", pdfFilename);
    } else {
      // Fallback: Use the container URL (may not work for WhatsApp downloads)
      azureBlobUrl = `https://${storageAccount}.blob.core.windows.net/${containerName}?${sasToken}`;
      console.warn("⚠️ No PDF filename found. Set AZURE_PDF_FILENAME environment variable or ensure a PDF file exists in the container.");
      console.warn("⚠️ WhatsApp may not be able to download from container URL. Provide the actual PDF filename.");
    }
    
    console.log("📄 Sending PDF from Azure Blob Storage on first message:", azureBlobUrl);
    await sendWhatsAppMedia(from, "document", azureBlobUrl, "📄 Welcome Document");
    
    // Mark first message as sent
    user.firstMessageSent = true;
    await user.save();
  }

  // 👋 Greeting — send intro, images & brochure
  if (userMsg.includes("hi") || userMsg.includes("hello")) {
    const greeting =
      "Hello 👋! Welcome to Marassi Gulf. How can I assist you today with your yacht booking?";
    await sendWhatsAppMessage(from, greeting);

    const yachts = await Yacht.find({ available: true }).limit(3);
    for (const y of yachts) {
      if (y.photos?.length)
        await sendWhatsAppMedia(from, "image", y.photos[0], `${y.name} — ${y.location}`);
    }

    // ✅ Use Azure Blob Storage hosted brochure
    const brochureUrl = process.env.AZURE_PDF_FILENAME;
    console.log("📄 sent brochure from Azure:", brochureUrl);
    await sendWhatsAppMedia(from, "document", brochureUrl, "📄 Yacht Brochure");
     const r1 =
      "Please find attached our yacht brochure for more details.";
  await sendWhatsAppMessage(from, r1);
    console.log("📄 Delivered brochure:", brochureUrl);
    return;
  }

  // 🛥️ Yacht info
  if (
    userMsg.includes("yacht") ||
    userMsg.includes("price") ||
    userMsg.includes("availability") ||
    userMsg.includes("book") ||
    userMsg.includes("capacity") ||
    userMsg.includes("amenities")
  ) {
    const yachts = await Yacht.find();
    if (!yachts.length) {
      await sendWhatsAppMessage(from, "Sorry, no yachts are available right now.");
      return;
    }

    const reply = yachts
      .map(
        (y) =>
          `🛥️ *${y.name}*\nLocation: ${y.location}\nCapacity: ${y.capacity} guests\nPrice: $${y.pricePerHour}/hr\nAvailable: ${
            y.available ? "✅ Yes" : "❌ No"
          }\n`
      )
      .join("\n");

    await sendWhatsAppMessage(from, reply);
    return;
  }

  // 🤖 AI follow-up replies
  if (
    userMsg.includes("confirm") ||
    userMsg.includes("enquiry") ||
    userMsg.includes("book now") ||
    userMsg.includes("reserve")
  ) {
    const aiReply = await generateMultilingualReply(userMsg);
    await sendWhatsAppMessage(from, aiReply);
    return;
  }

  // 🚫 Fallback
  const fallback =
    "I can help with yacht details, availability, pricing, or bookings. Please ask about our yachts or available packages.";
  await sendWhatsAppMessage(from, fallback);
}

// ✅ Generate AI Reply
async function generateMultilingualReply(message) {
  if (!message.trim()) return "Could you please repeat that?";

  const aiResponse = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    messages: [
      {
        role: "system",
        content:
          "You are Marina, the official yacht booking assistant for Marassi Gulf. You only answer questions about yacht availability, booking, pricing, or amenities. Reply briefly in the same language as the user.",
      },
      { role: "user", content: message },
    ],
  });

  return aiResponse.choices[0].message.content.trim();
}

// ✅ Find PDF file in Azure Blob Storage container
async function findPdfInAzureContainer(storageAccount, containerName, sasToken) {
  try {
    // Use Azure REST API to list blobs in container
    const listUrl = `https://${storageAccount}.blob.core.windows.net/${containerName}?restype=container&comp=list&${sasToken}`;
    
    const response = await fetch(listUrl, {
      method: "GET",
      headers: {
        "x-ms-version": "2021-04-10",
      },
    });

    if (!response.ok) {
      console.error("❌ Failed to list blobs:", response.status, response.statusText);
      return null;
    }

    const xmlText = await response.text();
    
    // Parse XML to find PDF files
    // Simple regex to extract blob names ending with .pdf
    const pdfMatches = xmlText.match(/<Name>([^<]*\.pdf)<\/Name>/gi);
    
    if (pdfMatches && pdfMatches.length > 0) {
      // Extract the first PDF filename
      const filename = pdfMatches[0].match(/<Name>([^<]*\.pdf)<\/Name>/i)[1];
      console.log(`📄 Found PDF file in container: ${filename}`);
      return filename;
    }
    
    console.warn("⚠️ No PDF files found in container");
    return null;
  } catch (error) {
    console.error("❌ Error listing blobs from Azure:", error.message);
    return null;
  }
}

// ✅ Get WhatsApp Media URL
async function getMediaUrl(mediaId) {
  try {
    const res = await fetch(`https://graph.facebook.com/v21.0/${mediaId}`, {
      headers: { Authorization: `Bearer ${ACCESS_TOKEN}` },
    });
    const data = await res.json();
    return data.url || null;
  } catch (err) {
    console.error("❌ Error fetching media URL:", err);
    return null;
  }
}

// ✅ Transcribe Audio with Hugging Face Whisper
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

    console.log("🎙️ Sending to Hugging Face Whisper...");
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
    if (!hfRes.ok) throw new Error(await hfRes.text());
    const result = await hfRes.json();
    return result.text || result[0]?.text || "Sorry, couldn’t transcribe that.";
  } catch (err) {
    console.error("❌ Transcription error:", err);
    return "Sorry, I couldn’t process that voice message.";
  }
}

// ✅ Voice Reply (TTS)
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
