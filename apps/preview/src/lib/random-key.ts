// crypto.randomUUID only exists in secure contexts. A catalog opened through an
// --allowed-host name over plain http (for example http://blocks.local) is not
// one, so these local keys use crypto.getRandomValues, which works everywhere.
export function randomKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}
