import { readSettings, unreadableFile } from "../../lib/settings.js";
import { orJoined } from "../../lib/text.js";

export const SETTINGS_FOLDER = "campfire";
export const THINKING = ["shown", "folds", "hidden"];
export const STARTS = ["chat", "terminal"];
export const BUBBLE_SIDES = ["left", "right"];
export const BUBBLE_LOOKS = ["stripe", "fill"];
export const BUBBLE_TONES = ["blue", "violet", "teal", "green", "yellow"];
export const FOLD_SECONDS_MOST = 60;
export const CHAT_DEFAULTS = { thinking: "folds", thinkingFoldSeconds: 3, start: "chat", bubbleSide: "left", bubbleLook: "stripe", bubbleTone: "blue" };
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
  const seconds = settings.thinkingFoldSeconds ?? CHAT_DEFAULTS.thinkingFoldSeconds;
  const number = typeof seconds === "number";
  if (number && seconds >= 0 && seconds <= FOLD_SECONDS_MOST) chosen.thinkingFoldSeconds = seconds;
  else problems.push(`„thinkingFoldSeconds“ in ${name} ist ${number ? String(seconds) : JSON.stringify(seconds)}, keine Zahl von 0 bis ${FOLD_SECONDS_MOST}; es gilt ${CHAT_DEFAULTS.thinkingFoldSeconds}`);
  return { chosen, problem: problems.join("; ") };
}
