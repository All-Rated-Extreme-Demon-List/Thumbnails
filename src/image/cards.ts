import sharp from 'sharp';
import { CARD_HEIGHT } from '../config';

export async function createCard(source: Buffer): Promise<Buffer> {
    const metadata = await sharp(source).metadata();
    const cropHeight = Math.min(CARD_HEIGHT, metadata.height);
    return sharp(source)
        .extract({
            left: 0,
            top: Math.floor((metadata.height - cropHeight) / 2),
            width: metadata.width,
            height: cropHeight,
        })
        .webp({ quality: 70 })
        .toBuffer();
}
