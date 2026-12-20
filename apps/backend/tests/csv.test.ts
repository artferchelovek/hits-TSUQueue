import { describe, expect, it } from 'vitest';
import { parseStudentCsv, readCsv } from '../src/modules/subjects/csv.js';

describe('CSV из Forms', () => {
  it('поддерживает BOM, CRLF, русские заголовки и нормализацию email', () => {
    expect(parseStudentCsv('\uFEFFОтметка времени;ФИО;Адрес электронной почты;Группа\r\n10:00;Тестовый Студент;TEST@example.test;431\r\n')).toMatchObject([
      { line: 2, fullName: 'Тестовый Студент', email: 'test@example.test', group: '431' },
    ]);
  });
  it('поддерживает запятые, двойные кавычки и переносы внутри кавычек', () => {
    const records = readCsv('ФИО,Email,Группа\n"Имя, Фамилия ""Тест""",a@example.test,"431\n432"\n');
    expect(records[1]).toEqual({ line: 2, fields: ['Имя, Фамилия "Тест"', 'a@example.test', '431\n432'] });
  });
  it('необязательная группа и tab-разделитель', () => {
    expect(parseStudentCsv('fullName\tEmail\nТестовый Студент\ta@example.test')[0]?.group).toBeNull();
  });
  it('дубликат нормализованного email, невалидные поля и длина строки попадают в отчёт', () => {
    const rows = parseStudentCsv('ФИО,Email,Группа\nПервый Студент,a@example.test,431\nВторой Студент,A@EXAMPLE.TEST,432\nТретий Студент,bad,433\nЧетвёртый Студент,b@example.test');
    expect(rows.map((row) => row.status)).toEqual(['linked', 'error', 'error', 'error']);
    expect(rows[1]?.message).toContain('Дубликат');
  });
  it('ошибки кавычек и неоднозначные заголовки отклоняют файл целиком', () => {
    for (const csv of ['ФИО,Email\n"Не закрыта,a@example.test', 'ФИО,Email,email\nИмя,a@example.test,b@example.test', 'Имя,Email\nТест,a@example.test']) {
      expect(() => parseStudentCsv(csv)).toThrow();
    }
  });
  it('отклоняет текст после закрывающей кавычки, но разрешает пробелы', () => {
    expect(() => readCsv('a,b\n"field"extra,x')).toThrow();
    expect(readCsv('a,b\n"field"  ,x')[1]?.fields).toEqual(['field', 'x']);
  });
  it('не принимает пустой файл и более 500 строк', () => {
    expect(() => parseStudentCsv('ФИО,Email\n')).toThrow();
    expect(() => parseStudentCsv(`ФИО,Email\n${Array.from({ length: 501 }, (_, i) => `Студент ${i},student${i}@example.test`).join('\n')}`)).toThrow();
  });
});
