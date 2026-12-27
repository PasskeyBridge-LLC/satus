import { z } from "zod";

export const waitlistEmail = z.string().trim().toLowerCase().min(5).max(254).pipe(z.email());
