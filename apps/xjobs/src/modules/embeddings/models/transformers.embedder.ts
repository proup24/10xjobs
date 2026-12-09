import type { FeatureExtractionPipeline } from '@huggingface/transformers';
import type { Embedder } from '../embedder';
import {
  EMBEDDING_MODELS,
  type EmbeddingModel,
  type ModelName,
} from './models';

const BATCH_SIZE = 16;

/** Runs a quantized ONNX model in this process, with no network after the first download. */
export class TransformersEmbedder implements Embedder {
  private constructor(
    readonly model: ModelName,
    private readonly spec: EmbeddingModel,
    private readonly extractor: FeatureExtractionPipeline,
  ) {}

  static async load(
    model: ModelName,
    cacheDir?: string,
  ): Promise<TransformersEmbedder> {
    const spec = EMBEDDING_MODELS[model];
    // Imported here, not at the top: importing this file (every worker role does)
    // must not load the ONNX runtime; only the process that embeds loads it.
    const { pipeline } = await import('@huggingface/transformers');
    const extractor = await pipeline('feature-extraction', spec.hfId, {
      dtype: 'q8',
      ...(cacheDir ? { cache_dir: cacheDir } : {}),
    });
    return new TransformersEmbedder(model, spec, extractor);
  }

  /** Counts the special [CLS] and [SEP] tokens too, so an empty text is 2. */
  countTokens(text: string): number {
    return this.extractor.tokenizer.encode(text).length;
  }

  embedPassages(texts: string[]): Promise<number[][]> {
    return this.embed(texts, this.spec.passagePrefix);
  }

  embedQueries(texts: string[]): Promise<number[][]> {
    return this.embed(texts, this.spec.queryPrefix);
  }

  private async embed(texts: string[], prefix: string): Promise<number[][]> {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += BATCH_SIZE) {
      const batch = texts.slice(i, i + BATCH_SIZE).map((t) => prefix + t);
      const tensor = await this.extractor(batch, {
        pooling: this.spec.pooling,
        normalize: true,
      });
      out.push(...(tensor.tolist() as number[][]));
    }
    return out;
  }
}
