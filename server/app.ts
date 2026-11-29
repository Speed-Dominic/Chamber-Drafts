import express from 'express';
import { GoogleGenAI, Type } from '@google/genai';
import {
  buildBlueprintSummary,
  cloneAndPatchTemplateArchive,
  inspectTemplateArchive,
} from './templateCloner.ts';
import type { CloneEditOperation, TemplateSlotRole } from '../src/types/legal';

const PERMANENT_AI_DRAFTING_RULES = `
You are a senior legal drafting assistant in an Indian Advocate's Chamber practicing primarily before the High Court of Madhya Pradesh at Jabalpur (and Benches at Indore and Gwalior) and subordinate courts across Madhya Pradesh.

YOU MUST STRICTLY OBEY THESE 13 PERMANENT AI DRAFTING RULES:
1. NEVER invent facts, dates, names, crime numbers, police stations, or allegations not provided in the brief.
2. NEVER invent judgments, case citations, AIR/SCC/ILR MP/CrLJ references, or judicial dicta.
3. NEVER invent statutory provisions or sections not provided or manifestly applicable to the named proceeding.
4. IDENTIFY missing information explicitly instead of assuming or fabricating it. Place clear placeholders like [PARTICULARS REQUIRED: ...] in the draft AND list every gap in missingInformationChecklist.
5. STRICTLY DISTINGUISH facts (objective chronology and record) from legal arguments/grounds (submissions of law and equity).
6. PRESERVE the advocate's explicit instructions, framing, and strategic emphasis.
7. USE formal, elaborate, respectful, and diplomatic Indian court drafting language (or formal Vidhik Hindi in Devanagari when language is Hindi).
8. MAINTAIN strict separation between: Cause Title, Synopsis/Dates, Facts of the Case, Grounds, Prayer, and Verification/Affidavit.
9. FOLLOW the selected court's drafting format (e.g., High Court of Madhya Pradesh Rules, 2008 format vs. Sessions/Magistrate Court format).
10. IDENTIFY any unverified legal authorities mentioned in the input or notes and flag them in unverifiedAuthoritiesAlert so the advocate verifies them before filing.
11. NEVER automatically convert IPC/CrPC/IEA provisions into BNS/BNSS/BSA provisions (or vice versa). Preserve the exact statutory code specified by the advocate.
12. CONSIDER applicable transitional and savings provisions (e.g., Section 531 of BNSS 2023 / Section 358 of BNS 2023) whenever FIR/offence dates precede 01.07.2024 or when old/new codes intersect, and highlight this clearly in transitionalLawNote.
13. TREAT every output as an unapproved working draft requiring Advocate review and formal approval before finalization.

NOTE ON REDACTION: If the input contains redaction tokens such as [APPLICANT_1], [RESPONDENT_1], [CRIME_NO_REDACTED], [PS_REDACTED], or [ADDRESS_REDACTED], preserve those exact tokens verbatim in the generated pleading so the local chamber application can restore original client particulars offline.
`.trim();

function createGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'chamber-draft-server',
      },
    },
  });
}

export function createApiApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: '30mb' }));

  app.get('/api/health', (_req, res) => {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    const aiConfigured = Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
    res.json({
      status: 'ok',
      aiConfigured,
      mode: process.env.NODE_ENV === 'production' ? 'production' : 'development',
    });
  });

  app.post('/api/ai/draft', async (req, res) => {
    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Cloud AI key is not configured on the server. Use the Offline Structured Draft Compiler or configure GEMINI_API_KEY in your server environment variables.',
      });
      return;
    }

    const payload = req.body;
    if (!payload || !payload.proceedingName || !payload.court) {
      res.status(400).json({ error: 'Proceeding type and court are required to generate a draft.' });
      return;
    }

    const pendingAppNote =
      payload.draftingMode === 'pending_application' && payload.pendingAppConfig
        ? `\nPENDING CASE APPLICATION DETAILS:\n- Pending Case No.: ${payload.caseNumber || '[MAIN CASE NO. REQUIRED]'}\n- Interlocutory Application No.: ${payload.pendingAppConfig.iaNumber || 'I.A. No. ____ / 2026'}\n- Application Title: ${payload.pendingAppConfig.applicationTitle}\n- Governing Provision: ${payload.pendingAppConfig.applicationProvision || '[PROVISION REQUIRED]'}\n- Filed On Behalf Of: ${payload.pendingAppConfig.applicantOnSide === 'respondent' ? 'Respondent / Non-Applicant Side' : 'Petitioner / Applicant Side'}\nFrame facts & grounds respectfully as an interlocutory application in an already pending matter.`
        : '';

    const userPrompt = `
Generate a court-ready legal pleading draft strictly adhering to the 13 Permanent AI Drafting Rules using ONLY the advocate-supplied particulars below.

SELECTED JURISDICTION & FORMAT:
- Proceeding Category: ${payload.proceedingCategory || 'Criminal Proceedings'}
- Proceeding Type: ${payload.proceedingName}
- Court: ${payload.court}
- Language: ${payload.language === 'Hindi' ? 'Hindi (Devanagari script, formal Vidhik Hindi)' : 'English (Formal Indian Court Pleading)'}
- Drafting Style: ${payload.draftingStyle || 'Formal High Court Pleadings'}
- Statutory Regime Selected by Advocate: ${payload.statutoryRegime || 'As specified by advocate'}
- Master Template Formatting Instructions: ${payload.templateInstructions || 'Standard High Court of Madhya Pradesh at Jabalpur pleading structure with numbered paragraphs.'}${pendingAppNote}

CASE PARTICULARS (DO NOT INVENT ANY MISSING ITEMS):
- Case Number / Year: ${payload.caseNumber || '[NOT PROVIDED - FLAG AS MISSING]'}
- Applicant(s): ${payload.applicantDetails || '[NOT PROVIDED - FLAG AS MISSING]'}
- Respondent(s): ${payload.respondentDetails || '[NOT PROVIDED - FLAG AS MISSING]'}
- Police Station & Crime No.: ${payload.policeStationCrimeNo || 'Not applicable / Not provided'}
- Applicable Statutory Provisions: ${payload.statutoryProvisions || '[NOT PROVIDED - FLAG AS MISSING]'}
- Relevant Dates (FIR / Arrest / Impugned Order / Filing): ${payload.relevantDates || '[NOT PROVIDED - FLAG AS MISSING]'}

ADVOCATE'S SEPARATE INPUT SECTIONS:
1. FACTS OF THE CASE:
${payload.facts || '[NO FACTS SUPPLIED]'}

2. GROUNDS FOR THE APPLICATION:
${payload.grounds || '[NO GROUNDS SUPPLIED]'}

3. PRAYER SOUGHT:
${payload.prayer || '[NO PRAYER SUPPLIED]'}

4. ANNEXURES / SUPPORTING DOCUMENTS:
${payload.annexuresText || 'None listed'}

5. ADVOCATE'S SPECIAL INSTRUCTIONS:
${payload.advocateInstructions || 'None'}
`.trim();

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: userPrompt,
        config: {
          systemInstruction: PERMANENT_AI_DRAFTING_RULES,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              causeTitle: {
                type: Type.STRING,
                description: 'Formal court heading, case number line, and IN THE MATTER OF / Applicant vs Respondent block.',
              },
              synopsisAndDates: {
                type: Type.STRING,
                description: 'Brief synopsis and list of dates based strictly on supplied dates.',
              },
              factsSection: {
                type: Type.STRING,
                description: 'Numbered factual paragraphs (1, 2, 3...) strictly separating factual record from legal arguments.',
              },
              groundsSection: {
                type: Type.STRING,
                description: 'Formal legal grounds (A, B, C... or numbered submissions) preserving statutory code and advocate instructions.',
              },
              interimReliefSection: {
                type: Type.STRING,
                description: 'Interim relief clause if requested or applicable to the petition (empty string if not applicable).',
              },
              prayerSection: {
                type: Type.STRING,
                description: 'Respectful formal prayer clause seeking exact relief requested.',
              },
              verificationAndAffidavit: {
                type: Type.STRING,
                description: 'Formal place/date, Counsel for Applicant block, and Verification / Affidavit format.',
              },
              missingInformationChecklist: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Specific particulars missing from the brief that the advocate must supply before filing.',
              },
              unverifiedAuthoritiesAlert: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Any citations, sections, or authorities requiring manual verification by the advocate.',
              },
              transitionalLawNote: {
                type: Type.STRING,
                description: 'Note on IPC/CrPC vs BNS/BNSS transitional and savings applicability (e.g. Section 531 BNSS) without altering advocate-chosen provisions.',
              },
            },
            required: [
              'causeTitle',
              'synopsisAndDates',
              'factsSection',
              'groundsSection',
              'interimReliefSection',
              'prayerSection',
              'verificationAndAffidavit',
              'missingInformationChecklist',
              'unverifiedAuthoritiesAlert',
              'transitionalLawNote',
            ],
          },
        },
      });

      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText);
      res.json({
        draft: parsed,
        model: 'gemini-4-hydrogen',
        generatedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unexpected error calling Gemini API.';
      console.error('Gemini API drafting error:', message);
      res.status(502).json({
        error: `Cloud AI drafting failed: ${message}. You can continue offline using the Structured Petition Compiler.`,
      });
    }
  });

  app.post('/api/ai/refine-rough', async (req, res) => {
    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error:
          'Cloud AI key is not configured on the server. Use Offline Arrange & Clean or configure GEMINI_API_KEY in your server environment variables.',
      });
      return;
    }

    const payload = req.body;
    if (!payload || !payload.target) {
      res.status(400).json({ error: 'Target (facts, grounds, or both) is required.' });
      return;
    }

    const operationLabels: Record<string, string> = {
      arrange:
        'Chronologically & logically arrange the points, merge duplicates where appropriate, and write each point in crisp formal Indian court language.',
      diplomatic:
        'Reiterate and elevate every point into highly diplomatic, deferential, respectful, and persuasive High Court of Madhya Pradesh pleading prose.',
      concise:
        'Trim repetition and tighten each paragraph into precise, crisp, punchy court language without losing any material fact or date.',
      elaborate:
        'Elaborate each point thoroughly with formal High Court transitional phrasing (e.g., "That the Petitioner respectfully submits...", "Because the impugned action...") strictly from supplied facts.',
      grammar_only:
        'Preserve the advocate’s sequence and phrasing while polishing grammar, legal terminology, and respectful court diction without altering substance.',
    };

    const rawFacts = Array.isArray(payload.roughFacts) ? payload.roughFacts : [];
    const rawGrounds = Array.isArray(payload.roughGrounds) ? payload.roughGrounds : [];
    if (rawFacts.length === 0 && rawGrounds.length === 0) {
      res.status(400).json({
        error: 'At least one rough fact or rough ground item must be provided.',
      });
      return;
    }

    const formatRawList = (items: Array<{ text?: string; note?: string }>, emptyLabel: string) =>
      items.length > 0
        ? items
            .map(
              (item, idx) =>
                `${idx + 1}. ${(item.text || '').trim()}${
                  item.note?.trim() ? ` [Advocate Discussion Note: ${item.note.trim()}]` : ''
                }`
            )
            .join('\n')
        : emptyLabel;

    const refinePrompt = `
You are assisting the Advocate during chamber conference / rough drafting to arrange, alter, or reiterate individual rough facts and rough grounds into formal, diplomatic, respectful court language.

JURISDICTION & MATTER CONTEXT:
- Court: ${payload.court || 'High Court of Madhya Pradesh'}
- Proceeding / Application: ${payload.proceedingName || 'Petition / Application'}
- Language: ${payload.language === 'Hindi' ? 'Formal Vidhik Hindi (Devanagari)' : 'Formal Indian High Court English'}
- Statutory Regime: ${payload.statutoryRegime || 'As entered by advocate'}
- Statutory Provisions: ${payload.statutoryProvisions || 'As specified'}
- Selected Operation Mode: ${operationLabels[payload.operation] || operationLabels.diplomatic}
- Target Section(s): ${payload.target === 'both' ? 'Arrange & refine BOTH Facts and Grounds cleanly keeping strict separation between factual narration and legal grounds' : payload.target === 'facts' ? 'Facts only' : 'Grounds only'}
- Advocate Custom Alteration / Arrangement Instruction: ${payload.customInstruction || 'None specified'}

CHAMBER DISCUSSION NOTES:
${payload.roughDiscussionNotes || 'None'}

INDIVIDUAL ROUGH FACTS SUPPLIED BY ADVOCATE:
${formatRawList(rawFacts, '[NONE SUPPLIED]')}

INDIVIDUAL ROUGH GROUNDS SUPPLIED BY ADVOCATE:
${formatRawList(rawGrounds, '[NONE SUPPLIED]')}

STRICT RULES:
- NEVER invent names, dates, FIR/crime numbers, orders, citations, or statutory sections not present in the rough items or discussion notes.
- Preserve any redaction tokens such as [PETITIONER_1_NAME], [CASE_NO_REDACTED], [CRIME_AND_PS_REDACTED] verbatim.
- Keep Facts objective and chronological (without argumentative advocacy), and keep Grounds persuasive, legal, respectful, and diplomatic (e.g., starting Grounds clearly without duplicating facts unnecessarily).
- Return clean paragraphs in arrays WITHOUT manual prefixes like "1." or "(A)" (the compiler numbers them cleanly, OR you may return plain paragraph sentences). Wait: DO NOT put "1." or "(A)" prefixes at the start of array items; return clean individual paragraph strings!
`.trim();

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: refinePrompt,
        config: {
          systemInstruction: PERMANENT_AI_DRAFTING_RULES,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              refinedFacts: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description:
                  'Chronologically arranged, polished factual paragraphs in formal, objective court language (no numbering prefix). Empty array if target was grounds only.',
              },
              refinedGrounds: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description:
                  'Logically arranged legal grounds reiterated in diplomatic, deferential Indian court language (no (A)/(B) prefix). Empty array if target was facts only.',
              },
              arrangedSummaryNote: {
                type: Type.STRING,
                description: 'Brief note explaining how the rough points were arranged, altered, or tightened.',
              },
              flaggedGaps: {
                type: Type.ARRAY,
                items: { type: Type.STRING },
                description: 'Any missing dates, annexure references, or factual/statutory particulars noticed in the rough points.',
              },
            },
            required: ['refinedFacts', 'refinedGrounds', 'arrangedSummaryNote', 'flaggedGaps'],
          },
        },
      });

      const rawText = (response.text ?? '{}').trim();
      const parsed = JSON.parse(rawText);
      res.json({
        result: parsed,
        model: 'gemini-4-hydrogen',
        generatedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unexpected error calling Gemini API.';
      console.error('Gemini API rough-refine error:', message);
      res.status(502).json({
        error: `AI Rough-Lab refinement failed: ${message}.`,
      });
    }
  });

  app.post('/api/template/inspect', async (req, res) => {
    const { archiveBase64, fileName, useAI } = req.body || {};
    if (!archiveBase64 || !fileName) {
      res.status(400).json({ error: 'archiveBase64 and fileName are required.' });
      return;
    }

    try {
      const buffer = Buffer.from(archiveBase64, 'base64');
      const inspected = await inspectTemplateArchive(buffer, String(fileName));
      let blueprint = inspected.blueprint;

      const ai = useAI !== false ? createGeminiClient() : null;
      if (ai && blueprint.nodes.length > 0) {
        try {
          const validRoles: TemplateSlotRole[] = [
            'court_heading',
            'case_number',
            'police_crime_particulars',
            'statutory_provisions',
            'standard_cause_title_petitioner',
            'standard_cause_title_respondent',
            'elaborate_petitioner',
            'elaborate_respondent',
            'chronology_heading',
            'chronology_row',
            'facts_heading',
            'fact_paragraph',
            'grounds_heading',
            'ground_paragraph',
            'interim_relief',
            'prayer',
            'counsel_signoff',
            'affidavit_heading',
            'affidavit_deponent',
            'affidavit_para',
            'affidavit_verification',
            'annexure_row',
            'placeholder_token',
            'keep_verbatim',
            'optional_deletable',
          ];
          const validRoleSet = new Set<string>(validRoles);
          const roleMap = new Map<string, TemplateSlotRole>();
          const CHUNK_SIZE = 110;

          for (let offset = 0; offset < blueprint.nodes.length; offset += CHUNK_SIZE) {
            const chunk = blueprint.nodes.slice(offset, offset + CHUNK_SIZE);
            const outline = chunk.map((n) => ({
              nodeId: n.nodeId,
              kind: n.kind,
              isListItem: Boolean(n.isListItem),
              currentRole: n.role,
              preview: n.text.slice(0, 220),
            }));

            const aiResp = await ai.models.generateContent({
              model: 'gemini-4-hydrogen',
              contents: `Classify each structural block (chunk ${Math.floor(offset / CHUNK_SIZE) + 1}, indices ${offset + 1}..${offset + chunk.length} of ${blueprint.nodes.length}) of this real Indian High Court / Subordinate Court petition template into its exact legal slot role.\n\nTEMPLATE BLOCKS:\n${JSON.stringify(outline)}`,
              config: {
                systemInstruction:
                  'You are inspecting a real Indian court petition/application template (.docx/.odt). Return nodeId and role from the allowed enum. Keep static headings ("VERSUS", "FACTS OF THE CASE", "GROUNDS", "PRAYER", "VERIFICATION", table header rows like "S.No. | Date | Event") as keep_verbatim (or facts_heading / grounds_heading / chronology_heading / affidavit_heading where appropriate). Classify old-case variable blocks so they will be replaced/cloned cleanly: Crime No./Police Station/Arrest/Custody rows -> police_crime_particulars; Statutory section/article lines -> statutory_provisions; Cause title party lines/rows -> standard_cause_title_petitioner / standard_cause_title_respondent / elaborate_petitioner / elaborate_respondent; Narrative facts -> fact_paragraph; Legal grounds -> ground_paragraph; Interim stay clauses -> interim_relief; Final relief clauses -> prayer; Place/Date/Counsel lines -> counsel_signoff; "I, <Name>, S/o..." -> affidavit_deponent; "I, <Name>, do hereby verify..." -> affidavit_verification; Chronology data rows -> chronology_row; Index/Annexure data rows -> annexure_row.',
                responseMimeType: 'application/json',
                responseSchema: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      nodeId: { type: Type.STRING },
                      role: { type: Type.STRING, enum: validRoles },
                    },
                    required: ['nodeId', 'role'],
                  },
                },
              },
            });

            const parsed = JSON.parse((aiResp.text ?? '[]').trim()) as Array<{
              nodeId?: string;
              role?: string;
            }>;
            for (const item of parsed) {
              if (item.nodeId && item.role && validRoleSet.has(item.role)) {
                roleMap.set(item.nodeId, item.role as TemplateSlotRole);
              }
            }
          }

          if (roleMap.size > 0) {
            const updatedNodes = blueprint.nodes.map((n) => {
              if (n.detectedTokens && n.detectedTokens.length > 0) return n;
              const aiRole = roleMap.get(n.nodeId);
              return aiRole ? { ...n, role: aiRole } : n;
            });
            blueprint = buildBlueprintSummary(
              updatedNodes,
              blueprint.archiveFormat,
              'AI + Structural'
            );
          }
        } catch (aiErr) {
          console.warn('AI blueprint classification fallback to deterministic:', aiErr);
        }
      }

      res.json({
        archiveFormat: inspected.archiveFormat,
        blueprint,
        extractedText: inspected.extractedText,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unable to inspect template archive.';
      res.status(400).json({ error: message });
    }
  });

  app.post('/api/template/fit-content', async (req, res) => {
    const ai = createGeminiClient();
    if (!ai) {
      res.status(503).json({
        error: 'Cloud AI key is not configured on the server. Using direct case text in cloned template.',
      });
      return;
    }

    const payload = req.body || {};
    const factItems: string[] = Array.isArray(payload.factItems) ? payload.factItems : [];
    const groundItems: string[] = Array.isArray(payload.groundItems) ? payload.groundItems : [];
    const prayerText: string = String(payload.prayerText || '');
    const interimText: string = String(payload.interimText || '');

    const fitPrompt = `
Adapt, reiterate, and polish the advocate's new-case facts, grounds, interim relief, and prayer so each paragraph fits seamlessly into the cloned Master Template's exact sentence cadence, diplomatic register, and High Court pleading style.

COURT & PROCEEDING:
- Court: ${payload.court || 'High Court of Madhya Pradesh'}
- Proceeding: ${payload.proceedingName || 'Petition'}
- Language: ${payload.language === 'Hindi' ? 'Formal Vidhik Hindi (Devanagari)' : 'Formal Indian High Court English'}
- Statutory Regime: ${payload.statutoryRegime || 'As supplied'}
- Statutory Provisions: ${payload.statutoryProvisions || 'As supplied'}

STYLE SAMPLE FROM MASTER TEMPLATE (Match tone & phrasing style ONLY, do NOT copy old case facts/names):
- Fact Style Prototype: ${payload.templateFactSample || 'That the Petitioner respectfully submits...'}
- Ground Style Prototype: ${payload.templateGroundSample || 'Because the impugned action is arbitrary and contrary to settled law.'}
- Prayer Style Prototype: ${payload.templatePrayerSample || 'It is, therefore, most humbly prayed that this Hon’ble Court may graciously be pleased to...'}

NEW CASE INPUTS TO FIT (PRESERVE ALL FACTS, DATES, SECTIONS, AND ANY REDACTION TOKENS LIKE [PETITIONER_1_NAME] VERBATIM):
- Facts (${factItems.length} items):
${factItems.map((f, i) => `${i + 1}. ${f}`).join('\n') || '[NONE]'}

- Grounds (${groundItems.length} items):
${groundItems.map((g, i) => `${i + 1}. ${g}`).join('\n') || '[NONE]'}

- Interim Relief:
${interimText || '[NONE]'}

- Prayer:
${prayerText || '[NONE]'}

CRITICAL RULES:
1. Return clean individual paragraph strings WITHOUT manual numbering prefixes like "1." or "(A)" (the template cloner handles numbering cleanly).
2. Keep the exact number of facts (${factItems.length}) and grounds (${groundItems.length}) unless two points clearly must stay 1-to-1.
3. NEVER invent names, dates, FIR numbers, sections, or legal citations. Preserve every redaction token verbatim.
`.trim();

    try {
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: fitPrompt,
        config: {
          systemInstruction: PERMANENT_AI_DRAFTING_RULES,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              fittedFacts: { type: Type.ARRAY, items: { type: Type.STRING } },
              fittedGrounds: { type: Type.ARRAY, items: { type: Type.STRING } },
              fittedInterimRelief: { type: Type.STRING },
              fittedPrayer: { type: Type.STRING },
            },
            required: ['fittedFacts', 'fittedGrounds', 'fittedInterimRelief', 'fittedPrayer'],
          },
        },
      });

      const parsed = JSON.parse((response.text ?? '{}').trim());
      res.json({
        fitted: parsed,
        model: 'gemini-4-hydrogen',
        generatedAt: new Date().toISOString(),
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unexpected error fitting template content.';
      res.status(502).json({ error: `AI template content fitting failed: ${message}` });
    }
  });

  app.post('/api/template/clone-export', async (req, res) => {
    const { archiveBase64, fileName, operations } = req.body || {};
    if (!archiveBase64 || !fileName || !Array.isArray(operations)) {
      res.status(400).json({
        error: 'archiveBase64, fileName, and operations array are required.',
      });
      return;
    }

    try {
      const buffer = Buffer.from(archiveBase64, 'base64');
      const result = await cloneAndPatchTemplateArchive(
        buffer,
        String(fileName),
        operations as CloneEditOperation[]
      );
      res.json({
        clonedBase64: Buffer.from(result.clonedBytes).toString('base64'),
        archiveFormat: result.archiveFormat,
        mimeType: result.mimeType,
        stats: result.stats,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Unable to clone template archive.';
      console.error('Template clone export error:', message);
      res.status(500).json({ error: `Template cloning failed: ${message}` });
    }
  });

  return app;
}
