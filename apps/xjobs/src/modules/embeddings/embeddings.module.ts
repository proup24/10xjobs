import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { WorkerProcessEnvironmentVariables } from 'src/config';
import { DatabaseModule } from 'src/database';
import type { Embedder } from './embedder';
import { TransformersEmbedder } from './models/transformers.embedder';
import {
  EmbeddingsRepository,
  PrismaEmbeddingsRepository,
} from './repositories/embeddings.repository';
import { EMBEDDER, EmbedService } from './services/embed.service';

/**
 * Local job and profile embeddings and the shadow relevance score (AI slice 01).
 * Building it loads the model (`EMBED_MODEL`), so the embed worker loads it
 * lazily, only in a process that embeds; no module imports it statically.
 */
@Module({
  imports: [DatabaseModule],
  providers: [
    EmbedService,
    { provide: EmbeddingsRepository, useClass: PrismaEmbeddingsRepository },
    {
      provide: EMBEDDER,
      inject: [ConfigService],
      useFactory: (
        config: ConfigService<WorkerProcessEnvironmentVariables, true>,
      ): Promise<Embedder> =>
        TransformersEmbedder.load(
          config.get('EMBED_MODEL', { infer: true }),
          config.get('EMBED_MODEL_CACHE_DIR', { infer: true }),
        ),
    },
  ],
  exports: [EmbedService, EmbeddingsRepository, EMBEDDER],
})
export class EmbeddingsModule {}
