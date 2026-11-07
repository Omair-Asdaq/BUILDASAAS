import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const app = join(here, '..');
const source = await readFile(join(app, 'build', 'icon.svg'));
await sharp(source).resize(512, 512).png().toFile(join(app, 'build', 'icon.png'));
console.log('wrote build/icon.png');
