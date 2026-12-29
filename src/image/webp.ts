import fs from 'fs';
import sharp from 'sharp';

export async function ensureWebp(buffer: Buffer): Promise<Buffer> {
    const { format } = await sharp(buffer).metadata();
    if (format === 'webp') return buffer;
    if (format !== 'png' && format !== 'jpeg') {
        throw new Error(`Unsupported thumbnail image format: ${format}`);
    }
    return sharp(buffer).webp({ lossless: true }).toBuffer();
}

export async function readAndNormalizeWebp(filename: string): Promise<Buffer> {
    const original = fs.readFileSync(filename);
    const webp = await ensureWebp(original);
    if (webp !== original) {
        fs.writeFileSync(filename, webp);
        console.log(`Converted to WebP: ${filename}`);
    }
    return webp;
}
