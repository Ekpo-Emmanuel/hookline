import { QuotaExceededError } from '@hookline/db';
import { ConflictException } from '@nestjs/common';

/** A full quota answers 409 with its message. */
export async function refuseOverQuota<T>(creation: Promise<T>): Promise<T> {
  try {
    return await creation;
  } catch (error) {
    if (error instanceof QuotaExceededError) throw new ConflictException(error.message);
    throw error;
  }
}
