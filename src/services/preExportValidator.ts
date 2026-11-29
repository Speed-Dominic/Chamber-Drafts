import {
  CaseMatter,
  CloneEditOperation,
  MasterTemplate,
  PreExportValidationReport,
  SecuritySettings,
  TemplateBlueprintNode,
  TemplateClonePlan,
  TemplateProceedingFamily,
  ValidationCheckResult,
} from '../types/legal';
import { getNormalizedParties } from './courtCompiler';

export interface CloneExportIntegrityReport {
  valid: boolean;
  issues: string[];
  bookmarkCleanupCount?: number;
}

export interface RunPreExportValidationParams {
  matter: CaseMatter;
  template?: MasterTemplate | null;
  plan?: TemplateClonePlan | null;
  renderedText?: string;
  integrity?: CloneExportIntegrityReport | null;
  settings?: SecuritySettings | null;
}

export function inferProceedingFamilyFromMatter(matter: CaseMatter): TemplateProceedingFamily {
  const id = (matter.proceedingTypeId || '').toLowerCase();
  const name = (matter.proceedingName || '').toLowerCase();
  const text = `${id} ${name}`;

  if (/\bwrit\b|article\s*226|article\s*227|\bwp\b/.test(text)) return 'writ';
  if (/\banticipatory\b|438|482\s*bnss/.test(text)) return 'anticipatory_bail';
  if (/\bregular\s*bail\b|\bbail\b|439|483\s*bnss/.test(text)) return 'regular_bail';
  if (/\bsuspension\b|389|430\s*bnss/.test(text)) return 'suspension_of_sentence';
  if (/\bcondonation\b|section\s*5\b|limitation/.test(text)) return 'condonation_of_delay';
  if (/\bcriminal\s*appeal\b|\bappeal\b|374|415\s*bnss/.test(text)) return 'criminal_appeal';
  if (/\brevision\b|397|401|438\s*bnss/.test(text)) return 'criminal_revision';
  if (/\bm\.?c\.?r\.?c\b|\bquash/i.test(text) || /482|528\s*bnss/.test(text)) return 'mcrc_quashing';
  if (/\binterlocutory\b|\bi\.?\s*a\.?\b|pending_application/.test(text)) return 'interlocutory_application';
  if (/\bmact\b|motor\s*accident/.test(text)) return 'mact';
  if (/\bfamily\b|125\s*crpc|144\s*bnss|divorce|hma/.test(text)) return 'family';
  if (/\bcivil\b|suit|plaint|cpc/.test(text)) return 'civil';
  return 'other';
}

export function isTemplateCompatibleWithMatter(
  template: MasterTemplate,
  matter: CaseMatter
): { compatible: boolean; reason: string } {
  const matterId = (matter.proceedingTypeId || '').toLowerCase();
  const matterFamily = inferProceedingFamilyFromMatter(matter);

  const explicitCompat = (template.compatibleProceedingIds || []).map((x) => x.toLowerCase());
  if (
    template.proceedingTypeId.toLowerCase() === matterId ||
    explicitCompat.includes(matterId)
  ) {
    // Also guard against a mis-tagged template whose actual DOCX signals clearly belong to another family
    const detectedFamily = template.blueprint?.proceedingSignals?.detectedFamily;
    const confidence = template.blueprint?.proceedingSignals?.confidence;
    if (
      detectedFamily &&
      detectedFamily !== 'other' &&
      confidence === 'high' &&
      matterFamily !== 'other' &&
      detectedFamily !== matterFamily
    ) {
      return {
        compatible: false,
        reason: `Template is assigned to ${template.proceedingName}, but its content strongly signals "${detectedFamily}" (conflict with "${matter.proceedingName}").`,
      };
    }
    return { compatible: true, reason: `Matches proceeding "${matter.proceedingName}".` };
  }

  const tplFamily =
    template.blueprint?.proceedingSignals?.detectedFamily &&
    template.blueprint.proceedingSignals.detectedFamily !== 'other'
      ? template.blueprint.proceedingSignals.detectedFamily
      : inferProceedingFamilyFromMatter({
          ...matter,
          proceedingTypeId: template.proceedingTypeId,
          proceedingName: template.proceedingName,
        });

  if (tplFamily !== 'other' && matterFamily !== 'other' && tplFamily === matterFamily) {
    return {
      compatible: true,
      reason: `Compatible "${tplFamily}" proceeding family.`,
    };
  }

  return {
    compatible: false,
    reason: `Template "${template.name}" belongs to "${template.proceedingName}" (${tplFamily}), not "${matter.proceedingName}" (${matterFamily}).`,
  };
}

function collectPlanEmittedText(plan?: TemplateClonePlan | null): string {
  if (!plan) return '';
  const chunks: string[] = [];
  for (const op of plan.operations) {
    if (op.action === 'delete') continue;
    if (op.action === 'keep') {
      chunks.push(op.originalText);
    } else if (op.action === 'replace') {
      if (op.newText) chunks.push(op.newText);
      if (op.repeatedRows) chunks.push(op.repeatedRows.flat().join(' | '));
    } else if (op.action === 'clone_repeat' || op.action === 'insert_before') {
      if (op.insertHeadingText) chunks.push(op.insertHeadingText);
      if (op.repeatedItems) chunks.push(...op.repeatedItems);
      if (op.repeatedRows) chunks.push(...op.repeatedRows.map((r) => r.join(' | ')));
    }
  }
  return chunks.join('\n');
}

function buildMatterCorpus(
  matter: CaseMatter,
  settings?: SecuritySettings | null
): string {
  const parts: string[] = [
    matter.title,
    matter.caseNumber,
    matter.court,
    matter.proceedingName,
    matter.policeStationCrimeNo,
    matter.statutoryProvisions,
    matter.relevantDates,
    matter.briefOfCase || '',
    matter.facts,
    matter.grounds,
    matter.prayer,
    matter.interimRelief || '',
    matter.applicantDetails,
    matter.respondentDetails,
    settings?.advocateName || '',
    settings?.enrollmentNo || '',
    settings?.chamberLocation || '',
  ];
  for (const p of matter.petitioners || []) {
    parts.push(p.name, p.relationName || '', p.designation || '', p.address || '');
  }
  for (const r of matter.respondents || []) {
    parts.push(r.name, r.relationName || '', r.designation || '', r.address || '');
  }
  for (const ev of matter.chronologyEvents || []) {
    parts.push(ev.date, ev.particulars);
  }
  for (const anx of matter.annexures || []) {
    parts.push(anx.label, anx.description, anx.date || '');
  }
  return parts.join(' ').toLowerCase();
}

const GENERIC_LEGAL_WORDS = new Set([
  'high', 'court', 'judicature', 'madhya', 'pradesh', 'state', 'india', 'union',
  'jabalpur', 'indore', 'gwalior', 'bench', 'principal', 'seat',
  'petitioner', 'petitioners', 'applicant', 'applicants', 'appellant', 'appellants',
  'revisionist', 'respondent', 'respondents', 'non', 'versus', 'against',
  'counsel', 'advocate', 'senior', 'learned', 'government', 'public', 'prosecutor',
  'deponent', 'verification', 'verified', 'affidavit', 'index', 'list', 'documents',
  'annexure', 'annexures', 'original', 'copy', 'true', 'certified', 'vakalatnama',
  'fee', 'memo', 'appearance', 'petition', 'writ', 'bail', 'application',
  'criminal', 'civil', 'appeal', 'revision', 'misc', 'mcrc', 'article', 'constitution',
  'section', 'under', 'bnss', 'crpc', 'bns', 'ipc', 'cpc', 'bharatiya', 'nagarik',
  'suraksha', 'sanhita', 'penal', 'code', 'procedure', 'subject', 'matter', 'brief',
  'facts', 'grounds', 'prayer', 'particulars', 'cause', 'order', 'impugned', 'delay',
  'remedies', 'exhausted', 'interim', 'relief', 'prayed', 'caveat', 'notice', 'lodging',
  'nil', 'none', 'not', 'applicable', 'the', 'and', 'for', 'through', 'with', 'from',
  'that', 'this', 'his', 'her', 'its', 'above', 'named', 'aged', 'about', 'years',
  'old', 'occupation', 'service', 'private', 'business', 'house', 'resident',
  'police', 'station', 'district', 'tahsil', 'tehsil', 'dated', 'date', 'crime',
  'case', 'hon', 'ble', 'honble', 'shri', 'smt', 'kumari', 'secretary', 'home',
  'magistrate', 'collector', 'commissioner', 'superintendent', 'director',
]);

function extractOldCaseLeakTokens(
  bpNodes: TemplateBlueprintNode[],
  matterCorpus: string
): string[] {
  const candidateRoles = new Set([
    'elaborate_petitioner',
    'elaborate_respondent',
    'standard_cause_title_petitioner',
    'standard_cause_title_respondent',
    'cause_title_repeat',
    'particulars_of_cause',
    'police_crime_particulars',
    'brief_of_case',
    'chronology_row',
    'annexure_row',
    'case_number',
    'fact_paragraph',
    'affidavit_deponent',
  ]);

  const isGenericPhrase = (phrase: string): boolean => {
    const words = phrase
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 2);
    return words.length > 0 && words.every((w) => GENERIC_LEGAL_WORDS.has(w));
  };

  const candidates = new Set<string>();
  for (const node of bpNodes) {
    if (node.lockMode === 'keep_verbatim') continue;
    if (!candidateRoles.has(node.role)) continue;
    const text = (node.text || '').trim();
    if (!text) continue;

    // 1. Multi-word Proper Names / Institutions (Title Case or ALL CAPS)
    const titleMatches = text.match(/\b[A-Z][a-z]{2,}(?:\s+[A-Z][a-z]{2,}){1,2}\b/g) || [];
    const upperMatches = text.match(/\b[A-Z]{3,}(?:\s+[A-Z]{3,}){1,2}\b/g) || [];
    for (const nm of [...titleMatches, ...upperMatches]) {
      const clean = nm.trim();
      if (isGenericPhrase(clean)) continue;
      if (!matterCorpus.includes(clean.toLowerCase())) {
        candidates.add(clean);
      }
    }

    // 2. Old slash dispatch / order / crime numbers (e.g., 3803/Sthapna/2025, 112/2026)
    const slashNumbers = text.match(/\b\d{2,}\/[A-Za-z0-9\/.-]{2,}\b/g) || [];
    for (const sn of slashNumbers) {
      if (!matterCorpus.includes(sn.toLowerCase())) {
        candidates.add(sn);
      }
    }

    // 3. Prior variable DD.MM.YYYY dates from case-specific slots
    if (
      [
        'particulars_of_cause',
        'police_crime_particulars',
        'brief_of_case',
        'chronology_row',
        'annexure_row',
        'case_number',
      ].includes(node.role)
    ) {
      const oldDates = text.match(/\b\d{2}[./-]\d{2}[./-]\d{4}\b/g) || [];
      for (const dt of oldDates) {
        if (!matterCorpus.includes(dt.toLowerCase())) {
          candidates.add(dt);
        }
      }
    }
  }

  return Array.from(candidates);
}

export function runPreExportValidation({
  matter,
  template,
  plan,
  renderedText,
  integrity,
  settings,
}: RunPreExportValidationParams): PreExportValidationReport {
  const checks: ValidationCheckResult[] = [];
  const matterFamily = inferProceedingFamilyFromMatter(matter);
  const { petitioners, respondents } = getNormalizedParties(matter);
  const emittedText = plan ? collectPlanEmittedText(plan) : renderedText || '';
  const ops = plan?.operations || [];
  const bpNodes = template?.blueprint?.nodes || [];
  const nodeById = new Map(bpNodes.map((n) => [n.nodeId, n]));
  const matterCorpus = buildMatterCorpus(matter, settings);

  // 1. Proceeding & Template Compatibility
  if (!template) {
    checks.push({
      id: 'proceeding_template_compatibility',
      number: 1,
      label: 'Proceeding & Template Compatibility',
      status: 'warning',
      blocking: false,
      detail: 'No Master DOCX/ODT template selected (exporting via structured fallback compiler).',
    });
  } else {
    const compat = isTemplateCompatibleWithMatter(template, matter);
    checks.push({
      id: 'proceeding_template_compatibility',
      number: 1,
      label: 'Proceeding & Template Compatibility',
      status: compat.compatible ? 'pass' : 'fail',
      blocking: !compat.compatible,
      detail: compat.reason,
    });
  }

  // 2. Court & Proceeding Heading Match
  const courtOps = ops.filter((o) => o.role === 'court_heading' && o.action !== 'delete');
  const caseNoOps = ops.filter((o) => o.role === 'case_number' && o.action !== 'delete');
  const headingText = [
    ...courtOps.map((o) => o.newText || o.originalText),
    ...caseNoOps.map((o) => o.newText || o.repeatedRows?.flat().join(' ') || o.originalText),
    renderedText ? renderedText.slice(0, 1200) : '',
  ].join('\n');
  const hasWrongWritHeading =
    matterFamily !== 'writ' &&
    (/\bWRIT\s+PETITION\b/i.test(headingText) || /\bW\.?\s*P\.?\s*NO\.?/i.test(headingText));
  const hasBenchMismatch =
    matter.court.includes('Indore') && /\bAT\s+JABALPUR\b|\bAT\s+GWALIOR\b/i.test(headingText)
      ? true
      : matter.court.includes('Gwalior') && /\bAT\s+JABALPUR\b|\bAT\s+INDORE\b/i.test(headingText)
        ? true
        : matter.court.includes('Jabalpur') && /\bAT\s+INDORE\b|\bAT\s+GWALIOR\b/i.test(headingText);

  checks.push({
    id: 'court_proceeding_heading_match',
    number: 2,
    label: 'Court & Proceeding Heading Match',
    status: hasWrongWritHeading || hasBenchMismatch ? 'fail' : 'pass',
    blocking: hasWrongWritHeading || hasBenchMismatch,
    detail: hasWrongWritHeading
      ? `Heading/Case No. still contains Writ Petition text despite proceeding being "${matter.proceedingName}".`
      : hasBenchMismatch
        ? `Court heading bench does not match selected court "${matter.court}".`
        : `Court and proceeding heading align with "${matter.court}" / "${matter.proceedingName}".`,
  });

  // 3. Zero Proceeding Boilerplate Leakage
  const writBoilerplatePatterns = [
    /\bARTICLE\s+226\s+(?:AND\/OR\s+227\s+)?OF\s+THE\s+CONSTITUTION\b/i,
    /\bDETAILS\s+OF\s+REMEDIES\s+EXHAUSTED\b/i,
    /\bCAVEAT\s*:\s*THAT\s+NO\s+NOTICE\s+OF\s+LODGING\s+A\s+CAVEAT\b/i,
    /\bUNDER\s+ARTICLE\s+226\s+OF\s+THE\s+CONSTITUTION\b/i,
  ];
  const leakedBoilerplate =
    matterFamily !== 'writ' &&
    writBoilerplatePatterns.some((rx) => rx.test(emittedText));
  checks.push({
    id: 'zero_boilerplate_leakage',
    number: 3,
    label: 'Zero Proceeding Boilerplate Leakage',
    status: leakedBoilerplate ? 'fail' : 'pass',
    blocking: leakedBoilerplate,
    detail: leakedBoilerplate
      ? `Detected Writ/Article 226 boilerplate leaking into non-Writ "${matter.proceedingName}" draft.`
      : `No foreign Writ/Article 226 boilerplate detected in "${matter.proceedingName}".`,
  });

  // 4. Petitioner / Applicant Count & Role Mapping
  const elabPetOps = ops.filter((o) => o.role === 'elaborate_petitioner' && o.action !== 'delete');
  const stdPetOps = ops.filter(
    (o) => o.role === 'standard_cause_title_petitioner' && o.action !== 'delete'
  );
  const mappedPetCount = elabPetOps.reduce(
    (acc, o) => acc + (o.repeatedItems?.length || o.repeatedRows?.length || (o.action === 'replace' ? 1 : 0)),
    0
  );
  const petOk =
    !plan ||
    elabPetOps.length === 0 ||
    mappedPetCount === petitioners.length;
  checks.push({
    id: 'petitioner_count_mapping',
    number: 4,
    label: 'Petitioner / Applicant Count & Role Mapping',
    status: !petOk ? 'fail' : petitioners.length === 0 ? 'fail' : 'pass',
    blocking: !petOk || petitioners.length === 0,
    detail: !petOk
      ? `Matter has ${petitioners.length} petitioner(s), but clone plan mapped ${mappedPetCount}.`
      : `Mapped ${petitioners.length} petitioner/applicant(s) cleanly (${stdPetOps.length} summary slot(s), ${elabPetOps.length} elaborate group(s)).`,
  });

  // 5. Respondent / Non-Applicant Count & Role Mapping
  const elabRespOps = ops.filter((o) => o.role === 'elaborate_respondent' && o.action !== 'delete');
  const stdRespOps = ops.filter(
    (o) => o.role === 'standard_cause_title_respondent' && o.action !== 'delete'
  );
  const mappedRespCount = elabRespOps.reduce(
    (acc, o) => acc + (o.repeatedItems?.length || o.repeatedRows?.length || (o.action === 'replace' ? 1 : 0)),
    0
  );
  const respOk =
    !plan ||
    elabRespOps.length === 0 ||
    mappedRespCount === respondents.length;
  checks.push({
    id: 'respondent_count_mapping',
    number: 5,
    label: 'Respondent / Non-Applicant Count & Role Mapping',
    status: !respOk ? 'fail' : respondents.length === 0 ? 'fail' : 'pass',
    blocking: !respOk || respondents.length === 0,
    detail: !respOk
      ? `Matter has ${respondents.length} respondent(s), but clone plan mapped ${mappedRespCount}.`
      : `Mapped ${respondents.length} respondent/non-applicant(s) cleanly (${stdRespOps.length} summary slot(s), ${elabRespOps.length} elaborate group(s)).`,
  });

  // 6. Zero Duplicate Party Entries
  let duplicatePartyMsg = '';
  const checkRepeatedDup = (list: string[], label: string) => {
    const seen = new Set<string>();
    for (const raw of list) {
      const norm = raw.trim().toLowerCase().replace(/\s+/g, ' ');
      if (!norm) continue;
      if (seen.has(norm)) {
        duplicatePartyMsg = `Duplicate ${label} entry detected: "${raw.slice(0, 60)}"`;
        return;
      }
      seen.add(norm);
    }
  };
  for (const op of [...elabPetOps, ...elabRespOps]) {
    const items = op.repeatedItems || op.repeatedRows?.map((r) => r.join(' ')) || [];
    checkRepeatedDup(items, op.role.includes('petitioner') ? 'petitioner' : 'respondent');
  }
  for (let i = 1; i < ops.length; i++) {
    const prev = ops[i - 1];
    const curr = ops[i];
    if (
      prev.action === 'replace' &&
      curr.action === 'replace' &&
      (curr.role === 'standard_cause_title_respondent' || curr.role === 'standard_cause_title_petitioner') &&
      prev.role === curr.role &&
      prev.xmlPart === curr.xmlPart
    ) {
      const prevSig = prev.newText || prev.repeatedRows?.flat().join('|') || '';
      const currSig = curr.newText || curr.repeatedRows?.flat().join('|') || '';
      if (prevSig && prevSig === currSig) {
        duplicatePartyMsg = `Consecutive ${curr.role} blocks would emit duplicate party text.`;
        break;
      }
    }
  }
  checks.push({
    id: 'zero_duplicate_parties',
    number: 6,
    label: 'Zero Duplicate Party Entries',
    status: duplicatePartyMsg ? 'fail' : 'pass',
    blocking: Boolean(duplicatePartyMsg),
    detail: duplicatePartyMsg || 'All party rows and blocks are distinct with zero respondent duplication.',
  });

  // 7. Deponent & Verification Consistency
  const depOps = ops.filter((o) => o.role === 'affidavit_deponent' && o.action !== 'delete');
  const verOps = ops.filter((o) => o.role === 'affidavit_verification' && o.action !== 'delete');
  let deponentWarning = '';
  if (depOps.length > 0 || verOps.length > 0) {
    const deponentCandidate =
      matter.standaloneAffidavitConfig?.deponentSide === 'custom'
        ? matter.standaloneAffidavitConfig.customDeponent?.name
        : matter.standaloneAffidavitConfig?.deponentSide === 'respondent'
          ? respondents[matter.standaloneAffidavitConfig.deponentIndex || 0]?.name
          : petitioners[matter.standaloneAffidavitConfig?.deponentIndex || 0]?.name || petitioners[0]?.name;
    const expectedName = (deponentCandidate || '').trim();
    if (expectedName && expectedName.length > 2) {
      const verStmtOps = verOps.filter(
        (o) =>
          !/^\s*(?:Verified\s+(?:at|on)\b|Sworn\s+(?:and\s+verified\s+)?(?:at|on|before)\b)/i.test(
            (o.newText || o.originalText).trim()
          )
      );
      const missingInDep = depOps.some(
        (o) => !(o.newText || o.originalText).toLowerCase().includes(expectedName.toLowerCase())
      );
      const missingInVer = verStmtOps.some(
        (o) => !(o.newText || o.originalText).toLowerCase().includes(expectedName.toLowerCase())
      );
      if (missingInDep || missingInVer) {
        deponentWarning = `Deponent "${expectedName}" does not match all affidavit/verification blocks.`;
      }
    }
  }
  checks.push({
    id: 'deponent_verification_consistency',
    number: 7,
    label: 'Deponent & Verification Consistency',
    status: deponentWarning ? 'warning' : 'pass',
    blocking: false,
    detail: deponentWarning || 'Deponent declaration and verification clauses are consistent.',
  });

  // 8. Non-Intro Fact/Ground Prototypes & Numbering Match
  let introLeakDetail = '';
  for (const op of ops) {
    if (op.role === 'fact_paragraph' || op.role === 'ground_paragraph') {
      const srcNode = nodeById.get(op.nodeId);
      if (srcNode?.isLeadInIntro && op.action !== 'keep') {
        introLeakDetail = `Lead-in intro paragraph (${op.nodeId}) was mistakenly targeted as a ${op.role} prototype.`;
        break;
      }
    }
  }
  checks.push({
    id: 'non_intro_prototypes',
    number: 8,
    label: 'Fact/Ground Prototypes & Numbering Match',
    status: introLeakDetail ? 'fail' : 'pass',
    blocking: Boolean(introLeakDetail),
    detail:
      introLeakDetail ||
      'Lead-in intro sentences are preserved separately; genuine numbered/lettered paragraphs serve as prototypes.',
  });

  // 9. Required Sections Present
  const isAffidavitMode = (matter.draftingMode || 'new_case') === 'standalone_affidavit';
  const missingReq: string[] = [];
  if (isAffidavitMode) {
    if (!(matter.standaloneAffidavitConfig?.paragraphs || []).some((p) => p.trim())) {
      missingReq.push('Affidavit paragraphs');
    }
  } else {
    if (!matter.facts.trim()) missingReq.push('Facts of the Case');
    if (!matter.prayer.trim()) missingReq.push('Prayer');
  }
  checks.push({
    id: 'required_sections_present',
    number: 9,
    label: 'Required Sections Present',
    status: missingReq.length > 0 ? 'warning' : 'pass',
    blocking: false,
    detail:
      missingReq.length > 0
        ? `Missing content in: ${missingReq.join(', ')}. Placeholders will appear until filled.`
        : 'All required core sections are populated.',
  });

  // 10. Optional Sections Honored
  const includeChrono = (matter.draftingMode || 'new_case') === 'new_case' && Boolean(matter.includeChronology);
  const includeBrief = Boolean(matter.includeBriefOfCase) && Boolean(matter.briefOfCase?.trim());
  const hasInterimText = Boolean(matter.interimRelief?.trim());
  const isNilInterimOp = (o: CloneEditOperation): boolean => {
    const txt = (
      o.newText ??
      (o.repeatedRows ? o.repeatedRows.flat().join(' ') : o.originalText) ??
      ''
    ).trim();
    return /^(?:NIL|NONE|N\/A|NOT\s+APPLICABLE|-+)$/i.test(txt);
  };
  let optError = '';
  if (plan) {
    if (!includeChrono && ops.some((o) => (o.role === 'chronology_row' || o.role === 'chronology_heading') && o.action !== 'delete')) {
      optError = 'Chronology is disabled but chronology blocks remain in clone plan.';
    } else if (
      !includeBrief &&
      ops.some(
        (o) =>
          (o.role === 'brief_of_case' || o.role === 'brief_heading') &&
          o.action !== 'delete' &&
          o.kind !== 'table_row'
      )
    ) {
      optError = 'Brief of the Case is disabled/empty but brief blocks remain active in clone plan.';
    } else if (
      !hasInterimText &&
      ops.some((o) => o.role === 'interim_relief' && o.action !== 'delete' && !isNilInterimOp(o))
    ) {
      optError = 'Interim Relief is empty but non-NIL interim relief text remains in clone plan.';
    }
  }
  checks.push({
    id: 'optional_sections_honored',
    number: 10,
    label: 'Optional Sections Honored',
    status: optError ? 'fail' : 'pass',
    blocking: Boolean(optError),
    detail: optError || 'Optional Brief of Case, Chronology, and Interim Relief toggles are honored.',
  });

  // 11. Zero Leaked Old-Case Facts (Template Old-Data Leak Scanner)
  const emittedLower = emittedText.toLowerCase();
  const leakCandidates = extractOldCaseLeakTokens(bpNodes, matterCorpus);
  const leakedTokens = leakCandidates.filter((tok) => {
    const lowerTok = tok.toLowerCase();
    return emittedLower.includes(lowerTok);
  });
  const keptOldVariableOps = ops.filter((o) => {
    if (o.action !== 'keep') return false;
    if (nodeById.get(o.nodeId)?.lockMode === 'keep_verbatim') return false;
    if (
      ![
        'fact_paragraph',
        'ground_paragraph',
        'case_number',
        'police_crime_particulars',
        'particulars_of_cause',
        'brief_of_case',
        'prayer',
        'affidavit_deponent',
        'cause_title_repeat',
        'elaborate_petitioner',
        'elaborate_respondent',
      ].includes(o.role)
    ) {
      return false;
    }
    const orig = (o.originalText || '').trim();
    if (orig.length < 18 || /^(?:NIL|NONE|N\/A|VERSUS|VS\.?|VERIFICATION)$/i.test(orig)) {
      return false;
    }
    return !matterCorpus.includes(orig.toLowerCase().slice(0, 24));
  });

  const hasOldCaseLeak = leakedTokens.length > 0 || keptOldVariableOps.length > 0;
  checks.push({
    id: 'zero_leaked_old_facts',
    number: 11,
    label: 'Zero Leaked Old-Case Facts',
    status: hasOldCaseLeak ? 'fail' : 'pass',
    blocking: hasOldCaseLeak,
    detail:
      leakedTokens.length > 0
        ? `Prior-case details from sample template leaked into output: ${leakedTokens.slice(0, 5).join(', ')}`
        : keptOldVariableOps.length > 0
          ? `${keptOldVariableOps.length} variable template block(s) (${keptOldVariableOps.map((o) => o.role).slice(0, 3).join(', ')}) are still set to "keep" with prior-case text.`
          : 'Zero prior-case names, dates, order numbers, or variable template facts leaked.',
  });

  // 12. XML & Archive Integrity
  const rawXmlLeak = ops.some(
    (o) =>
      (o.action === 'replace' && /<w:[a-zA-Z]+|<text:[a-zA-Z]+/.test(o.newText || '')) ||
      (o.action === 'clone_repeat' && (o.repeatedItems || []).some((it) => /<w:[a-zA-Z]+|<text:[a-zA-Z]+/.test(it)))
  );
  const archiveBroken = integrity ? !integrity.valid : false;
  checks.push({
    id: 'xml_archive_integrity',
    number: 12,
    label: 'XML & Archive Integrity',
    status: rawXmlLeak || archiveBroken ? 'fail' : 'pass',
    blocking: rawXmlLeak || archiveBroken,
    detail: archiveBroken
      ? `Archive integrity failure: ${integrity?.issues.join('; ') || 'malformed XML'}`
      : rawXmlLeak
        ? 'Raw XML tags detected inside replacement text payloads.'
        : integrity?.bookmarkCleanupCount
          ? `Archive XML verified (${integrity.bookmarkCleanupCount} dangling bookmark marker(s) cleaned).`
          : 'DOCX/ODT archive XML structure and tag balance verified.',
  });

  // 13. Page Layout & SectPr Preserved
  const fp = template?.blueprint?.formattingProfile;
  const hasSectIssue = Boolean(integrity?.issues.some((iss) => /sectPr|page-layout/i.test(iss)));
  checks.push({
    id: 'page_layout_sectpr_preserved',
    number: 13,
    label: 'Page Layout & <w:sectPr> Preserved',
    status: hasSectIssue ? 'fail' : 'pass',
    blocking: hasSectIssue,
    detail: hasSectIssue
      ? 'Source section properties (<w:sectPr>) or page layout missing after clone.'
      : fp
        ? `Preserving ${fp.paperSize} (${fp.orientation}), margins ${fp.marginsIn.top}"/${fp.marginsIn.bottom}"/${fp.marginsIn.left}"/${fp.marginsIn.right}", ${fp.fontFamily} ${fp.fontSizePt}pt.`
        : 'Template page layout & section properties intact.',
  });

  // 14. Unresolved Placeholders, Empty Markers & Dummy Tokens (Blocking)
  const unresolvedMustache = Array.from(new Set(emittedText.match(/\{\{[A-Z0-9_]+\}\}/g) || []));
  const lingeringRedactionTokens = Array.from(
    new Set(
      emittedText.match(
        /\[(?:PETITIONER|APPLICANT|RESPONDENT|CASE_NO|CRIME_AND_PS|PS|ADDRESS|DEPONENT|DATE)_[A-Z0-9_]*\]/g
      ) || []
    )
  );
  const bracketPlaceholders = Array.from(
    new Set(
      emittedText.match(
        /\[(?:PARTICULARS\s+REQUIRED[^\]]*|FULL\s+NAME\s+REQUIRED|STATUTORY\s+PROVISIONS|POLICE\s+STATION[^\]]*|FACTS\s+TO\s+BE\s+ENTERED|GROUNDS\s+TO\s+BE\s+ENTERED|PRAYER\s+CLAUSE\s+TO\s+BE\s+ENTERED|SUBJECT\s+MATTER\s+IN\s+BRIEF\s+REQUIRED|IMPUGNED\s+ORDER\s*\/\s*CAUSE\s+PARTICULARS\s+REQUIRED|CHRONOLOGY\s+EVENTS\s+REQUIRED|DATE|PARTICULARS|DEPONENT\s+NAME|Address|PLACE|NAME|CASE\s+NO\.?|ADVOCATE[^\]]*|COURT[^\]]*)\]/gi
      ) || []
    )
  );
  const emptyListMarkers = Array.from(
    new Set(emittedText.match(/\bNo\s+Annexures\s+Listed\b/gi) || [])
  );
  const dummyXyzTokens = Array.from(new Set(emittedText.match(/\bxyz\b/gi) || []));

  const allUnresolved = [
    ...unresolvedMustache,
    ...lingeringRedactionTokens,
    ...bracketPlaceholders,
    ...emptyListMarkers,
    ...dummyXyzTokens,
  ];
  const hasUnresolvedFail = allUnresolved.length > 0;

  checks.push({
    id: 'unresolved_placeholders',
    number: 14,
    label: 'Unresolved Placeholders & Dummy Tokens',
    status: hasUnresolvedFail ? 'fail' : 'pass',
    blocking: hasUnresolvedFail,
    detail: hasUnresolvedFail
      ? `Found unresolved placeholder / dummy token(s): ${allUnresolved.slice(0, 5).join(', ')}`
      : 'Zero unresolved placeholders, redaction tokens, or dummy "xyz" markers.',
  });

  const blockingErrors = checks.filter((c) => c.status === 'fail' && c.blocking);
  const warnings = checks.filter((c) => c.status === 'warning' || (c.status === 'fail' && !c.blocking));

  return {
    checkedAt: new Date().toISOString(),
    passed: blockingErrors.length === 0,
    blockingErrors,
    warnings,
    checks,
  };
}
