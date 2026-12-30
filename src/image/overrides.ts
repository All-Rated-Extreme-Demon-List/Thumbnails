import type { R2ThumbnailStore } from '../storage/r2';
import { createCard } from './cards';
import { ensureWebp } from './webp';

export async function loadOverrides(store: R2ThumbnailStore) {
    const keys = new Set(
        [...(await store.list('overwrite/'))].filter((key) =>
            /^overwrite\/(full|cards)\/\d+\.webp$/.test(key),
        ),
    );
    for (const key of keys) {
        if (
            key.startsWith('overwrite/cards/') &&
            !keys.has(key.replace('/cards/', '/full/'))
        ) {
            throw new Error(
                `Card override ${key} requires a matching full thumbnail`,
            );
        }
    }

    return {
        hasFull: (levelId: number) =>
            keys.has(`overwrite/full/${levelId}.webp`),
        async readFull(levelId: number): Promise<Buffer> {
            return ensureWebp(
                await store.read(`overwrite/full/${levelId}.webp`),
            );
        },
        async getOrCreateCard(
            levelId: number,
            fullImage: Buffer,
        ): Promise<Buffer> {
            const key = `overwrite/cards/${levelId}.webp`;
            if (keys.has(key)) return ensureWebp(await store.read(key));

            const card = await createCard(fullImage);
            const created = await store.write(key, card, {
                createOnly: true,
                cacheControl: 'no-store',
            });
            keys.add(key);
            // A card uploaded during generation takes precedence over ours.
            return created ? card : ensureWebp(await store.read(key));
        },
    };
}
