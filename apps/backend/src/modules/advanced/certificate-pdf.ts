import { generateQrMatrix } from '../../common/utils/qr';

/**
 * Dependency-free PDF writer for certificates and result scorecards.
 * Supports optional real vector QR codes (ISO/IEC 18004 modules) generated
 * via `qrcode`, so verification documents remain self-contained and offline-ready.
 * Helvetica/WinAnsi cannot render non-Latin scripts; unsupported code points
 * are replaced with '?'.
 */
function pdfText(value: string): string {
  return value
    .replace(/[^\x20-\x7e]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function wrapLine(value: string, maxChars: number): string[] {
  const cleaned = value.trim();
  if (!cleaned) return [''];
  const words = cleaned.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (current.length + 1 + word.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function renderQrPdfCommands(content: string, originX: number, originY: number, boxSize: number): string[] {
  const matrix = generateQrMatrix(content);
  const cell = boxSize / matrix.size;
  const cmds: string[] = [
    'q',
    '1 1 1 rg',
    `${originX.toFixed(2)} ${originY.toFixed(2)} ${boxSize.toFixed(2)} ${boxSize.toFixed(2)} re f`,
    '0.067 0.094 0.153 rg',
  ];
  for (let row = 0; row < matrix.size; row += 1) {
    for (let col = 0; col < matrix.size; col += 1) {
      if (matrix.data[row * matrix.size + col]) {
        const x = originX + col * cell;
        const y = originY + (matrix.size - 1 - row) * cell;
        cmds.push(`${x.toFixed(2)} ${y.toFixed(2)} ${(cell + 0.05).toFixed(2)} ${(cell + 0.05).toFixed(2)} re f`);
      }
    }
  }
  cmds.push('Q');
  return cmds;
}

function assembleSinglePagePdf(commands: string[]): Buffer {
  const stream = commands.join('\n');
  const content = Buffer.from(stream, 'latin1');

  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${content.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

function pdfCirclePath(cx: number, cy: number, r: number): string[] {
  const k = 0.5522847498;
  const kr = r * k;
  return [
    `${(cx + r).toFixed(2)} ${cy.toFixed(2)} m`,
    `${(cx + r).toFixed(2)} ${(cy + kr).toFixed(2)} ${(cx + kr).toFixed(2)} ${(cy + r).toFixed(2)} ${cx.toFixed(2)} ${(cy + r).toFixed(2)} c`,
    `${(cx - kr).toFixed(2)} ${(cy + r).toFixed(2)} ${(cx - r).toFixed(2)} ${(cy + kr).toFixed(2)} ${(cx - r).toFixed(2)} ${cy.toFixed(2)} c`,
    `${(cx - r).toFixed(2)} ${(cy - kr).toFixed(2)} ${(cx - kr).toFixed(2)} ${(cy - r).toFixed(2)} ${cx.toFixed(2)} ${(cy - r).toFixed(2)} c`,
    `${(cx + kr).toFixed(2)} ${(cy - r).toFixed(2)} ${(cx + r).toFixed(2)} ${(cy - kr).toFixed(2)} ${(cx + r).toFixed(2)} ${cy.toFixed(2)} c`,
  ];
}

export interface CertificateStampOptions {
  applicationName: string;
  examinerName?: string | null;
  organisationName?: string | null;
  issuedDate?: string;
  certificateNumber?: string;
}

function renderCertificateStampCommands(
  cx: number,
  cy: number,
  stamp: CertificateStampOptions,
): string[] {
  const outerR = 64;
  const midR = 57;
  const innerR = 46;
  const appLabel = (stamp.applicationName || 'EXAMNEXUS').toUpperCase().slice(0, 18);
  const examiner = (stamp.examinerName?.trim() || 'Authorised Examiner').slice(0, 22);
  const dateLabel = (stamp.issuedDate || '').slice(0, 10);
  const certLabel = (stamp.certificateNumber || '').slice(0, 18);
  const approxCenterX = (text: string, fontSize: number): number =>
    cx - (text.length * fontSize * 0.52) / 2;

  const cmds: string[] = [
    'q',
    // Subtle tinted seal background
    '0.941 0.969 1.000 rg',
    ...pdfCirclePath(cx, cy, outerR),
    'f',
    // Outer deep-indigo/royal ring
    '0.059 0.463 0.431 RG',
    '2.2 w',
    ...pdfCirclePath(cx, cy, outerR),
    'S',
    // Middle crisp ring
    '0.145 0.388 0.922 RG',
    '1.0 w',
    ...pdfCirclePath(cx, cy, midR),
    'S',
    // Inner dashed security ring
    '[2.2 2.2] 0 d',
    '0.310 0.275 0.898 RG',
    '0.85 w',
    ...pdfCirclePath(cx, cy, innerR),
    'S',
    '[] 0 d',
    // Horizontal divider lines inside seal
    '0.059 0.463 0.431 RG',
    '0.75 w',
    `${(cx - 38).toFixed(2)} ${(cy + 12).toFixed(2)} m ${(cx + 38).toFixed(2)} ${(cy + 12).toFixed(2)} l S`,
    `${(cx - 38).toFixed(2)} ${(cy - 12).toFixed(2)} m ${(cx + 38).toFixed(2)} ${(cy - 12).toFixed(2)} l S`,
    // Stamp typography
    'BT',
    '0.059 0.463 0.431 rg',
    '/F2 8 Tf',
    `${approxCenterX('OFFICIAL SEAL', 8).toFixed(2)} ${(cy + 26).toFixed(2)} Td (OFFICIAL SEAL) Tj`,
    'ET',
    'BT',
    '0.067 0.094 0.153 rg',
    '/F2 10.5 Tf',
    `${approxCenterX(appLabel, 10.5).toFixed(2)} ${(cy - 3).toFixed(2)} Td (${pdfText(appLabel)}) Tj`,
    'ET',
    'BT',
    '0.145 0.388 0.922 rg',
    '/F2 7 Tf',
    `${approxCenterX('VERIFIED', 7).toFixed(2)} ${(cy + 16).toFixed(2)} Td (VERIFIED) Tj`,
    'ET',
    'BT',
    '0.067 0.094 0.153 rg',
    '/F1 6.5 Tf',
    `${approxCenterX(`Examiner: ${examiner}`, 6.5).toFixed(2)} ${(cy - 22).toFixed(2)} Td (${pdfText(`Examiner: ${examiner}`)}) Tj`,
    'ET',
  ];

  if (dateLabel) {
    cmds.push(
      'BT',
      '0.392 0.455 0.545 rg',
      '/F1 6 Tf',
      `${approxCenterX(dateLabel, 6).toFixed(2)} ${(cy - 32).toFixed(2)} Td (${pdfText(dateLabel)}) Tj`,
      'ET',
    );
  }
  if (certLabel) {
    cmds.push(
      'BT',
      '0.392 0.455 0.545 rg',
      '/F1 5.5 Tf',
      `${approxCenterX(certLabel, 5.5).toFixed(2)} ${(cy - 40).toFixed(2)} Td (${pdfText(certLabel)}) Tj`,
      'ET',
    );
  }

  cmds.push('Q');
  return cmds;
}

export function buildCertificatePdf(
  lines: readonly string[],
  qrContent?: string,
  stamp?: CertificateStampOptions,
): Buffer {
  const commands: string[] = [
    // Decorative double page border
    '0.059 0.463 0.431 RG',
    '1.5 w',
    '24 24 547 794 re S',
    '0.145 0.388 0.922 RG',
    '0.6 w',
    '30 30 535 782 re S',
    // Top header banner
    '0.067 0.094 0.153 rg',
    '24 762 547 56 re f',
    '0.059 0.463 0.431 rg',
    '24 758 547 4 re f',
    '0.310 0.275 0.898 rg',
    '24 755 547 3 re f',
    'BT',
    '/F2 15 Tf',
    '1 1 1 rg',
    '54 786 Td (ExamNexus Official Certificate) Tj',
    'ET',
    '0.067 0.094 0.153 rg',
    'BT',
    '/F1 15 Tf',
    '54 714 Td',
    ...lines.flatMap((line, index) => [
      index === 0 ? `(${pdfText(line)}) Tj` : `0 -26 Td (${pdfText(line)}) Tj`,
    ]),
    'ET',
  ];

  const effectiveStamp: CertificateStampOptions = stamp ?? {
    applicationName: 'ExamNexus',
    examinerName: 'Authorised Examiner',
  };
  commands.push(...renderCertificateStampCommands(132, 152, effectiveStamp));

  // Examiner signature line under / beside the seal
  commands.push(
    '0.392 0.455 0.545 RG',
    '0.75 w',
    '58 78 m 206 78 l S',
    'BT',
    '/F2 8 Tf',
    '0.067 0.094 0.153 rg',
    `58 66 Td (${pdfText((effectiveStamp.examinerName?.trim() || 'Authorised Examiner').slice(0, 32))}) Tj`,
    '/F1 7 Tf',
    '0.392 0.455 0.545 rg',
    '0 -11 Td (Official Examiner · ExamNexus Verification Seal) Tj',
    'ET',
  );

  if (qrContent) {
    commands.push(...renderQrPdfCommands(qrContent, 435, 96, 108));
    commands.push(
      'BT',
      '/F1 8 Tf',
      '0.392 0.455 0.545 rg',
      '435 80 Td (Scan to verify online) Tj',
      'ET',
    );
  }
  return assembleSinglePagePdf(commands);
}

export interface ScorecardPdfSubjectRow {
  subject: string;
  questionCount: number;
  marksObtained: number;
  totalMarks: number;
  percentage: number;
}

export interface ScorecardPdfInput {
  organisationName: string;
  examinationTitle: string;
  candidateName: string;
  identifierLabel?: string;
  identifierValue?: string;
  publishedAt?: string | null;
  metrics: Array<{ label: string; value: string }>;
  subjects?: ScorecardPdfSubjectRow[] | null;
  verificationUrl?: string | null;
  verificationNote?: string | null;
}

export function buildResultScorecardPdf(input: ScorecardPdfInput): Buffer {
  const cmds: string[] = [
    // Header band
    '0.067 0.094 0.153 rg',
    '0 756 595 86 re f',
    '0.145 0.388 0.922 rg',
    '0 752 595 4 re f',
    'BT',
    '/F2 11 Tf',
    '0.576 0.773 0.992 rg',
    `48 814 Td (${pdfText(input.organisationName.toUpperCase())}) Tj`,
    '/F2 20 Tf',
    '1 1 1 rg',
    '0 -26 Td (Official Examination Scorecard) Tj',
    '/F1 11 Tf',
    '0.886 0.910 0.941 rg',
    `0 -18 Td (${pdfText(wrapLine(input.examinationTitle, 74)[0] ?? input.examinationTitle)}) Tj`,
    'ET',
  ];

  // Candidate details box
  cmds.push(
    '0.973 0.980 0.988 rg',
    '48 656 499 78 re f',
    '0.886 0.910 0.941 RG',
    '0.75 w',
    '48 656 499 78 re S',
    '0.067 0.094 0.153 rg',
    'BT',
    '/F2 10 Tf',
    '62 714 Td (CANDIDATE) Tj',
    '/F1 13 Tf',
    `0 -18 Td (${pdfText(input.candidateName)}) Tj`,
    '/F1 9 Tf',
    '0.392 0.455 0.545 rg',
    `0 -16 Td (${pdfText(
      [
        input.identifierLabel && input.identifierValue
          ? `${input.identifierLabel}: ${input.identifierValue}`
          : '',
        input.publishedAt ? `Published: ${input.publishedAt.slice(0, 19).replace('T', ' ')} UTC` : '',
      ]
        .filter(Boolean)
        .join('   |   ') || 'Verified ExamNexus Result Record',
    )}) Tj`,
    'ET',
  );

  // Metrics grid (2 columns x up to 3 rows)
  let yCursor = 626;
  const colW = 242;
  const gap = 15;
  const shownMetrics = input.metrics.slice(0, 6);
  for (let i = 0; i < shownMetrics.length; i += 2) {
    for (let j = 0; j < 2; j += 1) {
      const item = shownMetrics[i + j];
      if (!item) continue;
      const x = 48 + j * (colW + gap);
      cmds.push(
        '1 1 1 rg',
        `${x} ${yCursor - 46} ${colW} 46 re f`,
        '0.886 0.910 0.941 RG',
        `${x} ${yCursor - 46} ${colW} 46 re S`,
        'BT',
        '/F1 8 Tf',
        '0.392 0.455 0.545 rg',
        `${x + 12} ${yCursor - 18} Td (${pdfText(item.label.toUpperCase())}) Tj`,
        '/F2 13 Tf',
        '0.067 0.094 0.153 rg',
        `0 -18 Td (${pdfText(item.value)}) Tj`,
        'ET',
      );
    }
    yCursor -= 56;
  }

  // Subject breakdown table
  if (input.subjects && input.subjects.length > 0) {
    yCursor -= 14;
    cmds.push(
      'BT',
      '/F2 10 Tf',
      '0.067 0.094 0.153 rg',
      `48 ${yCursor} Td (SUBJECT / SECTION BREAKDOWN) Tj`,
      'ET',
    );
    yCursor -= 10;
    cmds.push(
      '0.945 0.961 0.976 rg',
      `48 ${yCursor - 22} 499 22 re f`,
      'BT',
      '/F2 8 Tf',
      '0.392 0.455 0.545 rg',
      `56 ${yCursor - 14} Td (Subject / Section) Tj`,
      `300 ${yCursor - 14} Td (Qs) Tj`,
      `355 ${yCursor - 14} Td (Obtained) Tj`,
      `425 ${yCursor - 14} Td (Total) Tj`,
      `488 ${yCursor - 14} Td (%) Tj`,
      'ET',
    );
    yCursor -= 22;

    const maxRows = Math.min(input.subjects.length, 10);
    for (let r = 0; r < maxRows; r += 1) {
      const row = input.subjects[r]!;
      if (yCursor < 210) break;
      cmds.push(
        '0.886 0.910 0.941 RG',
        '0.5 w',
        `48 ${yCursor - 20} m 547 ${yCursor - 20} l S`,
        'BT',
        '/F1 9 Tf',
        '0.067 0.094 0.153 rg',
        `56 ${yCursor - 14} Td (${pdfText(row.subject.slice(0, 38))}) Tj`,
        `300 ${yCursor - 14} Td (${pdfText(String(row.questionCount))}) Tj`,
        `355 ${yCursor - 14} Td (${pdfText(String(row.marksObtained))}) Tj`,
        `425 ${yCursor - 14} Td (${pdfText(String(row.totalMarks))}) Tj`,
        `488 ${yCursor - 14} Td (${pdfText(`${row.percentage}%`)}) Tj`,
        'ET',
      );
      yCursor -= 20;
    }
  }

  // Footer with optional real scannable QR code
  cmds.push(
    '0.886 0.910 0.941 RG',
    '0.75 w',
    '48 164 m 547 164 l S',
  );
  if (input.verificationUrl) {
    cmds.push(...renderQrPdfCommands(input.verificationUrl, 48, 48, 96));
    cmds.push(
      'BT',
      '/F2 9 Tf',
      '0.067 0.094 0.153 rg',
      '160 128 Td (Verify This Result Online) Tj',
      '/F1 8 Tf',
      '0.392 0.455 0.545 rg',
      `0 -16 Td (${pdfText(input.verificationNote ?? 'Scan the QR code to verify against live ExamNexus issuing records.')}) Tj`,
      ...wrapLine(input.verificationUrl, 66).map((line) => `0 -13 Td (${pdfText(line)}) Tj`),
      '0 -18 Td (Generated server-side by ExamNexus. Client-side score editing is prevented.) Tj',
      'ET',
    );
  } else {
    cmds.push(
      'BT',
      '/F1 8 Tf',
      '0.392 0.455 0.545 rg',
      '48 136 Td (Generated server-side by ExamNexus from immutable published result records.) Tj',
      '0 -14 Td (Verify authenticity directly with the issuing organisation.) Tj',
      'ET',
    );
  }

  return assembleSinglePagePdf(cmds);
}
