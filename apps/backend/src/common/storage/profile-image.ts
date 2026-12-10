import { BadRequestException } from '@nestjs/common';
import { ERROR_CODES } from '@examnexus/shared';
import { PROFILE_IMAGE_MIME_TYPES } from '../dto/profile-image.dto';

const MAX_PROFILE_IMAGE_BYTES = 2 * 1024 * 1024;

type ProfileImageMimeType = (typeof PROFILE_IMAGE_MIME_TYPES)[number];

const EXTENSION_BY_MIME: Record<ProfileImageMimeType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

function invalidImage(): BadRequestException {
  return new BadRequestException({
    code: ERROR_CODES.VALIDATION_ERROR,
    message: 'Profile images must be valid JPEG, PNG, or WebP files up to 2 MB',
  });
}

export function decodeProfileImage(
  contentBase64: string,
  declaredMimeType: string,
): { bytes: Buffer; mimeType: ProfileImageMimeType; extension: string } {
  if (!PROFILE_IMAGE_MIME_TYPES.includes(declaredMimeType as ProfileImageMimeType)) {
    throw invalidImage();
  }
  const bytes = Buffer.from(contentBase64, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_PROFILE_IMAGE_BYTES) throw invalidImage();

  let actualMimeType: ProfileImageMimeType | null = null;
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    actualMimeType = 'image/png';
  } else if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    actualMimeType = 'image/jpeg';
  } else if (
    bytes.length >= 12
    && bytes.toString('ascii', 0, 4) === 'RIFF'
    && bytes.toString('ascii', 8, 12) === 'WEBP'
  ) {
    actualMimeType = 'image/webp';
  }
  if (actualMimeType !== declaredMimeType) throw invalidImage();

  return {
    bytes,
    mimeType: actualMimeType,
    extension: EXTENSION_BY_MIME[actualMimeType],
  };
}

export function profileImageMimeType(objectKey: string): ProfileImageMimeType {
  const extension = objectKey.split('.').pop()?.toLowerCase();
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  if (extension === 'png') return 'image/png';
  if (extension === 'webp') return 'image/webp';
  throw invalidImage();
}
