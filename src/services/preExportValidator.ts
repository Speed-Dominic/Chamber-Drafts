import {
  CaseMatter,
  MasterTemplate,
  PreExportValidationReport,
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

export function runPreExportValidation({
  matter,
  template,
  plan,
  renderedText,
  integrity,
}: RunPreExportValidationParams): PreExportValidationReport {
  const checks: ValidationCheckResult[] = [];
  const matterFamily = inferProceedingFamilyFromMatter(matter);
  const { petitioners, respondents } = getNormalizedParties(matter);
  const emittedText = plan ? collectPlanEmittedText(plan) : renderedText || '';
  const ops = plan?.operations || [];
  const bpNodes = template?.blueprint?.nodes || [];
  const nodeById = new Map(bpNodes.map((n) => [n.nodeId, n]));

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
  // Check adjacent standard cause title operations in the same xmlPart/table don't both emit identical replacements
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
      const missingInDep = depOps.some((o) => !(o.newText || o.originalText).toLowerCase().includes(expectedName.toLowerCase()));
      const missingInVer = verOps.some((o) => !(o.newText || o.originalText).toLowerCase().includes(expectedName.toLowerCase()));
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
  let optError = '';
  if (plan) {
    if (!includeChrono && ops.some((o) => (o.role === 'chronology_row' || o.role === 'chronology_heading') && o.action !== 'delete')) {
      optError = 'Chronology is disabled but chronology blocks remain in clone plan.';
    } else if (!includeBrief && ops.some((o) => (o.role === 'brief_of_case' || o.role === 'brief_heading') && o.action !== 'delete')) {
      optError = 'Brief of the Case is disabled/empty but brief blocks remain active in clone plan.';
    } else if (!hasInterimText && ops.some((o) => o.role === 'interim_relief' && o.action !== 'delete')) {
      optError = 'Interim Relief is empty but interim relief blocks were not deleted.';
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

  // 11. Zero Leaked Old-Case Facts
  const keptVariableRoles = ops.filter(
    (o) =>
      o.action === 'keep' &&
      nodeById.get(o.nodeId)?.lockMode !== 'keep_verbatim' &&
      ['fact_paragraph', 'ground_paragraph', 'case_number', 'police_crime_particulars', 'prayer', 'affidavit_deponent', 'affidavit_verification'].includes(o.role)
  );
  checks.push({
    id: 'zero_leaked_old_facts',
    number: 11,
    label: 'Zero Leaked Old-Case Facts',
    status: keptVariableRoles.length > 0 ? 'warning' : 'pass',
    blocking: false,
    detail:
      keptVariableRoles.length > 0
        ? `${keptVariableRoles.length} variable template block(s) (${keptVariableRoles.map((o) => o.role).slice(0, 3).join(', ')}) are still set to "keep". Verify none contain prior-case data.`
        : 'All case-specific variable slots are mapped for replacement or deletion.',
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

  // 14. Unresolved Placeholders & Redaction Tokens
  const unresolvedMustache = Array.from(new Set(emittedText.match(/\{\{[A-Z0-9_]+\}\}/g) || []));
  const lingeringRedactionTokens = Array.from(
    new Set(
      emittedText.match(
        /\[(?:PETITIONER|APPLICANT|RESPONDENT|CASE_NO|CRIME_AND_PS|PS|ADDRESS|DEPONENT|DATE)_[A-Z0-9_]*\]/g
      ) || []
    )
  );
  const advocatePlaceholders = Array.from(
    new Set(
      emittedText.match(
        /\[(?:PARTICULARS\s+REQUIRED[^\]]*|FULL\s+NAME\s+REQUIRED|STATUTORY\s+PROVISIONS|POLICE\s+STATION[^\]]*|FACTS\s+TO\s+BE\s+ENTERED|GROUNDS\s+TO\s+BE\s+ENTERED|PRAYER\s+CLAUSE\s+TO\s+BE\s+ENTERED)\]/g
      ) || []
    )
  );

  const hasHardPlaceholderFail = unresolvedMustache.length > 0 || lingeringRedactionTokens.length > 0;
  checks.push({
    id: 'unresolved_placeholders',
    number: 14,
    label: 'Unresolved Placeholders & Redaction Tokens',
    status: hasHardPlaceholderFail
      ? 'fail'
      : advocatePlaceholders.length > 0
        ? 'warning'
        : 'pass',
    blocking: hasHardPlaceholderFail,
    detail: hasHardPlaceholderFail
      ? `Found unresolved template/redaction token(s): ${[...unresolvedMustache, ...lingeringRedactionTokens].slice(0, 4).join(', ')}`
      : advocatePlaceholders.length > 0
        ? `Draft contains ${advocatePlaceholders.length} unfilled advocate placeholder(s): ${advocatePlaceholders.slice(0, 3).join(', ')}`
        : 'Zero unresolved template tokens or leaked redaction markers.',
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
