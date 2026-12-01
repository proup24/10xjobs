import { Inject, Injectable } from '@nestjs/common';
import { ExtractionModel } from 'src/modules/processor';
import { WRITER_SYSTEM_PROMPT } from './writer.prompt';
import { type WriterOutput, writerOutputSchema } from './slots';

/** Injection token: the Claude model the writer calls. */
export const EMAIL_WRITER_MODEL = Symbol('EMAIL_WRITER_MODEL');

export type WriterInput = {
  jobId: string;
  postText: string;
  extractedTitle: string;
  language: string;
  tech: string[];
  profile: { position: string; yearsOfExperience: number };
};

/** A literal post tag in the text would close the fence early: break its `<`. */
function fenceSafe(text: string): string {
  return text.replace(/<(\/?post>)/gi, '\u2039$1');
}

/** Asks Claude for the email's slots. Model errors propagate; nothing is logged here. */
@Injectable()
export class EmailWriter {
  constructor(
    @Inject(EMAIL_WRITER_MODEL) private readonly model: ExtractionModel,
  ) {}

  async write(input: WriterInput): Promise<WriterOutput> {
    const description = [
      `Language: ${input.language}`,
      `Technologies to name: ${input.tech.length > 0 ? input.tech.join(', ') : 'none'}`,
      `Applicant position: ${input.profile.position}`,
      `Applicant years of experience: ${input.profile.yearsOfExperience}`,
      '',
      '<post>',
      fenceSafe(input.postText),
      '</post>',
    ].join('\n');
    const { output } = await this.model.generate(
      {
        jobId: input.jobId,
        title: input.extractedTitle,
        description,
        truncated: false,
      },
      { systemPrompt: WRITER_SYSTEM_PROMPT, schema: writerOutputSchema },
    );
    return writerOutputSchema.parse(output);
  }
}
