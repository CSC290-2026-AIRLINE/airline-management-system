import { BadRequestException } from '@nestjs/common'

/** The cursor is opaque to the client: base64url of a small JSON object, sent back untouched. */
export function encodeCursor(value: Record<string, string | number>): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

export function decodeCursor<T extends Record<string, string | number>>(cursor: string, shape: { [K in keyof T]: 'string' | 'number' }): T {
  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    throw new BadRequestException('cursor is not valid')
  }
  if (typeof parsed !== 'object' || parsed === null) throw new BadRequestException('cursor is not valid')
  const record = parsed as Record<string, unknown>
  for (const key of Object.keys(shape)) {
    if (typeof record[key] !== shape[key as keyof T]) throw new BadRequestException('cursor is not valid')
  }
  return record as T
}
