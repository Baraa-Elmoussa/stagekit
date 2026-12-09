// The live fixture frame (tests/fixtures/frames/update.bin), inlined for the harness.
import url from "../../../../tests/fixtures/frames/update.bin?inline";

export function frameBytes(): ArrayBuffer {
  const binary = atob(url.slice(url.indexOf(",") + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}
