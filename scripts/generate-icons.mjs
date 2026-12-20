import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

// Небольшой воспроизводимый PNG-генератор без растровых библиотек и шрифтов.
const root = new URL('../apps/frontend/public/', import.meta.url);
function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const name = Buffer.from(type), size = Buffer.alloc(4), crc = Buffer.alloc(4);
  size.writeUInt32BE(data.length); crc.writeUInt32BE(crc32(Buffer.concat([name, data])));
  return Buffer.concat([size, name, data, crc]);
}
for (const size of [180, 192, 512]) {
  const pixels = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const px = x / size, py = y / size;
      const foreground = [0.32, 0.5, 0.68].some((row) => Math.abs(py - row) < 0.025 && (px > 0.38 && px < 0.76 || Math.hypot(px - 0.27, py - row) < 0.035));
      const offset = y * (size * 4 + 1) + 1 + x * 4;
      pixels.set(foreground ? [255, 255, 255, 255] : [0, 114, 188, 255], offset);
    }
  }
  const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; header[9] = 6;
  writeFileSync(new URL(`icon-${size}.png`, root), Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', header), chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0))]));
}
