import crypto from 'node:crypto';
import { AppError } from '../auth/errors.ts';

export interface StoredObjectInfo {
  bucket: string;
  key: string;
  etag: string;
  contentLength: number;
  contentType: string;
}

export interface ObjectStorageAdapter {
  readonly providerName: string;
  putObject(params: {
    bucket: string;
    key: string;
    body: Buffer;
    contentType: string;
    metadata?: Record<string, string>;
  }): Promise<StoredObjectInfo>;
  getObject(params: {
    bucket: string;
    key: string;
  }): Promise<{ body: Buffer; contentType: string; etag: string } | null>;
  deleteObject(params: { bucket: string; key: string }): Promise<void>;
  createMultipartUpload(params: {
    bucket: string;
    key: string;
    contentType: string;
  }): Promise<{ uploadId: string }>;
  uploadPart(params: {
    bucket: string;
    key: string;
    uploadId: string;
    partNumber: number;
    body: Buffer;
  }): Promise<{ etag: string }>;
  completeMultipartUpload(params: {
    bucket: string;
    key: string;
    uploadId: string;
    parts: Array<{ partNumber: number; etag: string }>;
  }): Promise<{ etag: string }>;
  abortMultipartUpload(params: {
    bucket: string;
    key: string;
    uploadId: string;
  }): Promise<void>;
}

export interface S3StorageConfig {
  endpoint: string; // e.g. http://minio:9000 or https://s3.example.org
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle?: boolean;
}

function hmacSha256(key: string | Buffer, data: string): Buffer {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest();
}

function hashHex(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

function encodeRfc3986(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/**
 * Self-hosted S3-compatible object storage adapter (MinIO, Ceph RGW, Garage, SeaweedFS, etc.)
 * using native Node.js AWS Signature Version 4 signing.
 * Zero Google Cloud and zero Firebase dependencies. Credentials are never exposed in errors/logs.
 */
export class S3CompatibleObjectStorage implements ObjectStorageAdapter {
  public readonly providerName = 'S3_COMPATIBLE';
  private readonly baseUrl: URL;
  private readonly region: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;
  private readonly forcePathStyle: boolean;

  constructor(config: S3StorageConfig) {
    this.baseUrl = new URL(config.endpoint);
    this.region = config.region;
    this.accessKeyId = config.accessKeyId;
    this.secretAccessKey = config.secretAccessKey;
    this.forcePathStyle = config.forcePathStyle ?? true;
  }

  private buildObjectUrl(
    bucket: string,
    key: string,
    query?: Record<string, string>,
  ): { url: URL; canonicalUri: string; canonicalQuery: string } {
    const safeKey = key.replace(/^\/+/, '');
    const url = new URL(this.baseUrl.toString());
    if (this.forcePathStyle) {
      url.pathname = `/${encodeRfc3986(bucket)}/${safeKey.split('/').map(encodeRfc3986).join('/')}`;
    } else {
      url.hostname = `${bucket}.${url.hostname}`;
      url.pathname = `/${safeKey.split('/').map(encodeRfc3986).join('/')}`;
    }
    const queryEntries = Object.entries(query ?? {}).sort(([a], [b]) =>
      a.localeCompare(b),
    );
    const canonicalQuery = queryEntries
      .map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`)
      .join('&');
    url.search = canonicalQuery ? `?${canonicalQuery}` : '';
    return { url, canonicalUri: url.pathname, canonicalQuery };
  }

  private signHeaders(params: {
    method: string;
    canonicalUri: string;
    canonicalQuery: string;
    host: string;
    payloadHash: string;
    extraHeaders?: Record<string, string>;
  }): Record<string, string> {
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);

    const headers: Record<string, string> = {
      host: params.host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': params.payloadHash,
    };
    for (const [k, v] of Object.entries(params.extraHeaders ?? {})) {
      headers[k.toLowerCase()] = v.trim();
    }

    const sortedKeys = Object.keys(headers).sort();
    const canonicalHeaders = sortedKeys.map((k) => `${k}:${headers[k]}\n`).join('');
    const signedHeaders = sortedKeys.join(';');

    const canonicalRequest = [
      params.method.toUpperCase(),
      params.canonicalUri,
      params.canonicalQuery,
      canonicalHeaders,
      signedHeaders,
      params.payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      hashHex(canonicalRequest),
    ].join('\n');

    const kDate = hmacSha256(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = hmacSha256(kDate, this.region);
    const kService = hmacSha256(kRegion, 's3');
    const kSigning = hmacSha256(kService, 'aws4_request');
    const signature = crypto
      .createHmac('sha256', kSigning)
      .update(stringToSign, 'utf8')
      .digest('hex');

    headers.authorization = `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;
    return headers;
  }

  private async request(params: {
    method: string;
    bucket: string;
    key: string;
    query?: Record<string, string>;
    body?: Buffer;
    extraHeaders?: Record<string, string>;
  }): Promise<Response> {
    const { url, canonicalUri, canonicalQuery } = this.buildObjectUrl(
      params.bucket,
      params.key,
      params.query,
    );
    const payloadHash = params.body ? hashHex(params.body) : hashHex('');
    const headers = this.signHeaders({
      method: params.method,
      canonicalUri,
      canonicalQuery,
      host: url.host,
      payloadHash,
      extraHeaders: params.extraHeaders,
    });
    delete headers.host; // fetch sets Host automatically from URL

    try {
      return await fetch(url, {
        method: params.method,
        headers,
        body: params.body ? new Uint8Array(params.body) : undefined,
      });
    } catch {
      throw new AppError(
        503,
        'INTERNAL_ERROR',
        'Object storage service is temporarily unavailable.',
      );
    }
  }

  public async putObject(params: {
    bucket: string;
    key: string;
    body: Buffer;
    contentType: string;
    metadata?: Record<string, string>;
  }): Promise<StoredObjectInfo> {
    const extraHeaders: Record<string, string> = {
      'content-type': params.contentType,
    };
    for (const [k, v] of Object.entries(params.metadata ?? {})) {
      extraHeaders[`x-amz-meta-${k.toLowerCase()}`] = v;
    }
    const res = await this.request({
      method: 'PUT',
      bucket: params.bucket,
      key: params.key,
      body: params.body,
      extraHeaders,
    });
    if (!res.ok) {
      throw new AppError(502, 'INTERNAL_ERROR', 'Failed to store media object.');
    }
    const etag = (res.headers.get('etag') ?? '').replace(/"/g, '');
    return {
      bucket: params.bucket,
      key: params.key,
      etag: etag || hashHex(params.body).slice(0, 32),
      contentLength: params.body.length,
      contentType: params.contentType,
    };
  }

  public async getObject(params: {
    bucket: string;
    key: string;
  }): Promise<{ body: Buffer; contentType: string; etag: string } | null> {
    const res = await this.request({
      method: 'GET',
      bucket: params.bucket,
      key: params.key,
    });
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new AppError(502, 'INTERNAL_ERROR', 'Failed to retrieve media object.');
    }
    const arrayBuf = await res.arrayBuffer();
    return {
      body: Buffer.from(arrayBuf),
      contentType: res.headers.get('content-type') ?? 'application/octet-stream',
      etag: (res.headers.get('etag') ?? '').replace(/"/g, ''),
    };
  }

  public async deleteObject(params: { bucket: string; key: string }): Promise<void> {
    const res = await this.request({
      method: 'DELETE',
      bucket: params.bucket,
      key: params.key,
    });
    if (!res.ok && res.status !== 404) {
      throw new AppError(502, 'INTERNAL_ERROR', 'Failed to delete media object.');
    }
  }

  public async createMultipartUpload(params: {
    bucket: string;
    key: string;
    contentType: string;
  }): Promise<{ uploadId: string }> {
    const res = await this.request({
      method: 'POST',
      bucket: params.bucket,
      key: params.key,
      query: { uploads: '' },
      extraHeaders: { 'content-type': params.contentType },
    });
    if (!res.ok) {
      throw new AppError(502, 'INTERNAL_ERROR', 'Failed to initiate multipart upload.');
    }
    const xml = await res.text();
    const match = /<UploadId>([^<]+)<\/UploadId>/.exec(xml);
    if (!match?.[1]) {
      throw new AppError(502, 'INTERNAL_ERROR', 'Object storage returned invalid upload ID.');
    }
    return { uploadId: match[1] };
  }

  public async uploadPart(params: {
    bucket: string;
    key: string;
    uploadId: string;
    partNumber: number;
    body: Buffer;
  }): Promise<{ etag: string }> {
    const res = await this.request({
      method: 'PUT',
      bucket: params.bucket,
      key: params.key,
      query: {
        partNumber: String(params.partNumber),
        uploadId: params.uploadId,
      },
      body: params.body,
    });
    if (!res.ok) {
      throw new AppError(502, 'INTERNAL_ERROR', 'Failed to upload media part.');
    }
    const etag = (res.headers.get('etag') ?? '').replace(/"/g, '');
    return { etag: etag || hashHex(params.body).slice(0, 32) };
  }

  public async completeMultipartUpload(params: {
    bucket: string;
    key: string;
    uploadId: string;
    parts: Array<{ partNumber: number; etag: string }>;
  }): Promise<{ etag: string }> {
    const sorted = [...params.parts].sort((a, b) => a.partNumber - b.partNumber);
    const bodyXml = [
      '<CompleteMultipartUpload>',
      ...sorted.map(
        (p) =>
          `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>"${p.etag.replace(/"/g, '')}"</ETag></Part>`,
      ),
      '</CompleteMultipartUpload>',
    ].join('');
    const res = await this.request({
      method: 'POST',
      bucket: params.bucket,
      key: params.key,
      query: { uploadId: params.uploadId },
      body: Buffer.from(bodyXml, 'utf8'),
      extraHeaders: { 'content-type': 'application/xml' },
    });
    if (!res.ok) {
      throw new AppError(502, 'INTERNAL_ERROR', 'Failed to complete multipart upload.');
    }
    const xml = await res.text();
    const match = /<ETag>"?([^"<]+)"?<\/ETag>/.exec(xml);
    return { etag: match?.[1] ?? '' };
  }

  public async abortMultipartUpload(params: {
    bucket: string;
    key: string;
    uploadId: string;
  }): Promise<void> {
    await this.request({
      method: 'DELETE',
      bucket: params.bucket,
      key: params.key,
      query: { uploadId: params.uploadId },
    });
  }
}

/**
 * Deterministic in-memory S3-compatible test double for unit & HTTP integration tests.
 * NOT a substitute for live S3/MinIO execution.
 */
export class InMemoryObjectStorage implements ObjectStorageAdapter {
  public readonly providerName = 'S3_COMPATIBLE_MEMORY';
  private readonly objects = new Map<
    string,
    { body: Buffer; contentType: string; etag: string }
  >();
  private readonly multipart = new Map<
    string,
    {
      bucket: string;
      key: string;
      contentType: string;
      parts: Map<number, { body: Buffer; etag: string }>;
    }
  >();

  private objectPath(bucket: string, key: string): string {
    return `${bucket}::${key}`;
  }

  public async putObject(params: {
    bucket: string;
    key: string;
    body: Buffer;
    contentType: string;
  }): Promise<StoredObjectInfo> {
    const etag = crypto.createHash('md5').update(params.body).digest('hex');
    this.objects.set(this.objectPath(params.bucket, params.key), {
      body: Buffer.from(params.body),
      contentType: params.contentType,
      etag,
    });
    return {
      bucket: params.bucket,
      key: params.key,
      etag,
      contentLength: params.body.length,
      contentType: params.contentType,
    };
  }

  public async getObject(params: {
    bucket: string;
    key: string;
  }): Promise<{ body: Buffer; contentType: string; etag: string } | null> {
    const found = this.objects.get(this.objectPath(params.bucket, params.key));
    if (!found) return null;
    return {
      body: Buffer.from(found.body),
      contentType: found.contentType,
      etag: found.etag,
    };
  }

  public async deleteObject(params: { bucket: string; key: string }): Promise<void> {
    this.objects.delete(this.objectPath(params.bucket, params.key));
  }

  public async createMultipartUpload(params: {
    bucket: string;
    key: string;
    contentType: string;
  }): Promise<{ uploadId: string }> {
    const uploadId = `mpu_${crypto.randomBytes(12).toString('hex')}`;
    this.multipart.set(uploadId, {
      bucket: params.bucket,
      key: params.key,
      contentType: params.contentType,
      parts: new Map(),
    });
    return { uploadId };
  }

  public async uploadPart(params: {
    bucket: string;
    key: string;
    uploadId: string;
    partNumber: number;
    body: Buffer;
  }): Promise<{ etag: string }> {
    const session = this.multipart.get(params.uploadId);
    if (!session) {
      throw new AppError(404, 'NOT_FOUND', 'Multipart upload session not found.');
    }
    const etag = crypto.createHash('md5').update(params.body).digest('hex');
    session.parts.set(params.partNumber, { body: Buffer.from(params.body), etag });
    return { etag };
  }

  public async completeMultipartUpload(params: {
    bucket: string;
    key: string;
    uploadId: string;
    parts: Array<{ partNumber: number; etag: string }>;
  }): Promise<{ etag: string }> {
    const session = this.multipart.get(params.uploadId);
    if (!session) {
      throw new AppError(404, 'NOT_FOUND', 'Multipart upload session not found.');
    }
    const sorted = [...params.parts].sort((a, b) => a.partNumber - b.partNumber);
    const buffers: Buffer[] = [];
    for (const part of sorted) {
      const stored = session.parts.get(part.partNumber);
      if (!stored) {
        throw new AppError(400, 'VALIDATION_ERROR', `Missing upload part ${part.partNumber}.`);
      }
      buffers.push(stored.body);
    }
    const combined = Buffer.concat(buffers);
    const etag = crypto.createHash('md5').update(combined).digest('hex');
    this.objects.set(this.objectPath(session.bucket, session.key), {
      body: combined,
      contentType: session.contentType,
      etag,
    });
    this.multipart.delete(params.uploadId);
    return { etag };
  }

  public async abortMultipartUpload(params: {
    uploadId: string;
  }): Promise<void> {
    this.multipart.delete(params.uploadId);
  }
}
