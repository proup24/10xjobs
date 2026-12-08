import { Module } from '@nestjs/common';
import { DatabaseModule } from 'src/database';
import type { Embedder } from './embedder';
import { DEFAULT_MODEL } from './models/models';
import { TransformersEmbedder } from './models/transformers.embedder';
import {
  EmbeddingsRepository,
  PrismaEmbeddingsRepository,
} from './repositories/embeddings.repository';
import { EMBEDDER, EmbedService } from './services/embed.service';

/**
 * Local job and profile embeddings and the shadow relevance score (AI slice 01).
 * Importing it loads the model, so only the `embed` worker role imports it.
 */
@Module({
  imports: [DatabaseModule],
  providers: [
    EmbedService,
    { provide: EmbeddingsRepository, useClass: PrismaEmbeddingsRepository },
    {
      provide: EMBEDDER,
      useFactory: (): Promise<Embedder> =>
        TransformersEmbedder.load(DEFAULT_MODEL),
    },
  ],
  exports: [EmbedService, EmbeddingsRepository],
})
export class EmbeddingsModule {}
