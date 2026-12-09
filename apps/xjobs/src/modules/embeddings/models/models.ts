export type ModelName =
  | 'bge-small-en-v1.5'
  | 'bge-small-en-v1.5-truncate'
  | 'e5-small-v2'
  | 'gte-small';

export const DEFAULT_MODEL: ModelName = 'bge-small-en-v1.5';

export interface EmbeddingModel {
  hfId: string;
  pooling: 'cls' | 'mean';
  /** Put in front of a search query (a profile) before embedding. */
  queryPrefix: string;
  /** Put in front of a document (a job chunk) before embedding. */
  passagePrefix: string;
  /** `chunk`: a long job becomes several vectors. `truncate`: one vector from the first tokens. */
  mode: 'chunk' | 'truncate';
}

const BGE_QUERY_PREFIX =
  'Represent this sentence for searching relevant passages: ';

export const EMBEDDING_MODELS: Record<ModelName, EmbeddingModel> = {
  'bge-small-en-v1.5': {
    hfId: 'Xenova/bge-small-en-v1.5',
    pooling: 'cls',
    queryPrefix: BGE_QUERY_PREFIX,
    passagePrefix: '',
    mode: 'chunk',
  },
  'bge-small-en-v1.5-truncate': {
    hfId: 'Xenova/bge-small-en-v1.5',
    pooling: 'cls',
    queryPrefix: BGE_QUERY_PREFIX,
    passagePrefix: '',
    mode: 'truncate',
  },
  'e5-small-v2': {
    hfId: 'Xenova/e5-small-v2',
    pooling: 'mean',
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
    mode: 'chunk',
  },
  'gte-small': {
    hfId: 'Xenova/gte-small',
    pooling: 'mean',
    queryPrefix: '',
    passagePrefix: '',
    mode: 'chunk',
  },
};
