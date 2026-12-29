import path from 'path';
const ROOT_DIRECTORY = path.resolve(process.cwd());

export const LEVELS_API_URL = 'https://api.aredl.net/v2/api/classic/levels';
export const PLAT_LEVELS_API_URL =
    'https://api.aredl.net/v2/api/platformer/levels';
export const PACKS_API_URL =
    'https://api.aredl.net/v2/api/classic/pack-tiers?v=thumbnails';
export const PLAT_PACKS_API_URL =
    'https://api.aredl.net/v2/api/platformer/pack-tiers?v=thumbnails';
export const THUMBNAIL_BASE_URL = 'https://levelthumbs.prevter.me/thumbnail';

export const OVERWRITE_DIRECTORIES = {
    full: path.join(ROOT_DIRECTORY, 'overwrite', 'full'),
    cards: path.join(ROOT_DIRECTORY, 'overwrite', 'cards'),
};

export const CARD_HEIGHT = 200;
export const OG_FULL_SIZE = { width: 1200, height: 630 };
export const OG_CARD_SIZE = { width: 400, height: 48 };
export const CONCURRENT_LIMIT = 5;
export const PACK_DEZOOM = 0.45;
