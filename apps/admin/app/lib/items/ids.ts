import { UuidSchema } from "@fifostockpos/shared";

/** A UUID as the schema reads it; an id that is not one never reaches the server. */
export const isUuidText = (v: unknown): v is string =>
  UuidSchema.safeParse(v).success;
