import ExcelJS from 'exceljs';
import type { CandidateImportPreview, CandidateImportRowError } from '@examnexus/shared';
import { parseCsv } from '../integrations/csv';

export interface ParsedCandidateRow {
  row: number;
  candidateCode: string;
  studentId: string | null;
  rollNumber: string | null;
  registrationNumber: string | null;
  username: string | null;
  customIdentifier: string | null;
  firstName: string;
  lastName: string;
  email: string;
  phone: string | null;
  department: string | null;
  branch: string | null;
  password: string | null;
}

export interface ParsedCandidateTable {
  headers: string[];
  rows: Array<Record<string, string>>;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const HEADER_ALIASES: Record<string, string[]> = {
  candidateCode: ['candidatecode', 'candidate_code', 'code', 'candidateid', 'candidate_id', 'id'],
  studentId: ['studentid', 'student_id', 'studentno', 'student_no', 'sid'],
  rollNumber: ['rollnumber', 'roll_number', 'rollno', 'roll_no', 'roll'],
  registrationNumber: ['registrationnumber', 'registration_number', 'regno', 'reg_no', 'regnumber', 'reg_number'],
  username: ['username', 'user_name', 'loginid', 'login_id', 'userid'],
  customIdentifier: ['customidentifier', 'custom_identifier', 'hallticket', 'hall_ticket', 'uniqueid', 'unique_id', 'seatno', 'seat_no'],
  firstName: ['firstname', 'first_name', 'fname', 'givenname', 'given_name'],
  lastName: ['lastname', 'last_name', 'lname', 'surname', 'familyname', 'family_name'],
  fullName: ['fullname', 'full_name', 'name', 'candidatename', 'candidate_name', 'studentname', 'student_name'],
  email: ['email', 'emailaddress', 'email_address', 'mail'],
  phone: ['phone', 'phonenumber', 'phone_number', 'mobile', 'mobilenumber', 'contact', 'contactno'],
  department: ['department', 'dept', 'departmentcode', 'department_code'],
  branch: ['branch', 'campus', 'branchcode', 'branch_code'],
  password: ['password', 'temppassword', 'temp_password', 'pass'],
};

function normaliseHeader(header: string): string {
  return header.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
}

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text.trim();
    if (Array.isArray(obj.richText)) {
      return obj.richText.map((part) => String((part as { text?: unknown }).text ?? '')).join('').trim();
    }
    if ('result' in obj && obj.result !== undefined) return cellToString(obj.result);
    if (typeof obj.hyperlink === 'string') return String(obj.text ?? obj.hyperlink).trim();
  }
  return String(value).trim();
}

export async function parseCandidateSpreadsheet(fileName: string, buffer: Buffer): Promise<ParsedCandidateTable> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv') || lower.endsWith('.txt')) {
    const parsed = parseCsv(buffer.toString('utf8'));
    if (!parsed.length) return { headers: [], rows: [] };
    const headers = parsed[0]!.values.map((h) => h.trim()).filter(Boolean);
    const rows = parsed.slice(1).map((entry) => {
      const record: Record<string, string> = {};
      headers.forEach((header, idx) => {
        record[header] = (entry.values[idx] ?? '').trim();
      });
      return record;
    });
    return { headers, rows };
  }

  if (lower.endsWith('.xlsx') || lower.endsWith('.xls')) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as never);
    const sheet = workbook.worksheets[0];
    if (!sheet) return { headers: [], rows: [] };

    let headerRowIndex = 1;
    let headers: string[] = [];
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (headers.length) return;
      const values = (row.values as unknown[]).slice(1).map(cellToString);
      if (values.some((v) => v.length > 0)) {
        headerRowIndex = rowNumber;
        headers = values.map((v, idx) => v || `Column_${idx + 1}`);
      }
    });
    if (!headers.length) return { headers: [], rows: [] };

    const rows: Array<Record<string, string>> = [];
    sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber <= headerRowIndex) return;
      const record: Record<string, string> = {};
      let hasValue = false;
      headers.forEach((header, idx) => {
        const val = cellToString(row.getCell(idx + 1).value);
        if (val) hasValue = true;
        record[header] = val;
      });
      if (hasValue) rows.push(record);
    });
    return { headers, rows };
  }

  throw new Error('Unsupported candidate import format. Upload a .csv or .xlsx/.xls file.');
}

export function suggestCandidateMapping(headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  const normalised = headers.map((header) => ({ raw: header, norm: normaliseHeader(header) }));
  for (const [target, aliases] of Object.entries(HEADER_ALIASES)) {
    const match = normalised.find((item) => aliases.includes(item.norm));
    if (match) mapping[target] = match.raw;
  }
  return mapping;
}

export function previewCandidateImport(table: ParsedCandidateTable): CandidateImportPreview {
  return {
    headers: table.headers,
    suggestedMapping: suggestCandidateMapping(table.headers),
    sampleRows: table.rows.slice(0, 10),
    totalRows: table.rows.length,
  };
}

export function normalizeCandidateImportRows(
  table: ParsedCandidateTable,
  mappingInput: Record<string, string> = {},
): { records: ParsedCandidateRow[]; errors: CandidateImportRowError[] } {
  const suggested = suggestCandidateMapping(table.headers);
  const mapping = { ...suggested, ...Object.fromEntries(Object.entries(mappingInput).filter(([, v]) => Boolean(v))) };
  const records: ParsedCandidateRow[] = [];
  const errors: CandidateImportRowError[] = [];

  const seenEmail = new Map<string, number>();
  const seenCode = new Map<string, number>();
  const seenStudentId = new Map<string, number>();
  const seenRollNumber = new Map<string, number>();
  const seenRegNumber = new Map<string, number>();
  const seenUsername = new Map<string, number>();

  table.rows.forEach((rawRow, index) => {
    const rowNumber = index + 2; // 1-based header + 1
    const get = (target: string): string => {
      const col = mapping[target];
      return col ? (rawRow[col] ?? '').trim() : '';
    };

    const email = get('email').toLowerCase();
    const studentId = get('studentId') || null;
    const rollNumber = get('rollNumber') || null;
    const registrationNumber = get('registrationNumber') || null;
    const username = get('username') ? get('username').toLowerCase() : null;
    const customIdentifier = get('customIdentifier') || null;
    const explicitCode = get('candidateCode');
    const candidateCode = explicitCode || studentId || rollNumber || registrationNumber || '';

    if (!candidateCode) {
      errors.push({
        row: rowNumber,
        identifier: email || `row-${rowNumber}`,
        reason: 'Missing candidateCode (or Student ID / Roll Number / Registration Number)',
      });
      return;
    }
    if (!email || !EMAIL_RE.test(email)) {
      errors.push({ row: rowNumber, identifier: candidateCode, reason: 'Invalid or missing email address' });
      return;
    }

    let firstName = get('firstName');
    let lastName = get('lastName');
    const fullName = get('fullName');
    if ((!firstName || !lastName) && fullName) {
      const parts = fullName.split(/\s+/).filter(Boolean);
      firstName = firstName || parts[0] || 'Candidate';
      lastName = lastName || parts.slice(1).join(' ') || 'User';
    }
    firstName = firstName || 'Candidate';
    lastName = lastName || 'User';

    const checkDup = (map: Map<string, number>, val: string | null, label: string): boolean => {
      if (!val) return false;
      const key = val.toLowerCase();
      const prev = map.get(key);
      if (prev !== undefined) {
        errors.push({
          row: rowNumber,
          identifier: val,
          reason: `Duplicate ${label} "${val}" in uploaded file (first seen at row ${prev})`,
        });
        return true;
      }
      map.set(key, rowNumber);
      return false;
    };

    if (
      checkDup(seenCode, candidateCode, 'candidateCode') ||
      checkDup(seenEmail, email, 'email') ||
      checkDup(seenStudentId, studentId, 'studentId') ||
      checkDup(seenRollNumber, rollNumber, 'rollNumber') ||
      checkDup(seenRegNumber, registrationNumber, 'registrationNumber') ||
      checkDup(seenUsername, username, 'username')
    ) {
      return;
    }

    records.push({
      row: rowNumber,
      candidateCode,
      studentId,
      rollNumber,
      registrationNumber,
      username,
      customIdentifier,
      firstName: firstName.slice(0, 120),
      lastName: lastName.slice(0, 120),
      email,
      phone: get('phone') ? get('phone').slice(0, 32) : null,
      department: get('department') || null,
      branch: get('branch') || null,
      password: get('password') || null,
    });
  });

  return { records, errors };
}
