/** RFC 4122 version 4 id. Not crypto.randomUUID, which Hermes may lack (see src/db/data-layer.ts). */
export function uuidV4(random: () => number = Math.random): string {
  const digit = () => Math.floor(random() * 16).toString(16);
  let out = "";
  for (let i = 0; i < 36; i++) {
    if (i === 8 || i === 13 || i === 18 || i === 23) out += "-";
    else if (i === 14) out += "4";
    else if (i === 19) out += "89ab"[Math.floor(random() * 4)];
    else out += digit();
  }
  return out;
}
