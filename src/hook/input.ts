/**
 * Hook stdin → JSON value. Harnesses send UTF-8, but a payload that went
 * through a Windows shell or editor may carry a UTF-8 or UTF-16LE byte-order
 * mark. Anything that isn't JSON is null: the hook then fails open.
 */
export function decodeHookInput(bytes: Buffer): string {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return bytes.subarray(3).toString('utf8');
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  return bytes.toString('utf8');
}

export function parseHookInput(bytes: Buffer): unknown {
  const text = decodeHookInput(bytes).trim();
  if (text === '') return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}
