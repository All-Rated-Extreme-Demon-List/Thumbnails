import { createHash } from 'crypto';
import {
    GetObjectCommand,
    ListObjectsV2Command,
    PutObjectCommand,
    S3Client,
} from '@aws-sdk/client-s3';
import { createCachePurger } from './purge';
import { ensureWebp } from '../image/webp';

const MANIFEST_KEY = '_meta/thumbnails.json';
const IMAGE_CACHE_CONTROL = 'public, max-age=3600, s-maxage=604800';

type Entry = { sha256: string; cacheControl: string };
type WriteOptions = { createOnly?: boolean; cacheControl?: string };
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
        const cached = reads.get(key);
        if (cached) return cached;
        const expectedHash = manifest.objects[key]?.sha256;
        const request = client
            .send(new GetObjectCommand({ Bucket: bucket, Key: key }))
            .then(async ({ Body }) => {
                if (!Body)
                    throw new Error(`R2 returned no object body: ${key}`);
                const body = Buffer.from(await Body.transformToByteArray());
                if (expectedHash && imageHash(body) !== expectedHash)
                    throw new Error(
                        `R2 image does not match the manifest: ${key}`,
                    );
                downloaded++;
                return body;
            })
            .catch((error) => {
                if (reads.get(key) === request) reads.delete(key);
                throw error;
            });
        reads.set(key, request);
        return request;
    }

    async function list(prefix: string): Promise<Set<string>> {
        const keys = new Set<string>();
        let token: string | undefined;
        do {
            const page = await client.send(
                new ListObjectsV2Command({
                    Bucket: bucket,
                    Prefix: prefix,
                    ContinuationToken: token,
                }),
            );
            for (const { Key } of page.Contents ?? []) {
                if (Key) keys.add(Key);
            }
            token = page.NextContinuationToken;
            if (page.IsTruncated && !token)
                throw new Error('R2 returned an incomplete object listing.');
        } while (token);
        return keys;
    }

    async function write(
        key: string,
        buffer: Buffer,
        options: WriteOptions = {},
    ): Promise<boolean> {
        const published =
            /^(?:levels\/(?:full|cards)\/\d+|og\/levels\/(?:full|cards)\/\d+|packs\/[a-zA-Z0-9-]+)\.webp$/.test(
                key,
            );
        const cacheControl = options.cacheControl ?? IMAGE_CACHE_CONTROL;
        buffer = await ensureWebp(buffer);
        const sha256 = imageHash(buffer);
        const previous = manifest.objects[key];
        const contentChanged = previous?.sha256 !== sha256;
        if (
            published &&
            !options.createOnly &&
            !contentChanged &&
            previous.cacheControl === cacheControl
        )
            return false;

        try {
            await client.send(
                new PutObjectCommand({
                    Bucket: bucket,
                    Key: key,
                    Body: buffer,
                    ContentType: 'image/webp',
                    CacheControl: cacheControl,
                    IfNoneMatch: options.createOnly ? '*' : undefined,
                }),
            );
        } catch (error) {
            if (
                options.createOnly &&
                ((error as { $metadata?: { httpStatusCode?: number } })
                    .$metadata?.httpStatusCode === 412 ||
                    (error as { name?: string }).name === 'PreconditionFailed')
            ) {
                reads.delete(key);
                return false;
            }
            throw error;
        }
        reads.set(key, Promise.resolve(buffer));
        uploadedKeys.add(key);
        if (published) {
            manifest.objects[key] = { sha256, cacheControl };
            const match = /^levels\/full\/(\d+)\.webp$/.exec(key);
            if (contentChanged && match) pendingLevels.add(Number(match[1]));
            dirty = true;
        }
        return published ? contentChanged : true;
    }

    return {
        has: (key: string) =>
            Object.prototype.hasOwnProperty.call(manifest.objects, key),
        read,
        write,
        list,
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
