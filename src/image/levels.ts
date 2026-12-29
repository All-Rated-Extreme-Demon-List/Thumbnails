import fs from 'fs';
import path from 'path';
import sharp from 'sharp';
import pLimit from 'p-limit';
import {
    LEVELS_API_URL,
    PLAT_LEVELS_API_URL,
    THUMBNAIL_BASE_URL,
    DIRECTORIES,
    CARD_HEIGHT,
    OG_FULL_SIZE,
    OG_CARD_SIZE,
    CONCURRENT_LIMIT,
} from '../config';
import { fetchJson, fetchBuffer, FetchError } from '../utils/fetch';
import { BaseLevel } from '../types/levels';
import { UpdateMode } from '../types/update';

async function processLevelsThumbnails(
    mode: UpdateMode = 'add-new',
): Promise<Set<number>> {
    [
        DIRECTORIES.levels.full,
        DIRECTORIES.levels.cards,
        DIRECTORIES.og.levels.full,
        DIRECTORIES.og.levels.cards,
        DIRECTORIES.overwrite.full,
        DIRECTORIES.overwrite.cards,
    ].forEach((directory) => {
        if (!fs.existsSync(directory))
            fs.mkdirSync(directory, { recursive: true });
    });

    for (const filename of fs.readdirSync(DIRECTORIES.overwrite.cards)) {
        if (
            filename.endsWith('.webp') &&
            !fs.existsSync(path.join(DIRECTORIES.overwrite.full, filename))
        ) {
            throw new Error(
                `Card override ${filename} requires a matching image in overwrite/full.`,
            );
        }
    }

    console.log('Fetching levels...');
    const [levelsAredl, levelsArepl] = await Promise.all([
        fetchJson<BaseLevel[]>(LEVELS_API_URL),
        fetchJson<BaseLevel[]>(PLAT_LEVELS_API_URL),
    ]);
    const levels = [
        ...new Map(
            levelsAredl
                .concat(levelsArepl)
                .map((level) => [level.level_id, level]),
        ).values(),
    ];
    const changedLevels = new Set<number>();

    const totalLevels = levels.length;
    let processedCount = 0;
    const erroredLevels: BaseLevel[] = [];
    const limit = pLimit(CONCURRENT_LIMIT);

    const tasks = levels.map((level) =>
        limit(async () => {
            const levelId = level.level_id;
            const fullOutputPath = path.join(
                DIRECTORIES.levels.full,
                `${levelId}.webp`,
            );
            const cardOutputPath = path.join(
                DIRECTORIES.levels.cards,
                `${levelId}.webp`,
            );
            const ogFullOutputPath = path.join(
                DIRECTORIES.og.levels.full,
                `${levelId}.webp`,
            );
            const ogCardOutputPath = path.join(
                DIRECTORIES.og.levels.cards,
                `${levelId}.webp`,
            );

            const overrideFullPath = path.join(
                DIRECTORIES.overwrite.full,
                `${levelId}.webp`,
            );
            const overrideCardPath = path.join(
                DIRECTORIES.overwrite.cards,
                `${levelId}.webp`,
            );
            const hasFullOverride = fs.existsSync(overrideFullPath);

            if (
                mode === 'add-new' &&
                !hasFullOverride &&
                fs.existsSync(fullOutputPath) &&
                fs.existsSync(cardOutputPath) &&
                fs.existsSync(ogFullOutputPath) &&
                fs.existsSync(ogCardOutputPath)
            ) {
                console.log(`Level ${levelId} skipped`);
                processedCount++;
                return;
            }

            // use local full image if exists
            let sourceImageBuffer;
            if (hasFullOverride) {
                sourceImageBuffer = fs.readFileSync(overrideFullPath);
            } else if (mode === 'add-new' && fs.existsSync(fullOutputPath)) {
                try {
                    sourceImageBuffer = fs.readFileSync(fullOutputPath);
                } catch (readError) {
                    console.warn(
                        `Failed to read existing full image for level ${levelId}, falling back to remote fetch:`,
                        readError,
                    );
                }
            }

            // otherwise fetch remote thumbnail from the geode mod
            if (!sourceImageBuffer) {
                const remoteThumbnailUrl = `${THUMBNAIL_BASE_URL}/${levelId}/high`;
                try {
                    const remote = await fetchBuffer(remoteThumbnailUrl);
                    sourceImageBuffer = await sharp(remote)
                        .webp({ quality: 50 })
                        .toBuffer();
                } catch (error) {
                    if (error instanceof FetchError && error.status === 404)
                        console.warn(
                            `Remote thumbnail not found for level ${levelId}, retaining any existing images.`,
                        );
                    else
                        console.warn(
                            `Failed to fetch remote thumbnail for level ${levelId}:`,
                            error,
                        );
                    erroredLevels.push(level);
                    processedCount++;
                    return;
                }
            }

            const fullChanged = writeIfChanged(
                fullOutputPath,
                sourceImageBuffer,
            );
            if (fullChanged) changedLevels.add(levelId);
            if (hasFullOverride && !fs.existsSync(overrideCardPath)) {
                fs.writeFileSync(
                    overrideCardPath,
                    await createCard(sourceImageBuffer),
                );
            }
            const regenerate = fullChanged || hasFullOverride;
            if (hasFullOverride) {
                writeIfChanged(
                    cardOutputPath,
                    fs.readFileSync(overrideCardPath),
                );
            } else if (regenerate || !fs.existsSync(cardOutputPath)) {
                writeIfChanged(
                    cardOutputPath,
                    await createCard(sourceImageBuffer),
                );
            }

            // create open graph versions
            if (regenerate || !fs.existsSync(ogFullOutputPath)) {
                const ogFullBuffer = await sharp(sourceImageBuffer)
                    .resize(OG_FULL_SIZE.width, OG_FULL_SIZE.height, {
                        fit: 'cover',
                        position: 'centre',
                    })
                    .webp({ quality: 70 })
                    .toBuffer();
                writeIfChanged(ogFullOutputPath, ogFullBuffer);
            }

            if (regenerate || !fs.existsSync(ogCardOutputPath)) {
                const ogCardBuffer = await sharp(
                    hasFullOverride
                        ? fs.readFileSync(overrideCardPath)
                        : sourceImageBuffer,
                )
                    .resize(OG_CARD_SIZE.width, OG_CARD_SIZE.height, {
                        fit: 'cover',
                        position: 'centre',
                    })
                    .webp({ quality: 70 })
                    .toBuffer();
                writeIfChanged(ogCardOutputPath, ogCardBuffer);
            }

            processedCount++;
            console.log(`Processed levels: ${processedCount}/${totalLevels}`);
        }),
    );

    await Promise.all(tasks);
    console.log('All level thumbnails processed.');
    if (erroredLevels.length > 0) {
        console.log(
            `${erroredLevels.length} levels failed to process:\n${erroredLevels.map((level) => `${level.name} (${level.level_id})`).join('\n')}`,
        );
    }
    return changedLevels;
}

function writeIfChanged(filePath: string, buffer: Buffer): boolean {
    if (fs.existsSync(filePath) && fs.readFileSync(filePath).equals(buffer))
        return false;
    fs.writeFileSync(filePath, buffer);
    return true;
}

async function createCard(source: Buffer): Promise<Buffer> {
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

export { processLevelsThumbnails };
