import { IsBase64, IsIn, IsString, MaxLength } from 'class-validator';

export const PROFILE_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export class ProfileImageUploadDto {
  @IsIn(PROFILE_IMAGE_MIME_TYPES)
  mimeType!: (typeof PROFILE_IMAGE_MIME_TYPES)[number];

  @IsString()
  @IsBase64()
  @MaxLength(2_800_000)
  contentBase64!: string;
}
