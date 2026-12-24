import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { generateTemplateWorkbook, parseQuestionWorkbook } from './excel.js';

async function mutateTemplate(fn: (wb: ExcelJS.Workbook) => void): Promise<Buffer> {
  const base = await generateTemplateWorkbook();
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(base as unknown as ExcelJS.Buffer);
  fn(wb);
  return Buffer.from(await wb.xlsx.writeBuffer());
}

describe('Excel template import validation', () => {
  it('accepts the generated Code Battle sample template and verifies reference solutions', async () => {
    const buf = await generateTemplateWorkbook();
    const res = await parseQuestionWorkbook(buf, { checkReferenceSolutions: true });
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.questions.length).toBe(5);
      expect(res.data.settings.title).toContain('JavaScript Basics');
    }
  });

  it('rejects duplicate ids across MCQ and Coding', async () => {
    const buf = await mutateTemplate((wb) => {
      wb.getWorksheet('Coding')!.getRow(2).getCell(1).value = 'M1';
    });
    const res = await parseQuestionWorkbook(buf, { checkReferenceSolutions: false });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.toLowerCase().includes('duplicate'))).toBe(true);
    }
  });

  it('rejects invalid MCQ correct option letters', async () => {
    const buf = await mutateTemplate((wb) => {
      wb.getWorksheet('MCQ')!.getRow(2).getCell(9).value = 'Z';
    });
    const res = await parseQuestionWorkbook(buf, { checkReferenceSolutions: false });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.sheet === 'MCQ' && e.column === 'correct')).toBe(true);
    }
  });

  it('rejects function_name missing from starter_code', async () => {
    const buf = await mutateTemplate((wb) => {
      wb.getWorksheet('Coding')!.getRow(2).getCell(4).value = 'otherName';
    });
    const res = await parseQuestionWorkbook(buf, { checkReferenceSolutions: false });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.column === 'starter_code')).toBe(true);
    }
  });

  it('rejects non-array args_json', async () => {
    const buf = await mutateTemplate((wb) => {
      wb.getWorksheet('TestCases')!.getRow(2).getCell(2).value = '{"a":1}';
    });
    const res = await parseQuestionWorkbook(buf, { checkReferenceSolutions: false });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.column === 'args_json')).toBe(true);
    }
  });

  it('allows coding question with visible-only test cases (no hidden cases)', async () => {
    const buf = await mutateTemplate((wb) => {
      const ws = wb.getWorksheet('TestCases')!;
      ws.eachRow((row, num) => {
        if (num > 1 && row.getCell(1).value === 'C1') {
          row.getCell(4).value = 'no';
        }
      });
    });
    const res = await parseQuestionWorkbook(buf, { checkReferenceSolutions: false });
    expect(res.ok).toBe(true);
  });

  it('rejects coding question with zero visible test cases', async () => {
    const buf = await mutateTemplate((wb) => {
      const ws = wb.getWorksheet('TestCases')!;
      ws.eachRow((row, num) => {
        if (num > 1 && row.getCell(1).value === 'C1') {
          row.getCell(4).value = 'yes';
        }
      });
    });
    const res = await parseQuestionWorkbook(buf, { checkReferenceSolutions: false });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.message.toLowerCase().includes('visible'))).toBe(true);
    }
  });

  it('rejects renamed sheet header', async () => {
    const buf = await mutateTemplate((wb) => {
      wb.getWorksheet('MCQ')!.getRow(1).getCell(1).value = 'wrong_header';
    });
    const res = await parseQuestionWorkbook(buf, { checkReferenceSolutions: false });
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.errors.some((e) => e.sheet === 'MCQ' && e.row === 1)).toBe(true);
    }
  });
});
