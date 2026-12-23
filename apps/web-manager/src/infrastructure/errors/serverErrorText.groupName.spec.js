import { describe, expect, it } from 'vitest';
import { getCM } from '../../constants/useCM';
import { serverErrorText } from './serverErrorText';

const KO = getCM('ko');
const EN = getCM('en');

// The body the server sends for an AppError (global-filter.ts).
const body = (type, fields = {}, note = 'English text from the server') => ({
  status: 400,
  note,
  data: { type, code: type.split('/').pop().toUpperCase(), title: 'Title', message: note, detail: note, ...fields },
});

describe('group names taken or reserved', () => {
  const refused = (reason, groupName, english) => body('/errors/resource/invalid_format', { field: 'name', reason, groupName }, english);

  it('says in Korean that another group has the name', () => {
    const english = 'A group named "prod" already exists.';
    expect(serverErrorText(refused('DUPLICATED_GROUP_NAME', 'prod', english), KO))
      .toBe('"prod"은(는) 다른 그룹이 이미 쓰는 이름입니다. 다른 이름을 고르세요.');
    expect(serverErrorText(refused('DUPLICATED_GROUP_NAME', 'prod', english), EN)).toBe(english);
  });

  it('says in Korean that the name is the Ungrouped bucket\'s', () => {
    const english = '"ungrouped" cannot be used as a group name — "Ungrouped" is reserved.';
    expect(serverErrorText(refused('RESERVED_GROUP_NAME', 'ungrouped', english), KO))
      .toBe('"ungrouped"은(는) "미분류" 그룹의 이름이라 쓸 수 없습니다. 다른 이름을 고르세요.');
    expect(serverErrorText(refused('RESERVED_GROUP_NAME', 'ungrouped', english), EN)).toBe(english);
  });
});
