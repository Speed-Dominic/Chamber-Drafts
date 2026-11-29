import test from 'node:test';
import assert from 'node:assert/strict';
import {
  filterSavedTemplates,
  formatBlueprintSummary,
  formatMarginSummary,
} from './templateFormatHelpers';
import type { MasterTemplate } from '../types/legal';

const DEFAULT_TEST_PAGE_SETUP = {
  paperSize: 'A4' as const,
  fontFamily: 'Times New Roman' as const,
  bodyFontSizePt: 14,
  headingFontSizePt: 14,
  lineSpacing: 1.5,
  paragraphAfterPt: 8,
  margins: { left: 1.38, right: 0.98, top: 0.98, bottom: 0.98 },
  includeRunningHeaderFooter: true,
};

const makeTemplate = (overrides: Partial<MasterTemplate> = {}): MasterTemplate => ({
  id: 'tpl-1',
  name: 'MP High Court Writ Petition Format',
  builderMode: 'libreoffice-parts',
  pageSetup: DEFAULT_TEST_PAGE_SETUP,
  parts: [],
  proceedingTypeId: 'proc-wp-226',
  proceedingName: 'Writ Petition under Article 226',
  court: 'High Court of Madhya Pradesh at Jabalpur',
  language: 'English',
  statutoryRegime: 'Constitutional & Statutory Special Acts',
  documentStructure: 'Index -> Chronology -> Petition',
  formattingInstructions: 'A4 | Times New Roman 14pt',
  fileName: 'WP_226_Master.docx',
  fileSizeBytes: 24500,
  extractedPreviewText: 'IN THE HIGH COURT OF MADHYA PRADESH',
  formattingMeta: {
    pageSize: '8.27" × 11.69" (A4)',
    margins: 'Left 1.38" · Right 0.98" · Top 0.98" · Bottom 0.98"',
    primaryFont: 'Times New Roman',
    fontSize: '14 pt',
    lineSpacing: '1.5x',
    detectedPlaceholders: [],
    paragraphCount: 4,
  },
  isApprovedMaster: true,
  version: 1,
  uploadedAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-02T00:00:00.000Z',
  ...overrides,
});

test('filterSavedTemplates filters by source type and search query', () => {
  const uploaded = makeTemplate({
    id: 'tpl-up',
    name: 'MCRC 528 Quashing Master',
    proceedingName: 'Quashing Petition (Section 528 BNSS)',
    builderMode: 'uploaded-file',
    docxBinaryBase64: 'UEsDBBQAAAAIA',
  });
  const builder = makeTemplate({
    id: 'tpl-bld',
    name: 'Regular Bail Multi-Part',
    proceedingName: 'Regular Bail Application',
    builderMode: 'libreoffice-parts',
    docxBinaryBase64: undefined,
  });

  const all = [uploaded, builder];
  assert.equal(filterSavedTemplates(all, '', 'all').length, 2);
  assert.deepEqual(
    filterSavedTemplates(all, '', 'uploaded').map((t) => t.id),
    ['tpl-up']
  );
  assert.deepEqual(
    filterSavedTemplates(all, '', 'builder').map((t) => t.id),
    ['tpl-bld']
  );
  assert.deepEqual(
    filterSavedTemplates(all, 'bail', 'all').map((t) => t.id),
    ['tpl-bld']
  );
  assert.deepEqual(
    filterSavedTemplates(all, '528', 'uploaded').map((t) => t.id),
    ['tpl-up']
  );
  assert.equal(filterSavedTemplates(all, 'nonexistent', 'all').length, 0);
});

test('formatMarginSummary produces compact aligned margin string', () => {
  const withSetup = makeTemplate();
  assert.equal(formatMarginSummary(withSetup), 'L 1.38" · R 0.98" · T 0.98" · B 0.98"');

  const withoutSetup = makeTemplate();
  delete (withoutSetup as Partial<MasterTemplate>).pageSetup;
  assert.equal(formatMarginSummary(withoutSetup), 'L 1.38" · R 0.98" · T 0.98" · B 0.98"');
});

test('formatBlueprintSummary formats binary blueprint and builder part counts', () => {
  const binary = makeTemplate({
    blueprint: {
      archiveFormat: 'docx',
      inspectionSource: 'AI + Structural',
      inspectedAt: '2026-01-01T00:00:00.000Z',
      nodes: [],
      summary: {
        totalNodes: 48,
        factsCount: 10,
        groundsCount: 8,
        chronologyRowsCount: 5,
        annexureRowsCount: 4,
        hasTokens: false,
        constantCount: 16,
        changeableCount: 11,
        replaceableCount: 21,
      },
    },
  });
  assert.deepEqual(formatBlueprintSummary(binary), {
    primary: '48 XML blocks',
    detail: '16 Const · 11 Change · 21 Replace',
  });

  const builder = makeTemplate({
    parts: [
      { id: '1', title: 'Index', role: 'index', isOptional: false, enabled: true, startOnNewPage: true, htmlContent: '' },
      { id: '2', title: 'Chronology', role: 'chronology', isOptional: true, enabled: false, startOnNewPage: true, htmlContent: '' },
      { id: '3', title: 'Memo', role: 'memo', isOptional: false, enabled: true, startOnNewPage: true, htmlContent: '' },
    ],
  });
  assert.deepEqual(formatBlueprintSummary(builder), {
    primary: '3 parts',
    detail: '2 active by default',
  });
});
