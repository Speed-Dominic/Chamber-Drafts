import {
  AuditLogEntry,
  CaseMatter,
  GeneratedDocument,
  KnowledgeNote,
  LegalDraft,
  MasterTemplate,
  MentionMemoFormat,
  MentionMemoRecord,
  ProceedingCategory,
  SecuritySettings,
} from '../types/legal';
import {
  DEFAULT_SECURITY_SETTINGS,
  INITIAL_PROCEEDING_CATEGORIES,
  SAMPLE_CASES,
  SAMPLE_KNOWLEDGE_NOTES,
} from '../data/seedData';
import { arrayBufferToBase64 } from './documentEngine';
import { setStoredGeminiApiKey } from './aiClient';

const DB_NAME = 'chamber-draft-vault-v2';
const DB_VERSION = 2;

export const MENTION_MEMO_FORMAT_STORE_ID = 'mention-memo-constant-format';

export type StoreName =
  | 'cases'
  | 'drafts'
  | 'templates'
  | 'documents'
  | 'proceedings'
  | 'knowledge'
  | 'auditLog'
  | 'settings'
  | 'mentionMemos';

export interface VaultState {
  cases: CaseMatter[];
  drafts: LegalDraft[];
  templates: MasterTemplate[];
  documents: GeneratedDocument[];
  proceedings: ProceedingCategory[];
  knowledge: KnowledgeNote[];
  auditLog: AuditLogEntry[];
  settings: SecuritySettings;
  mentionMemoFormat?: MentionMemoFormat | null;
  mentionMemos?: MentionMemoRecord[];
}

function openVaultDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const stores: StoreName[] = [
        'cases',
        'drafts',
        'templates',
        'documents',
        'proceedings',
        'knowledge',
        'auditLog',
        'settings',
        'mentionMemos',
      ];
      for (const store of stores) {
        if (!db.objectStoreNames.contains(store)) {
          db.createObjectStore(store, { keyPath: 'id' });
        }
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function getAllFromStore<T>(db: IDBDatabase, storeName: StoreName): Promise<T[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const store = tx.objectStore(storeName);
    const req = store.getAll();
    req.onsuccess = () => resolve(req.result as T[]);
    req.onerror = () => reject(req.error);
  });
}

export async function putItemInStore<T extends { id: string }>(
  storeName: StoreName,
  item: T
): Promise<void> {
  const db = await openVaultDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.put(item);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function deleteItemFromStore(storeName: StoreName, id: string): Promise<void> {
  const db = await openVaultDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function replaceStoreItems<T extends { id: string }>(
  storeName: StoreName,
  items: T[]
): Promise<void> {
  const db = await openVaultDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    store.clear();
    for (const item of items) {
      store.put(item);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadOrSeedVault(): Promise<VaultState> {
  const db = await openVaultDB();
  const [
    cases,
    drafts,
    templates,
    documents,
    proceedings,
    knowledge,
    auditLog,
    settingsRows,
    mentionMemoRows,
  ] = await Promise.all([
    getAllFromStore<CaseMatter>(db, 'cases'),
    getAllFromStore<LegalDraft>(db, 'drafts'),
    getAllFromStore<MasterTemplate>(db, 'templates'),
    getAllFromStore<GeneratedDocument>(db, 'documents'),
    getAllFromStore<ProceedingCategory>(db, 'proceedings'),
    getAllFromStore<KnowledgeNote>(db, 'knowledge'),
    getAllFromStore<AuditLogEntry>(db, 'auditLog'),
    getAllFromStore<SecuritySettings & { id: string }>(db, 'settings'),
    db.objectStoreNames.contains('mentionMemos')
      ? getAllFromStore<MentionMemoFormat | MentionMemoRecord>(db, 'mentionMemos')
      : Promise.resolve([]),
  ]);

  if (proceedings.length === 0 && settingsRows.length === 0) {
    const seedAudit: AuditLogEntry[] = [
      {
        id: 'audit-init-1',
        timestamp: new Date().toISOString(),
        action: 'Clean Chamber Vault Initialized',
        category: 'Security',
        details: 'Pre-built formats cleared. Ready for Advocate custom formats in Template Builder.',
      },
    ];

    await Promise.all([
      replaceStoreItems('cases', SAMPLE_CASES),
      replaceStoreItems('drafts', []),
      replaceStoreItems('templates', []),
      replaceStoreItems('documents', []),
      replaceStoreItems('proceedings', INITIAL_PROCEEDING_CATEGORIES),
      replaceStoreItems('knowledge', SAMPLE_KNOWLEDGE_NOTES),
      replaceStoreItems('auditLog', seedAudit),
      putItemInStore('settings', { id: 'chamber-settings', ...DEFAULT_SECURITY_SETTINGS }),
      replaceStoreItems('mentionMemos', []),
    ]);

    return {
      cases: SAMPLE_CASES,
      drafts: [],
      templates: [],
      documents: [],
      proceedings: INITIAL_PROCEEDING_CATEGORIES,
      knowledge: SAMPLE_KNOWLEDGE_NOTES,
      auditLog: seedAudit,
      settings: DEFAULT_SECURITY_SETTINGS,
      mentionMemoFormat: null,
      mentionMemos: [],
    };
  }

  const loadedSettings: SecuritySettings = settingsRows[0]
    ? {
        advocateName: settingsRows[0].advocateName,
        chamberLocation: settingsRows[0].chamberLocation,
        enrollmentNo: settingsRows[0].enrollmentNo,
        lockEnabled: settingsRows[0].lockEnabled,
        passcodeHash: settingsRows[0].passcodeHash,
        redactBeforeCloudAI: settingsRows[0].redactBeforeCloudAI,
        requireManualCloudConfirmation: settingsRows[0].requireManualCloudConfirmation,
        lastBackupAt: settingsRows[0].lastBackupAt,
        theme: settingsRows[0].theme || 'light',
        uiCompactDensity: settingsRows[0].uiCompactDensity ?? false,
        customGeminiApiKey: settingsRows[0].customGeminiApiKey || '',
      }
    : DEFAULT_SECURITY_SETTINGS;

  setStoredGeminiApiKey(loadedSettings.customGeminiApiKey);

  const mentionMemoFormat =
    (mentionMemoRows.find((r) => r.id === MENTION_MEMO_FORMAT_STORE_ID) as
      | MentionMemoFormat
      | undefined) || null;
  const mentionMemos = (
    mentionMemoRows.filter((r) => r.id !== MENTION_MEMO_FORMAT_STORE_ID) as MentionMemoRecord[]
  ).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  return {
    cases: cases.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    drafts: drafts.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    templates: templates.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)),
    documents: documents.sort((a, b) => b.lastAccessedAt.localeCompare(a.lastAccessedAt)),
    proceedings: proceedings.length > 0 ? proceedings : INITIAL_PROCEEDING_CATEGORIES,
    knowledge: knowledge.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    auditLog: auditLog.sort((a, b) => b.timestamp.localeCompare(a.timestamp)),
    settings: loadedSettings,
    mentionMemoFormat,
    mentionMemos,
  };
}

export async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function encryptVaultBackup(vault: VaultState, passphrase: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt']
  );
  const plaintext = new TextEncoder().encode(JSON.stringify(vault));
  const ciphertext = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);

  return JSON.stringify({
    format: 'CHAMBER_DRAFT_ENCRYPTED_VAULT_V1',
    exportedAt: new Date().toISOString(),
    salt: arrayBufferToBase64(salt.buffer),
    iv: arrayBufferToBase64(iv.buffer),
    ciphertext: arrayBufferToBase64(ciphertext),
  });
}

export async function decryptVaultBackup(encryptedJson: string, passphrase: string): Promise<VaultState> {
  const parsed = JSON.parse(encryptedJson);
  if (parsed.format !== 'CHAMBER_DRAFT_ENCRYPTED_VAULT_V1') {
    throw new Error('Unrecognized Chamber Vault backup format.');
  }
  const fromB64 = (b64: string) => {
    const bin = atob(b64);
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  };
  const salt = fromB64(parsed.salt);
  const iv = fromB64(parsed.iv);
  const ciphertext = fromB64(parsed.ciphertext);

  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt']
  );

  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  const decoded = new TextDecoder().decode(decrypted);
  return JSON.parse(decoded) as VaultState;
}
