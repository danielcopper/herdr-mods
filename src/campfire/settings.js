import { readSettings, unreadableFile } from "../../lib/settings.js";
import { orJoined } from "../../lib/text.js";

export const SETTINGS_FOLDER = "campfire";
export const THINKING = ["shown", "folds", "hidden"];
export const STARTS = ["chat", "terminal"];
export const BUBBLE_SIDES = ["left", "right"];
export const BUBBLE_LOOKS = ["stripe", "fill"];
// copper's hues but orange and red, which mean running and needing the person.
export const BUBBLE_TONES = ["blue", "violet", "teal", "green", "yellow"];
export const CHAT_DEFAULTS = { thinking: "folds", start: "chat", bubbleSide: "left", bubbleLook: "stripe", bubbleTone: "blue" };
const CHOICES = { thinking: THINKING, start: STARTS, bubbleSide: BUBBLE_SIDES, bubbleLook: BUBBLE_LOOKS, bubbleTone: BUBBLE_TONES };

export function chatSettings(read, name) {
  if ("error" in read) return { chosen: CHAT_DEFAULTS, problem: unreadableFile(name, read.error) };
  const { settings, errors } = readSettings(read.text, name);
  if (!settings) return { chosen: CHAT_DEFAULTS, problem: errors[0] };
  const chosen = { ...CHAT_DEFAULTS };
  const problems = [];
  for (const [key, allowed] of Object.entries(CHOICES)) {
    const value = settings[key] ?? CHAT_DEFAULTS[key];
    if (allowed.includes(value)) chosen[key] = value;
    else problems.push(`„${key}“ in ${name} ist ${JSON.stringify(value)}, nicht ${orJoined(allowed.map((v) => JSON.stringify(v)))}; es gilt "${CHAT_DEFAULTS[key]}"`);
  }
  return { chosen, problem: problems.join("; ") };
}
