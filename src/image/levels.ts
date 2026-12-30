import sharp from 'sharp';
import pLimit from 'p-limit';
import {
    LEVELS_API_URL,
    PLAT_LEVELS_API_URL,
    THUMBNAIL_BASE_URL,
    OG_FULL_SIZE,
    OG_CARD_SIZE,
    CONCURRENT_LIMIT,
} from '../config';
import { fetchJson, fetchBuffer, FetchError } from '../utils/fetch';
import { BaseLevel } from '../types/levels';
import { UpdateMode } from '../types/update';
import type { R2ThumbnailStore } from '../storage/r2';
import { createCard } from './cards';
import { loadOverrides } from './overrides';

async function processLevelsThumbnails(
    mode: UpdateMode,
    store: R2ThumbnailStore,
): Promise<Set<number>> {
    const overrides = await loadOverrides(store);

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
            const fullOutputPath = `levels/full/${levelId}.webp`;
            const cardOutputPath = `levels/cards/${levelId}.webp`;
            const ogFullOutputPath = `og/levels/full/${levelId}.webp`;
            const ogCardOutputPath = `og/levels/cards/${levelId}.webp`;

            const hasFullOverride = overrides.hasFull(levelId);

            if (
                mode === 'add-new' &&
                !hasFullOverride &&
                !store.pendingLevels.has(levelId) &&
                store.has(fullOutputPath) &&
                store.has(cardOutputPath) &&
                store.has(ogFullOutputPath) &&
                store.has(ogCardOutputPath)
            ) {
                console.log(`Level ${levelId} skipped`);
                processedCount++;
                return;
            }

            // use override > existing full image > remote one
            let sourceImageBuffer;
            if (hasFullOverride) {
                sourceImageBuffer = await overrides.readFull(levelId);
            } else if (mode === 'add-new' && store.has(fullOutputPath)) {
                sourceImageBuffer = await store.read(fullOutputPath);
            }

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
                    if (
                        store.pendingLevels.has(levelId) &&
                        store.has(fullOutputPath)
                    ) {
                        sourceImageBuffer = await store.read(fullOutputPath);
                    } else {
                        processedCount++;
                        return;
                    }
                }
            }

            const fullChanged = await store.write(
                fullOutputPath,
                sourceImageBuffer,
            );
            if (fullChanged) changedLevels.add(levelId);
            let overrideCard: Buffer | undefined;
            if (hasFullOverride) {
                overrideCard = await overrides.getOrCreateCard(
                    levelId,
                    sourceImageBuffer,
                );
            }
            const regenerate =
                fullChanged ||
                hasFullOverride ||
                store.pendingLevels.has(levelId);
            if (overrideCard) {
                await store.write(cardOutputPath, overrideCard);
            } else if (regenerate || !store.has(cardOutputPath)) {
                await store.write(
                    cardOutputPath,
                    await createCard(sourceImageBuffer),
                );
            }

            // create open graph versions
            if (regenerate || !store.has(ogFullOutputPath)) {
                const ogFullBuffer = await sharp(sourceImageBuffer)
                    .resize(OG_FULL_SIZE.width, OG_FULL_SIZE.height, {
                        fit: 'cover',
                        position: 'centre',
                    })
                    .webp({ quality: 70 })
                    .toBuffer();
                await store.write(ogFullOutputPath, ogFullBuffer);
            }

            if (regenerate || !store.has(ogCardOutputPath)) {
                const ogCardBuffer = await sharp(
                    overrideCard ?? sourceImageBuffer,
                )
                    .resize(OG_CARD_SIZE.width, OG_CARD_SIZE.height, {
                        fit: 'cover',
                        position: 'centre',
                    })
                    .webp({ quality: 70 })
                    .toBuffer();
                await store.write(ogCardOutputPath, ogCardBuffer);
            }

            processedCount++;
            console.log(`Processed levels: ${processedCount}/${totalLevels}`);
        }),
    );

    const results = await Promise.allSettled(tasks);
    const failed = results.filter((result) => result.status === 'rejected');
    if (failed.length) {
        for (const result of failed)
            if (result.status === 'rejected') console.error(result.reason);
        throw new Error(`${failed.length} levels failed to generate or upload`);
    }
    console.log('All level thumbnails processed.');
    if (erroredLevels.length > 0) {
        console.log(
            `${erroredLevels.length} levels failed to process:\n${erroredLevels.map((level) => `${level.name} (${level.level_id})`).join('\n')}`,
        );
    }
    return new Set([...changedLevels, ...store.pendingLevels]);
}

export { processLevelsThumbnails };
