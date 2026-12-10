export type AssetCategory =
  | 'recording'
  | 'resume_pdf'
  | 'snapshot_pdf'
  | 'profile_photo'
  | 'comm_attachment'
  | 'assessment_attachment'

export interface StorageHeadResult {
  exists: boolean
  size?: number
  contentType?: string
  etag?: string
}

export interface StorageRangeResult {
  body: Uint8Array
  totalSize: number
  start: number
  end: number
  contentType?: string
  etag?: string
}

export interface PresignPutResult {
  url: string
  method: 'PUT'
  headers: Record<string, string>
  expiresAt: string
}

export interface StorageAdapter {
  readonly driver: 'local' | 'r2'
  putBuffer(key: string, data: Buffer | Uint8Array, contentType: string): Promise<{ etag?: string }>
  getBuffer(key: string): Promise<Buffer>
  getRange(key: string, start: number, end: number): Promise<StorageRangeResult>
  headObject(key: string): Promise<StorageHeadResult>
  promoteStagingObject(
    stagingKey: string,
    targetKey: string,
    options?: { expectedEtag?: string; contentType?: string },
  ): Promise<{ conditionalCopySupported: boolean }>
  deleteObject(key: string): Promise<void>
  presignPut(
    key: string,
    options: { contentLength: number; contentType: string; expiresInSeconds?: number },
  ): Promise<PresignPutResult>
  presignGet(
    key: string,
    options?: { expiresInSeconds?: number; filename?: string; disposition?: 'inline' | 'attachment' },
  ): Promise<string>
  createMultipartUpload?(key: string, contentType: string): Promise<{ uploadId: string }>
  presignUploadPart?(
    key: string,
    uploadId: string,
    partNumber: number,
    contentLength: number,
    expiresInSeconds?: number,
  ): Promise<PresignPutResult>
  completeMultipartUpload?(
    key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; etag: string }>,
  ): Promise<{ etag?: string }>
  abortMultipartUpload?(key: string, uploadId: string): Promise<void>
}
