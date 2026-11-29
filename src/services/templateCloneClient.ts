import mammoth from 'mammoth';
import JSZip from 'jszip';
import {
  CaseMatter,
  CloneEditOperation,
  MasterTemplate,
  PartyMember,
  SecuritySettings,
  TemplateArchiveFormat,
  TemplateBlueprint,
  TemplateBlueprintNode,
  TemplateClonePlan,
} from '../types/legal';
import { getNormalizedChronologyEvents, getNormalizedParties, inferSideLabels } from './courtCompiler';
import { base64ToUint8Array } from './documentEngine';
import { redactMatterForCloudAI, restoreRedactedDraft } from './redaction';

function splitCleanParagraphs(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function stripLeadingListMarker(text: string): string {
  return text
    .trim()
    .replace(/^(?:\d{1,3}[.)]|\(\d{1,3}\)|[A-Za-z][.)]|\([A-Za-z]{1,4}\))\s+/, '')
    .trim();
}

function formatElaboratePartyLine(member: PartyMember, idx: number): string {
  if (member.isInstitutional) {
    return `${idx + 1}. ${[
      (member.name || '[INSTITUTION / STATE]').trim(),
      member.designation ? `Through ${member.designation.trim()}` : '',
      member.address ? member.address.trim() : '',
    ]
      .filter(Boolean)
      .join(', ')}.`;
  }

  return `${idx + 1}. ${[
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
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ archiveBase64, fileName, useAI }),
  });
  const json = await resp.json();
  if (!resp.ok) {
    throw new Error(json.error || 'Unable to inspect uploaded template archive.');
  }
  return json;
}

export function buildTemplateClonePlan(
  template: MasterTemplate,
  matter: CaseMatter,
  settings: SecuritySettings,
  overrides?: {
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

  // Pre-compute multi-node prototype groups
  const factNodes = getNodesByRole('fact_paragraph');
  const groundNodes = getNodesByRole('ground_paragraph');
  const interimNodes = getNodesByRole('interim_relief');
  const prayerNodes = getNodesByRole('prayer');
  const elabPetNodes = getNodesByRole('elaborate_petitioner');
  const elabRespNodes = getNodesByRole('elaborate_respondent');
  const affidavitParaNodes = getNodesByRole('affidavit_para');
  const chronoRowNodes = getNodesByRole('chronology_row');
  const chronoTableKeysToDelete = new Set(
    !includeChronology
      ? chronoRowNodes
          .filter((n) => n.kind === 'table_row' && n.nodeId.includes(':tbl:'))
          .map((n) => n.nodeId.replace(/:r:\d+$/, ''))
      : []
  );

  // Pre-mark any standalone INTERIM RELIEF heading for deletion if interim relief text is empty
  const interimHeadingIdsToDelete = new Set<string>();
  if (interimItems.length === 0 && interimNodes.length > 0) {
    const firstInterimIdx = nodes.findIndex((n) => n.nodeId === interimNodes[0].nodeId);
    if (firstInterimIdx > 0) {
      const prevNode = nodes[firstInterimIdx - 1];
      if (/^\s*(INTERIM\s+RELIEF|INTERIM\s+PRAYER|AD[-\s]?INTERIM)\s*:?\s*$/i.test(prevNode.text.trim())) {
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

  // Helper to resolve numbering style from prototype
  const detectNumberingMode = (
    proto: TemplateBlueprintNode | undefined,
    fallback: 'manual_number' | 'manual_alpha' | 'none'
  ): CloneEditOperation['numberingMode'] => {
    if (!proto) return fallback;
    if (proto.isListItem) return 'keep_native_list';
    if (proto.numberingPrefix) {
      if (/^\(?[A-Z]\)|^[A-Z]\./.test(proto.numberingPrefix)) return 'manual_alpha';
      if (/^\d/.test(proto.numberingPrefix)) return 'manual_number';
    }
    return fallback;
  };

  for (let nodeIdx = 0; nodeIdx < nodes.length; nodeIdx++) {
    const node = nodes[nodeIdx];
    if (consumedNodeIds.has(node.nodeId)) continue;

    if (interimHeadingIdsToDelete.has(node.nodeId)) {
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: 'optional_deletable',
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

    // 1. Respect explicit Keep Verbatim locks
    if (node.lockMode === 'keep_verbatim' || node.role === 'keep_verbatim') {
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

    // 4. Court Heading & Case Number
    if (node.role === 'court_heading') {
      let nextHeading = node.text;
      if (/IN\s+THE\s+HIGH\s+COURT/i.test(node.text)) {
        nextHeading = 'IN THE HIGH COURT OF MADHYA PRADESH';
        if (/AT\s+(JABALPUR|INDORE|GWALIOR)/i.test(node.text)) {
          nextHeading = `IN THE HIGH COURT OF MADHYA PRADESH ${resolveBenchHeadingLine(matter.court)}`;
        }
      } else if (/^AT\s+(JABALPUR|INDORE|GWALIOR)/i.test(node.text.trim())) {
        nextHeading = resolveBenchHeadingLine(matter.court);
      } else if (/IN\s+THE\s+COURT\s+OF/i.test(node.text)) {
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

    // 5. Standard Cause Title Petitioner / Respondent
    if (node.role === 'standard_cause_title_petitioner') {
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
        const nextNode = nodes[nodeIdx + 1];
        const nextHasDesignation =
          Boolean(nextNode) &&
          nextNode.role === 'keep_verbatim' &&
          /^\s*\.{0,6}\s*(PETITIONER|APPLICANT|APPELLANT|REVISIONIST)/i.test(nextNode.text);
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          newText: nextHasDesignation ? stdPet.nameLine : `${stdPet.nameLine}\n${stdPet.roleLine}`,
        });
      }
      continue;
    }

    if (node.role === 'standard_cause_title_respondent') {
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
        const nextNode = nodes[nodeIdx + 1];
        const nextHasDesignation =
          Boolean(nextNode) &&
          nextNode.role === 'keep_verbatim' &&
          /^\s*\.{0,6}\s*(RESPONDENT|NON[-\s]?APPLICANT)/i.test(nextNode.text);
        operations.push({
          id: `op-${node.nodeId}`,
          nodeId: node.nodeId,
          xmlPart: node.xmlPart,
          kind: node.kind,
          role: node.role,
          action: 'replace',
          originalText: node.text,
          newText: nextHasDesignation ? stdResp.nameLine : `${stdResp.nameLine}\n${stdResp.roleLine}`,
        });
      }
      continue;
    }

    // 6. Elaborate Petitioner(s) in Memo of Petition
    if (node.role === 'elaborate_petitioner') {
      if (elabPetNodes[0]?.nodeId === node.nodeId) {
        const surplusIds = elabPetNodes.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));
        if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
          const rows = elaboratePetLines.map((line, i) =>
            node.cells!.map((_, ci) =>
              ci === 0
                ? line
                : ci === node.cells!.length - 1 && i === elaboratePetLines.length - 1
                  ? stdPet.roleLine
                  : ''
            )
          );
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

    // 7. Elaborate Respondent(s) in Memo of Petition
    if (node.role === 'elaborate_respondent') {
      if (elabRespNodes[0]?.nodeId === node.nodeId) {
        const surplusIds = elabRespNodes.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));
        if (node.kind === 'table_row' && node.cells && node.cells.length >= 2) {
          const rows = elaborateRespLines.map((line, i) =>
            node.cells!.map((_, ci) =>
              ci === 0
                ? line
                : ci === node.cells!.length - 1 && i === elaborateRespLines.length - 1
                  ? stdResp.roleLine
                  : ''
            )
          );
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

    // 11. Interim Relief (Delete if empty, replace/repeat if provided)
    if (node.role === 'interim_relief') {
      if (interimNodes[0]?.nodeId === node.nodeId) {
        const surplusIds = interimNodes.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));
        if (interimItems.length === 0) {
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

    // 13. Counsel Sign-Off (No Enrollment No. per user preference)
    if (node.role === 'counsel_signoff') {
      const sideTitle =
        petitioners.length > 1 ? sideLabels.petitionerPlural : sideLabels.petitionerSingular;
      const counselBlock = `${settings.advocateName}\nCounsel for the ${sideTitle}`;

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
        const hasPlace = /PLACE\s*:/i.test(node.text);
        const hasDate = /DATE\s*:/i.test(node.text);
        const hasCounsel = /COUNSEL|ADVOCATE/i.test(node.text);
        if (hasPlace && hasCounsel) {
          nextSignoff = `Place: ${place}\t\t(${settings.advocateName}) Counsel for the ${sideTitle}`;
        } else if (hasDate && hasCounsel) {
          nextSignoff = `Date: ${today}\t\tCounsel for the ${sideTitle}`;
        } else if (hasPlace && hasDate) {
          nextSignoff = `Place: ${place}\nDate: ${today}`;
        } else if (hasPlace) {
          nextSignoff = `Place: ${place}`;
        } else if (hasDate) {
          nextSignoff = `Date: ${today}`;
        } else if (hasCounsel) {
          nextSignoff = counselBlock;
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
      const nextVerification = `I, ${(deponent.name || '[DEPONENT NAME]').trim()}, the above-named deponent do hereby verify that the contents of this affidavit are true and correct to my knowledge and record.\nVerified at ${place} on this ${today}.`;
      operations.push({
        id: `op-${node.nodeId}`,
        nodeId: node.nodeId,
        xmlPart: node.xmlPart,
        kind: node.kind,
        role: node.role,
        action: 'replace',
        originalText: node.text,
        newText: nextVerification,
      });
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

    // 15. Annexure / Index Table Rows (Grouped cleanly per table)
    if (node.role === 'annexure_row') {
      const tblKey = node.nodeId.includes(':tbl:') ? node.nodeId.replace(/:r:\d+$/, '') : node.xmlPart;
      const tblGroup = annexureTablesMap.get(tblKey) || [node];
      if (tblGroup[0]?.nodeId === node.nodeId) {
        const surplusIds = tblGroup.slice(1).map((n) => n.nodeId);
        surplusIds.forEach((id) => consumedNodeIds.add(id));

        const colCount = node.cells?.length || 4;
        const rows: string[][] =
          matter.annexures.length > 0
            ? matter.annexures.map((anx, idx) => {
                if (colCount === 2) {
                  return [`${idx + 1}. ${anx.description || 'Document'}`, anx.label];
                }
                if (colCount === 3) {
                  return [`${idx + 1}.`, `${anx.description || 'Document'} (${anx.label})`, anx.pages || '—'];
                }
                if (colCount >= 5) {
                  return [
                    `${idx + 1}.`,
                    anx.description || 'Supporting Document',
                    anx.date || '—',
                    anx.label,
                    anx.pages || '—',
                  ];
                }
                return [`${idx + 1}.`, anx.description || 'Supporting Document', anx.label, anx.pages || '—'];
              })
            : [
                colCount === 2
                  ? ['No Annexures Listed', '—']
                  : colCount === 3
                    ? ['1.', 'No Annexures Listed', '—']
                    : ['1.', 'No Annexures Listed', '—', '—'],
              ];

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
    headers: { 'Content-Type': 'application/json' },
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

  return buildTemplateClonePlan(template, matter, settings, {
    fittedFacts,
    fittedGrounds,
    fittedInterimRelief,
    fittedPrayer,
    fittedWithAI: true,
  });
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
}> {
  if (!template.docxBinaryBase64) {
    throw new Error('Selected template does not have an uploaded .docx/.odt binary archive.');
  }

  const resp = await fetch('/api/template/clone-export', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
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

