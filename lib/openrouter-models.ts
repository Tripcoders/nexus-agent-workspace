export type OpenRouterModel = {
  id: string;
  name: string;
  description: string;
  contextLength: number | null;
  promptPrice: number | null;
  completionPrice: number | null;
  free: boolean;
  supportsTools: boolean | null;
};

export type OpenRouterModelsResponse = {
  authenticated: true;
  models: OpenRouterModel[];
};
