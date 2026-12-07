const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const freshId = (prefix) => `${prefix}${hex(crypto.getRandomValues(new Uint8Array(16)))}`;
