// Importing the module (as the worker module does in every role) must not
// load the model's native runtime: only `TransformersEmbedder.load` does.
// The mock throws on load, so this file fails to import if anything does.
vi.mock('@huggingface/transformers', () => {
  throw new Error('loaded @huggingface/transformers');
});

import { EmbeddingsModule } from './index';

it('imports the embeddings module without loading @huggingface/transformers', () => {
  expect(EmbeddingsModule).toBeDefined();
});
