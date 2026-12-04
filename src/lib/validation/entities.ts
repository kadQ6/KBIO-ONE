import { z } from "zod";
import { countryCode, currencyCode, optionalText, requiredText } from "./common";

export const LegalEntitySchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9_-]{2,20}$/, "2–20 caractères A-Z, 0-9, _ ou -"),
  name: requiredText(200),
  country: countryCode,
  currency: currencyCode,
  registration_number: optionalText(100),
  tax_id: optionalText(100),
  address: optionalText(500),
});
export type LegalEntityInput = z.infer<typeof LegalEntitySchema>;
