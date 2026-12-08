import vine from '@vinejs/vine'
import { coverProfiles, imageProfiles } from '#utils/index'

export const imageFileBodyValidator = vine.compile(
  vine.object({
    file: vine.string().trim().minLength(1),
    profile: vine.enum(imageProfiles).optional(),
    width: vine.number().withoutDecimals().min(400).max(3200).optional(),
    quality: vine.number().withoutDecimals().min(40).max(95).optional(),
  })
)

export const uploadImageBodyValidator = vine.compile(
  vine
    .object({
      mangaId: vine.number().positive().optional(),
      chapterId: vine.number().positive().optional(),
      mediaId: vine.number().positive().optional(),
    })
    .allowUnknownProperties()
)

export const coverPreviewValidator = vine.compile(vine.object({
  mangaId: vine.number().withoutDecimals().min(1).max(2147483647).optional(),
  sampleOffset: vine.number().withoutDecimals().min(0).max(2147483647).optional(),
  profile: vine.enum(coverProfiles),
  maxWidth: vine.number().withoutDecimals().min(160).max(1600).optional(),
  maxHeight: vine.number().withoutDecimals().min(200).max(2400).optional(),
  quality: vine.number().withoutDecimals().min(40).max(95).optional(),
}))

export const coverMaintenanceValidator = vine.compile(vine.object({
  mode: vine.enum(['replace', 'clear'] as const).optional(),
}))
