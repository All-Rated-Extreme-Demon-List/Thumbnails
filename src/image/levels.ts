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
import type { BaseLevel } from '../types/levels';
import type { UpdateMode } from '../types/update';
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

            const hasFullOverride = overrides.has('full', levelId);
            const hasCardOverride = overrides.has('cards', levelId);
            const pending = store.pendingLevels.has(levelId);
            const processFull =
                mode === 'refresh' ||
                hasFullOverride ||
                pending ||
                !store.has(fullOutputPath) ||
                !store.has(ogFullOutputPath) ||
                (!hasCardOverride &&
                    (!store.has(cardOutputPath) ||
                        !store.has(ogCardOutputPath)));

            if (!processFull && !hasCardOverride) {
                console.log(`Level ${levelId} skipped`);
                processedCount++;
                return;
            }

            let sourceImageBuffer: Buffer | undefined;
            let regenerate = mode === 'refresh' || hasFullOverride || pending;
            if (processFull) {
                if (hasFullOverride) {
                    sourceImageBuffer = await overrides.read('full', levelId);
                } else if (mode === 'add-new' && store.has(fullOutputPath)) {
                    sourceImageBuffer = await store.read(fullOutputPath);
                } else {
                    try {
                        const remote = await fetchBuffer(
                            `${THUMBNAIL_BASE_URL}/${levelId}/high`,
                        );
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
                        if (store.has(fullOutputPath))
                            sourceImageBuffer =
                                await store.read(fullOutputPath);
                    }
                }
            }

            if (sourceImageBuffer) {
                const fullChanged = await store.write(
                    fullOutputPath,
                    sourceImageBuffer,
                );
                if (fullChanged) changedLevels.add(levelId);
                regenerate ||= fullChanged;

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
            }

            const overrideCard = hasCardOverride
                ? await overrides.read('cards', levelId)
                : undefined;
            if (overrideCard) {
                await store.write(cardOutputPath, overrideCard);
            } else if (
                sourceImageBuffer &&
                (regenerate || !store.has(cardOutputPath))
            ) {
                await store.write(
                    cardOutputPath,
                    await createCard(sourceImageBuffer),
                );
            }

            const ogCardSource = overrideCard ?? sourceImageBuffer;
            if (
                ogCardSource &&
                (hasCardOverride || regenerate || !store.has(ogCardOutputPath))
            ) {
                const ogCardBuffer = await sharp(ogCardSource)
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
