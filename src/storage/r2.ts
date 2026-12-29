import { createHash } from 'crypto';
import {
    GetObjectCommand,
    PutObjectCommand,
    S3Client,
} from '@aws-sdk/client-s3';
import { createCachePurger } from './purge';
import { ensureWebp } from '../image/webp';

const MANIFEST_KEY = '_meta/thumbnails.json';
const IMAGE_CACHE_CONTROL = 'public, max-age=3600, s-maxage=604800';

type Entry = { sha256: string; cacheControl: string };
type Manifest = {
    version: 1;
    objects: Record<string, Entry>;
    pendingLevels: number[];
};

export type R2ThumbnailStore = Awaited<ReturnType<typeof openR2Store>>;

function required(name: string): string {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`Missing environment variable: ${name}`);
    return value;
}

function imageHash(buffer: Buffer): string {
    return createHash('sha256').update(buffer).digest('hex');
}

export async function openR2Store() {
    const endpoint = new URL(required('R2_ENDPOINT'));
    const bucket = required('R2_BUCKET');
    const purge = createCachePurger(
        required('R2_PUBLIC_BASE_URL'),
        required('CLOUDFLARE_ZONE_ID'),
        required('CLOUDFLARE_API_TOKEN'),
    );
    const client = new S3Client({
        endpoint: endpoint.href,
        region: 'auto',
        maxAttempts: 4,
        credentials: {
            accessKeyId: required('R2_ACCESS_KEY_ID'),
            secretAccessKey: required('R2_SECRET_ACCESS_KEY'),
        },
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
    });

    const response = await client.send(
        new GetObjectCommand({ Bucket: bucket, Key: MANIFEST_KEY }),
    );
    if (!response.Body || !response.ETag)
        throw new Error('Failed to fetch R2 manifest');
    const manifest = JSON.parse(
        await response.Body.transformToString(),
    ) as Manifest;
    if (
        !manifest ||
        manifest.version !== 1 ||
        !manifest.objects ||
        typeof manifest.objects !== 'object' ||
        Array.isArray(manifest.objects) ||
        !Array.isArray(manifest.pendingLevels)
    ) {
        throw new Error('Invalid R2 manifest');
    }

    let etag = response.ETag;
    let dirty = false;
    let downloaded = 0;
    const pendingLevels = new Set(manifest.pendingLevels);
    const uploadedKeys = new Set<string>();
    const reads = new Map<string, Promise<Buffer>>();

    function read(key: string): Promise<Buffer> {
        const entry = manifest.objects[key];
        if (!entry)
            return Promise.reject(
                new Error(`Thumbnail not in manifest: ${key}`),
            );
        const cached = reads.get(key);
        if (cached) return cached;
        const request = client
            .send(new GetObjectCommand({ Bucket: bucket, Key: key }))
            .then(async ({ Body }) => {
                if (!Body) throw new Error(`R2 returned no image body: ${key}`);
                const buffer = Buffer.from(await Body.transformToByteArray());
                if (imageHash(buffer) !== entry.sha256)
                    throw new Error(
                        `R2 image does not match the manifest: ${key}`,
                    );
                downloaded++;
                return buffer;
            })
            .catch((error) => {
                reads.delete(key);
                throw error;
            });
        reads.set(key, request);
        return request;
    }

    async function write(key: string, buffer: Buffer): Promise<boolean> {
        if (
            !/^(?:levels\/(?:full|cards)\/\d+|og\/levels\/(?:full|cards)\/\d+|packs\/[a-zA-Z0-9-]+)\.webp$/.test(
                key,
            )
        ) {
            throw new Error(`Invalid thumbnail key: ${key}`);
        }
        buffer = await ensureWebp(buffer);
        const sha256 = imageHash(buffer);
        const previous = manifest.objects[key];
        const contentChanged = previous?.sha256 !== sha256;
        if (!contentChanged && previous.cacheControl === IMAGE_CACHE_CONTROL)
            return false;

        await client.send(
            new PutObjectCommand({
                Bucket: bucket,
                Key: key,
                Body: buffer,
                ContentType: 'image/webp',
                CacheControl: IMAGE_CACHE_CONTROL,
            }),
        );
        manifest.objects[key] = { sha256, cacheControl: IMAGE_CACHE_CONTROL };
        reads.set(key, Promise.resolve(buffer));
        uploadedKeys.add(key);
        const match = /^levels\/full\/(\d+)\.webp$/.exec(key);
        if (contentChanged && match) pendingLevels.add(Number(match[1]));
        dirty = true;
        return contentChanged;
    }

    return {
        has: (key: string) =>
            Object.prototype.hasOwnProperty.call(manifest.objects, key),
        read,
        write,
        pendingLevels,
        packsComplete() {
            if (pendingLevels.size) {
                pendingLevels.clear();
                dirty = true;
            }
        },
        async finish() {
            if (dirty) {
                const saved = await client.send(
                    new PutObjectCommand({
                        Bucket: bucket,
                        Key: MANIFEST_KEY,
                        Body: JSON.stringify({
                            version: 1,
                            objects: manifest.objects,
                            pendingLevels: [...pendingLevels],
                        }),
                        ContentType: 'application/json',
                        CacheControl: 'no-store',
                        IfMatch: etag,
                    }),
                );
                if (!saved.ETag)
                    throw new Error(
                        'R2 returned no ETag after saving manifest',
                    );
                etag = saved.ETag;
                dirty = false;
            }
            const uploaded = uploadedKeys.size;
            await purge([...uploadedKeys]);
            uploadedKeys.clear();
            console.log(
                `R2: ${uploaded} images uploaded, ${downloaded} images downloaded.`,
            );
        },
    };
}
