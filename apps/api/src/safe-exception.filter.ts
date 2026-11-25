import { type ArgumentsHost, Catch, HttpException, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';

/**
 * Drizzle's error message contains the query parameters, which can include event
 * bodies, token hashes and ciphertext. So unexpected errors are logged by their
 * underlying cause only, and the client gets a bare 500.
 */
@Catch()
export class SafeExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger('UnhandledError');

  override catch(exception: unknown, host: ArgumentsHost): void {
    if (exception instanceof HttpException) {
      super.catch(exception, host);
      return;
    }
    this.logger.error(describe(exception));
    super.catch(new HttpException('Internal server error', 500), host);
  }
}

export function describe(exception: unknown): string {
  if (!(exception instanceof Error)) return 'A non-error value was thrown';
  const { cause } = exception;
  if (cause instanceof Error) return `${exception.name} caused by ${cause.name}: ${cause.message}`;
  return exception.message.startsWith('Failed query')
    ? `${exception.name}: database query failed`
    : `${exception.name}: ${exception.message}`;
}
