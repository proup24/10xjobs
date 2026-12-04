import { DEFAULT_TEMPLATE } from '@xjobs/email';
import type { ExtractionModel } from 'src/modules/processor';
import {
  translateTemplate,
  TRANSLATE_SYSTEM_PROMPT,
  translationSchema,
} from './translate';

const meta = {
  model: 'm',
  providerRequestId: null,
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  costUsd: 0,
  latencyMs: 0,
};

function fake(output: unknown) {
  const calls: Parameters<ExtractionModel['generate']>[] = [];
  const model = {
    generate: (...args: Parameters<ExtractionModel['generate']>) => {
      calls.push(args);
      return Promise.resolve({ output, meta });
    },
  } as ExtractionModel;
  return { model, calls };
}

const FR = {
  subject: 'Candidature au poste de {role}[[ chez {company}]]',
  body: [
    'Bonjour,',
    '',
    'Je vous contacte au sujet du poste de {role}[[ chez {company}]] publié sur LinkedIn.',
    '',
    "[[{fit}]] [[D'après vos besoins, je pense pouvoir apporter une vraie valeur à {company}.]]",
    '',
    'Vous trouverez mon CV en pièce jointe, et mon profil LinkedIn : {linkedin}',
    '',
    "J'aimerais beaucoup échanger avec vous et votre équipe sur ce poste !",
    '',
    'Cordialement,',
    '{name}',
  ].join('\n'),
};

describe('translateTemplate', () => {
  it('one call with the language and the template as data; returns the translation', async () => {
    const { model, calls } = fake(FR);
    expect(await translateTemplate(model, DEFAULT_TEMPLATE, 'fr')).toEqual(FR);
    expect(calls).toHaveLength(1);
    const [posting, req] = calls[0];
    expect(posting.title).toBeNull();
    expect(posting.description).toContain('Language: fr');
    expect(posting.description).toContain(
      `<template>\n${JSON.stringify(DEFAULT_TEMPLATE)}\n</template>`,
    );
    expect(req.systemPrompt).toBe(TRANSLATE_SYSTEM_PROMPT);
    expect(req.schema).toBe(translationSchema);
  });

  it('null when a placeholder is lost', async () => {
    const { model } = fake({ ...FR, body: FR.body.replace('{linkedin}', '') });
    expect(await translateTemplate(model, DEFAULT_TEMPLATE, 'fr')).toBeNull();
  });

  it('null when a placeholder is doubled or moved to the other field', async () => {
    const doubled = fake({ ...FR, body: `${FR.body} {name}` });
    expect(
      await translateTemplate(doubled.model, DEFAULT_TEMPLATE, 'fr'),
    ).toBeNull();
    const moved = fake({
      subject: 'Candidature {role} {name}',
      body: FR.body.replace(/\{role\}/g, 'le poste').replace('{name}', 'Moi'),
    });
    expect(
      await translateTemplate(moved.model, DEFAULT_TEMPLATE, 'fr'),
    ).toBeNull();
  });

  it('null when an optional part is dropped', async () => {
    const { model } = fake({
      ...FR,
      subject: 'Candidature au poste de {role} chez {company}',
    });
    expect(await translateTemplate(model, DEFAULT_TEMPLATE, 'fr')).toBeNull();
  });

  it('null when the translation is not a valid template (a translated placeholder)', async () => {
    const { model } = fake({ ...FR, body: FR.body.replace('{name}', '{nom}') });
    expect(await translateTemplate(model, DEFAULT_TEMPLATE, 'fr')).toBeNull();
  });

  it('null on output that does not match the schema', async () => {
    const { model } = fake({ subject: 'x' });
    expect(await translateTemplate(model, DEFAULT_TEMPLATE, 'fr')).toBeNull();
  });

  it('model errors propagate', async () => {
    const model = {
      generate: () => Promise.reject(new Error('boom')),
    } as unknown as ExtractionModel;
    await expect(
      translateTemplate(model, DEFAULT_TEMPLATE, 'fr'),
    ).rejects.toThrow('boom');
  });
});

describe('TRANSLATE_SYSTEM_PROMPT', () => {
  it('asks for wording that does not depend on the writer’s gender', () => {
    expect(TRANSLATE_SYSTEM_PROMPT).toContain("writer's gender is unknown");
    for (const form of ['ravi(e)', 'ravi·e', 'ravi/e', 'ravi-e', '(ne)', '·ne'])
      expect(TRANSLATE_SYSTEM_PROMPT).toContain(form);
    expect(TRANSLATE_SYSTEM_PROMPT).toContain(
      "Ce serait un plaisir d'échanger",
    );
  });
});
