/** SHA-256 (hex) of any JSON-able value; used to recognise a file that was already processed. */
export async function hashValue(v: unknown): Promise<string> {
  const data = new TextEncoder().encode(JSON.stringify(v));
  try {
    const buf = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, "0")).join("");
  } catch {
    // very old / non-secure context: simple 53-bit hash (still deterministic)
    let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (let i = 0; i < data.length; i++) { h1 = Math.imul(h1 ^ data[i], 2654435761); h2 = Math.imul(h2 ^ data[i], 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return "x" + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  }
}
