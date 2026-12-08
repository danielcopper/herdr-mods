import { settings } from "herdr";

// herdr's terminal font, where its settings name one.
export const monoFont = () => settings()?.font_family ?? "JetBrains Mono";
