import { processLevelsThumbnails } from './image/levels';
import { processPacksThumbnails } from './image/packs';
import { UpdateMode } from './types/update';

async function runThumbnailUpdate() {
    const args = process.argv.slice(2);
    const mode: UpdateMode =
        args.length === 0 ? 'add-new' : (args[0] as UpdateMode);
    if (args.length > 1 || !['add-new', 'refresh'].includes(mode)) {
        throw new Error('Usage: node . [add-new|refresh]');
    }
    console.log(`Thumbnail update mode: ${mode}`);
    const changedLevels = await processLevelsThumbnails(mode);
    await processPacksThumbnails(mode, changedLevels);
    console.log('All thumbnails updated.');
}
runThumbnailUpdate().catch((error) => {
    console.error('Failed to update thumbnails:', error);
    process.exit(1);
});
