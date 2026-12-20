import { z } from 'zod';
import { ApiError } from '../../lib/api-error.js';
import type { ImportReport } from '@tsuqueue/shared';

type CsvRecord = { line: number; fields: string[] };

// Ограниченный RFC 4180-парсер: UTF-8/BOM, CRLF/LF, кавычки, "" и переносы
// внутри кавычек. Структурные ошибки файла отклоняются до любых изменений БД.
export function readCsv(source: string): CsvRecord[] {
  const text = source.replace(/^\uFEFF/, '');
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { index++; continue; }
      quoted = !quoted;
    }
    if (!quoted && (char === '\r' || char === '\n')) break;
    if (!quoted && char in counts) counts[char as keyof typeof counts]++;
  }
  const delimiter = (Object.keys(counts) as (keyof typeof counts)[]).sort((a, b) => counts[b] - counts[a])[0]!;
  const records: CsvRecord[] = [];
  let fields: string[] = [], field = '', inQuotes = false, closed = false, line = 1, start = 1;
  function fail(): never { throw new ApiError('VALIDATION', `Некорректные кавычки CSV в строке ${line}`); }
  function endField() { fields.push(field.trim()); field = ''; closed = false; }
  function endRecord() {
    endField();
    if (fields.some(Boolean)) records.push({ line: start, fields });
    fields = [];
    if (records.length > 501) throw new ApiError('VALIDATION', 'За один импорт можно добавить не более 500 строк');
  }
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (inQuotes) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index++; }
      else if (char === '"') { inQuotes = false; closed = true; }
      else { field += char; if (char === '\n') line++; }
    } else if (char === delimiter) endField();
    else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[index + 1] === '\n') index++;
      endRecord(); line++; start = line;
    } else if (char === '"') {
      if (field.trim() || closed) fail();
      field = ''; inQuotes = true;
    } else if (closed) { if (!/\s/.test(char)) fail(); }
    else field += char;
    if (field.length > 65_536) throw new ApiError('VALIDATION', `Слишком длинное поле CSV в строке ${start}`);
  }
  if (inQuotes) fail();
  if (field || fields.length || closed) endRecord();
  return records;
}

export function parseStudentCsv(text: string): ImportReport['rows'] {
  const [header, ...records] = readCsv(text);
  if (!header || !records.length) throw new ApiError('VALIDATION', 'CSV должен содержать заголовки и хотя бы одного студента');
  const normalize = (value: string) => value.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const columns = header.fields.map(normalize);
  const find = (names: string[]) => columns.findIndex((column) => names.includes(column));
  const nameIndex = find(['фио', 'фамилияимяотчество', 'fullname']);
  const emailIndex = find(['email', 'адресэлектроннойпочты', 'электроннаяпочта']);
  const groupIndex = find(['группа', 'номеручебнойгруппы', 'номергруппы', 'group']);
  if (nameIndex < 0 || emailIndex < 0 || new Set(columns).size !== columns.length) {
    throw new ApiError('VALIDATION', 'Нужны уникальные заголовки «ФИО» и «Email»; необязательный — «Группа»');
  }
  const seen = new Set<string>();
  return records.map(({ line, fields }) => {
    const fullName = fields[nameIndex] ?? '';
    const email = (fields[emailIndex] ?? '').toLowerCase();
    const group = groupIndex >= 0 ? fields[groupIndex] || null : null;
    const row: ImportReport['rows'][number] = { line, email, fullName, group, status: 'linked' };
    if (fields.length !== header.fields.length) row.message = 'Число полей не совпадает с заголовком';
    else if (!z.string().email().max(254).safeParse(email).success) row.message = 'Некорректный email';
    else if (fullName.length < 2 || fullName.length > 200) row.message = 'ФИО должно содержать от 2 до 200 символов';
    else if (group && group.length > 100) row.message = 'Слишком длинное название группы';
    else if (seen.has(email)) row.message = 'Дубликат email в файле';
    if (row.message) row.status = 'error';
    else seen.add(email);
    return row;
  });
}
