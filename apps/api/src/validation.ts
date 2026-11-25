import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/** Error messages name the field and the rule. They never echo the submitted value. */
export function parseInput<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new BadRequestException(
      result.error.issues.map((issue) => `${issue.path.join('.') || 'body'}: ${issue.message}`),
    );
  }
  return result.data;
}

export const uuid = z.uuid();

// Postgres text cannot contain NUL.
const withoutNul = (value: string) => !value.includes('\0');

export const nameField = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine(withoutNul, 'must not contain NUL');

// Not trimmed: silently changing a secret would make every signature fail.
export const secretField = z
  .string()
  .min(1)
  .max(500)
  .refine((value) => value === value.trim(), 'must not start or end with whitespace');
