const DEFAULT_PRIMARY_MODEL = "nvidia/nemotron-3.5-lightning-free";
const DEFAULT_FALLBACK_MODEL = "recursive/flint-v1.1";

function getTessModels(env = process.env) {
  return {
    primaryModel: env.TESS_MODEL?.trim() || DEFAULT_PRIMARY_MODEL,
    fallbackModel: env.TESS_FALLBACK_MODEL?.trim() || DEFAULT_FALLBACK_MODEL,
  };
}

async function generateWithFallback({ primaryModel, fallbackModel, prompt, generate, shouldFallback }) {
  try {
    return { modelId: primaryModel, result: await generate(primaryModel, prompt) };
  } catch (error) {
    if (fallbackModel === primaryModel || (shouldFallback && !shouldFallback())) throw error;
    return { modelId: fallbackModel, result: await generate(fallbackModel, prompt) };
  }
}

module.exports = { DEFAULT_PRIMARY_MODEL, DEFAULT_FALLBACK_MODEL, getTessModels, generateWithFallback };
