import { processLevelsThumbnails } from './image/levels';
import { processPacksThumbnails } from './image/packs';
import { openR2Store } from './storage/r2';

async function runThumbnailUpdate() {
    const args = process.argv.slice(2);
    const mode = args[0] ?? 'add-new';
    if (args.length > 1 || (mode !== 'add-new' && mode !== 'refresh')) {
        throw new Error('Usage: node . [add-new|refresh]');
    }
    const store = await openR2Store();
    console.log(`Thumbnail update mode: ${mode}`);
    try {
        const changedLevels = await processLevelsThumbnails(mode, store);
        await processPacksThumbnails(mode, changedLevels, store);
        store.packsComplete();
    } finally {
        await store.finish();
    }
    console.log('All thumbnails updated.');
}
runThumbnailUpdate().catch((error) => {
    console.error('Failed to update thumbnails:', error);
    process.exit(1);
});
