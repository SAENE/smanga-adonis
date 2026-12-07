import vine from '@vinejs/vine'
import { imageProfiles } from '#utils/index'

export const imageFileBodyValidator = vine.compile(
  vine.object({
    file: vine.string().trim().minLength(1),
    profile: vine.enum(imageProfiles).optional(),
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
