import { BadRequestException } from '@nestjs/common';
import { decodeProfileImage, profileImageMimeType } from './profile-image';

describe('profile image validation', () => {
  it.each([
    ['image/png', Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'png'],
    ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff]), 'jpg'],
    ['image/webp', Buffer.from('RIFF0000WEBP'), 'webp'],
  ] as const)('accepts a valid %s signature', (mimeType, bytes, extension) => {
    expect(decodeProfileImage(bytes.toString('base64'), mimeType)).toMatchObject({
      mimeType,
      extension,
    });
  });

  it('rejects mismatched, unsupported, and oversized image payloads', () => {
    expect(() => decodeProfileImage(Buffer.from('not an image').toString('base64'), 'image/png'))
      .toThrow(BadRequestException);
    expect(() => decodeProfileImage(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64'), 'image/gif'))
      .toThrow(BadRequestException);
    const oversized = Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      Buffer.alloc(2 * 1024 * 1024),
    ]);
    expect(() => decodeProfileImage(oversized.toString('base64'), 'image/png'))
      .toThrow(BadRequestException);
  });

  it('derives served content type from the managed object key', () => {
    expect(profileImageMimeType('avatar_one.jpg')).toBe('image/jpeg');
    expect(profileImageMimeType('logo_two.webp')).toBe('image/webp');
    expect(() => profileImageMimeType('legacy-profile')).toThrow(BadRequestException);
  });
});
