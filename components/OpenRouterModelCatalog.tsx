"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Icon from "@/components/Icon";
import type { OpenRouterModel, OpenRouterModelsResponse } from "@/lib/openrouter-models";

type CatalogFilter = "free" | "all";
type PersistenceStatus = "loading" | "saving" | "synced" | "error";

type OpenRouterModelCatalogProps = {
  apiKey: string;
  currentModel: string;
  persistenceStatus: PersistenceStatus;
  onSaveModel: (modelId: string) => void;
  onClose: () => void;
  onAuthenticated: () => void;
};

function isCatalogResponse(value: unknown): value is OpenRouterModelsResponse {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Record<string, unknown>;
  return candidate.authenticated === true && Array.isArray(candidate.models) && candidate.models.every((model) => {
    if (!model || typeof model !== "object") return false;
    const entry = model as Record<string, unknown>;
    return typeof entry.id === "string"
      && typeof entry.name === "string"
      && typeof entry.description === "string"
      && typeof entry.free === "boolean"
      && (entry.supportsTools === null || typeof entry.supportsTools === "boolean")
      && (entry.contextLength === null || typeof entry.contextLength === "number")
      && (entry.promptPrice === null || typeof entry.promptPrice === "number")
      && (entry.completionPrice === null || typeof entry.completionPrice === "number");
  });
}

function formatPricePerMillion(price: number | null) {
  if (price === null) return "n/a";
  const perMillion = price * 1_000_000;
  return `$${perMillion.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}`;
}

function modelPricingLabel(model: OpenRouterModel) {
  if (model.free) return "Free";
  return `${formatPricePerMillion(model.promptPrice)} in · ${formatPricePerMillion(model.completionPrice)} out / 1M tokens`;
}

export default function OpenRouterModelCatalog({ apiKey, currentModel, persistenceStatus, onSaveModel, onClose, onAuthenticated }: OpenRouterModelCatalogProps) {
  const [models, setModels] = useState<OpenRouterModel[]>([]);
  const [authenticated, setAuthenticated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<CatalogFilter>("free");
  const [toolsOnly, setToolsOnly] = useState(false);
  const [selectedModelId, setSelectedModelId] = useState("");
  const [savedModelId, setSavedModelId] = useState("");
  const requestId = useRef(0);
  const requestController = useRef<AbortController | null>(null);
  const trimmedApiKey = apiKey.trim();

  useEffect(() => {
    requestId.current += 1;
    requestController.current?.abort();
    setModels([]);
    setAuthenticated(false);
    setLoading(false);
    setError("");
    setSearch("");
    setSelectedModelId("");
    setSavedModelId("");
    return () => {
      requestId.current += 1;
      requestController.current?.abort();
    };
  }, [apiKey]);

  const freeCount = models.filter((model) => model.free).length;
  const freeToolCapableCount = models.filter((model) => model.free && model.supportsTools === true).length;
  const toolCapableCount = models.filter((model) => model.supportsTools === true).length;
  const visibleToolCapableCount = models.filter((model) => (filter === "all" || model.free) && model.supportsTools === true).length;
  const visibleModels = useMemo(() => {
    const query = search.trim().toLowerCase();
    return models
      .filter((model) => filter === "all" || model.free)
      .filter((model) => !toolsOnly || model.supportsTools === true)
      .filter((model) => !query || `${model.name} ${model.id} ${model.description}`.toLowerCase().includes(query))
      .sort((left, right) => {
        if (filter === "all" && left.free !== right.free) return left.free ? -1 : 1;
        return left.name.localeCompare(right.name);
      });
  }, [filter, models, search, toolsOnly]);

  async function loadModels() {
    if (!trimmedApiKey) {
      setError("Paste an OpenRouter API key above to authenticate and load the live catalog.");
      return;
    }

    requestController.current?.abort();
    const controller = new AbortController();
    requestController.current = controller;
    const activeRequestId = ++requestId.current;
    setLoading(true);
    setError("");
    setAuthenticated(false);

    try {
      const response = await fetch("/api/openrouter/models", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        signal: controller.signal,
        body: JSON.stringify({ apiKey: trimmedApiKey }),
      });
      const payload: unknown = await response.json().catch(() => null);
      if (!response.ok) {
        const message = payload && typeof payload === "object" && "error" in payload && typeof payload.error === "string"
          ? payload.error
          : `OpenRouter returned HTTP ${response.status}.`;
        throw new Error(message);
      }
      if (!isCatalogResponse(payload)) throw new Error("OpenRouter returned an invalid model catalog response.");
      if (activeRequestId !== requestId.current) return;

      setModels(payload.models);
      setAuthenticated(true);
      setSelectedModelId(payload.models.some((model) => model.id === currentModel) ? currentModel : "");
      onAuthenticated();
    } catch (loadError) {
      if (activeRequestId !== requestId.current || (loadError instanceof Error && loadError.name === "AbortError")) return;
      setError(loadError instanceof Error ? loadError.message : "The OpenRouter catalog could not be loaded.");
    } finally {
      if (activeRequestId === requestId.current) setLoading(false);
    }
  }

  function saveSelectedModel() {
    const retrySave = selectedModelId === currentModel && savedModelId === selectedModelId && persistenceStatus === "error";
    if (!selectedModelId || (selectedModelId === currentModel && !retrySave)) return;
    onSaveModel(selectedModelId);
    setSavedModelId(selectedModelId);
  }

  const selectedModelIsCurrent = selectedModelId === currentModel;
  const selectedModelWasSaved = savedModelId === selectedModelId && currentModel === selectedModelId;
  const canRetrySave = selectedModelWasSaved && persistenceStatus === "error";

  return <section id="openrouter-model-catalog" className="openrouter-catalog" aria-labelledby="openrouter-catalog-title" aria-busy={loading}>
    <div className="openrouter-catalog-header">
      <div className="openrouter-catalog-heading-copy">
        <p className="eyebrow">Live OpenRouter catalog</p>
        <h3 id="openrouter-catalog-title">Choose a model</h3>
        <p>Authenticate with your key to load live models and pricing. Agent tools require a model that supports function calling.</p>
      </div>
      <button type="button" className="catalog-icon-button" onClick={onClose} aria-label="Close OpenRouter model catalog" title="Close model catalog">
        <Icon name="close" size={16} />
      </button>
    </div>

    <div className="openrouter-catalog-toolbar">
      <button type="button" className="button-secondary catalog-load-button" onClick={() => void loadModels()} disabled={loading || !trimmedApiKey}>
        {loading ? <span className="button-spinner dark" /> : <Icon name={authenticated ? "refresh" : "key"} size={14} />}
        {loading ? "Authenticating…" : authenticated ? "Refresh live catalog" : "Authenticate & load models"}
      </button>
      <span className="catalog-key-note"><Icon name="lock" size={12} /> Key stays in page memory</span>
    </div>

    {error && <div className="catalog-error" role="alert"><Icon name="circleAlert" size={15} /><span>{error}</span></div>}

    {!authenticated && !loading && !error && <div className="catalog-empty-state">
      <span className="catalog-empty-icon"><Icon name="search" size={18} /></span>
      <strong>Browse current OpenRouter models</strong>
      <span>Paste your API key above, then authenticate to load every available model and its pricing.</span>
    </div>}

    {loading && <div className="catalog-loading-state" role="status" aria-live="polite">
      <span className="catalog-loading-indicator" />
      <span>Checking the API key and loading the OpenRouter catalog…</span>
    </div>}

    {authenticated && <>
      <div className="catalog-auth-status" role="status" aria-live="polite">
        <Icon name="circleCheck" size={14} />
        <span>Authenticated · {models.length.toLocaleString()} models · {freeCount.toLocaleString()} free · {freeToolCapableCount.toLocaleString()} free with agent tools</span>
      </div>

      <div className="catalog-search-row">
        <label className="catalog-search-box" htmlFor="openrouter-model-search">
          <Icon name="search" size={15} />
          <input id="openrouter-model-search" type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search by model name or ID" autoComplete="off" />
        </label>
        <div className="catalog-filter" role="group" aria-label="Filter OpenRouter models">
          <button type="button" aria-pressed={filter === "free"} className={filter === "free" ? "active" : ""} onClick={() => setFilter("free")}>Free <span>{freeCount}</span></button>
          <button type="button" aria-pressed={filter === "all"} className={filter === "all" ? "active" : ""} onClick={() => setFilter("all")}>All <span>{models.length}</span></button>
          <button type="button" aria-pressed={toolsOnly} className={toolsOnly ? "active" : ""} onClick={() => setToolsOnly((value) => !value)}>Agent tools <span>{filter === "all" ? toolCapableCount : visibleToolCapableCount}</span></button>
        </div>
      </div>

      <div className="catalog-results-summary">{visibleModels.length.toLocaleString()} {toolsOnly ? "tool-capable " : ""}{filter === "free" ? "free " : ""}model{visibleModels.length === 1 ? "" : "s"}{search.trim() ? " found" : " available"}</div>

      {visibleModels.length > 0 ? <div className="catalog-model-list" role="group" aria-label="OpenRouter model results">
        {visibleModels.map((model) => {
          const selected = selectedModelId === model.id;
          return <button
            type="button"
            key={model.id}
            className={`catalog-model-option${selected ? " selected" : ""}`}
            aria-pressed={selected}
            aria-label={`${model.name}, ${model.id}, ${modelPricingLabel(model)}, ${model.supportsTools === true ? "agent tools supported" : model.supportsTools === false ? "chat only, no agent tools" : "tool support unknown"}${selected ? ", selected" : ""}`}
            onClick={() => setSelectedModelId(model.id)}
          >
            <span className="catalog-model-copy">
              <span className="catalog-model-title">{model.name}</span>
              <code>{model.id}</code>
              {model.description && <span className="catalog-model-description">{model.description}</span>}
              <span className={`catalog-model-capability${model.supportsTools === true ? " supports-tools" : model.supportsTools === false ? " chat-only" : " unknown"}`}>
                {model.supportsTools === true ? "Agent tools supported" : model.supportsTools === false ? "Chat only · no function calling" : "Tool support unknown"}
              </span>
              <span className="catalog-model-meta">
                {model.contextLength ? `${model.contextLength.toLocaleString()} context` : "Context length unavailable"}
                {model.free ? " · No token charge" : ` · ${modelPricingLabel(model)}`}
              </span>
            </span>
            <span className={`catalog-model-price${model.free ? " free" : ""}`}>{model.free ? "FREE" : "PAID"}</span>
            {selected && <Icon className="catalog-model-check" name="check" size={16} />}
          </button>;
        })}
      </div> : <div className="catalog-no-results" role="status">
        {models.length === 0 ? "OpenRouter returned no models for this key." : toolsOnly ? "No tool-capable models match this search. Try another term or turn off Agent tools." : filter === "free" ? "No free model matches this search. Try a different term or view all models." : "No models match this search."}
      </div>}

      <div className="catalog-footer">
        <span className="catalog-save-status" role="status" aria-live="polite">
          {selectedModelWasSaved
            ? persistenceStatus === "saving" ? "Saving selection to workspace…" : persistenceStatus === "error" ? "Workspace save failed. Retry by saving the model again." : "Model selection saved to workspace."
            : selectedModelIsCurrent && selectedModelId ? "This model is already saved to the connection." : "Select a model, then save it to this connection."}
        </span>
        <button type="button" className="button-primary catalog-save-button" onClick={saveSelectedModel} disabled={!selectedModelId || (selectedModelIsCurrent && !canRetrySave)}>
          <Icon name="save" size={14} />
          {canRetrySave ? "Retry workspace save" : selectedModelWasSaved && persistenceStatus === "saving" ? "Saving…" : selectedModelIsCurrent ? "Already saved" : "Save selected model"}
        </button>
      </div>
    </>}
  </section>;
}
