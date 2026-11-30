const GEMINI_KEY_STORAGE_KEY = 'chamber-draft-gemini-api-key';

let inMemoryCustomGeminiKey = '';
let inMemoryCsrfToken = '';

export function setCurrentCsrfToken(token?: string | null): void {
  inMemoryCsrfToken = (token || '').trim();
}

export function getCurrentCsrfToken(): string {
  return inMemoryCsrfToken;
}

export function getStoredGeminiApiKey(): string {
  if (inMemoryCustomGeminiKey) {
    return inMemoryCustomGeminiKey;
  }
  try {
    const val = localStorage.getItem(GEMINI_KEY_STORAGE_KEY) || '';
    inMemoryCustomGeminiKey = val.trim();
    return inMemoryCustomGeminiKey;
  } catch {
    return '';
  }
}

export function setStoredGeminiApiKey(apiKey?: string | null): void {
  const cleaned = (apiKey || '').trim();
  inMemoryCustomGeminiKey = cleaned;
  try {
    if (cleaned) {
      localStorage.setItem(GEMINI_KEY_STORAGE_KEY, cleaned);
    } else {
      localStorage.removeItem(GEMINI_KEY_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

export function buildAiRequestHeaders(
  extraHeaders?: Record<string, string>,
  overrideApiKey?: string
): Record<string, string> {
  const effectiveKey =
    overrideApiKey !== undefined ? overrideApiKey.trim() : getStoredGeminiApiKey();

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(extraHeaders || {}),
  };

  if (effectiveKey) {
    headers['x-gemini-api-key'] = effectiveKey;
  }

  if (inMemoryCsrfToken) {
    headers['X-CSRF-Token'] = inMemoryCsrfToken;
  }

  return headers;
}

export function maskApiKeyPreview(apiKey?: string): string {
  const cleaned = (apiKey || '').trim();
  if (!cleaned) return '';
  if (cleaned.length <= 10) return '••••••••';
  return `${cleaned.slice(0, 6)}••••••${cleaned.slice(-4)}`;
}

