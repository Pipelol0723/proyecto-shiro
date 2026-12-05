import { z } from 'zod';

const NonNegativeNumberSchema = z.number().nonnegative();
// Una clave vacía sería prefijo de cualquier modelo.
const PriceKeySchema = z.string().min(1);

export const UsagePricesSchema = z.object({
  checked_on: z.iso.date().optional(),
  llm: z
    .record(
      PriceKeySchema,
      z.object({
        input_usd_per_mtok: NonNegativeNumberSchema,
        output_usd_per_mtok: NonNegativeNumberSchema,
      }),
    )
    .default({}),
  tts: z
    .record(
      PriceKeySchema,
      z.object({
        usd_per_1k_chars: NonNegativeNumberSchema.optional(),
        usd_per_minute: NonNegativeNumberSchema.optional(),
      }),
    )
    .default({}),
});

export const UsageConfigSchema = z.object({ prices: UsagePricesSchema.prefault({}) });

export const InitiativeConfigSchema = z.looseObject({
  monthly_cap_usd: NonNegativeNumberSchema.default(10),
});

export type UsagePrices = z.infer<typeof UsagePricesSchema>;
export type UsageConfig = z.infer<typeof UsageConfigSchema>;
export type InitiativeConfig = z.infer<typeof InitiativeConfigSchema>;
