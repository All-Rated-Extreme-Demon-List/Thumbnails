import type { R2ThumbnailStore } from '../storage/r2';
import { ensureWebp } from './webp';

type ThumbnailKind = 'full' | 'cards';

export async function loadOverrides(store: R2ThumbnailStore) {
    const keys = await store.list('overwrite/');

    return {
        has: (kind: ThumbnailKind, levelId: number) =>
            keys.has(`overwrite/${kind}/${levelId}.webp`),
        async read(kind: ThumbnailKind, levelId: number): Promise<Buffer> {
            return ensureWebp(
                await store.read(`overwrite/${kind}/${levelId}.webp`),
            );
        },
    };
}
