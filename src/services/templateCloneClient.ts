import mammoth from 'mammoth';
import JSZip from 'jszip';
import {
  AIFitChangeItem,
  AIFitComparisonReport,
  CaseMatter,
  CloneEditOperation,
  MasterTemplate,
  PartyMember,
  SecuritySettings,
  TemplateArchiveFormat,
  TemplateBlockFormatting,
  TemplateBlueprint,
  TemplateBlueprintNode,
  TemplateClonePlan,
  TemplateNodeLockMode,
  TemplateSlotCategory,
  TemplateSlotRole,
  TemplateSpacingProfile,
} from '../types/legal';
import { getNormalizedChronologyEvents, getNormalizedParties, inferSideLabels } from './courtCompiler';
import { base64ToUint8Array } from './documentEngine';
import { redactMatterForCloudAI, restoreRedactedDraft, restoreStringsWithTokenMap } from './redaction';
import { buildAiRequestHeaders } from './aiClient';

export const CURRENT_BLUEPRINT_VERSION = 6;

export function inferSlotCategory(
  role: TemplateSlotRole,
  lockMode: TemplateNodeLockMode
): TemplateSlotCategory {
  if (
    lockMode === 'keep_verbatim' ||
    role === 'keep_verbatim' ||
    role === 'facts_heading' ||
    role === 'grounds_heading' ||
    role === 'chronology_heading' ||
    role === 'brief_heading' ||
    role === 'affidavit_heading'
  ) {
    return 'constant';
  }
  if (
    role === 'fact_paragraph' ||
    role === 'ground_paragraph' ||
    role === 'brief_of_case' ||
    role === 'annexure_row' ||
    role === 'chronology_row' ||
    role === 'affidavit_para' ||
    role === 'placeholder_token'
  ) {
    return 'replaceable';
  }
  return 'changeable';
}

export interface ClientTemplateFormatEditsPayload {
  textEdits?: Record<string, { text?: string; cells?: string[] }>;
  styleEdits?: Record<string, TemplateBlockFormatting>;
  globalSpacing?: TemplateSpacingProfile;
  blockSpacingEdits?: Record<string, TemplateSpacingProfile>;
  globalTypography?: {
    fontFamily?: string;
    fontSizePt?: number;
  };
  nodeOverrides?: Record<
    string,
    {
      role?: TemplateSlotRole;
      category?: TemplateSlotCategory;
      lockMode?: TemplateNodeLockMode;
      wordSpacingPt?: number;
    }
  >;
}

export async function applyTemplateFormatEditsOnServer(
  archiveBase64: string,
  fileName: string,
  edits: ClientTemplateFormatEditsPayload
): Promise<{
  updatedBase64: string;
  archiveFormat: TemplateArchiveFormat;
  blueprint: TemplateBlueprint;
  extractedText: string;
}> {
  const resp = await fetch('/api/template/apply-format-edits', {
    method: 'POST',
    credentials: 'include',
    headers: buildAiRequestHeaders(),
    body: JSON.stringify({ archiveBase64, fileName, edits }),
  });
  const json = await resp.json();
  if (!resp.ok) {
    throw new Error(json.error || 'Unable to apply format edits to template archive.');
  }
  return json;
}

function splitCleanParagraphs(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function stripLeadingListMarker(text: string): string {
  return text
    .trim()
    .replace(
      /^(?:\d{1,2}\.\d{1,2}\.?|\d{1,3}[.)]|\(\d{1,3}\)|[ivxIVX]{1,6}[.)]|\([ivxIVX]{1,6}\)|[A-Za-z][.)]|\([A-Za-z]{1,4}\))\s+/,
      ''
    )
    .trim();
}

function formatElaboratePartyBody(member: PartyMember): string {
  if (member.isInstitutional) {
    return `${[
      (member.name || '[INSTITUTION / STATE]').trim(),
      member.designation ? `Through ${member.designation.trim()}` : '',
      member.address ? member.address.trim() : '',
    ]
      .filter(Boolean)
      .join(', ')}.`;
  }

  return `${[
    (member.name || '[FULL NAME REQUIRED]').trim(),
    member.relationName?.trim()
      ? `${member.relationType || 'S/o'} ${member.relationName.trim()}`
      : '',
    member.age?.trim() ? `Aged about ${member.age.trim()} years` : '',
    member.occupation?.trim() ? `Occupation: ${member.occupation.trim()}` : '',
    member.address?.trim() ? `R/o ${member.address.trim()}` : '',
  ]
    .filter(Boolean)
    .join(', ')}.`;
}

function formatElaboratePartyLine(member: PartyMember, idx: number): string {
  return `${idx + 1}. ${formatElaboratePartyBody(member)}`;
}

function buildStandardPartySideSummary(
  members: PartyMember[],
  singularLabel: string,
  pluralLabel: string
): { nameLine: string; roleLine: string } {
  const first = (members[0]?.name || `[${singularLabel}]`).trim().toUpperCase();
  const nameLine =
    members.length === 1
      ? first
      : members.length === 2
        ? `${first} AND ANOTHER`
        : `${first} AND OTHERS`;
  const roleLine = `...${members.length > 1 ? pluralLabel : singularLabel}`;
  return { nameLine, roleLine };
}

function resolvePlaceName(matter: CaseMatter, settings: SecuritySettings): string {
  if (matter.court.includes('Jabalpur')) return 'Jabalpur (M.P.)';
  if (matter.court.includes('Indore')) return 'Indore (M.P.)';
  if (matter.court.includes('Gwalior')) return 'Gwalior (M.P.)';
  return settings.chamberLocation || 'Madhya Pradesh';
}

function resolveBenchHeadingLine(court: string): string {
  if (court.includes('Indore')) return 'AT INDORE';
  if (court.includes('Gwalior')) return 'AT GWALIOR';
  if (court.includes('Jabalpur')) return 'AT JABALPUR';
  return court.toUpperCase();
}

function resolveDeponentMember(matter: CaseMatter): PartyMember {
  const { petitioners, respondents } = getNormalizedParties(matter);
  const cfg = matter.standaloneAffidavitConfig;
  if (cfg?.deponentSide === 'custom' && cfg.customDeponent) {
    return cfg.customDeponent;
  }
  if (cfg?.deponentSide === 'respondent') {
    return respondents[cfg.deponentIndex || 0] || respondents[0] || petitioners[0];
  }
  return petitioners[cfg?.deponentIndex || 0] || petitioners[0];
}

function substituteTokensInText(
  rawText: string,
  matter: CaseMatter,
  settings: SecuritySettings
): string {
  const today = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const place = resolvePlaceName(matter, settings);
  const annexuresText =
    matter.annexures.length > 0
      ? matter.annexures
          .map((a, i) => `${i + 1}. ${a.description || 'Document'} — ${a.label}`)
          .join('\n')
      : '[No annexures listed]';

  const tokenMap: Record<string, string> = {
    '{{COURT_NAME}}': matter.court.toUpperCase(),
    '{{PROCEEDING_NAME}}': matter.proceedingName.toUpperCase(),
    '{{CASE_NUMBER}}': matter.caseNumber || 'Case No. ____ / 2026',
    '{{STATUTORY_PROVISIONS}}': matter.statutoryProvisions || '[STATUTORY PROVISIONS]',
    '{{POLICE_STATION_CRIME}}': matter.policeStationCrimeNo || '[P.S. & CRIME NO.]',
    '{{APPLICANT_DETAILS}}': matter.applicantDetails || '[APPLICANT PARTICULARS]',
    '{{RESPONDENT_DETAILS}}': matter.respondentDetails || '[RESPONDENT PARTICULARS]',
    '{{RELEVANT_DATES}}': matter.relevantDates || '[RELEVANT DATES]',
    '{{FACTS}}': matter.facts || '[FACTS OF THE CASE]',
    '{{GROUNDS}}': matter.grounds || '[GROUNDS]',
    '{{PRAYER}}': matter.prayer || '[PRAYER]',
    '{{ANNEXURES_LIST}}': annexuresText,
    '{{PLACE}}': place,
    '{{DATE}}': today,
    '{{ADVOCATE_NAME}}': settings.advocateName,
    '{{ENROLLMENT_NO}}': '',
  };

  let out = rawText;
  for (const [token, value] of Object.entries(tokenMap)) {
    out = out.split(token).join(value);
  }
  return out;
}

export async function inspectTemplateArchiveOnServer(
  archiveBase64: string,
  fileName: string,
  useAI = true
): Promise<{
  archiveFormat: TemplateArchiveFormat;
  blueprint: TemplateBlueprint;
  extractedText: string;
}> {
  const resp = await fetch('/api/template/inspect', {
    method: 'POST',
    credentials: 'include',
    headers: buildAiRequestHeaders(),
    body: JSON.stringify({ archiveBase64, fileName, useAI }),
  });
  const json = await resp.json();
  if (!resp.ok) {
    throw new Error(json.error || 'Unable to inspect uploaded template archive.');
  }
  return json;
}

function isVerifiedDateLine(text: string): boolean {
  return /^\s*(?:Verified\s+(?:at|on)\b|Sworn\s+(?:and\s+verified\s+)?(?:at|on|before)\b)/i.test(
    text
  );
}

interface VerificationNodeGroup {
  nodeIds: string[];
  stmtNodeIds: string[];
  verifiedNodeIds: string[];
}

function computeVerificationGroups(nodes: TemplateBlueprintNode[]): VerificationNodeGroup[] {
  const groups: VerificationNodeGroup[] = [];
  let current: VerificationNodeGroup | null = null;
  let nonEmptyNonVerifSinceLast = 0;

  for (const n of nodes) {
    if (
      n.role === 'court_heading' ||
      n.role === 'affidavit_heading' ||
      n.role === 'affidavit_deponent' ||
      n.role === 'affidavit_para'
    ) {
      current = null;
      nonEmptyNonVerifSinceLast = 0;
      continue;
    }

    if (n.role === 'affidavit_verification') {
      if (!current || nonEmptyNonVerifSinceLast > 3) {
        current = { nodeIds: [], stmtNodeIds: [], verifiedNodeIds: [] };
        groups.push(current);
      }
      current.nodeIds.push(n.nodeId);
      if (isVerifiedDateLine(n.text)) {
        current.verifiedNodeIds.push(n.nodeId);
      } else {
        current.stmtNodeIds.push(n.nodeId);
      }
      nonEmptyNonVerifSinceLast = 0;
    } else if (current) {
      if (n.text.trim().length > 0) {
        nonEmptyNonVerifSinceLast++;
        if (nonEmptyNonVerifSinceLast > 3) {
          current = null;
        }
      }
    }
  }

  return groups;
}

export function buildTemplateClonePlan(
  template: MasterTemplate,
  matter: CaseMatter,
  settings: SecuritySettings,
  overrides?: {
    briefText?: string;
    factsText?: string;
    groundsText?: string;
    interimReliefText?: string;
    prayerText?: string;
    fittedFacts?: string[];
    fittedGrounds?: string[];
    fittedInterimRelief?: string;
    fittedPrayer?: string;
    fittedWithAI?: boolean;
  }
): TemplateClonePlan {
  const archiveFormat: TemplateArchiveFormat =
    template.blueprint?.archiveFormat ||
    (template.fileName.toLowerCase().endsWith('.odt') ? 'odt' : 'docx');
  const nodes = template.blueprint?.nodes || [];

  const { petitioners, respondents } = getNormalizedParties(matter);
  const sideLabels = inferSideLabels(matter);
  const stdPet = buildStandardPartySideSummary(
    petitioners,
    sideLabels.petitionerSingular,
    sideLabels.petitionerPlural
  );
  const stdResp = buildStandardPartySideSummary(
    respondents,
    sideLabels.respondentSingular,
    sideLabels.respondentPlural
  );
  const elaboratePetLines = petitioners.map((p, idx) => formatElaboratePartyLine(p, idx));
  const elaborateRespLines = respondents.map((r, idx) => formatElaboratePartyLine(r, idx));
  const chronologyEvents = getNormalizedChronologyEvents(matter);
  const includeChronology =
    (matter.draftingMode || 'new_case') === 'new_case' && Boolean(matter.includeChronology);

  const briefRaw = (overrides?.briefText ?? matter.briefOfCase ?? '').trim();
  const briefItems = splitCleanParagraphs(briefRaw);
  const includeBrief = Boolean(matter.includeBriefOfCase) && briefItems.length > 0;

  const factItems =
    overrides?.fittedFacts ??
    splitCleanParagraphs(overrides?.factsText ?? matter.facts).map(stripLeadingListMarker);
  const groundItems =
    overrides?.fittedGrounds ??
    splitCleanParagraphs(overrides?.groundsText ?? matter.grounds).map(stripLeadingListMarker);
  const interimText =
    overrides?.fittedInterimRelief ?? overrides?.interimReliefText ?? matter.interimRelief ?? '';
  const interimItems = splitCleanParagraphs(interimText);
  const prayerText = overrides?.fittedPrayer ?? overrides?.prayerText ?? matter.prayer ?? '';
  const prayerItems = splitCleanParagraphs(prayerText).map(stripLeadingListMarker);

  const place = resolvePlaceName(matter, settings);
  const today = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });

  const deponent = resolveDeponentMember(matter);
  const deponentIntro = `I, ${(deponent.name || '[DEPONENT NAME]').trim()}, ${
    deponent.relationName?.trim()
      ? `${deponent.relationType || 'S/o'} ${deponent.relationName.trim()}, `
      : ''
  }${deponent.age?.trim() ? `aged about ${deponent.age.trim()} years, ` : ''}${
    deponent.occupation?.trim() ? `Occupation: ${deponent.occupation.trim()}, ` : ''
  }${
    deponent.address?.trim() ? `R/o ${deponent.address.trim()}` : 'R/o [Address]'
  }, do hereby solemnly affirm and state on oath as under:-`;

  const consumedNodeIds = new Set<string>();
  const operations: CloneEditOperation[] = [];

  const getNodesByRole = (role: TemplateBlueprintNode['role']) =>
    nodes.filter((n) => n.role === role && n.lockMode !== 'keep_verbatim');

  // Pre-compute multi-node prototype groups (explicitly excluding lead-in intro sentences!)
  const briefNodes = getNodesByRole('brief_of_case');
  const factsHeadingNode = nodes.find((n) => n.role === 'facts_heading');
  const factNodes = getNodesByRole('fact_paragraph').filter((n) => !n.isLeadInIntro);
  const briefAnchorNodeId =
    includeBrief && briefNodes.length === 0
      ? (factsHeadingNode?.nodeId || factNodes[0]?.nodeId)
      : undefined;
  let briefInserted = false;
  const groundNodes = getNodesByRole('ground_paragraph').filter((n) => !n.isLeadInIntro);

  // Pre-compute contiguous standard cause title groups so multi-row/multi-line cause title parties
  // in a single header/index/affidavit block are consolidated cleanly instead of duplicating respondents!
  const stdGroupFollowerIds = new Set<string>();
  const stdGroupFollowingIndex = new Map<string, number>();
  for (let i = 0; i < nodes.length; i++) {
    const cur = nodes[i];
    if (
      (cur.role !== 'standard_cause_title_petitioner' &&
        cur.role !== 'standard_cause_title_respondent') ||
      cur.lockMode === 'keep_verbatim'
    ) {
      continue;
    }
    const curTbl =
      cur.kind === 'table_row' && cur.nodeId.includes(':tbl:')
        ? cur.nodeId.replace(/:r:\d+$/, '')
        : `${cur.xmlPart}:para`;
    let j = i;
    while (j + 1 < nodes.length) {
      const nxt = nodes[j + 1];
      const nxtTbl =
        nxt.kind === 'table_row' && nxt.nodeId.includes(':tbl:')
          ? nxt.nodeId.replace(/:r:\d+$/, '')
          : `${nxt.xmlPart}:para`;
      if (nxt.role === cur.role && nxt.lockMode !== 'keep_verbatim' && nxtTbl === curTbl) {
        j++;
        stdGroupFollowerIds.add(nxt.nodeId);
      } else {
        break;
      }
    }
    stdGroupFollowingIndex.set(cur.nodeId, j + 1);
    i = j;
  }
  // Pre-group elaborate_petitioner and elaborate_respondent per table (or paragraph stream)
  const getGroupKey = (n: TemplateBlueprintNode) =>
    n.kind === 'table_row' && n.nodeId.includes(':tbl:')
      ? n.nodeId.replace(/:r:\d+$/, '')
      : `${n.xmlPart}:para`;

  const elabPetGroups = new Map<string, TemplateBlueprintNode[]>();
  const elabRespGroups = new Map<string, TemplateBlueprintNode[]>();
  for (const n of getNodesByRole('elaborate_petitioner')) {
    const k = getGroupKey(n);
    const list = elabPetGroups.get(k) || [];
    list.push(n);
    elabPetGroups.set(k, list);
  }
  for (const n of getNodesByRole('elaborate_respondent')) {
    const k = getGroupKey(n);
    const list = elabRespGroups.get(k) || [];
    list.push(n);
    elabRespGroups.set(k, list);
  }

  const interimNodes = getNodesByRole('interim_relief');
  const prayerNodes = getNodesByRole('prayer');
  const affidavitParaNodes = getNodesByRole('affidavit_para');
  const chronoRowNodes = getNodesByRole('chronology_row');
  const chronoTableKeysToDelete = new Set(
    !includeChronology
      ? chronoRowNodes
          .filter((n) => n.kind === 'table_row' && n.nodeId.includes(':tbl:'))
          .map((n) => n.nodeId.replace(/:r:\d+$/, ''))
      : []
  );

  // When Chronology is disabled, delete any standalone Chronology-page header/cause/signoff blocks
  // bounded strictly on the Chronology page without ever touching Index, List of Docs, Memo, or Affidavit!
  const chronoOrphanIdsToDelete = new Set<string>();
  if (!includeChronology) {
    const firstChronIdx = nodes.findIndex(
      (n) => n.role === 'chronology_heading' || n.role === 'chronology_row'
    );
    const lastChronIdx = (() => {
      for (let k = nodes.length - 1; k >= 0; k--) {
        if (nodes[k].role === 'chronology_heading' || nodes[k].role === 'chronology_row') return k;
      }
      return -1;
    })();

    if (firstChronIdx > 0) {
      const candidates: string[] = [];
      let sawCourtHeading = false;
      for (let k = firstChronIdx - 1; k >= 0 && firstChronIdx - k <= 10; k--) {
        const cand = nodes[k];
        if (cand.role === 'court_heading') {
          candidates.push(cand.nodeId);
          sawCourtHeading = true;
          // Stop if this is the top court heading line ("IN THE HIGH COURT...") so we don't bleed into previous page
          if (/HIGH\s+COURT|COURT\s+OF/i.test(cand.text)) break;
          continue;
        }
        if (
          cand.role === 'case_number' ||
          cand.role === 'statutory_provisions' ||
          cand.role === 'cause_title_repeat' ||
          cand.role === 'standard_cause_title_petitioner' ||
          cand.role === 'standard_cause_title_respondent' ||
          (cand.role === 'keep_verbatim' &&
            /^(?:VERSUS|VS\.?|V\/S\.?|BETWEEN|\.{2,}\s*(?:PETITIONER|APPLICANT|RESPONDENT|NON[-\s]?APPLICANT))/i.test(
              cand.text.trim()
            ))
        ) {
          candidates.push(cand.nodeId);
          continue;
        }
        break;
      }
      if (sawCourtHeading) {
        candidates.forEach((id) => chronoOrphanIdsToDelete.add(id));
      }
    }

    if (lastChronIdx >= 0) {
      for (let k = lastChronIdx + 1; k < nodes.length && k - lastChronIdx <= 6; k++) {
        const nxt = nodes[k];
        if (nxt.role === 'chronology_row') {
          chronoOrphanIdsToDelete.add(nxt.nodeId);
          continue;
        }
        if (nxt.role === 'counsel_signoff' || nxt.role === 'optional_deletable') {
          chronoOrphanIdsToDelete.add(nxt.nodeId);
          continue;
        }
        break;
      }
    }
  }

  // Only delete UNNUMBERED standalone INTERIM RELIEF heading when interim relief text is empty;
  // numbered MP Writ/Civil headings like "8. INTERIM ORDER, IF PRAYED FOR" stay intact with "NIL".
  const interimHeadingIdsToDelete = new Set<string>();
  if (interimItems.length === 0 && interimNodes.length > 0) {
    const firstInterimIdx = nodes.findIndex((n) => n.nodeId === interimNodes[0].nodeId);
    if (firstInterimIdx > 0) {
      const prevNode = nodes[firstInterimIdx - 1];
      const isNumberedSection = /^\s*(?:\(\d+\)|\d+\.)/.test(prevNode.text.trim());
      if (
        !isNumberedSection &&
        /^\s*(INTERIM\s+(?:RELIEF|PRAYER)|AD[-\s]?INTERIM)\s*:?\s*$/i.test(prevNode.text.trim())
      ) {
        interimHeadingIdsToDelete.add(prevNode.nodeId);
      }
    }
  }

  // Group annexure_row nodes by their parent table key (`xmlPart:tbl:idx`)
  const annexureTablesMap = new Map<string, TemplateBlueprintNode[]>();
  for (const n of getNodesByRole('annexure_row')) {
    const tblKey = n.nodeId.includes(':tbl:') ? n.nodeId.replace(/:r:\d+$/, '') : n.xmlPart;
    const list = annexureTablesMap.get(tblKey) || [];
    list.push(n);
    annexureTablesMap.set(tblKey, list);
  }

  // Helper to resolve numbering style from prototype (check typed numberingPrefix BEFORE native isListItem!)
  const detectNumberingMode = (
    proto: TemplateBlueprintNode | undefined,
    fallback: 'manual_number' | 'manual_alpha' | 'none'
  ): CloneEditOperation['numberingMode'] => {
    if (!proto) return fallback;
    if (proto.numberingPrefix) {
      if (/^\(?[A-Z]\)|^[A-Z]\./.test(proto.numberingPrefix)) return 'manual_alpha';
      if (/^\d/.test(proto.numberingPrefix)) return 'manual_number';
    }
    if (proto.isListItem) return 'keep_native_list';
    return fallback;
  };

  // Group affidavit_verification blocks so each affidavit emits its verification statement & "Verified at" ONCE
  const verificationGroups = computeVerificationGroups(nodes);
  const verificationActionByNodeId = new Map<
    string,
    { action: 'replace' | 'delete'; newText?: string }
  >();
  {
    const statementOnly = `I, ${(deponent.name || '[DEPONENT NAME]').trim()}, the above-named deponent do hereby verify that the contents of this affidavit are true and correct to my knowledge and record.`;
    const verifiedAtOnly = `Verified at ${place} on this ${today}.`;
    for (const grp of verificationGroups) {
      if (grp.stmtNodeIds.length > 0 && grp.verifiedNodeIds.length > 0) {
        verificationActionByNodeId.set(grp.stmtNodeIds[0], {
          action: 'replace',
          newText: statementOnly,
        });
        for (const extraStmtId of grp.stmtNodeIds.slice(1)) {
          verificationActionByNodeId.set(extraStmtId, { action: 'delete' });
        }
        verificationActionByNodeId.set(grp.verifiedNodeIds[0], {
          action: 'replace',
          newText: verifiedAtOnly,
        });
        for (const extraVerId of grp.verifiedNodeIds.slice(1)) {
          verificationActionByNodeId.set(extraVerId, { action: 'delete' });
        }
      } else if (grp.stmtNodeIds.length > 0) {
        verificationActionByNodeId.set(grp.stmtNodeIds[0], {
          action: 'replace',
          newText: `${statementOnly}\n${verifiedAtOnly}`,
        });
        for (const extraStmtId of grp.stmtNodeIds.slice(1)) {
          verificationActionByNodeId.set(extraStmtId, { action: 'delete' });
        }
      } else if (grp.verifiedNodeIds.length > 0) {
        verificationActionByNodeId.set(grp.verifiedNodeIds[0], {
          action: 'replace',
          newText: `${statementOnly}\n${verifiedAtOnly}`,
        });
        for (const extraVerId of grp.verifiedNodeIds.slice(1)) {
          verificationActionByNodeId.set(extraVerId, { action: 'delete' });
        }
      }
    }
  }

  for (let nodeIdx = 0; nodeIdx < nodes.length; nodeIdx++) {
    const node = nodes[nodeIdx];
    if (consumedNodeIds.has(node.nodeId)) continue;

    if (interimHeadingIdsToDelete.has(node.nodeId) || chronoOrphanIdsToDelete.has(node.nodeId)) {
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: chronoOrphanIdsToDelete.has(node.nodeId) ? node.role : 'optional_deletable',
        action: 'delete',
        originalText: node.text,
      });
      continue;
    }

    // 0. If Chronology is disabled, remove header + data rows of any Chronology table cleanly
    const nodeTblKey =
      node.kind === 'table_row' && node.nodeId.includes(':tbl:')
        ? node.nodeId.replace(/:r:\d+$/, '')
        : null;
    if (nodeTblKey && chronoTableKeysToDelete.has(nodeTblKey)) {
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: 'chronology_row',
        action: 'delete',
        originalText: node.text,
      });
      consumedNodeIds.add(node.nodeId);
      continue;
    }

    // If template lacks a dedicated Brief of the Case slot and user opted Brief in, inject right before Facts
    if (briefAnchorNodeId && !briefInserted && node.nodeId === briefAnchorNodeId) {
      briefInserted = true;
      operations.push({
        id: `op-insert-brief-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: 'paragraph',
        role: 'brief_of_case',
        action: 'insert_before',
        originalText: '(Inserted Optional Brief of the Case)',
        insertHeadingText: 'BRIEF OF THE CASE:',
        styleReferenceNodeId: factNodes[0]?.nodeId || node.nodeId,
        repeatedItems: briefItems,
        numberingMode: 'none',
      });
    }

    // 1. Respect explicit Keep Verbatim / 1. Constant locks (except optional brief/chronology headings handled explicitly below)
    const effectiveCategory = node.category || inferSlotCategory(node.role, node.lockMode);
    if (
      (node.lockMode === 'keep_verbatim' &&
        node.role !== 'brief_heading' &&
        node.role !== 'chronology_heading') ||
      node.role === 'keep_verbatim' ||
      (effectiveCategory === 'constant' &&
        node.role !== 'brief_heading' &&
        node.role !== 'chronology_heading')
    ) {
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: 'keep',
        originalText: node.text,
      });
      continue;
    }

    // 2. Delete-if-unused optional nodes
    if (node.lockMode === 'delete_if_unused' || node.role === 'optional_deletable') {
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: 'delete',
        originalText: node.text,
      });
      continue;
    }

    // 3. Explicit {{TOKEN}} nodes
    if (node.role === 'placeholder_token' || (node.detectedTokens && node.detectedTokens.length > 0)) {
      if (node.kind === 'table_row' && node.text.includes('{{ANNEXURES_ROWS}}')) {
        const rows =
          matter.annexures.length > 0
            ? matter.annexures.map((a, i) => [
                `${i + 1}.`,
                a.description || 'Supporting Document',
                a.label,
                a.pages || '—',
              ])
            : [['1.', 'Memo of Petition', '—', '1']];
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'clone_repeat',
          originalText: node.text,
          repeatedRows: rows,
        });
      } else if (node.kind === 'table_row' && node.cells) {
        const nextCells = node.cells.map((c) => substituteTokensInText(c, matter, settings));
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          repeatedRows: [nextCells],
        });
      } else {
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          newText: substituteTokensInText(node.text, matter, settings),
        });
      }
      continue;
    }

    // 4. Court Heading & Case Number (Preserve template High Court wording; swap only bench if MP HC)
    if (node.role === 'court_heading') {
      let nextHeading = node.text;
      const isMatterMpHc = /high\s+court\s+of\s+madhya\s+pradesh/i.test(matter.court);
      if (
        isMatterMpHc &&
        /HIGH\s+COURT\s+(?:OF\s+)?(?:JUDICATURE\s+FOR\s+)?(?:MADHYA\s+PRADESH|M\.?\s*P\.?)/i.test(
          node.text
        )
      ) {
        if (/\bAT\s+(JABALPUR|INDORE|GWALIOR)\b/i.test(node.text)) {
          nextHeading = node.text.replace(
            /\bAT\s+(?:JABALPUR|INDORE|GWALIOR)\b/i,
            resolveBenchHeadingLine(matter.court)
          );
        }
      } else if (isMatterMpHc && /^(AT\s+(?:JABALPUR|INDORE|GWALIOR)|PRINCIPAL\s+SEAT.*|BENCH\s+AT\s+(?:INDORE|GWALIOR))$/i.test(node.text.trim())) {
        nextHeading = resolveBenchHeadingLine(matter.court);
      } else if (!isMatterMpHc || /IN\s+THE\s+COURT\s+OF/i.test(node.text)) {
        nextHeading = matter.court.toUpperCase();
      }
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: nextHeading === node.text ? 'keep' : 'replace',
        originalText: node.text,
        newText: nextHeading,
      });
      continue;
    }

    if (node.role === 'case_number') {
      const nextCaseNo = matter.caseNumber.trim()
        ? matter.caseNumber.trim()
        : `${matter.proceedingName.toUpperCase()} NO. ____ / 2026`;
      if (node.kind === 'table_row' && node.cells && node.cells.length > 1) {
        const nextCells = node.cells.map((c, idx) => (idx === 0 ? nextCaseNo : c));
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          repeatedRows: [nextCells],
        });
      } else {
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          newText: nextCaseNo,
        });
      }
      continue;
    }

    // 4b. Police Station / Crime No. / Custody & Statutory Provisions
    if (node.role === 'police_crime_particulars') {
      const crimeText =
        matter.policeStationCrimeNo.trim() ||
        matter.petitioners?.[0]?.custodyOrStatus?.trim() ||
        '[POLICE STATION & CRIME NO.]';
      const arrestOrCustody =
        matter.petitioners?.[0]?.custodyOrStatus?.trim() ||
        matter.relevantDates?.trim() ||
        '';
      if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
        const rowLower = node.text.toLowerCase();
        let nextValue = crimeText;
        if (/\b(?:offence|section|u\/s|punishable)\b/i.test(rowLower)) {
          nextValue = matter.statutoryProvisions || crimeText;
        } else if (/\b(?:arrest|custody|jail|detention)\b/i.test(rowLower) && arrestOrCustody) {
          nextValue = arrestOrCustody;
        }
        const nextCells = node.cells.map((c, ci) =>
          ci === node.cells!.length - 1 ? nextValue : c
        );
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          repeatedRows: [nextCells],
        });
      } else {
        const colonIdx = node.text.indexOf(':');
        const nextLine =
          colonIdx > 0 && colonIdx < 42
            ? `${node.text.slice(0, colonIdx + 1)} ${crimeText}`
            : crimeText;
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          newText: nextLine,
        });
      }
      continue;
    }

    if (node.role === 'statutory_provisions') {
      const provText = matter.statutoryProvisions.trim() || '[STATUTORY PROVISIONS]';
      if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
        const nextCells = node.cells.map((c, ci) =>
          ci === node.cells!.length - 1 ? provText : c
        );
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          repeatedRows: [nextCells],
        });
      } else {
        const trimmed = node.text.trim();
        const isAllCaps = trimmed === trimmed.toUpperCase() && /[A-Z]/.test(trimmed);
        const formattedProv = isAllCaps ? provText.toUpperCase() : provText;
        const prefixMatch = trimmed.match(/^(APPLICATION|PETITION|APPEAL|REVISION)\s+(UNDER|U\/S)\s+/i);
        const nextProv = prefixMatch
          ? `${prefixMatch[1]} ${prefixMatch[2]} ${formattedProv}`
          : formattedProv;
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          newText: nextProv,
        });
      }
      continue;
    }

    // 5. Standard Cause Title Petitioner / Respondent (deduplicated per contiguous party group!)
    if (node.role === 'standard_cause_title_petitioner') {
      if (stdGroupFollowerIds.has(node.nodeId)) {
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'delete',
          originalText: node.text,
        });
        continue;
      }
      if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
        const nextCells = node.cells.map((_, idx) =>
          idx === 0 ? stdPet.nameLine : idx === node.cells!.length - 1 ? stdPet.roleLine : ''
        );
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          repeatedRows: [nextCells],
        });
      } else {
        const inlineTabMatch = node.text.match(/(\t+)\.{0,6}\s*(PETITIONER|APPLICANT|APPELLANT|REVISIONIST)[^\n]*$/i);
        const afterGroupIdx = stdGroupFollowingIndex.get(node.nodeId) ?? nodeIdx + 1;
        const nextNode = nodes[afterGroupIdx];
        const nextHasDesignation =
          Boolean(nextNode) &&
          nextNode.role === 'keep_verbatim' &&
          /^\s*\.{0,6}\s*(PETITIONER|APPLICANT|APPELLANT|REVISIONIST)/i.test(nextNode.text);
        const nextVal = inlineTabMatch
          ? `${stdPet.nameLine}${inlineTabMatch[1]}${stdPet.roleLine}`
          : nextHasDesignation
            ? stdPet.nameLine
            : `${stdPet.nameLine}\n${stdPet.roleLine}`;
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          newText: nextVal,
        });
      }
      continue;
    }

    if (node.role === 'standard_cause_title_respondent') {
      if (stdGroupFollowerIds.has(node.nodeId)) {
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'delete',
          originalText: node.text,
        });
        continue;
      }
      if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
        const nextCells = node.cells.map((_, idx) =>
          idx === 0 ? stdResp.nameLine : idx === node.cells!.length - 1 ? stdResp.roleLine : ''
        );
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          repeatedRows: [nextCells],
        });
      } else {
        const inlineTabMatch = node.text.match(/(\t+)\.{0,6}\s*(RESPONDENT|NON[-\s]?APPLICANT)[^\n]*$/i);
        const afterGroupIdx = stdGroupFollowingIndex.get(node.nodeId) ?? nodeIdx + 1;
        const nextNode = nodes[afterGroupIdx];
        const nextHasDesignation =
          Boolean(nextNode) &&
          nextNode.role === 'keep_verbatim' &&
          /^\s*\.{0,6}\s*(RESPONDENT|NON[-\s]?APPLICANT)/i.test(nextNode.text);
        const nextVal = inlineTabMatch
          ? `${stdResp.nameLine}${inlineTabMatch[1]}${stdResp.roleLine}`
          : nextHasDesignation
            ? stdResp.nameLine
            : `${stdResp.nameLine}\n${stdResp.roleLine}`;
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          newText: nextVal,
        });
      }
      continue;
    }

    // 5b. Repeated Standard Cause Title (Index, List of Docs, Chronology, Affidavit summary)
    if (node.role === 'cause_title_repeat') {
      if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
        const isResp = /\b(RESPONDENTS?|NON[-\s]?APPLICANTS?)\b/i.test(node.text);
        const side = isResp ? stdResp : stdPet;
        const nextCells = node.cells.map((c, idx) => {
          if (idx === 0) return side.nameLine;
          if (idx === node.cells!.length - 1) return side.roleLine;
          return /^\s*[:\-–]\s*$/.test(c) ? c : '';
        });
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          repeatedRows: [nextCells],
        });
      } else {
        const prefixMatch = node.text
          .trim()
          .match(/^(PETITIONERS?|APPLICANTS?|APPELLANTS?|REVISIONISTS?|RESPONDENTS?|NON[-\s]?APPLICANTS?)(\s*[-–—:]\s*)(.+)$/i);
        let nextVal = node.text;
        if (prefixMatch) {
          const isRespSide = /^(?:RESPONDENT|NON)/i.test(prefixMatch[1]);
          const lbl = isRespSide
            ? respondents.length > 1
              ? sideLabels.respondentPlural
              : sideLabels.respondentSingular
            : petitioners.length > 1
              ? sideLabels.petitionerPlural
              : sideLabels.petitionerSingular;
          const summaryName = isRespSide ? stdResp.nameLine : stdPet.nameLine;
          nextVal = `${lbl}${prefixMatch[2]}${summaryName}`;
        } else {
          const isRespSide = /\b(RESPONDENTS?|NON[-\s]?APPLICANTS?)\b/i.test(node.text);
          const side = isRespSide ? stdResp : stdPet;
          const tabMatch = node.text.match(/(\t+)\.{0,6}\s*(PETITIONERS?|APPLICANTS?|APPELLANTS?|REVISIONISTS?|RESPONDENTS?|NON[-\s]?APPLICANTS?)[^\n]*$/i);
          nextVal = tabMatch ? `${side.nameLine}${tabMatch[1]}${side.roleLine}` : `${side.nameLine} (${side.roleLine.replace(/^\.+/, '')})`;
        }
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: nextVal === node.text ? 'keep' : 'replace',
          originalText: node.text,
          newText: nextVal,
        });
      }
      continue;
    }

    // 5c. Particulars of Cause / Order (Never keep stale prior-case data)
    if (node.role === 'particulars_of_cause') {
      const matterParticulars =
        matter.relevantDates.trim() ||
        matter.briefOfCase?.trim() ||
        (matter.policeStationCrimeNo.trim()
          ? `${matter.policeStationCrimeNo.trim()} (${matter.statutoryProvisions || ''})`.trim()
          : '') ||
        '[IMPUGNED ORDER / CAUSE PARTICULARS REQUIRED]';

      if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
        const rowLower = node.text.toLowerCase();
        const val =
          /\b(?:date|impugned|order|memo)\b/i.test(rowLower) && matter.relevantDates.trim()
            ? matter.relevantDates.trim()
            : matterParticulars;
        const nextCells = node.cells.map((c, ci) =>
          ci === node.cells!.length - 1 ? val : c
        );
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          repeatedRows: [nextCells],
        });
      } else {
        const labelMatch = node.text.match(
          /^((?:\(\d+\)|\d+\.)?\s*(?:Particulars\s+of\s+[^:]+:|Date\s+of\s+(?:the\s+)?(?:Impugned\s+)?Order\s*:|Impugned\s+Order[^:]*:|Authority\s*:|Order\s+No\.?\s*:))\s*/i
        );
        const nextText = labelMatch ? `${labelMatch[1]} ${matterParticulars}` : matterParticulars;
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          newText: nextText,
        });
      }
      continue;
    }

    // Helper for Cause Table Column-Role Mapping (supports label | : | no. | details | designation)
    const buildCauseTableRows = (
      groupNodes: TemplateBlueprintNode[],
      members: PartyMember[],
      roleLine: string,
      linesWithNum: string[]
    ): string[][] => {
      const colCount = groupNodes[0].cells?.length || 2;
      const colRoles: Array<'label' | 'colon' | 'no' | 'designation' | 'details' | 'empty'> = [];
      let detailsColIdx = -1;

      for (let ci = 0; ci < colCount; ci++) {
        const samples = groupNodes.map((gn) => (gn.cells?.[ci] || '').trim()).filter(Boolean);
        if (
          samples.some((s) =>
            /^(?:PETITIONERS?|APPLICANTS?|APPELLANTS?|REVISIONISTS?|RESPONDENTS?|NON[-\s]?APPLICANTS?)\s*$/i.test(
              s
            )
          )
        ) {
          colRoles[ci] = 'label';
        } else if (samples.some((s) => /^[:\-–]$/.test(s))) {
          colRoles[ci] = 'colon';
        } else if (samples.some((s) => /^\(?\d{1,2}\)?\.?$/.test(s))) {
          colRoles[ci] = 'no';
        } else if (
          samples.some((s) =>
            /^\.{2,}\s*(?:PETITIONERS?|APPLICANTS?|APPELLANTS?|REVISIONISTS?|RESPONDENTS?|NON[-\s]?APPLICANTS?)/i.test(
              s
            )
          )
        ) {
          colRoles[ci] = 'designation';
        } else {
          colRoles[ci] = 'empty';
        }
      }

      // Identify details column (longest non-label/colon/no/designation text across groupNodes, or fallback after no/colon)
      let maxLen = -1;
      for (let ci = 0; ci < colCount; ci++) {
        if (colRoles[ci] !== 'empty') continue;
        const len = groupNodes.reduce((acc, gn) => acc + (gn.cells?.[ci] || '').trim().length, 0);
        if (len > maxLen) {
          maxLen = len;
          detailsColIdx = ci;
        }
      }
      if (detailsColIdx === -1) {
        detailsColIdx = colRoles.findIndex((r) => r === 'empty');
        if (detailsColIdx === -1) detailsColIdx = 0;
      }
      colRoles[detailsColIdx] = 'details';

      const hasNoCol = colRoles.includes('no');
      const protoCells = groupNodes[0].cells || [];

      return members.map((member, idx) => {
        const bodyText = hasNoCol ? formatElaboratePartyBody(member) : linesWithNum[idx];
        return colRoles.map((cRole, ci) => {
          if (cRole === 'label') return idx === 0 ? (protoCells[ci] || '').trim() : '';
          if (cRole === 'colon') return idx === 0 ? (protoCells[ci] || ':').trim() : '';
          if (cRole === 'no') return `${idx + 1}.`;
          if (cRole === 'details') return bodyText;
          if (cRole === 'designation') return idx === members.length - 1 ? roleLine : '';
          return '';
        });
      });
    };

    // 6. Elaborate Petitioner(s) in Memo of Petition (Per-table/group!)
    if (node.role === 'elaborate_petitioner') {
      const grp = elabPetGroups.get(getGroupKey(node)) || [node];
      if (grp[0]?.nodeId === node.nodeId) {
        const surplusIds = grp.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));
        if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
          const rows = buildCauseTableRows(grp, petitioners, stdPet.roleLine, elaboratePetLines);
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'clone_repeat',
            originalText: node.text,
            repeatedRows: rows,
            surplusNodeIdsToDelete: surplusIds,
          });
        } else {
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'clone_repeat',
            originalText: node.text,
            repeatedItems: elaboratePetLines,
            surplusNodeIdsToDelete: surplusIds,
            numberingMode: 'none',
          });
        }
      }
      continue;
    }

    // 7. Elaborate Respondent(s) in Memo of Petition (Per-table/group!)
    if (node.role === 'elaborate_respondent') {
      const grp = elabRespGroups.get(getGroupKey(node)) || [node];
      if (grp[0]?.nodeId === node.nodeId) {
        const surplusIds = grp.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));
        if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
          const rows = buildCauseTableRows(grp, respondents, stdResp.roleLine, elaborateRespLines);
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'clone_repeat',
            originalText: node.text,
            repeatedRows: rows,
            surplusNodeIdsToDelete: surplusIds,
          });
        } else {
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'clone_repeat',
            originalText: node.text,
            repeatedItems: elaborateRespLines,
            surplusNodeIdsToDelete: surplusIds,
            numberingMode: 'none',
          });
        }
      }
      continue;
    }

    // 8. Chronology of Events (Optional Section — Delete cleanly if disabled!)
    if (node.role === 'chronology_heading') {
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: includeChronology ? 'keep' : 'delete',
        originalText: node.text,
      });
      continue;
    }

    if (node.role === 'chronology_row') {
      if (chronoRowNodes[0]?.nodeId === node.nodeId) {
        const surplusIds = chronoRowNodes.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));

        if (!includeChronology) {
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'delete',
            originalText: node.text,
          });
          for (const extra of chronoRowNodes.slice(1)) {
            operations.push({
              id: `op-${extra.nodeId}`,
              nodeId: extra.nodeId,
              xmlPart: extra.xmlPart,
              kind: extra.kind,
              role: extra.role,
              action: 'delete',
              originalText: extra.text,
            });
          }
        } else if (node.kind === 'table_row') {
          const colCount = node.cells?.length || 2;
          const rows =
            chronologyEvents.length > 0
              ? chronologyEvents.map((ev, idx) =>
                  colCount >= 3
                    ? [`${idx + 1}.`, ev.date || '—', ev.particulars || '']
                    : [ev.date || '—', ev.particulars || '']
                )
              : [colCount >= 3 ? ['1.', '[DATE]', '[PARTICULARS]'] : ['[DATE]', '[PARTICULARS]']];
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'clone_repeat',
            originalText: node.text,
            repeatedRows: rows,
            surplusNodeIdsToDelete: surplusIds,
          });
        } else {
          const items =
            chronologyEvents.length > 0
              ? chronologyEvents.map((ev) => `${ev.date || 'Date'}: ${ev.particulars}`)
              : ['[CHRONOLOGY EVENTS REQUIRED]'];
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'clone_repeat',
            originalText: node.text,
            repeatedItems: items,
            surplusNodeIdsToDelete: surplusIds,
            numberingMode: detectNumberingMode(node, 'manual_number'),
          });
        }
      }
      continue;
    }

    // 8b. Optional Brief of the Case / Mandatory Subject Matter in Brief
    if (node.role === 'brief_heading') {
      const isMandatorySubjectRow = /^\s*(?:\(\d+\)|\d+\.)\s*SUBJECT\s+MATTER/i.test(node.text);
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: includeBrief || isMandatorySubjectRow ? 'keep' : 'delete',
        originalText: node.text,
      });
      continue;
    }

    if (node.role === 'brief_of_case') {
      if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
        const subjectFallback =
          briefItems.join(' ') ||
          splitCleanParagraphs(matter.facts)[0] ||
          '[SUBJECT MATTER IN BRIEF REQUIRED]';
        const isMandatorySubjectRow = /\bSUBJECT\s+MATTER\b/i.test(node.text);
        if (!includeBrief && !isMandatorySubjectRow) {
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'delete',
            originalText: node.text,
          });
        } else {
          const nextCells = node.cells.map((c, ci) =>
            ci === node.cells!.length - 1 ? subjectFallback : c
          );
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'replace',
            originalText: node.text,
            repeatedRows: [nextCells],
          });
        }
        continue;
      }

      if (briefNodes[0]?.nodeId === node.nodeId) {
        const surplusIds = briefNodes.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));
        if (!includeBrief) {
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'delete',
            originalText: node.text,
          });
          for (const extra of briefNodes.slice(1)) {
            operations.push({
              id: `op-${extra.nodeId}`,
              nodeId: extra.nodeId,
              xmlPart: extra.xmlPart,
              kind: extra.kind,
              role: extra.role,
              action: 'delete',
              originalText: extra.text,
            });
          }
        } else {
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'clone_repeat',
            originalText: node.text,
            repeatedItems: briefItems,
            surplusNodeIdsToDelete: surplusIds,
            numberingMode: 'none',
          });
        }
      }
      continue;
    }

    // 9. Numbered Facts (Clone prototype / repeat / delete extra)
    if (node.role === 'facts_heading') {
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: 'keep',
        originalText: node.text,
      });
      continue;
    }

    if (node.role === 'fact_paragraph') {
      if (factNodes[0]?.nodeId === node.nodeId) {
        const surplusIds = factNodes.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));
        const items = factItems.length > 0 ? factItems : ['[FACTS TO BE ENTERED]'];
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'clone_repeat',
          originalText: node.text,
          repeatedItems: items,
          surplusNodeIdsToDelete: surplusIds,
          numberingMode: detectNumberingMode(node, 'manual_number'),
        });
      }
      continue;
    }

    // 10. Lettered / Numbered Grounds (Clone prototype / repeat / delete extra)
    if (node.role === 'grounds_heading') {
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: 'keep',
        originalText: node.text,
      });
      continue;
    }

    if (node.role === 'ground_paragraph') {
      if (groundNodes[0]?.nodeId === node.nodeId) {
        const surplusIds = groundNodes.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));
        const items = groundItems.length > 0 ? groundItems : ['[GROUNDS TO BE ENTERED]'];
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'clone_repeat',
          originalText: node.text,
          repeatedItems: items,
          surplusNodeIdsToDelete: surplusIds,
          numberingMode: detectNumberingMode(node, 'manual_alpha'),
        });
      }
      continue;
    }

    // 11. Interim Relief (Preserve 'NIL' for numbered MP Section 8 Interim Order when empty; delete otherwise)
    if (node.role === 'interim_relief') {
      if (interimNodes[0]?.nodeId === node.nodeId) {
        const surplusIds = interimNodes.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));
        const prevNode = nodeIdx > 0 ? nodes[nodeIdx - 1] : undefined;
        const precededByNumberedInterim =
          Boolean(prevNode) &&
          /^\s*(?:\(\d+\)|\d+\.)\s*INTERIM/i.test(prevNode!.text.trim());
        const originallyNil = /^(?:NIL|NONE|N\/A)\.?$/i.test(node.text.trim());

        if (interimItems.length === 0) {
          if (precededByNumberedInterim || originallyNil) {
            operations.push({
              id: `op-${node.nodeId}`,
              nodeId: node.nodeId,
              xmlPart: node.xmlPart,
              kind: node.kind,
              role: node.role,
              action: node.text.trim().toUpperCase() === 'NIL' ? 'keep' : 'replace',
              originalText: node.text,
              newText: 'NIL',
            });
            for (const extra of interimNodes.slice(1)) {
              operations.push({
                id: `op-${extra.nodeId}`,
                nodeId: extra.nodeId,
                xmlPart: extra.xmlPart,
                kind: extra.kind,
                role: extra.role,
                action: 'delete',
                originalText: extra.text,
              });
            }
          } else {
            operations.push({
              id: `op-${node.nodeId}`,
              nodeId: node.nodeId,
              xmlPart: node.xmlPart,
              kind: node.kind,
              role: node.role,
              action: 'delete',
              originalText: node.text,
            });
            for (const extra of interimNodes.slice(1)) {
              operations.push({
                id: `op-${extra.nodeId}`,
                nodeId: extra.nodeId,
                xmlPart: extra.xmlPart,
                kind: extra.kind,
                role: extra.role,
                action: 'delete',
                originalText: extra.text,
              });
            }
          }
        } else {
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'clone_repeat',
            originalText: node.text,
            repeatedItems: interimItems,
            surplusNodeIdsToDelete: surplusIds,
            numberingMode: 'none',
          });
        }
      }
      continue;
    }

    // 12. Prayer
    if (node.role === 'prayer') {
      if (prayerNodes[0]?.nodeId === node.nodeId) {
        const surplusIds = prayerNodes.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));
        const items = prayerItems.length > 0 ? prayerItems : ['[PRAYER CLAUSE TO BE ENTERED]'];
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'clone_repeat',
          originalText: node.text,
          repeatedItems: items,
          surplusNodeIdsToDelete: surplusIds,
          numberingMode: 'none',
        });
      }
      continue;
    }

    // 13. Counsel Sign-Off (Preserves Advocate Name cleanly; no Enrollment No.)
    if (node.role === 'counsel_signoff') {
      const sideTitle =
        petitioners.length > 1 ? sideLabels.petitionerPlural : sideLabels.petitionerSingular;
      const advUpper = (settings.advocateName || 'ADVOCATE').trim().toUpperCase();
      const counselBlock = `(${advUpper})\nCounsel for the ${sideTitle}`;

      if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
        const nextCells = node.cells.map((cell) => {
          if (/PLACE\s*:/i.test(cell) && /DATE\s*:/i.test(cell)) {
            return `Place: ${place}\nDate: ${today}`;
          }
          if (/PLACE\s*:/i.test(cell)) return `Place: ${place}`;
          if (/DATE\s*:/i.test(cell)) return `Date: ${today}`;
          if (/COUNSEL|ADVOCATE/i.test(cell)) return counselBlock;
          return cell;
        });
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          repeatedRows: [nextCells],
        });
      } else {
        let nextSignoff = node.text;
        const origTabMatch = node.text.match(/\t+/);
        const tabSep = origTabMatch ? origTabMatch[0] : '\t\t';
        const hasPlace = /PLACE\s*:/i.test(node.text);
        const hasDate = /DATE\s*:/i.test(node.text);
        const hasCounsel = /COUNSEL|ADVOCATE/i.test(node.text);
        const isParenAdvName = /^\([A-Za-z.\s]{3,60}\)$/.test(node.text.trim());
        const nextIsCounsel =
          nodeIdx + 1 < nodes.length && /COUNSEL\s+FOR|ADVOCATE\s+FOR/i.test(nodes[nodeIdx + 1].text);
        const prevWasParenAdv =
          nodeIdx > 0 && /^\([A-Za-z.\s]{3,60}\)$/.test(nodes[nodeIdx - 1].text.trim());

        if (isParenAdvName) {
          nextSignoff = `(${advUpper})`;
        } else if (hasPlace && hasCounsel) {
          nextSignoff = `Place: ${place}${tabSep}(${advUpper}) Counsel for the ${sideTitle}`;
        } else if (hasDate && hasCounsel) {
          nextSignoff = `Date: ${today}${tabSep}Counsel for the ${sideTitle}`;
        } else if (hasPlace && hasDate) {
          nextSignoff = `Place: ${place}\nDate: ${today}`;
        } else if (hasPlace) {
          nextSignoff = `Place: ${place}`;
        } else if (hasDate) {
          nextSignoff = `Date: ${today}`;
        } else if (hasCounsel) {
          nextSignoff = prevWasParenAdv
            ? `Counsel for the ${sideTitle}`
            : nextIsCounsel
              ? `(${advUpper})`
              : counselBlock;
        }
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: nextSignoff === node.text ? 'keep' : 'replace',
          originalText: node.text,
          newText: nextSignoff,
        });
      }
      continue;
    }

    // 14. Affidavit Deponent / Verification / Paragraphs
    if (node.role === 'affidavit_deponent') {
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: 'replace',
        originalText: node.text,
        newText: deponentIntro,
      });
      continue;
    }

    if (node.role === 'affidavit_verification') {
      const plannedVerif = verificationActionByNodeId.get(node.nodeId);
      if (plannedVerif?.action === 'delete') {
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'delete',
          originalText: node.text,
        });
      } else {
        const statementOnly = `I, ${(deponent.name || '[DEPONENT NAME]').trim()}, the above-named deponent do hereby verify that the contents of this affidavit are true and correct to my knowledge and record.`;
        const verifiedAtOnly = `Verified at ${place} on this ${today}.`;
        const fallbackText = isVerifiedDateLine(node.text)
          ? verifiedAtOnly
          : `${statementOnly}\n${verifiedAtOnly}`;
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          newText: plannedVerif?.newText ?? fallbackText,
        });
      }
      continue;
    }

    if (node.role === 'affidavit_para') {
      const standaloneParas =
        matter.draftingMode === 'standalone_affidavit'
          ? (matter.standaloneAffidavitConfig?.paragraphs || [])
              .map(stripLeadingListMarker)
              .filter(Boolean)
          : [];
      if (standaloneParas.length > 0) {
        if (affidavitParaNodes[0]?.nodeId === node.nodeId) {
          const surplusIds = affidavitParaNodes.slice(1).map((n) => n.nodeId);
          surplusIds.forEach((id) => consumedNodeIds.add(id));
          operations.push({
            id: `op-${node.nodeId}`,
            nodeId: node.nodeId,
            xmlPart: node.xmlPart,
            kind: node.kind,
            role: node.role,
            action: 'clone_repeat',
            originalText: node.text,
            repeatedItems: standaloneParas,
            surplusNodeIdsToDelete: surplusIds,
            numberingMode: detectNumberingMode(node, 'manual_number'),
          });
        }
      } else {
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'keep',
          originalText: node.text,
        });
      }
      continue;
    }

    if (node.role === 'affidavit_heading') {
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: 'keep',
        originalText: node.text,
      });
      continue;
    }

    // 15. Annexure / Index Table Rows (Grouped cleanly per table with header-aware column mapping)
    if (node.role === 'annexure_row') {
      const tblKey = node.nodeId.includes(':tbl:') ? node.nodeId.replace(/:r:\d+$/, '') : node.xmlPart;
      const tblGroup = annexureTablesMap.get(tblKey) || [node];
      if (tblGroup[0]?.nodeId === node.nodeId) {
        const surplusIds = tblGroup.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));

        const sameTableNodes = nodes.filter(
          (n) => n.kind === 'table_row' && n.nodeId.startsWith(`${tblKey}:`)
        );
        const firstAnxPos = sameTableNodes.findIndex((n) => n.nodeId === node.nodeId);
        const headerCells = firstAnxPos > 0 ? sameTableNodes[0]?.cells || [] : [];

        // If fixed Index rows precede annexures (e.g., 1. Index, 2. Petition, 3. Affidavit), continue S.No. from last kept row!
        let startingSNo = 1;
        if (firstAnxPos > 1) {
          const prevFixedRow = sameTableNodes[firstAnxPos - 1];
          const prevNumMatch = (prevFixedRow?.cells?.[0] || '').trim().match(/^(\d+)/);
          if (prevNumMatch) {
            startingSNo = Number(prevNumMatch[1]) + 1;
          }
        }

        const colCount = node.cells?.length || 4;
        const normalizeRowLength = (row: string[]): string[] => {
          const out = row.slice(0, colCount);
          while (out.length < colCount) out.push('');
          return out;
        };

        const mapRowByHeader = (anx: CaseMatter['annexures'][number], idx: number): string[] => {
          const sNoVal = node.cellHasNumPr?.[0] ? '' : `${startingSNo + idx}.`;
          const descVal = anx.description || 'Supporting Document';
          const dateVal = anx.date || '—';
          const rawLabel = (anx.label || `P/${idx + 1}`).trim();
          const labelVal = rawLabel.replace(/^ANNEXURE\s*[-:]?\s*/i, '').trim() || `P/${idx + 1}`;
          const origCopyVal = anx.isOriginal ? 'Original' : 'Copy';
          const pageVal = anx.pages || '—';

          if (headerCells.length > 0) {
            const hasAnnexCol = headerCells.some((c) =>
              /\b(?:ANNEXURES?|DOC\.?\s*NO|MARK|EXHIBIT)\b/i.test(c)
            );
            const mapped: string[] = [];
            for (let ci = 0; ci < colCount; ci++) {
              if (node.cellHasNumPr?.[ci]) {
                mapped.push('');
                continue;
              }
              const h = (headerCells[ci] || '').trim().toUpperCase();
              if (/^(?:S\.?\s*NO|SR\.?\s*NO|#)/.test(h)) {
                mapped.push(sNoVal);
              } else if (/\bDATE\b/.test(h)) {
                mapped.push(dateVal);
              } else if (/\b(?:ANNEXURES?|DOC\.?\s*NO|MARK|EXHIBIT)\b/.test(h)) {
                mapped.push(labelVal);
              } else if (/\b(?:ORIGINAL|COPY)\b/.test(h)) {
                mapped.push(origCopyVal);
              } else if (/\b(?:PAGE|PAGES|P\.?\s*NO)\b/.test(h)) {
                mapped.push(pageVal);
              } else if (/\b(?:PARTICULARS?|DESCRIPTION|DOCUMENT|DETAILS)\b/.test(h)) {
                mapped.push(hasAnnexCol ? descVal : `${descVal} (${labelVal})`);
              } else {
                mapped.push('');
              }
            }
            return normalizeRowLength(mapped);
          }

          if (colCount === 2) {
            return [node.cellHasNumPr?.[0] ? descVal : `${startingSNo + idx}. ${descVal}`, labelVal];
          }
          if (colCount === 3) {
            return [sNoVal, `${descVal} (${labelVal})`, pageVal];
          }
          if (colCount >= 5) {
            return normalizeRowLength([sNoVal, descVal, dateVal, labelVal, pageVal]);
          }
          return [sNoVal, descVal, labelVal, pageVal];
        };

        const emptyRowBase = (): string[] => {
          if (headerCells.length > 0) {
            const mapped = Array.from({ length: colCount }, (_, ci) => {
              if (node.cellHasNumPr?.[ci]) return '';
              const h = (headerCells[ci] || '').trim().toUpperCase();
              if (/^(?:S\.?\s*NO|SR\.?\s*NO|#)/.test(h)) return `${startingSNo}.`;
              if (/\b(?:PARTICULARS?|DESCRIPTION|DOCUMENT|DETAILS)\b/.test(h)) return 'No Annexures Listed';
              return '—';
            });
            return normalizeRowLength(mapped);
          }
          if (colCount === 2) return ['No Annexures Listed', '—'];
          if (colCount === 3) return [node.cellHasNumPr?.[0] ? '' : `${startingSNo}.`, 'No Annexures Listed', '—'];
          return normalizeRowLength([
            node.cellHasNumPr?.[0] ? '' : `${startingSNo}.`,
            'No Annexures Listed',
            '—',
            '—',
          ]);
        };

        const rows: string[][] =
          matter.annexures.length > 0 ? matter.annexures.map(mapRowByHeader) : [emptyRowBase()];

        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'clone_repeat',
          originalText: node.text,
          repeatedRows: rows,
          surplusNodeIdsToDelete: surplusIds,
        });
      }
      continue;
    }

    operations.push({
      id: `op-${node.nodeId}`,
      nodeId: node.nodeId,
      xmlPart: node.xmlPart,
      kind: node.kind,
      role: node.role,
      action: 'keep',
      originalText: node.text,
    });
  }

  return {
    templateId: template.id,
    templateName: template.name,
    archiveFormat,
    matterId: matter.id,
    generatedAt: new Date().toISOString(),
    fittedWithAI: Boolean(overrides?.fittedWithAI),
    operations,
  };
}

export async function fitClonePlanWithAI(
  template: MasterTemplate,
  matter: CaseMatter,
  settings: SecuritySettings,
  redact: boolean,
  baseContent?: {
    factsText?: string;
    groundsText?: string;
    interimReliefText?: string;
    prayerText?: string;
  }
): Promise<TemplateClonePlan> {
  const redaction = redact ? redactMatterForCloudAI(matter) : null;
  const effectiveFacts =
    baseContent?.factsText ?? (redaction ? redaction.redactedPayload.facts : matter.facts);
  const effectiveGrounds =
    baseContent?.groundsText ?? (redaction ? redaction.redactedPayload.grounds : matter.grounds);
  const effectivePrayer =
    baseContent?.prayerText ?? (redaction ? redaction.redactedPayload.prayer : matter.prayer);
  const effectiveInterim = baseContent?.interimReliefText ?? matter.interimRelief ?? '';

  const nodes = template.blueprint?.nodes || [];
  const sampleFact = nodes.find((n) => n.role === 'fact_paragraph')?.text || '';
  const sampleGround = nodes.find((n) => n.role === 'ground_paragraph')?.text || '';
  const samplePrayer = nodes.find((n) => n.role === 'prayer')?.text || '';

  const resp = await fetch('/api/template/fit-content', {
    method: 'POST',
    credentials: 'include',
    headers: buildAiRequestHeaders(),
    body: JSON.stringify({
      court: matter.court,
      proceedingName: matter.proceedingName,
      language: matter.language,
      statutoryRegime: matter.statutoryRegime,
      statutoryProvisions: matter.statutoryProvisions,
      factItems: splitCleanParagraphs(effectiveFacts).map(stripLeadingListMarker),
      groundItems: splitCleanParagraphs(effectiveGrounds).map(stripLeadingListMarker),
      interimText: effectiveInterim,
      prayerText: effectivePrayer,
      templateFactSample: sampleFact,
      templateGroundSample: sampleGround,
      templatePrayerSample: samplePrayer,
    }),
  });

  const json = await resp.json();
  if (!resp.ok) {
    throw new Error(json.error || 'AI template content fitting failed.');
  }

  const restoreStr = (s: string) =>
    redaction
      ? restoreRedactedDraft(
          {
            causeTitle: '',
            synopsisAndDates: '',
            factsSection: s,
            groundsSection: '',
            prayerSection: '',
            verificationAndAffidavit: '',
          },
          redaction.tokenMap
        ).factsSection
      : s;

  const fittedFacts = Array.isArray(json.fitted?.fittedFacts)
    ? (json.fitted.fittedFacts as string[]).map((item) => stripLeadingListMarker(restoreStr(item)))
    : undefined;
  const fittedGrounds = Array.isArray(json.fitted?.fittedGrounds)
    ? (json.fitted.fittedGrounds as string[]).map((item) => stripLeadingListMarker(restoreStr(item)))
    : undefined;
  const fittedInterimRelief =
    typeof json.fitted?.fittedInterimRelief === 'string'
      ? restoreStr(json.fitted.fittedInterimRelief)
      : undefined;
  const fittedPrayer =
    typeof json.fitted?.fittedPrayer === 'string'
      ? stripLeadingListMarker(restoreStr(json.fitted.fittedPrayer))
      : undefined;

  const extractDatesAndNumbers = (text: string): string[] => {
    const matches =
      text.match(/\b(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\d+\/\d{4}|Section\s+\d+[A-Za-z-]*|Article\s+\d+)\b/gi) ||
      [];
    return Array.from(new Set(matches.map((m) => m.trim())));
  };

  const buildFitComparison = (
    origFacts: string[],
    newFacts: string[] | undefined,
    origGrounds: string[],
    newGrounds: string[] | undefined,
    origInterim: string,
    newInterim: string | undefined,
    origPrayer: string,
    newPrayer: string | undefined
  ): AIFitComparisonReport => {
    const diffs: AIFitChangeItem[] = [];
    const materialWarnings: string[] = [];
    const tokens = redaction?.tokenMap.map((t) => t.token) || [];
    const combinedOutput = [
      ...(newFacts || []),
      ...(newGrounds || []),
      newInterim || '',
      newPrayer || '',
    ].join('\n');

    const preservedRedactionTokens = tokens.filter((tk) => combinedOutput.includes(tk));
    const missingRedactionTokens = tokens.filter((tk) => !combinedOutput.includes(tk));
    if (missingRedactionTokens.length > 0) {
      materialWarnings.push(
        `Redaction token(s) absent from AI output (restored via fallback check): ${missingRedactionTokens.slice(0, 4).join(', ')}`
      );
    }

    const inspectDiff = (
      section: AIFitChangeItem['section'],
      label: string,
      beforeText: string,
      afterText: string
    ) => {
      if (!beforeText.trim() && !afterText.trim()) return;
      if (beforeText.trim() === afterText.trim()) return;
      const warnings: string[] = [];
      const beforeMarkers = extractDatesAndNumbers(beforeText);
      const dropped = beforeMarkers.filter((m) => !afterText.toLowerCase().includes(m.toLowerCase()));
      if (dropped.length > 0) {
        warnings.push(`Date/number/section altered or omitted: ${dropped.join(', ')}`);
      }
      if (warnings.length > 0) {
        materialWarnings.push(`${label}: ${warnings.join('; ')}`);
      }
      diffs.push({ section, label, beforeText, afterText, warnings });
    };

    if (newFacts && newFacts.length !== origFacts.length) {
      materialWarnings.push(`Fact paragraph count changed from ${origFacts.length} to ${newFacts.length}.`);
    }
    origFacts.forEach((f, idx) => {
      if (newFacts?.[idx] !== undefined) inspectDiff('facts', `Fact #${idx + 1}`, f, newFacts[idx]);
    });

    if (newGrounds && newGrounds.length !== origGrounds.length) {
      materialWarnings.push(`Ground count changed from ${origGrounds.length} to ${newGrounds.length}.`);
    }
    origGrounds.forEach((g, idx) => {
      if (newGrounds?.[idx] !== undefined) inspectDiff('grounds', `Ground #${idx + 1}`, g, newGrounds[idx]);
    });

    if (newInterim !== undefined) inspectDiff('interim', 'Interim Relief', origInterim, newInterim);
    if (newPrayer !== undefined) inspectDiff('prayer', 'Prayer', origPrayer, newPrayer);

    return {
      generatedAt: new Date().toISOString(),
      mode: 'ai_fit',
      changedCount: diffs.length,
      preservedRedactionTokens,
      missingRedactionTokens,
      materialWarnings,
      diffs,
    };
  };

  const origFactsList = splitCleanParagraphs(matter.facts).map(stripLeadingListMarker);
  const origGroundsList = splitCleanParagraphs(matter.grounds).map(stripLeadingListMarker);
  const plan = buildTemplateClonePlan(template, matter, settings, {
    briefText: matter.briefOfCase,
    fittedFacts,
    fittedGrounds,
    fittedInterimRelief,
    fittedPrayer,
    fittedWithAI: true,
  });

  return {
    ...plan,
    aiComparison: buildFitComparison(
      origFactsList,
      fittedFacts,
      origGroundsList,
      fittedGrounds,
      baseContent?.interimReliefText ?? matter.interimRelief ?? '',
      fittedInterimRelief,
      baseContent?.prayerText ?? matter.prayer ?? '',
      fittedPrayer
    ),
  };
}

export async function generateBriefOfCaseWithAI(
  matter: CaseMatter,
  redact: boolean
): Promise<{
  briefOfCase: string;
  keyHighlights: string[];
  missingInfoNote: string;
}> {
  const redaction = redact ? redactMatterForCloudAI(matter) : null;
  const payload = redaction
    ? {
        court: matter.court,
        proceedingName: matter.proceedingName,
        language: matter.language,
        statutoryRegime: matter.statutoryRegime,
        statutoryProvisions: matter.statutoryProvisions,
        policeStationCrimeNo: redaction.redactedPayload.policeStationCrimeNo,
        applicantDetails: redaction.redactedPayload.applicantDetails,
        respondentDetails: redaction.redactedPayload.respondentDetails,
        relevantDates: redaction.redactedPayload.relevantDates,
        briefOfCase: redaction.redactedPayload.briefOfCase || '',
        facts: redaction.redactedPayload.facts,
        grounds: redaction.redactedPayload.grounds,
        prayer: redaction.redactedPayload.prayer,
        advocateInstructions: matter.advocateInstructions,
      }
    : {
        court: matter.court,
        proceedingName: matter.proceedingName,
        language: matter.language,
        statutoryRegime: matter.statutoryRegime,
        statutoryProvisions: matter.statutoryProvisions,
        policeStationCrimeNo: matter.policeStationCrimeNo,
        applicantDetails: matter.applicantDetails,
        respondentDetails: matter.respondentDetails,
        relevantDates: matter.relevantDates,
        briefOfCase: matter.briefOfCase || '',
        facts: matter.facts,
        grounds: matter.grounds,
        prayer: matter.prayer,
        advocateInstructions: matter.advocateInstructions,
      };

  const resp = await fetch('/api/ai/brief', {
    method: 'POST',
    credentials: 'include',
    headers: buildAiRequestHeaders(),
    body: JSON.stringify(payload),
  });
  const json = await resp.json();
  if (!resp.ok) {
    throw new Error(json.error || 'AI Brief of the Case generation failed.');
  }

  const restoreOne = (s: string) =>
    redaction ? restoreStringsWithTokenMap([s], redaction.tokenMap)[0] : s;

  return {
    briefOfCase: restoreOne(String(json.briefOfCase || '')).trim(),
    keyHighlights: Array.isArray(json.keyHighlights)
      ? restoreStringsWithTokenMap(
          json.keyHighlights.map((h: unknown) => String(h || '')),
          redaction?.tokenMap || []
        )
      : [],
    missingInfoNote: String(json.missingInfoNote || ''),
  };
}

export async function buildAISelectiveClonePlan(
  template: MasterTemplate,
  matter: CaseMatter,
  settings: SecuritySettings,
  redact: boolean,
  overrides?: {
    briefText?: string;
    factsText?: string;
    groundsText?: string;
    interimReliefText?: string;
    prayerText?: string;
  }
): Promise<TemplateClonePlan> {
  const baselinePlan = buildTemplateClonePlan(template, matter, settings, overrides);
  const nodes = template.blueprint?.nodes || [];
  if (nodes.length === 0) return baselinePlan;

  const redaction = redact ? redactMatterForCloudAI(matter) : null;
  const sortedTokens = redaction
    ? [...redaction.tokenMap].sort((a, b) => b.original.length - a.original.length)
    : [];

  const maskString = (input: string): string => {
    if (!sortedTokens.length || !input) return input;
    let out = input;
    for (const entry of sortedTokens) {
      const escaped = entry.original.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp(escaped, 'gi'), entry.token);
    }
    return out;
  };
  const restoreString = (input: string): string =>
    redaction ? restoreStringsWithTokenMap([input], redaction.tokenMap)[0] : input;

  const { petitioners, respondents } = getNormalizedParties(matter);
  const sideLabels = inferSideLabels(matter);
  const stdPet = buildStandardPartySideSummary(
    petitioners,
    sideLabels.petitionerSingular,
    sideLabels.petitionerPlural
  );
  const stdResp = buildStandardPartySideSummary(
    respondents,
    sideLabels.respondentSingular,
    sideLabels.respondentPlural
  );
  const elaboratePetitioners = petitioners.map((p, idx) =>
    maskString(formatElaboratePartyLine(p, idx))
  );
  const elaborateRespondents = respondents.map((r, idx) =>
    maskString(formatElaboratePartyLine(r, idx))
  );
  const chronologyEvents = getNormalizedChronologyEvents(matter);
  const includeChronology =
    (matter.draftingMode || 'new_case') === 'new_case' && Boolean(matter.includeChronology);

  const briefRaw = (overrides?.briefText ?? matter.briefOfCase ?? '').trim();
  const includeBriefOfCase = Boolean(matter.includeBriefOfCase) && briefRaw.length > 0;
  const deponent = resolveDeponentMember(matter);
  const place = resolvePlaceName(matter, settings);
  const today = new Date().toLocaleDateString('en-IN', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
  const deponentIntro = `I, ${(deponent.name || '[DEPONENT NAME]').trim()}, ${
    deponent.relationName?.trim()
      ? `${deponent.relationType || 'S/o'} ${deponent.relationName.trim()}, `
      : ''
  }${deponent.age?.trim() ? `aged about ${deponent.age.trim()} years, ` : ''}${
    deponent.occupation?.trim() ? `Occupation: ${deponent.occupation.trim()}, ` : ''
  }${deponent.address?.trim() ? `R/o ${deponent.address.trim()}` : 'R/o [Address]'}, do hereby solemnly affirm and state on oath as under:-`;
  const deponentVerification = `I, ${(deponent.name || '[DEPONENT NAME]').trim()}, the above-named deponent do hereby verify that the contents of this affidavit are true and correct to my knowledge and record.\nVerified at ${place} on this ${today}.`;

  const resp = await fetch('/api/template/ai-selective-plan', {
    method: 'POST',
    credentials: 'include',
    headers: buildAiRequestHeaders(),
    body: JSON.stringify({
      court: matter.court,
      proceedingName: matter.proceedingName,
      language: matter.language,
      statutoryRegime: matter.statutoryRegime,
      statutoryProvisions: matter.statutoryProvisions,
      caseNumber: maskString(matter.caseNumber),
      policeStationCrimeNo: maskString(matter.policeStationCrimeNo),
      standardPetitionerLine: maskString(`${stdPet.nameLine}\t\t${stdPet.roleLine}`),
      standardRespondentLine: maskString(`${stdResp.nameLine}\t\t${stdResp.roleLine}`),
      elaboratePetitioners,
      elaborateRespondents,
      includeChronology,
      chronologyRows: chronologyEvents.map((ev) => ({
        date: ev.date,
        particulars: maskString(ev.particulars),
      })),
      includeBriefOfCase,
      briefOfCase: maskString(briefRaw),
      factItems: splitCleanParagraphs(maskString(overrides?.factsText ?? matter.facts)).map(
        stripLeadingListMarker
      ),
      groundItems: splitCleanParagraphs(maskString(overrides?.groundsText ?? matter.grounds)).map(
        stripLeadingListMarker
      ),
      interimRelief: maskString(overrides?.interimReliefText ?? matter.interimRelief ?? ''),
      prayer: maskString(overrides?.prayerText ?? matter.prayer ?? ''),
      annexures: matter.annexures.map((a) => ({
        label: a.label,
        description: maskString(a.description || ''),
        date: a.date || '—',
        pages: a.pages || '—',
      })),
      place,
      todayDate: today,
      advocateName: settings.advocateName,
      deponentIntro: maskString(deponentIntro),
      deponentVerification: maskString(deponentVerification),
      templateNodes: nodes.map((n) => ({
        nodeId: n.nodeId,
        kind: n.kind,
        role: n.role,
        category: n.category || inferSlotCategory(n.role, n.lockMode),
        lockMode: n.lockMode,
        isListItem: Boolean(n.isListItem),
        text: n.text.slice(0, 600),
        cells: n.cells,
      })),
    }),
  });

  const json = await resp.json();
  if (!resp.ok) {
    throw new Error(json.error || 'AI selective template content picker failed.');
  }

  type AIDecision = {
    nodeId: string;
    action: 'keep' | 'replace' | 'clone_repeat' | 'delete';
    newText?: string;
    repeatedItems?: string[];
    repeatedRows?: string[][];
    surplusNodeIdsToDelete?: string[];
  };

  const rawDecisions = Array.isArray(json.decisions) ? (json.decisions as AIDecision[]) : [];
  if (rawDecisions.length === 0) return baselinePlan;

  const nodeById = new Map<string, TemplateBlueprintNode>(nodes.map((n) => [n.nodeId, n]));
  const getTblKey = (n: TemplateBlueprintNode) =>
    n.kind === 'table_row' && n.nodeId.includes(':tbl:')
      ? n.nodeId.replace(/:r:\d+$/, '')
      : `${n.xmlPart}:para`;
  const isNodeConstantVerbatim = (n?: TemplateBlueprintNode): boolean =>
    Boolean(
      n &&
        (n.lockMode === 'keep_verbatim' ||
          n.role === 'keep_verbatim' ||
          ((n.category || inferSlotCategory(n.role, n.lockMode)) === 'constant' &&
            n.role !== 'brief_heading' &&
            n.role !== 'chronology_heading'))
    );

  // Validate AI decisions strictly BEFORE accepting surplus deletions or overrides
  const validatedDecisionByNodeId = new Map<string, AIDecision>();
  const aiSurplusCoveredIds = new Set<string>();
  const guardWarnings: string[] = [];

  for (const d of rawDecisions) {
    const tplNode = nodeById.get(d.nodeId);
    if (!tplNode) continue;
    if (isNodeConstantVerbatim(tplNode)) {
      guardWarnings.push(`Ignored invalid AI edit targeting constant/verbatim slot (${tplNode.nodeId}).`);
      continue;
    }
    if (
      d.action === 'delete' &&
      (tplNode.kind === 'heading' ||
        tplNode.role === 'facts_heading' ||
        tplNode.role === 'grounds_heading' ||
        tplNode.role === 'affidavit_heading')
    ) {
      guardWarnings.push(`Blocked AI deletion of structural heading (${tplNode.nodeId}).`);
      continue;
    }
    if (d.action === 'replace' && tplNode.kind === 'table_row') {
      const expectedCols = tplNode.cells?.length || 0;
      if (
        !Array.isArray(d.repeatedRows) ||
        d.repeatedRows.length === 0 ||
        (expectedCols > 0 && d.repeatedRows[0].length !== expectedCols)
      ) {
        guardWarnings.push(`Blocked AI table_row replace with invalid/mismatched cells (${tplNode.nodeId}).`);
        continue;
      }
    }
    if (d.action === 'clone_repeat' && tplNode.kind === 'table_row') {
      const expectedCols = tplNode.cells?.length || 0;
      if (
        !Array.isArray(d.repeatedRows) ||
        (expectedCols > 0 && d.repeatedRows.some((r) => !Array.isArray(r) || r.length !== expectedCols))
      ) {
        guardWarnings.push(`Blocked AI table_row clone_repeat with mismatched column count (${tplNode.nodeId}).`);
        continue;
      }
    }

    let validSurplus: string[] | undefined;
    if (d.action === 'clone_repeat' && Array.isArray(d.surplusNodeIdsToDelete)) {
      const parentTblKey = getTblKey(tplNode);
      validSurplus = [];
      for (const sid of d.surplusNodeIdsToDelete) {
        if (sid === d.nodeId) continue;
        const sNode = nodeById.get(sid);
        if (!sNode || isNodeConstantVerbatim(sNode)) continue;
        if (sNode.role !== tplNode.role) continue;
        if (tplNode.kind === 'table_row' && getTblKey(sNode) !== parentTblKey) continue;
        validSurplus.push(sid);
        aiSurplusCoveredIds.add(sid);
      }
    }

    validatedDecisionByNodeId.set(d.nodeId, {
      ...d,
      surplusNodeIdsToDelete: validSurplus,
    });
  }

  const nextOps: CloneEditOperation[] = [];
  for (const baseOp of baselinePlan.operations) {
    // Preserve synthetic insert_before operations (e.g. opted-in Brief of the Case when template lacks a slot)
    if (baseOp.action === 'insert_before') {
      nextOps.push(baseOp);
      continue;
    }

    const tplNode = nodeById.get(baseOp.nodeId);

    // Keep disabled optional deletions enforced cleanly regardless of AI decision
    if (!includeChronology && (baseOp.role === 'chronology_heading' || baseOp.role === 'chronology_row')) {
      nextOps.push(baseOp);
      continue;
    }
    if (!includeBriefOfCase && (baseOp.role === 'brief_heading' || baseOp.role === 'brief_of_case')) {
      nextOps.push(baseOp);
      continue;
    }
    if (isNodeConstantVerbatim(tplNode)) {
      nextOps.push(baseOp);
      continue;
    }

    const aiDec = validatedDecisionByNodeId.get(baseOp.nodeId);
    if (aiSurplusCoveredIds.has(baseOp.nodeId) && aiDec?.action !== 'clone_repeat') {
      continue;
    }

    if (!aiDec) {
      nextOps.push(baseOp);
      continue;
    }

    if (aiDec.action === 'keep') {
      nextOps.push({
        ...baseOp,
        action: 'keep',
        newText: undefined,
        repeatedItems: undefined,
        repeatedRows: undefined,
        surplusNodeIdsToDelete: undefined,
      });
    } else if (aiDec.action === 'delete') {
      nextOps.push({
        ...baseOp,
        action: 'delete',
        newText: undefined,
        repeatedItems: undefined,
        repeatedRows: undefined,
        surplusNodeIdsToDelete: undefined,
      });
    } else if (aiDec.action === 'replace') {
      const nextNewText =
        typeof aiDec.newText === 'string' ? restoreString(aiDec.newText) : baseOp.newText;
      const nextRows = Array.isArray(aiDec.repeatedRows)
        ? aiDec.repeatedRows.map((row) => row.map((cell) => restoreString(String(cell || ''))))
        : baseOp.repeatedRows;
      nextOps.push({
        ...baseOp,
        action: 'replace',
        newText: nextNewText,
        repeatedRows: nextRows,
        repeatedItems: undefined,
        surplusNodeIdsToDelete: undefined,
      });
    } else if (aiDec.action === 'clone_repeat') {
      const nextItems = Array.isArray(aiDec.repeatedItems)
        ? aiDec.repeatedItems.map((it) => restoreString(String(it || '')))
        : baseOp.repeatedItems;
      const nextRows = Array.isArray(aiDec.repeatedRows)
        ? aiDec.repeatedRows.map((row) => row.map((cell) => restoreString(String(cell || ''))))
        : baseOp.repeatedRows;
      const nextSurplus =
        aiDec.surplusNodeIdsToDelete !== undefined
          ? aiDec.surplusNodeIdsToDelete
          : baseOp.surplusNodeIdsToDelete;
      nextOps.push({
        ...baseOp,
        action: 'clone_repeat',
        newText: undefined,
        repeatedItems: nextItems,
        repeatedRows: nextRows,
        surplusNodeIdsToDelete: nextSurplus,
      });
    }
  }

  // Post-merge verification deduplication: guarantee each affidavit verification group emits
  // the verification statement and "Verified at..." date line at most ONCE (never repeated twice).
  {
    const verGroups = computeVerificationGroups(nodes);
    const nextOpIndexByNodeId = new Map<string, number>();
    nextOps.forEach((op, i) => nextOpIndexByNodeId.set(op.nodeId, i));

    for (const grp of verGroups) {
      let seenStatement = false;
      let seenVerifiedAt = false;
      for (const nid of grp.nodeIds) {
        const opIdx = nextOpIndexByNodeId.get(nid);
        if (opIdx === undefined) continue;
        const op = nextOps[opIdx];
        if (op.action === 'delete' || op.kind === 'table_row' || op.action === 'clone_repeat') {
          continue;
        }
        const rawText =
          (op.action === 'replace' && op.newText !== undefined ? op.newText : op.originalText) || '';
        const lines = rawText.split('\n');
        const keptLines: string[] = [];
        const startedWithStatement = seenStatement;

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed) continue;
          const isStmtLine =
            /\b(?:do\s+hereby\s+(?:declare\s+and\s+)?verify|hereby\s+verify\b|above[\s-]+named\s+deponent\b.*\bverify)\b/i.test(
              trimmed
            );
          const isVerDate = isVerifiedDateLine(trimmed);
          if (isStmtLine) {
            if (seenStatement) continue;
            seenStatement = true;
            keptLines.push(trimmed);
          } else if (isVerDate) {
            if (seenVerifiedAt) continue;
            seenVerifiedAt = true;
            keptLines.push(trimmed);
          } else if (!startedWithStatement) {
            seenStatement = true;
            keptLines.push(trimmed);
          }
        }

        if (keptLines.length === 0) {
          nextOps[opIdx] = {
            ...op,
            action: 'delete',
            newText: undefined,
            repeatedItems: undefined,
            repeatedRows: undefined,
            surplusNodeIdsToDelete: undefined,
          };
        } else {
          const filtered = keptLines.join('\n');
          if (filtered !== rawText) {
            nextOps[opIdx] = {
              ...op,
              action: 'replace',
              newText: filtered,
              repeatedItems: undefined,
              surplusNodeIdsToDelete: undefined,
            };
          }
        }
      }
    }
  }

  // Post-merge invariant check: ensure all non-chronology keep_verbatim nodes preserved in original order
  // and every table_row op still has valid matching column structure.
  const expectedVerbatimIds = baselinePlan.operations
    .filter((op) => {
      const n = nodeById.get(op.nodeId);
      return op.action === 'keep' && isNodeConstantVerbatim(n);
    })
    .map((op) => op.nodeId);
  const actualKeptIds = nextOps
    .filter((op) => {
      const n = nodeById.get(op.nodeId);
      return op.action === 'keep' && isNodeConstantVerbatim(n);
    })
    .map((op) => op.nodeId);

  const verbatimOrderIntact =
    expectedVerbatimIds.length === actualKeptIds.length &&
    expectedVerbatimIds.every((id, idx) => actualKeptIds[idx] === id);

  const tableRowsIntact = nextOps.every((op) => {
    if (op.kind !== 'table_row' || op.action === 'keep' || op.action === 'delete') return true;
    const n = nodeById.get(op.nodeId);
    const expectedCols = n?.cells?.length || 0;
    if (!op.repeatedRows || op.repeatedRows.length === 0) return false;
    return expectedCols === 0 || op.repeatedRows.every((r) => r.length === expectedCols);
  });

  const diffs: AIFitChangeItem[] = [];
  const materialWarnings: string[] = [...guardWarnings];
  const baselineById = new Map(baselinePlan.operations.map((o) => [o.nodeId, o]));
  const combinedAiOut = nextOps
    .map((o) => o.newText || o.repeatedItems?.join('\n') || o.repeatedRows?.flat().join(' ') || '')
    .join('\n');
  const allTokens = redaction?.tokenMap.map((t) => t.token) || [];
  const preservedRedactionTokens = allTokens.filter((tk) => combinedAiOut.includes(tk));
  const missingRedactionTokens: string[] = [];

  for (const op of nextOps) {
    const baseOp = baselineById.get(op.nodeId);
    if (!baseOp) continue;
    const beforeTxt =
      baseOp.newText ||
      baseOp.repeatedItems?.join('\n') ||
      baseOp.repeatedRows?.map((r) => r.join(' | ')).join('\n') ||
      baseOp.originalText;
    const afterTxt =
      op.newText ||
      op.repeatedItems?.join('\n') ||
      op.repeatedRows?.map((r) => r.join(' | ')).join('\n') ||
      (op.action === 'delete' ? '[DELETED]' : op.originalText);

    if (beforeTxt.trim() !== afterTxt.trim() || op.action !== baseOp.action) {
      const section: AIFitChangeItem['section'] =
        op.role === 'fact_paragraph'
          ? 'facts'
          : op.role === 'ground_paragraph'
            ? 'grounds'
            : op.role === 'brief_of_case'
              ? 'brief'
              : op.role === 'interim_relief'
                ? 'interim'
                : op.role === 'prayer'
                  ? 'prayer'
                  : op.role.includes('petitioner') || op.role.includes('respondent')
                    ? 'parties'
                    : 'other';
      diffs.push({
        section,
        label: `${op.role} (${op.action})`,
        beforeText: beforeTxt.slice(0, 320),
        afterText: afterTxt.slice(0, 320),
        warnings: [],
      });
    }
  }

  if (!verbatimOrderIntact || !tableRowsIntact) {
    materialWarnings.push(
      'AI selective plan violated verbatim-order or table-column invariants; automatically reverted to deterministic clone plan.'
    );
    return {
      ...baselinePlan,
      fittedWithAI: false,
      aiComparison: {
        generatedAt: new Date().toISOString(),
        mode: 'ai_selective_plan',
        changedCount: 0,
        preservedRedactionTokens,
        missingRedactionTokens,
        materialWarnings,
        diffs: [],
      },
    };
  }

  const aiComparison: AIFitComparisonReport = {
    generatedAt: new Date().toISOString(),
    mode: 'ai_selective_plan',
    changedCount: diffs.length,
    preservedRedactionTokens,
    missingRedactionTokens,
    materialWarnings,
    diffs,
  };

  return {
    ...baselinePlan,
    fittedWithAI: true,
    aiComparison,
    operations: nextOps,
  };
}

export async function exportClonedTemplateFromServer(
  template: MasterTemplate,
  plan: TemplateClonePlan
): Promise<{
  bytes: Uint8Array;
  archiveFormat: TemplateArchiveFormat;
  mimeType: string;
  stats: {
    replacedCount: number;
    repeatedEmittedCount: number;
    deletedCount: number;
  };
  integrity?: {
    valid: boolean;
    issues: string[];
    bookmarkCleanupCount: number;
  };
}> {
  if (!template.docxBinaryBase64) {
    throw new Error('Selected template does not have an uploaded .docx/.odt binary archive.');
  }

  const resp = await fetch('/api/template/clone-export', {
    method: 'POST',
    credentials: 'include',
    headers: buildAiRequestHeaders(),
    body: JSON.stringify({
      archiveBase64: template.docxBinaryBase64,
      fileName: template.fileName,
      operations: plan.operations,
    }),
  });

  const json = await resp.json();
  if (!resp.ok) {
    throw new Error(json.error || 'Template cloning failed on backend.');
  }

  return {
    bytes: base64ToUint8Array(json.clonedBase64),
    archiveFormat: json.archiveFormat,
    mimeType: json.mimeType,
    stats: json.stats,
    integrity: json.integrity,
  };
}

function escapeHtmlSafe(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function buildOdtInlineStylesMap(doc: Document): Map<string, { bold?: boolean; italic?: boolean; underline?: boolean; align?: string }> {
  const map = new Map<string, { bold?: boolean; italic?: boolean; underline?: boolean; align?: string }>();
  const styleEls = Array.from(doc.getElementsByTagName('*')).filter(
    (el) => el.localName === 'style' && el.getAttribute('style:name')
  );
  for (const st of styleEls) {
    const name = st.getAttribute('style:name') || '';
    const info: { bold?: boolean; italic?: boolean; underline?: boolean; align?: string } = {};
    for (const child of Array.from(st.children)) {
      if (child.localName === 'text-properties') {
        if (child.getAttribute('fo:font-weight') === 'bold') info.bold = true;
        if (child.getAttribute('fo:font-style') === 'italic') info.italic = true;
        const ul = child.getAttribute('style:text-underline-style');
        if (ul && ul !== 'none') info.underline = true;
      }
      if (child.localName === 'paragraph-properties') {
        const align = child.getAttribute('fo:text-align');
        if (align) info.align = align === 'end' ? 'right' : align === 'start' ? 'left' : align;
      }
    }
    map.set(name, info);
  }
  return map;
}

function renderOdtInlineNode(
  el: Element,
  styleMap: Map<string, { bold?: boolean; italic?: boolean; underline?: boolean; align?: string }>
): string {
  let out = '';
  for (const child of Array.from(el.childNodes)) {
    if (child.nodeType === 3) {
      out += escapeHtmlSafe(child.textContent || '');
      continue;
    }
    if (child.nodeType !== 1) continue;
    const cEl = child as Element;
    if (cEl.localName === 's') {
      const count = Number(cEl.getAttribute('text:c') || '1');
      out += '&nbsp;'.repeat(Math.min(12, Math.max(1, count)));
    } else if (cEl.localName === 'tab') {
      out += '&emsp;&emsp;';
    } else if (cEl.localName === 'line-break') {
      out += '<br />';
    } else if (cEl.localName === 'span') {
      const stName = cEl.getAttribute('text:style-name') || '';
      const st = styleMap.get(stName);
      let inner = renderOdtInlineNode(cEl, styleMap);
      if (st?.bold) inner = `<strong>${inner}</strong>`;
      if (st?.italic) inner = `<em>${inner}</em>`;
      if (st?.underline) inner = `<u>${inner}</u>`;
      out += inner;
    } else {
      out += renderOdtInlineNode(cEl, styleMap);
    }
  }
  return out;
}

export async function renderClonedArchivePreviewHtml(
  bytes: Uint8Array,
  fileName: string
): Promise<string> {
  const isOdt = fileName.toLowerCase().endsWith('.odt');

  if (!isOdt) {
    const arrayBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const result = await mammoth.convertToHtml({ arrayBuffer });
    const cleanHtml = (result.value || '').replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '');
    return `<div class="cloned-archive-preview space-y-2">${cleanHtml}</div>`;
  }

  const zip = await JSZip.loadAsync(bytes);
  const contentXml = await zip.file('content.xml')?.async('string');
  if (!contentXml) {
    return '<p>[Unable to extract ODT content.xml for preview]</p>';
  }
  const stylesXml = (await zip.file('styles.xml')?.async('string')) || '';
  const parser = new DOMParser();
  const contentDoc = parser.parseFromString(contentXml, 'application/xml');
  const styleMap = buildOdtInlineStylesMap(contentDoc);
  if (stylesXml) {
    const stylesDoc = parser.parseFromString(stylesXml, 'application/xml');
    for (const [k, v] of buildOdtInlineStylesMap(stylesDoc).entries()) {
      if (!styleMap.has(k)) styleMap.set(k, v);
    }
  }

  const textBody = Array.from(contentDoc.getElementsByTagName('*')).find(
    (el) => el.localName === 'text'
  );
  if (!textBody) return '<p>[Empty ODT document]</p>';

  const renderBlock = (el: Element): string => {
    if (el.localName === 'h' || el.localName === 'p') {
      const stName = el.getAttribute('text:style-name') || '';
      const st = styleMap.get(stName);
      const inner = renderOdtInlineNode(el, styleMap) || '&nbsp;';
      const alignStyle = st?.align ? ` style="text-align:${escapeHtmlSafe(st.align)};"` : '';
      const tag = el.localName === 'h' ? 'h3' : 'p';
      let wrapped = inner;
      if (st?.bold) wrapped = `<strong>${wrapped}</strong>`;
      if (st?.italic) wrapped = `<em>${wrapped}</em>`;
      if (st?.underline) wrapped = `<u>${wrapped}</u>`;
      return `<${tag}${alignStyle}>${wrapped}</${tag}>`;
    }
    if (el.localName === 'list') {
      const items = Array.from(el.children)
        .filter((c) => c.localName === 'list-item')
        .map((li) => `<li>${Array.from(li.children).map(renderBlock).join('')}</li>`)
        .join('');
      return `<ol>${items}</ol>`;
    }
    if (el.localName === 'table') {
      const rows = Array.from(el.getElementsByTagName('*'))
        .filter((c) => c.localName === 'table-row' && c.parentElement === el)
        .map((tr) => {
          const cells = Array.from(tr.children)
            .filter((c) => c.localName === 'table-cell')
            .map((td) => `<td>${Array.from(td.children).map(renderBlock).join('')}</td>`)
            .join('');
          return `<tr>${cells}</tr>`;
        })
        .join('');
      return `<table style="width:100%;border-collapse:collapse;"><tbody>${rows}</tbody></table>`;
    }
    if (el.localName === 'section') {
      return Array.from(el.children).map(renderBlock).join('');
    }
    return '';
  };

  const blocks = Array.from(textBody.children).map(renderBlock).join('\n');
  return `<div class="cloned-archive-preview space-y-2">${blocks}</div>`;
}

