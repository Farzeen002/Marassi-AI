import fs from "fs";
import { exec } from "child_process";
import gTTS from "gtts";

export async function textToSpeech(text, filename = "reply.mp3") {
  return new Promise((resolve, reject) => {
    try {
      const tts = new gTTS(text, "en");
      tts.save(filename, (err) => {
        if (err) return reject(err);
        resolve(filename);
      });
    } catch (err) {
      reject(err);
    }
  });
}
