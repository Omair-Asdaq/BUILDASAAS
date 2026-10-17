/**
 * Object ids: 40 hex digits from five FNV-1a lanes with different multipliers, mixed at the end. Not
 * cryptographic; the store here is a model of one.
 */
export function hash40(text: string): string {
  const lanes = [0x811c9dc5, 0x050c5d1f, 0xcbf29ce4, 0x84222325, 0x9e3779b9];
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    for (let lane = 0; lane < 5; lane += 1) {
      lanes[lane] = Math.imul((lanes[lane] as number) ^ unit, 0x01000193 + lane * 2) >>> 0;
    }
  }
  for (let round = 0; round < 3; round += 1) {
    for (let lane = 0; lane < 5; lane += 1) {
      const next = lanes[(lane + 1) % 5] as number;
      lanes[lane] = Math.imul((lanes[lane] as number) ^ (next >>> 13) ^ (next << 7), 0x5bd1e995) >>> 0;
    }
  }
  return lanes.map((lane) => lane.toString(16).padStart(8, '0')).join('');
}

export function isObjectId(text: string): boolean {
  return /^[0-9a-f]{40}$/.test(text);
}

export function abbreviate(id: string, length = 7): string {
  return id.slice(0, length);
}
