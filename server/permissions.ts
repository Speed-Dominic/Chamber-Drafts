import type { ChamberUser } from '../src/types/legal';

export interface ProtectedResourceMeta {
  origin?: string;
  isProtectedExisting?: boolean;
  ownerUserId?: string | null;
}

export function isAdminUser(user?: Pick<ChamberUser, 'role' | 'isActive'> | null): boolean {
  return Boolean(user && user.isActive && user.role === 'admin');
}

export function canViewCase(user: ChamberUser | null | undefined): boolean {
  return Boolean(user && user.isActive);
}

export function canCreateCase(user: ChamberUser | null | undefined): boolean {
  return Boolean(user && user.isActive);
}

export function canEditCase(
  user: ChamberUser | null | undefined,
  resource: ProtectedResourceMeta
): boolean {
  if (!user || !user.isActive) return false;
  if (user.role === 'admin') return true;
  if (resource.isProtectedExisting || resource.origin === 'existing') return false;
  return Boolean(resource.ownerUserId && resource.ownerUserId === user.id);
}

export function canDeleteCase(
  user: ChamberUser | null | undefined,
  resource: ProtectedResourceMeta
): boolean {
  if (!user || !user.isActive) return false;
  if (user.role === 'admin') return true;
  return false;
}

export function canViewDraft(user: ChamberUser | null | undefined): boolean {
  return Boolean(user && user.isActive);
}

export function canCreateDraft(user: ChamberUser | null | undefined): boolean {
  return Boolean(user && user.isActive);
}

export function canCopyDraft(user: ChamberUser | null | undefined): boolean {
  return Boolean(user && user.isActive);
}

export function canEditDraft(
  user: ChamberUser | null | undefined,
  draft: ProtectedResourceMeta
): boolean {
  if (!user || !user.isActive) return false;
  if (user.role === 'admin') return true;
  if (draft.isProtectedExisting || draft.origin === 'existing') return false;
  return Boolean(draft.ownerUserId && draft.ownerUserId === user.id);
}

export function canDeleteDraft(
  user: ChamberUser | null | undefined,
  draft: ProtectedResourceMeta
): boolean {
  if (!user || !user.isActive) return false;
  if (user.role === 'admin') return true;
  // Remote users may NEVER delete existing drafts
  if (draft.isProtectedExisting || draft.origin === 'existing') return false;
  return Boolean(draft.ownerUserId && draft.ownerUserId === user.id);
}

export function canViewDocument(user: ChamberUser | null | undefined): boolean {
  return Boolean(user && user.isActive);
}

export function canCreateDocument(
  user: ChamberUser | null | undefined,
  linkedDraft?: ProtectedResourceMeta | null
): boolean {
  if (!user || !user.isActive) return false;
  if (user.role === 'admin') return true;
  if (linkedDraft && (linkedDraft.isProtectedExisting || linkedDraft.origin === 'existing')) {
    return false;
  }
  if (linkedDraft && linkedDraft.ownerUserId && linkedDraft.ownerUserId !== user.id) {
    return false;
  }
  return true;
}

export function canModifyOrDeleteDocument(
  user: ChamberUser | null | undefined,
  doc: ProtectedResourceMeta
): boolean {
  if (!user || !user.isActive) return false;
  if (user.role === 'admin') return true;
  // Remote users cannot overwrite, rename, replace, or delete existing documents
  if (doc.isProtectedExisting || doc.origin === 'existing') return false;
  return false;
}

export function canModifyTemplates(user: ChamberUser | null | undefined): boolean {
  return isAdminUser(user);
}

export function canModifyProceedings(user: ChamberUser | null | undefined): boolean {
  return isAdminUser(user);
}

export function canModifyMentionMemoFormat(user: ChamberUser | null | undefined): boolean {
  return isAdminUser(user);
}

export function canModifyMentionMemoRecord(
  user: ChamberUser | null | undefined,
  record: ProtectedResourceMeta
): boolean {
  if (!user || !user.isActive) return false;
  if (user.role === 'admin') return true;
  if (record.isProtectedExisting) return false;
  return Boolean(record.ownerUserId && record.ownerUserId === user.id);
}

export function canManageServerAndSecurity(user: ChamberUser | null | undefined): boolean {
  return isAdminUser(user);
}

export function canViewAuditLogs(user: ChamberUser | null | undefined): boolean {
  return isAdminUser(user);
}
