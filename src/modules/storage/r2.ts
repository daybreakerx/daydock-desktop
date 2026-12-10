import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CopyObjectCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { readAppEnv } from '@/config/env'
import { assertValidStorageKey } from './keys'
import type { PresignPutResult, StorageAdapter, StorageHeadResult, StorageRangeResult } from './types'

async function streamToBuffer(body: unknown): Promise<Buffer> {
  if (!body) return Buffer.alloc(0)
  if (typeof (body as { transformToByteArray?: () => Promise<Uint8Array> }).transformToByteArray === 'function') {
    const bytes = await (body as { transformToByteArray: () => Promise<Uint8Array> }).transformToByteArray()
    return Buffer.from(bytes)
  }
  const chunks: Buffer[] = []
  for await (const chunk of body as AsyncIterable<Uint8Array | string>) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk))
  }
  return Buffer.concat(chunks)
}

function encodeCopySource(bucket: string, key: string): string {
  const encodedKey = key
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
  return `${bucket}/${encodedKey}`
}

export class R2StorageAdapter implements StorageAdapter {
  readonly driver = 'r2' as const
  private readonly client: S3Client
  private readonly bucket: string

  constructor(config?: {
    endpoint?: string
    bucket?: string
    accessKeyId?: string
    secretAccessKey?: string
    region?: string
  }) {
    const env = readAppEnv()
    const endpoint = config?.endpoint ?? env.R2_ENDPOINT
    const bucket = config?.bucket ?? env.R2_BUCKET
    const accessKeyId = config?.accessKeyId ?? env.R2_ACCESS_KEY_ID
    const secretAccessKey = config?.secretAccessKey ?? env.R2_SECRET_ACCESS_KEY
    const region = config?.region ?? env.R2_REGION

    if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) {
      throw new Error('R2_ENDPOINT, R2_BUCKET, R2_ACCESS_KEY_ID, and R2_SECRET_ACCESS_KEY are required when STORAGE_DRIVER=r2')
    }

    this.bucket = bucket
    this.client = new S3Client({
      region,
      endpoint,
      credentials: { accessKeyId, secretAccessKey },
      forcePathStyle: true,
    })
  }

  async putBuffer(key: string, data: Buffer | Uint8Array, contentType: string): Promise<{ etag?: string }> {
    const safeKey = assertValidStorageKey(key)
    const res = await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
        Body: data,
        ContentType: contentType,
      }),
    )
    return { etag: res.ETag }
  }

  async getBuffer(key: string): Promise<Buffer> {
    const safeKey = assertValidStorageKey(key)
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
      }),
    )
    return streamToBuffer(res.Body)
  }

  async getRange(key: string, start: number, end: number): Promise<StorageRangeResult> {
    const safeKey = assertValidStorageKey(key)
    const res = await this.client.send(
      new GetObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
        Range: `bytes=${start}-${end}`,
      }),
    )
    const buf = await streamToBuffer(res.Body)
    const contentRange = res.ContentRange ?? ''
    const totalMatch = contentRange.match(/\/(\d+)$/)
    const totalSize = totalMatch ? Number(totalMatch[1]) : buf.byteLength
    return {
      body: new Uint8Array(buf),
      totalSize,
      start,
      end: start + buf.byteLength - 1,
      contentType: res.ContentType,
      etag: res.ETag,
    }
  }

  async headObject(key: string): Promise<StorageHeadResult> {
    const safeKey = assertValidStorageKey(key)
    try {
      const res = await this.client.send(
        new HeadObjectCommand({
          Bucket: this.bucket,
          Key: safeKey,
        }),
      )
      return {
        exists: true,
        size: res.ContentLength,
        contentType: res.ContentType,
        etag: res.ETag,
      }
    } catch (err: unknown) {
      const status = (err as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode
      if (status === 404) {
        return { exists: false }
      }
      throw err
    }
  }

  async promoteStagingObject(
    stagingKey: string,
    targetKey: string,
    options?: { expectedEtag?: string; contentType?: string },
  ): Promise<{ conditionalCopySupported: boolean }> {
    const safeStaging = assertValidStorageKey(stagingKey)
    const safeTarget = assertValidStorageKey(targetKey)
    let conditionalCopySupported = Boolean(options?.expectedEtag)

    try {
      await this.client.send(
        new CopyObjectCommand({
          Bucket: this.bucket,
          Key: safeTarget,
          CopySource: encodeCopySource(this.bucket, safeStaging),
          CopySourceIfMatch: options?.expectedEtag,
          ContentType: options?.contentType,
          MetadataDirective: options?.contentType ? 'REPLACE' : 'COPY',
        }),
      )
    } catch (err: unknown) {
      // Fallback only if provider explicitly rejects CopySourceIfMatch header as unimplemented
      const code = (err as { name?: string })?.name
      if (options?.expectedEtag && (code === 'NotImplemented' || code === 'InvalidArgument')) {
        conditionalCopySupported = false
        await this.client.send(
          new CopyObjectCommand({
            Bucket: this.bucket,
            Key: safeTarget,
            CopySource: encodeCopySource(this.bucket, safeStaging),
            ContentType: options?.contentType,
            MetadataDirective: options?.contentType ? 'REPLACE' : 'COPY',
          }),
        )
      } else {
        throw err
      }
    }

    await this.deleteObject(safeStaging).catch(() => {})
    return { conditionalCopySupported }
  }

  async deleteObject(key: string): Promise<void> {
    const safeKey = assertValidStorageKey(key)
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: safeKey,
      }),
    )
  }

  async presignPut(
    key: string,
    options: { contentLength: number; contentType: string; expiresInSeconds?: number },
  ): Promise<PresignPutResult> {
    const safeKey = assertValidStorageKey(key)
    const expiresIn = Math.min(options.expiresInSeconds ?? 300, 300)
    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: safeKey,
      ContentLength: options.contentLength,
      ContentType: options.contentType,
    })
    // Explicitly sign content-length & content-type to prevent oversized uploads on R2
    const url = await getSignedUrl(this.client, command, {
      expiresIn,
      signableHeaders: new Set(['content-length', 'content-type']),
    })
    return {
      url,
      method: 'PUT',
      headers: {
        'Content-Type': options.contentType,
        'Content-Length': String(options.contentLength),
      },
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    }
  }

  async presignGet(
    key: string,
    options?: { expiresInSeconds?: number; filename?: string; disposition?: 'inline' | 'attachment' },
  ): Promise<string> {
    const safeKey = assertValidStorageKey(key)
    const expiresIn = Math.min(options?.expiresInSeconds ?? 600, 3600)
    const disposition = options?.disposition ?? 'inline'
    let responseContentDisposition: string = disposition
    if (options?.filename) {
      const asciiSafe = options.filename
        .replace(/["\\\r\n\u0000-\u001f\u007f]/g, '_')
        .replace(/[^\x20-\x7e]/g, '_')
        .slice(0, 120)
      const utf8Encoded = encodeURIComponent(
        options.filename.replace(/[\r\n\u0000-\u001f\u007f]/g, '_').slice(0, 120),
      )
      responseContentDisposition = `${disposition}; filename="${asciiSafe}"; filename*=UTF-8''${utf8Encoded}`
    }
    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: safeKey,
      ResponseContentDisposition: responseContentDisposition,
    })
    return getSignedUrl(this.client, command, { expiresIn })
  }

  async createMultipartUpload(key: string, contentType: string): Promise<{ uploadId: string }> {
    const safeKey = assertValidStorageKey(key)
    const res = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: this.bucket,
        Key: safeKey,
        ContentType: contentType,
      }),
    )
    if (!res.UploadId) {
      throw new Error('Failed to initialize R2 multipart upload')
    }
    return { uploadId: res.UploadId }
  }

  async presignUploadPart(
    key: string,
    uploadId: string,
    partNumber: number,
    contentLength: number,
    expiresInSeconds = 300,
  ): Promise<PresignPutResult> {
    const safeKey = assertValidStorageKey(key)
    const expiresIn = Math.min(expiresInSeconds, 300)
    const command = new UploadPartCommand({
      Bucket: this.bucket,
      Key: safeKey,
      UploadId: uploadId,
      PartNumber: partNumber,
      ContentLength: contentLength,
    })
    const url = await getSignedUrl(this.client, command, {
      expiresIn,
      signableHeaders: new Set(['content-length']),
    })
    return {
      url,
      method: 'PUT',
      headers: {
        'Content-Length': String(contentLength),
      },
      expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString(),
    }
  }

  async completeMultipartUpload(
    key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>,
  ): Promise<{ etag?: string }> {
    const safeKey = assertValidStorageKey(key)
    const res = await this.client.send(
      new CompleteMultipartUploadCommand({
        Bucket: this.bucket,
        Key: safeKey,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts
            .slice()
            .sort((a, b) => a.partNumber - b.partNumber)
            .map((p) => ({ PartNumber: p.partNumber, ETag: p.etag })),
        },
      }),
    )
    return { etag: res.ETag }
  }

  async abortMultipartUpload(key: string, uploadId: string): Promise<void> {
    const safeKey = assertValidStorageKey(key)
    await this.client.send(
      new AbortMultipartUploadCommand({
        Bucket: this.bucket,
        Key: safeKey,
        UploadId: uploadId,
      }),
    )
  }
}
