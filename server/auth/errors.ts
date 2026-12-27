export type AuthErrorCode =
  | 'AUTH_REQUIRED'
  | 'INVALID_CREDENTIALS'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_INVALID'
  | 'SESSION_REVOKED'
  | 'REFRESH_TOKEN_INVALID'
  | 'REFRESH_TOKEN_EXPIRED'
  | 'REFRESH_TOKEN_REVOKED'
  | 'DEVICE_REVOKED'
  | 'DEVICE_MISMATCH'
  | 'ACCOUNT_INACTIVE'
  | 'FORBIDDEN'
  | 'RESOURCE_OUT_OF_SCOPE'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'BOOTSTRAP_LOCKED'
  | 'VALIDATION_ERROR'
  | 'RATE_LIMITED'
  | 'INTERNAL_ERROR';

export interface ErrorEnvelope {
  error: {
    code: AuthErrorCode;
    message: string;
    requestId: string;
    timestamp: string;
    retryAfterSeconds?: number;
  };
}

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: AuthErrorCode;
  public readonly retryAfterSeconds?: number;

  constructor(
    statusCode: number,
    code: AuthErrorCode,
    message: string,
    options?: { retryAfterSeconds?: number },
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

export function buildErrorEnvelope(
  err: AppError,
  requestId: string,
): ErrorEnvelope {
  const payload: ErrorEnvelope = {
    error: {
      code: err.code,
      message: err.message,
      requestId,
      timestamp: new Date().toISOString(),
    },
  };
  if (err.retryAfterSeconds !== undefined) {
    payload.error.retryAfterSeconds = err.retryAfterSeconds;
  }
  return payload;
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}
