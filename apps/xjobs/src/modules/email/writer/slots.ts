import { z } from 'zod';

/** What the writer returns: slots only; code writes the email around them. */
export const writerOutputSchema = z.strictObject({
  company: z.string().nullable(),
  titleAsPosted: z.string().nullable(),
  requiredSubject: z
    .strictObject({
      quote: z.string().min(1),
      /** The quote with each blank replaced by a placeholder. */
      template: z.string().min(1),
    })
    .nullable(),
  fit: z.string().nullable(),
  questions: z.array(
    z.strictObject({
      quote: z.string().min(1),
      required: z.enum(['yes', 'no', 'unsure']),
      why: z.string().min(1),
    }),
  ),
});

export type WriterOutput = z.infer<typeof writerOutputSchema>;

/** What `email_record_draft` stores: the checked slots, title resolved. */
export type DraftSlots = {
  company: string | null;
  title: string;
  requiredSubject: { quote: string; template: string } | null;
  fit: string | null;
  tech: string[];
};
