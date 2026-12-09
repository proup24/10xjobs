export { EMBED_CONFIG } from './config/embeddings.config';
export type { Embedder } from './embedder';
export { EmbeddingsModule } from './embeddings.module';
export {
  DEFAULT_MODEL,
  EMBEDDING_MODELS,
  type ModelName,
} from './models/models';
export {
  type EmbeddableJob,
  EmbeddingsRepository,
  type RetentionSweep,
} from './repositories/embeddings.repository';
export {
  EMBEDDER,
  type EmbedOutcome,
  EmbedService,
} from './services/embed.service';
