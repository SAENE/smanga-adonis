import vine from '@vinejs/vine'

export const imageProfiles = ['original', 'high', 'balanced', 'compact'] as const
export type ImageProfile = (typeof imageProfiles)[number]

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
