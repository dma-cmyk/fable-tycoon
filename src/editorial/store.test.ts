import { describe, expect, it } from 'vitest';
import {
  QUOTA_MESSAGE,
  SAVE_FAILED_MESSAGE,
  UNAVAILABLE_MESSAGE,
  normalizeRecordError,
} from './store';

function namedError(name: string, message: string): Error {
  const error = new Error(message);
  error.name = name;
  return error;
}

describe('storage error normalization', () => {
  it('turns a quota error into the fixed Japanese storage message', () => {
    expect(normalizeRecordError(namedError('QuotaExceededError', 'The quota has been exceeded.'))).toBe(QUOTA_MESSAGE);
    expect(normalizeRecordError(namedError('NS_ERROR_DOM_QUOTA_REACHED', 'quota'))).toBe(QUOTA_MESSAGE);
  });

  it('turns an aborted write transaction into a Japanese message (never the English DOMException)', () => {
    const message = normalizeRecordError(
      namedError('AbortError', 'The transaction was aborted, so the request cannot be fulfilled.'),
    );
    expect(message).toBe(QUOTA_MESSAGE);
    expect(message).not.toMatch(/transaction|abort/i);
  });

  it('keeps version/blocked failures as the close-other-tabs guidance', () => {
    expect(normalizeRecordError(namedError('VersionError', 'The requested version is lower.'))).toBe(UNAVAILABLE_MESSAGE);
    expect(normalizeRecordError(new Error('blocked'))).toBe(UNAVAILABLE_MESSAGE);
  });

  it('falls back to one fixed Japanese message for every unexpected English error', () => {
    expect(normalizeRecordError(namedError('UnknownError', 'probe: put failed'))).toBe(SAVE_FAILED_MESSAGE);
    expect(normalizeRecordError(new Error('An unexpected internal failure'))).toBe(SAVE_FAILED_MESSAGE);
    expect(normalizeRecordError(undefined)).toBe(SAVE_FAILED_MESSAGE);
  });
});
